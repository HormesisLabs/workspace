import { cachedConversationPath, invalidateConversationPathCache } from './conversation-path-cache'
import { restoreSessionInRootSync } from './transcript-archive/core'
import { readFile, stat, readdir, open } from 'fs/promises'
import { transcriptIndex } from './transcript-index'
import { statSync } from 'fs'
import { join } from 'path'
import { historyIsScoped, inHistoryScope } from './history-scope'
import { homedir } from 'os'
import { getLogger } from './logger'
import { accountStore } from './accounts/profiles'

/**
 * Read-only viewer for Claude conversation .jsonl files. Lets the
 * renderer tail a running agent's conversation without sending any
 * input — pure observation, zero impact on the underlying claude
 * process.
 *
 * The .jsonl lives at:
 *   ~/.claude/projects/<encoded-cwd>/<sessionId>.jsonl
 * where `encoded-cwd` is the absolute cwd with every `/` replaced by `-`.
 *
 * We support either:
 *   - explicit sessionId → resolve via "most recent .jsonl matching this
 *     id across all project folders" (cwd unknown — sub-agents inherit
 *     parent's cwd so this usually works)
 *   - explicit cwd + sessionId → direct path build
 */

const logger = getLogger('conversation-tail')

/** Bounded recent context for a verifier; never decode a whole long session. */
export async function readConversationTail(path: string, maxBytes = 512 * 1024): Promise<{ lines: string[]; omitted: boolean }> {
  const file = await open(path, 'r')
  try {
    const { size } = await file.stat()
    const start = Math.max(0, size - maxBytes)
    const buffer = Buffer.alloc(size - start)
    const { bytesRead } = await file.read(buffer, 0, buffer.length, start)
    let raw = buffer.subarray(0, bytesRead).toString('utf8')
    // The bounded window may start inside a JSON record or UTF-8 codepoint.
    if (start > 0) raw = raw.includes('\n') ? raw.slice(raw.indexOf('\n') + 1) : ''
    return { lines: raw.split('\n'), omitted: start > 0 }
  } finally {
    await file.close()
  }
}
const PROJECTS_DIR = join(homedir(), '.claude', 'projects')

/** Every account profile's transcript root, default first (S4). */
function projectsRoots(): string[] {
  try {
    const roots = accountStore().claudeProjectsRoots()
    return roots.length ? roots : [PROJECTS_DIR]
  } catch {
    return [PROJECTS_DIR]
  }
}

/** The project folder for `cwd` under every account root: where a pane's
 *  conversations live, whatever id it currently has. */
export function claudeProjectDirsForCwd(cwd: string): string[] {
  return projectsRoots().map((root) => join(root, encodeCwd(cwd)))
}

export function encodeCwd(cwd: string): string {
  // Claude Code names a project folder by replacing every non-alphanumeric
  // char with `-` (e.g. `D:\a\.claude` → `D--a--claude`). The old `/`-only
  // version never matched on Windows (paths use `\` and `:`), so the
  // direct-path fast-path always missed and every tail fell through to the
  // O(n) folder scan below.
  return cwd.replace(/[^a-zA-Z0-9]/g, '-')
}

/**
 * Where a conversation's transcript is. In a SECONDARY instance (a demo) only
 * a transcript whose own recorded cwd is inside a registered project folder
 * is returned (F4c): a session id alone must never reach the founder's
 * conversations.
 */
export async function resolveConversationPath(params: {
  sessionId: string
  cwd?: string
  /** 230-r2 (F2): this is THIS instance's own pane's conversation (a receipt, liveness). The secondary's history scope keeps
   *  OTHER conversations out of its views; it must not hide a pane's own transcript because the pane runs in a folder
   *  outside its project's (the verifier's fresh-c: "transcript not found" for a brief it received). */
  ownPane?: boolean
  /** Explicit resume/move preparation only; passive polling never restores. */
  restore?: boolean
}): Promise<string | null> {
  if (params.restore) {
    invalidateConversationPathCache(params.sessionId)
    // Moves must find the original conversation even when it has been archived.
    // Restore before resolving, preserving the existing newest-copy policy.
    for (const root of projectsRoots()) restoreSessionInRootSync(root, params.sessionId)
  }
  const path = await resolveAnyConversationPath(params)
  if (!path || !historyIsScoped() || params.ownPane) return path
  const { readSessionCwd } = await import('./claude-discovery')
  return inHistoryScope(cachedSessionCwd(path, readSessionCwd)) ? path : null
}

/** 523: a transcript's recorded cwd, kept per file while its stamp (dev:ino, size, mtimeNs:ctimeNs) holds. A secondary
 *  instance asks for every conversation on every GC pass: ~150 MB of 64 KB head reads in the 504 rig. Any change to the
 *  file reads it again, so the answer is never older than the file. */
const sessionCwds = new Map<string, { stamp: string; cwd: string | null }>()
const SESSION_CWDS_MAX = 4096

export function cachedSessionCwd(path: string, read: (path: string) => string | null): string | null {
  let stamp: string
  try {
    const s = statSync(path, { bigint: true })
    stamp = `${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`
  } catch {
    sessionCwds.delete(path)
    return read(path)
  }
  const hit = sessionCwds.get(path)
  if (hit?.stamp === stamp) return hit.cwd
  // Stamped before the read: a write in between leaves an older stamp, so the next ask reads again.
  const cwd = read(path)
  sessionCwds.delete(path)
  sessionCwds.set(path, { stamp, cwd })
  while (sessionCwds.size > SESSION_CWDS_MAX) sessionCwds.delete(sessionCwds.keys().next().value!)
  return cwd
}

async function resolveAnyConversationPath(params: {
  sessionId: string
  cwd?: string
  ownPane?: boolean
}): Promise<string | null> {
  if (!params.sessionId) return null
  const file = `${params.sessionId}.jsonl`
  // With account profiles (S4) the same conversation can exist under two
  // config dirs — a moved agent keeps writing its copy while the original is
  // frozen — so every root is checked and the most recently written copy wins.
  const roots = projectsRoots()
  // 558 r2: a pane's OWN transcript (brief receipts, liveness: `ownPane`) is waited for while it is being created, often
  // with no cwd; those lookups keep the per-folder search and their own cache entries, so a new transcript is found
  // after the 1 s miss as before. Background lookups (GC, archive, last-message) read the shared listing.
  return cachedConversationPath(params.sessionId, params.cwd, roots, async () => {
    const newest = async (paths: string[]): Promise<string | null> => {
      let best: { path: string; mtime: number } | null = null
      for (const path of paths) {
        try {
          const st = await stat(path)
          if (!best || st.mtimeMs > best.mtime) best = { path, mtime: st.mtimeMs }
        } catch {
          // not here
        }
      }
      return best?.path ?? null
    }
    // Direct build if we know the cwd.
    if (params.cwd) {
      const direct = await newest(roots.map((root) => join(root, encodeCwd(params.cwd!), file)))
      if (direct) return direct
    }
    // Cold discovery: every folder of every root. Warm polls validate only the cached path.
    if (params.ownPane) {
      const candidates: string[] = []
      for (const root of roots) {
        try {
          for (const folder of await readdir(root)) candidates.push(join(root, folder, file))
        } catch (err) {
          logger.debug(`resolveConversationPath search failed in ${root}: ${err}`)
        }
      }
      return newest(candidates)
    }
    // Background: from one shared listing (558 M2) instead of a stat per folder per lookup.
    const index = await transcriptIndex(roots)
    const listed = index.byName.get(file) ?? []
    const found = await newest([...listed])
    if (found || !listed.length) return found
    // Listed but gone: the layout moved since the listing (a move by hand, a cleanup). List again once.
    logger.debug(`resolveConversationPath: ${file} listed but gone; listing the roots again`)
    return newest([...((await transcriptIndex(roots, { fresh: true })).byName.get(file) ?? [])])
  }, params.ownPane ? 'own' : 'listing')
}

export interface ConversationSnapshot {
  /** Lines emitted in THIS read.
   *  - First read (sinceBytes=0): every line in the file.
   *  - Incremental read: only lines appended since the previous size.
   *  - Truncation detected: every line in the file (caller should reset
   *    its rendered list when `truncated: true`). */
  lines: string[]
  /** File mtime so the renderer can decide whether to redraw. */
  mtimeMs: number
  /** Byte size — the renderer passes this back as `sinceBytes` next
   *  time so we only read the delta. */
  sizeBytes: number
  /** True when the file shrank or was rewritten between polls. Callers
   *  should clear their rendered state and re-render from `lines` (the
   *  full content). */
  truncated: boolean
}

/**
 * Read the full conversation, OR the bytes appended since `sinceBytes`.
 *
 * On the first poll the renderer passes `sinceBytes: 0` and gets the
 * full file. On subsequent polls it passes the previous `sizeBytes`
 * and the service only reads the new bytes — O(delta) regardless of
 * how large the file has grown. For a 4 MB conversation that's
 * appending a few KB/sec, this drops per-poll work from ~5 MB to ~5 KB.
 *
 * When `sinceBytes` is set but the file has been truncated or rewritten
 * (jsonl compacted) we detect it and fall back to a full re-read: a shrink
 * is caught by the size check; a rewrite that kept the size >= the old size
 * is caught by verifying the previous offset still lands on a line boundary.
 */
export async function readConversation(
  path: string,
  sinceBytes?: number,
): Promise<ConversationSnapshot | null> {
  try {
    const st = await stat(path)
    const since = typeof sinceBytes === 'number' ? sinceBytes : 0
    // A shrink is an unambiguous truncation/rewrite. (A rewrite that grew the
    // file to >= the old size is caught below at the line-boundary check.)
    let truncated = since > st.size
    let startAt = truncated ? 0 : since
    let raw: string
    if (startAt === 0) {
      // Full read path. Same as the original behaviour.
      raw = await readFile(path, 'utf8')
    } else if (startAt === st.size) {
      // Nothing new to read.
      return { lines: [], mtimeMs: st.mtimeMs, sizeBytes: st.size, truncated: false }
    } else {
      const fh = await open(path, 'r')
      try {
        // Guard against a compaction/rewrite that landed at a size >= the old
        // one: the naive delta [since, size) would then be mid-line garbage.
        // Every JSONL entry ends with '\n', so a valid `since` (a size we
        // returned earlier) always sits just after a newline. If the byte
        // before it isn't '\n', the prefix changed → re-read the whole file.
        const boundary = Buffer.alloc(1)
        await fh.read(boundary, 0, 1, startAt - 1)
        if (boundary[0] !== 0x0a /* \n */) {
          truncated = true
          startAt = 0
          raw = await readFile(path, 'utf8')
        } else {
          // Incremental: read only the appended slice.
          const length = st.size - startAt
          const buf = Buffer.alloc(length)
          await fh.read(buf, 0, length, startAt)
          raw = buf.toString('utf8')
        }
      } finally {
        await fh.close().catch(() => undefined)
      }
    }
    const lines = raw.split('\n').filter((l) => l.length > 0)
    return { lines, mtimeMs: st.mtimeMs, sizeBytes: st.size, truncated }
  } catch (err) {
    logger.debug(`readConversation failed for ${path}: ${err}`)
    return null
  }
}
