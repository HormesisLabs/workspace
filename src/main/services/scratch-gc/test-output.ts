import { lstat, open, readdir, readFile } from 'fs/promises'
import { basename, join } from 'path'
import { inspectTestFixture, isTestFixtureName } from './test-fixtures'

/**
 * 231-r5/r6 (PM rulings): a `test-results` / `playwright-report` dir is deleted automatically only when EVERYTHING in it is
 * a known test artifact older than 48 h. r5 judged by NAME and Verifier D disguised work as artifacts: text notes saved as
 * `notes.png`, a git history saved as `trace.zip`, notes in `error-context.md`. r6 judges by CONTENT:
 *  - media and archives must carry their format's signature: PNG, JPEG, WebM, ZIP (`trace.zip`, report attachments);
 *  - `.last-run.json` must be exactly Playwright's run marker (`{ status, failedTests }`);
 *  - TEXT artifacts (`error-context.md`, the report's `index.html`, `data/*.md|json|txt|html`) cannot be told from notes by
 *    their bytes, so a dir holding one is REPORTED — the human's call.
 * Anything else inside (a note, a script, a link, the trace-viewer bundle, a young file) → report.
 */

export type TestOutputVerdict = { ok: true; files: number } | { ok: false; why: string }

const MAX_FILES = 20_000
const SIGNATURES: Array<{ ext: RegExp; magic: number[][] }> = [
  { ext: /\.png$/i, magic: [[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]] },
  { ext: /\.jpe?g$/i, magic: [[0xff, 0xd8, 0xff]] },
  { ext: /\.webm$/i, magic: [[0x1a, 0x45, 0xdf, 0xa3]] },
  { ext: /\.zip$/i, magic: [[0x50, 0x4b, 0x03, 0x04], [0x50, 0x4b, 0x05, 0x06]] },
]

/** Where a file may appear, by name: media/archive (checked by signature) or the run marker (checked by shape). */
type Slot = 'binary' | 'run-marker' | 'text' | null
export function slotOf(rel: string, kind: 'test-results' | 'playwright-report'): Slot {
  const parts = rel.replace(/\\/g, '/').split('/')
  const name = parts[parts.length - 1]
  const binary = SIGNATURES.some((s) => s.ext.test(name))
  if (kind === 'test-results') {
    if (binary && (!/\.zip$/i.test(name) || name === 'trace.zip')) return 'binary'
    if (name === '.last-run.json' && parts.length === 1) return 'run-marker'
    if (name === 'error-context.md') return 'text'
    return null
  }
  if (parts.length === 1 && name === 'index.html') return 'text'
  if (parts.length === 2 && parts[0] === 'data' && /^[0-9a-f]{40}\.[a-z]+$/i.test(name)) return binary ? 'binary' : /\.(md|json|txt|html)$/i.test(name) ? 'text' : null
  return null
}

async function hasSignature(file: string, name: string): Promise<boolean> {
  const sig = SIGNATURES.find((s) => s.ext.test(name))
  if (!sig) return false
  let fh
  try {
    fh = await open(file, 'r')
    const buf = Buffer.alloc(8)
    const { bytesRead } = await fh.read(buf, 0, 8, 0)
    return sig.magic.some((m) => bytesRead >= m.length && m.every((b, i) => buf[i] === b))
  } catch { return false } finally { await fh?.close().catch(() => {}) }
}

/** Playwright's `.last-run.json`: `{ "status": "passed"|"failed"|…, "failedTests": string[] }` and nothing else. */
async function isRunMarker(file: string): Promise<boolean> {
  try {
    const j = JSON.parse(await readFile(file, 'utf8')) as unknown
    if (!j || typeof j !== 'object' || Array.isArray(j)) return false
    const o = j as Record<string, unknown>
    if (Object.keys(o).some((k) => k !== 'status' && k !== 'failedTests')) return false
    return typeof o.status === 'string' && (o.failedTests === undefined || (Array.isArray(o.failedTests) && o.failedTests.every((t) => typeof t === 'string' && t.length < 200)))
  } catch { return false }
}

/** Every file under `dir` is a proven artifact older than `minAgeMs`; the first thing that is not, else ok. */
export async function inspectTestOutput(dir: string, now: number, minAgeMs: number): Promise<TestOutputVerdict> {
  if (isTestFixtureName(basename(dir))) return inspectTestFixture(dir, now, minAgeMs)
  const top = dir.replace(/\\/g, '/').split('/').pop()
  const kind = top === 'playwright-report' ? 'playwright-report' : top === 'test-results' ? 'test-results' : null
  if (!kind) return { ok: false, why: `not a test-output dir (${top})` }
  let files = 0
  const walk = async (d: string, rel: string): Promise<TestOutputVerdict | null> => {
    let names: string[]
    try { names = await readdir(d) } catch (err) { return { ok: false, why: `cannot read ${rel || '.'}: ${(err as Error).message}` } }
    for (const n of names) {
      const p = join(d, n), r = rel ? `${rel}/${n}` : n
      const st = await lstat(p).catch(() => null)
      if (!st) return { ok: false, why: `cannot lstat ${r}` }
      if (st.isSymbolicLink()) return { ok: false, why: `a link inside: ${r}` }
      if (st.isDirectory()) { const x = await walk(p, r); if (x) return x; continue }
      if (!st.isFile()) return { ok: false, why: `a special file inside: ${r}` }
      if (++files > MAX_FILES) return { ok: false, why: `more than ${MAX_FILES} files: not inspected in full` }
      const slot = slotOf(r, kind)
      if (slot === null) return { ok: false, why: `${r} is not a known test artifact` }
      if (slot === 'text') return { ok: false, why: `${r} is text: it cannot be told from notes by its bytes` }
      if (slot === 'binary' && !(await hasSignature(p, n))) return { ok: false, why: `${r} is not what its name says (no ${n.split('.').pop()} signature)` }
      if (slot === 'run-marker' && !(await isRunMarker(p))) return { ok: false, why: `${r} is not Playwright's run marker` }
      if (now - st.mtimeMs < minAgeMs) return { ok: false, why: `${r} is younger than ${Math.round(minAgeMs / 3_600_000)} h` }
    }
    return null
  }
  const bad = await walk(dir, '')
  return bad ?? { ok: true, files }
}

/**
 * 231-r6 (PM ruling): an unused toolchain store is deleted automatically only when it holds nothing but what the lane-copy
 * host puts there — its `node_modules` (a real directory) and the lockfile marker (`package-lock.json`). Anything else at
 * its top (a repo, a bundle, notes, a half-built `node_modules.partial-*`) → report.
 */
export async function inspectToolchainStore(dir: string): Promise<TestOutputVerdict> {
  let names: string[]
  try { names = await readdir(dir) } catch (err) { return { ok: false, why: `cannot read the store: ${(err as Error).message}` } }
  for (const n of names) {
    const st = await lstat(join(dir, n)).catch(() => null)
    if (!st) return { ok: false, why: `cannot lstat ${n}` }
    if (n === 'node_modules' && st.isDirectory()) continue
    if (n === 'package-lock.json' && st.isFile()) continue
    return { ok: false, why: `the store holds ${n}, not only node_modules and its lockfile marker` }
  }
  return { ok: true, files: names.length }
}
