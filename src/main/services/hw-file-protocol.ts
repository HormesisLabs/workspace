import { protocol } from 'electron'
import { realpath, stat } from 'fs/promises'
import { createReadStream } from 'fs'
import { Readable } from 'stream'
import { extname } from 'path'
import type { Stats } from 'fs'
import { VIEWER_OPEN_EXTS } from '../../shared/safe-paths'
import { getLogger } from './logger'

/**
 * `hw-file://` protocol — serves local files into the Preview view (or any
 * future renderer surface that needs to stream a local asset). Streams
 * via `fs.createReadStream` → web stream so large videos/PDFs don't get
 * copied through main's heap, and so file bytes are served reliably
 * (Electron's `net.fetch` does not dependably serve `file://` URLs from
 * inside `protocol.handle`, which left images blank). Hardened against
 * arbitrary-execution-via-URL the same way
 * SHELL_OPEN_PATH is:
 *
 *   - realpath through symlinks
 *   - reject anything that isn't a regular file
 *   - reject the user-execute bit
 *   - extension allowlist (images / docs / text / data / media)
 *
 * Bare media files don't actually risk execution via <img>/<video>, but
 * we keep the allowlist enforced so a malicious local script can't
 * smuggle data over hw-file:// either (the protocol is registered as
 * `bypassCSP: false` so the renderer's CSP applies to anything we serve).
 *
 * URL shape: `hw-file:///absolute/path/to/file.ext`. Encoded paths are
 * decoded by the URL parser. No host segment; the third `/` is part of
 * the absolute path.
 */

const logger = getLogger('hw-file-protocol')

// Per-extension MIME table for the Content-Type header. Browsers can
// usually infer correctly from <video>/<img> consumers, but PDFs need
// the right type for the Chromium PDF plugin to engage.
const MIME: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.webp': 'image/webp', '.bmp': 'image/bmp',
  '.tiff': 'image/tiff', '.tif': 'image/tiff', '.heic': 'image/heic',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
  '.pdf': 'application/pdf', '.epub': 'application/epub+zip', '.rtf': 'application/rtf',
  '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.m4v': 'video/mp4',
  '.mkv': 'video/x-matroska', '.webm': 'video/webm',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.flac': 'audio/flac',
  '.ogg': 'audio/ogg', '.aiff': 'audio/aiff', '.m4a': 'audio/mp4',
  '.txt': 'text/plain', '.md': 'text/markdown', '.log': 'text/plain',
  '.json': 'application/json', '.jsonl': 'application/jsonl',
  '.yaml': 'text/yaml', '.yml': 'text/yaml', '.toml': 'text/toml',
  '.html': 'text/html', '.htm': 'text/html', '.xml': 'text/xml',
  '.csv': 'text/csv', '.tsv': 'text/tab-separated-values',
}

export type ValidateResult =
  | { ok: true; resolved: string; ext: string }
  | { ok: false; status: number; error: string }

/**
 * Pure (well, IO-bound but deterministic) validation pipeline used by
 * BOTH the `hw-file://` protocol handler AND the SHELL_READ_TEXT_FILE
 * IPC. Splitting it out makes the security boundary unit-testable in
 * isolation — pass in fakes for `realpath` and `stat` to exercise every
 * rejection branch without poking the real filesystem.
 *
 * Order matters: realpath FIRST (to unwrap symlinks before the
 * executable-bit and allowlist checks), then file-vs-not-file, then
 * the kill-anything-executable guard, then the extension allowlist.
 * Reordering any of these reopens a smuggling vector.
 */
export async function validateHwFilePath(
  rawPath: string,
  deps: {
    realpath: (p: string) => Promise<string>
    stat: (p: string) => Promise<Stats>
  } = { realpath, stat },
): Promise<ValidateResult> {
  // A Windows drive path can arrive raw (`D:\a\b.png`, from the read-text IPC)
  // or with a leading slash from a URL pathname (`/D:/a/b.png`). Strip that
  // leading slash so realpath gets a valid path. Absolute means POSIX `/…` OR
  // a Windows drive `X:\…` / `X:/…` — anything else is rejected (no relatives).
  let p = rawPath
  if (/^\/[A-Za-z]:[\\/]/.test(p)) p = p.slice(1)
  const isWindowsAbs = /^[A-Za-z]:[\\/]/.test(p)
  if (!p.startsWith('/') && !isWindowsAbs) {
    return { ok: false, status: 400, error: 'absolute path required' }
  }
  let resolved: string
  try {
    resolved = await deps.realpath(p)
  } catch {
    return { ok: false, status: 404, error: 'not found' }
  }
  let st: Stats
  try {
    st = await deps.stat(resolved)
  } catch {
    return { ok: false, status: 500, error: 'stat failed' }
  }
  if (!st.isFile()) return { ok: false, status: 400, error: 'not a regular file' }
  // 0o100 = user-execute bit. Combined with the realpath-first ordering,
  // this catches `safe.png → /tmp/x.command` symlink smuggling as well
  // as direct executables. The allowlist below is the second wall.
  if ((st.mode & 0o100) !== 0) {
    return { ok: false, status: 403, error: 'refusing to open executable file' }
  }
  const ext = extname(resolved).toLowerCase()
  if (!VIEWER_OPEN_EXTS.has(ext)) {
    return { ok: false, status: 403, error: `extension ${ext || '(none)'} not allowed` }
  }
  return { ok: true, resolved, ext }
}

export function registerHwFileProtocol(): void {
  protocol.handle('hw-file', async (request) => {
    let url: URL
    try {
      url = new URL(request.url)
    } catch {
      return new Response('bad url', { status: 400 })
    }
    // `hw-file:///Users/foo/bar.png` → pathname = `/Users/foo/bar.png`.
    const rawPath = decodeURIComponent(url.pathname)
    logger.debug(`request url=${request.url} rawPath=${rawPath}`)
    const v = await validateHwFilePath(rawPath)
    if (!v.ok) {
      if (v.status === 403 && v.error.includes('executable')) {
        logger.warn(`refused executable file: ${rawPath}`)
      }
      logger.warn(`reject ${rawPath} → ${v.status} ${v.error}`)
      return new Response(v.error, { status: v.status })
    }
    const resolved = v.resolved
    const ext = v.ext
    const mime = MIME[ext] ?? 'application/octet-stream'

    // Stream the file directly with fs (NOT net.fetch, which doesn't
    // reliably serve file:// URLs in protocol.handle — that left images
    // blank). createReadStream → web stream means we never buffer the
    // whole file in main's heap, so large video/PDF stay cheap.
    let st: Stats
    try {
      st = await stat(resolved)
    } catch {
      return new Response('stat failed', { status: 500 })
    }

    // Range request (video/audio scrubbing): serve the requested byte slice
    // as 206 Partial Content. Without this, <video> can't seek.
    const rangeHeader = request.headers.get('range')
    if (rangeHeader) {
      const m = /bytes=(\d*)-(\d*)/.exec(rangeHeader)
      if (m) {
        const hasStart = m[1] !== ''
        const hasEnd = m[2] !== ''
        let start: number
        let end: number
        if (!hasStart && hasEnd) {
          // Suffix range `bytes=-N` → the LAST N bytes (not the first N).
          const n = parseInt(m[2], 10)
          start = Math.max(0, st.size - n)
          end = st.size - 1
        } else {
          start = hasStart ? parseInt(m[1], 10) : 0
          end = hasEnd ? Math.min(parseInt(m[2], 10), st.size - 1) : st.size - 1
        }
        if (start < 0 || start > end || start >= st.size) {
          // Unsatisfiable (e.g. seek past EOF) → 416, NOT a full 200 body.
          return new Response(null, {
            status: 416,
            headers: { 'Content-Type': mime, 'Content-Range': `bytes */${st.size}` },
          })
        }
        const slice = Readable.toWeb(createReadStream(resolved, { start, end })) as ReadableStream
        return new Response(slice, {
          status: 206,
          headers: {
            'Content-Type': mime,
            'Content-Range': `bytes ${start}-${end}/${st.size}`,
            'Accept-Ranges': 'bytes',
            'Content-Length': String(end - start + 1),
          },
        })
      }
    }

    logger.debug(`serving ${resolved} size=${st.size} mime=${mime}`)
    const body = Readable.toWeb(createReadStream(resolved)) as ReadableStream
    return new Response(body, {
      status: 200,
      headers: {
        'Content-Type': mime,
        'Content-Length': String(st.size),
        'Accept-Ranges': 'bytes',
      },
    })
  })
}
