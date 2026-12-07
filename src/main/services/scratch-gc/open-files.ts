import { dirname } from 'path'
/**
 * "Is anything open under this entry?" — the janitor's in-use check (231).
 *
 * It used to be one `lsof -Fn +D <root>` per scratch root. On the founder's Mac
 * (26 Sep) that walk over /private/tmp/claude-501 (23 GB) took 71 s against a
 * 30 s exec timeout, so it was killed, printed nothing, and the whole scan was
 * marked "everything open": 0 B reclaimable at 13 GB free, every 15 minutes.
 * `+D` also exits 1 with no output when NOTHING is open under a dir, which the
 * old runner read as a failure too.
 *
 * Now: one system-wide `lsof -Fn` (every open file and cwd the user can see,
 * ~2 s) filtered by path. Only when that fails, a per-entry `+D` with a short
 * timeout, and an entry whose check fails is UNCHECKED — kept, on its own —
 * instead of turning the whole scan into "0 B for everything".
 */

export interface LsofResult {
  stdout: string
  stderr: string
  /** Process exit code; null when it was killed (timeout). */
  code: number | null
  timedOut: boolean
  /** The lsof binary is not installed (Linux): nothing could be checked, which is not "nothing is open". */
  missing?: boolean
}

export interface OpenFilesDeps {
  /** `lsof -w -n -P -Fn` over the whole process table. */
  listAll(): Promise<LsofResult>
  /** `lsof -w -n -P -Fn +D <dir>`. */
  listUnder(dir: string): Promise<LsofResult>
  now(): number
}

export interface OpenFilesProbe {
  /** Open file / cwd paths under the probed entries. */
  open: Set<string>
  /** Entries whose check failed: they are kept, the rest proceed. */
  unchecked: Set<string>
  method: 'system' | 'per-dir'
  notes: string[]
  /** lsof is not installed: every entry is unchecked. The main process reports it once. */
  lsofMissing?: boolean
}

/** Per-entry fallback: stop probing after this long; the rest are unchecked. */
export const PER_DIR_BUDGET_MS = 60_000

const norm = (p: string): string => (p.length > 1 ? p.replace(/\/+$/, '') : p)

/** `path` is one of `dirs` or inside one — `selector.isUnder`'s rule, by ancestor lookup. */
function underAny(path: string, dirs: ReadonlySet<string>): boolean {
  for (let p = norm(path); ; ) {
    if (dirs.has(p)) return true
    const up = dirname(p)
    if (up === p) return false
    p = up
  }
}

export function parseLsofNames(stdout: string): string[] {
  const out: string[] = []
  for (const line of stdout.split('\n')) if (line.startsWith('n/')) out.push(line.slice(1))
  return out
}

/**
 * A system-wide listing is trusted only when lsof ran to the end and printed
 * something: a timeout can leave a PARTIAL listing, and a partial listing
 * would call an open dir free.
 */
function systemListingOk(r: LsofResult): boolean {
  return !r.timedOut && r.code === 0 && !r.stderr.trim() && parseLsofNames(r.stdout).length > 0
}

/**
 * `+D` on one dir: exit 0 with names = open; exit 1 with no output and no
 * stderr = nothing open (lsof's "no match"); anything else = unknown.
 */
function perDirVerdict(r: LsofResult): { ok: true; names: string[] } | { ok: false; why: string } {
  if (r.timedOut || r.code === null) return { ok: false, why: 'timed out' }
  if (r.stderr.trim() || (r.code !== 0 && r.code !== 1)) return { ok: false, why: r.stderr.trim() || `exit ${r.code}` }
  const names = parseLsofNames(r.stdout)
  if (r.code === 0 && names.length) return { ok: true, names }
  if (r.code === 1 && !r.stdout.trim() && !r.stderr.trim()) return { ok: true, names: [] }
  if (r.code === 0) return { ok: true, names: [] }
  return { ok: false, why: (r.stderr.trim().split('\n')[0] || `exit ${r.code}`).slice(0, 120) }
}

export async function probeOpenFiles(dirs: readonly string[], deps: OpenFilesDeps, budgetMs = PER_DIR_BUDGET_MS): Promise<OpenFilesProbe> {
  if (!dirs.length) return { open: new Set(), unchecked: new Set(), method: 'system', notes: [] }
  const notes: string[] = []
  const all = await deps.listAll().catch((err): LsofResult => ({ stdout: '', stderr: String(err), code: null, timedOut: false }))
  // No lsof binary: a per-entry walk would only fail the same way, N more times. Nothing is checkable, so nothing is free.
  if (all.missing) return { open: new Set(), unchecked: new Set(dirs), method: 'per-dir', notes, lsofMissing: true }
  if (systemListingOk(all)) {
    // ~196k names (11 MB) on the founder's Mac against hundreds of entries: walk each name's
    // ancestors through a Set instead of testing every (name, entry) pair.
    const wanted = new Set(dirs.map(norm))
    const open = new Set(parseLsofNames(all.stdout).filter((n) => underAny(n, wanted)))
    return { open, unchecked: new Set(), method: 'system', notes }
  }
  notes.push(`system-wide lsof unusable (${all.timedOut ? 'timed out' : all.code === null ? all.stderr.slice(0, 120) : `exit ${all.code}, ${parseLsofNames(all.stdout).length} names`}); checking each entry`)
  const open = new Set<string>()
  const unchecked = new Set<string>()
  const start = deps.now()
  for (const dir of dirs) {
    if (deps.now() - start > budgetMs) { unchecked.add(dir); continue }
    const r = await deps.listUnder(dir).catch((err): LsofResult => ({ stdout: '', stderr: String(err), code: null, timedOut: false }))
    const v = perDirVerdict(r)
    if (v.ok) for (const n of v.names) open.add(n)
    else unchecked.add(dir)
  }
  if (unchecked.size) notes.push(`${unchecked.size} of ${dirs.length} entries unchecked (kept)`)
  return { open, unchecked, method: 'per-dir', notes }
}
