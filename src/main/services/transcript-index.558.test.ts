import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// 558 M2: transcript discovery on the founder's transcript shape (1 Nov, read-only count): 7 account roots, 1,464 project
// folders, 3,698 transcripts; 1,034 Claude panes, 435 of them with a session id whose transcript is in NO root. A miss
// was a stat in every folder of every root, remembered for 1 s: ~640k file calls per GC pass.

const disk = vi.hoisted(() => ({
  roots: [] as string[],
  /** path → mtime */
  files: new Map<string, number>(),
  folders: new Map<string, string[]>(),
  /** folder path → transcript names in it (kept beside `files` by put/drop) */
  byDir: new Map<string, Set<string>>(),
  calls: { stat: 0, readdir: 0 },
}))
const put = (path: string, mtime: number) => {
  disk.files.set(path, mtime)
  const i = path.lastIndexOf('/')
  const dir = disk.byDir.get(path.slice(0, i)) ?? new Set<string>()
  dir.add(path.slice(i + 1))
  disk.byDir.set(path.slice(0, i), dir)
}
const drop = (path: string) => { disk.files.delete(path); disk.byDir.get(path.slice(0, path.lastIndexOf('/')))?.delete(path.slice(path.lastIndexOf('/') + 1)) }
/** readdir calls one full listing takes: every root, every folder it lists. */
const listing = () => disk.roots.length + disk.roots.reduce((n, r) => n + disk.folders.get(r)!.length, 0)
vi.mock('fs/promises', () => {
  const stat = async (path: string) => {
    disk.calls.stat++
    const m = disk.files.get(path)
    if (m === undefined) throw Object.assign(new Error('missing'), { code: 'ENOENT' })
    return { mtimeMs: m, isFile: () => true }
  }
  const readdir = async (path: string) => {
    disk.calls.readdir++
    const folders = disk.folders.get(path)
    if (folders) return [...folders]
    const root = disk.roots.find((r) => path.startsWith(`${r}/`))
    if (!root || !disk.folders.get(root)!.includes(path.slice(root.length + 1))) throw Object.assign(new Error('missing'), { code: 'ENOENT' })
    return [...(disk.byDir.get(path) ?? [])]
  }
  const fs = { stat, readdir, open: vi.fn(), readFile: vi.fn() }
  return { ...fs, default: fs }
})
vi.mock('./accounts/profiles', () => ({ accountStore: () => ({ claudeProjectsRoots: () => disk.roots }) }))
vi.mock('./logger', () => ({ getLogger: () => ({ debug() {} }) }))
vi.mock('./history-scope', () => ({ historyIsScoped: () => false, inHistoryScope: () => true }))
vi.mock('./transcript-archive/core', () => ({ restoreSessionInRootSync: vi.fn() }))

const encode = (cwd: string) => cwd.replace(/[^a-zA-Z0-9]/g, '-')
interface Session { id: string; cwd: string; copies: string[] }

/** His shape: 7 roots, 1,464 folders, 3,698 transcripts; 599 sessions with a transcript (in their own folder, in another
 *  folder, or copied to a second root), 435 with none. */
function founderShape(): Session[] {
  disk.roots = Array.from({ length: 7 }, (_, r) => `/acct-${r}/projects`)
  disk.files.clear(); disk.folders.clear(); disk.byDir.clear()
  const cwds = Array.from({ length: 1464 }, (_, i) => `/Users/x/Work/p${i}`)
  disk.roots.forEach((root, r) => disk.folders.set(root, cwds.filter((_, i) => i % 7 === r).map(encode)))
  const folderPath = (i: number) => `${disk.roots[i % 7]}/${encode(cwds[i])}`
  let mtime = 1
  // Filler: other conversations nobody's pane points at, so the roots hold 3,698 transcripts in all.
  for (let n = 0; n < 3698 - 599 - 60; n++) put(`${folderPath((n * 13) % 1464)}/old-${n}.jsonl`, mtime++)
  const sessions: Session[] = []
  for (let i = 0; i < 1034; i++) {
    const id = `conv-${i}`
    const own = i % 1464
    const cwd = cwds[own]
    if (i >= 599) { sessions.push({ id, cwd, copies: [] }); continue }
    // Most sit in their own folder; some in another folder of the project (started in a sibling cwd); 60 were moved
    // to another account (a second, newer copy under another root, same folder name).
    const where = i % 10 === 3 ? folderPath((own + 1) % 1464) : folderPath(own)
    const copies = [`${where}/${id}.jsonl`]
    if (i % 10 === 7) {
      const root = disk.roots[(own + 3) % 7]
      if (!disk.folders.get(root)!.includes(encode(cwd))) disk.folders.get(root)!.push(encode(cwd))
      copies.push(`${root}/${encode(cwd)}/${id}.jsonl`)
    }
    for (const c of copies) put(c, mtime++)
    sessions.push({ id, cwd, copies })
  }
  return sessions
}

/** The search as it was before 558 (conversation-tail at 06de7dac): own folder in every root, else every folder. */
async function oldResolve(s: { id: string; cwd?: string }): Promise<string | null> {
  const file = `${s.id}.jsonl`
  const newest = (paths: string[]) => {
    let best: { path: string; m: number } | null = null
    for (const p of paths) { const m = disk.files.get(p); if (m !== undefined && (!best || m > best.m)) best = { path: p, m } }
    return best?.path ?? null
  }
  if (s.cwd) { const d = newest(disk.roots.map((r) => `${r}/${encode(s.cwd!)}/${file}`)); if (d) return d }
  return newest(disk.roots.flatMap((r) => (disk.folders.get(r) ?? []).map((f) => `${r}/${f}/${file}`)))
}

beforeEach(() => { vi.resetModules(); disk.calls.stat = 0; disk.calls.readdir = 0 })
afterEach(() => vi.restoreAllMocks())

describe('558 M2: one transcript listing per pass instead of a folder search per miss', () => {
  it('a GC pass over the 435 panes with no transcript: under 5,000 file calls (was ~640,000)', async () => {
    const sessions = founderShape()
    const { resolveConversationPath } = await import('./conversation-tail')
    for (const s of sessions.filter((x) => !x.copies.length)) expect(await resolveConversationPath({ sessionId: s.id, cwd: s.cwd })).toBeNull()
    const calls = disk.calls.stat + disk.calls.readdir
    // The counts for the lane's before/after table: TRANSCRIPT_558_CALLS=<file>.
    if (process.env.TRANSCRIPT_558_CALLS) (await vi.importActual<typeof import('fs')>('fs')).writeFileSync(process.env.TRANSCRIPT_558_CALLS, JSON.stringify({ ...disk.calls, total: calls }))
    // One listing (7 roots + their 1,524 folders: 1,464 projects, 60 moved copies' folders in a second root) and each
    // miss's own folder in each root (435 × 7).
    expect(disk.calls.readdir).toBe(listing())
    expect(disk.calls.stat).toBe(435 * 7)
    expect(calls).toBeLessThan(5000)
  })

  it('the whole fleet, every Claude pane once: same answer as the old search, a listing shared by every lookup', async () => {
    const sessions = founderShape()
    const { resolveConversationPath } = await import('./conversation-tail')
    for (const s of sessions) {
      const want = await oldResolve(s)
      expect(await resolveConversationPath({ sessionId: s.id, cwd: s.cwd })).toBe(want)
      expect(await resolveConversationPath({ sessionId: s.id })).toBe(await oldResolve({ id: s.id }))
    }
    expect(disk.calls.readdir).toBe(listing())
  }, 60_000) // ~2,000 lookups and the old search as reference: CPU-heavy under load, no timing asserted

  it('a transcript appearing in its pane folder is found on the next lookup; in another folder, once the listing is a minute old', async () => {
    const sessions = founderShape()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1_000_000)
    const { resolveConversationPath } = await import('./conversation-tail')
    const { TRANSCRIPT_INDEX_MS } = await import('./transcript-index')
    const [own, other] = sessions.filter((x) => !x.copies.length)
    expect(await resolveConversationPath({ sessionId: own.id, cwd: own.cwd })).toBeNull()
    expect(await resolveConversationPath({ sessionId: other.id, cwd: other.cwd })).toBeNull()
    const ownPath = `${disk.roots[2]}/${encode(own.cwd)}/${own.id}.jsonl`
    const elsewhere = `${disk.roots[0]}/${disk.folders.get(disk.roots[0])![5]}/${other.id}.jsonl`
    put(ownPath, 9e9); put(elsewhere, 9e9)
    clock.mockReturnValue(1_000_000 + 1_001) // past the 1 s miss
    expect(await resolveConversationPath({ sessionId: own.id, cwd: own.cwd })).toBe(ownPath)
    clock.mockReturnValue(1_000_000 + TRANSCRIPT_INDEX_MS)
    expect(await resolveConversationPath({ sessionId: other.id, cwd: other.cwd })).toBe(elsewhere)
  })

  it('a move or restore (invalidation) lists again at once; a listed copy that is gone lists again once', async () => {
    const sessions = founderShape()
    vi.spyOn(Date, 'now').mockReturnValue(5_000_000)
    const { resolveConversationPath } = await import('./conversation-tail')
    const { invalidateConversationPathCache } = await import('./conversation-path-cache')
    const missing = sessions.find((x) => !x.copies.length)!
    expect(await resolveConversationPath({ sessionId: missing.id })).toBeNull()
    const restored = `${disk.roots[4]}/${disk.folders.get(disk.roots[4])![9]}/${missing.id}.jsonl`
    put(restored, 1)
    invalidateConversationPathCache(missing.id)
    expect(await resolveConversationPath({ sessionId: missing.id })).toBe(restored)
    // Moved by hand to another folder after the listing: the listed copy is gone, so it lists again.
    const moved = `${disk.roots[1]}/${disk.folders.get(disk.roots[1])![3]}/${missing.id}.jsonl`
    drop(restored); put(moved, 2)
    const before = disk.calls.readdir
    expect(await resolveConversationPath({ sessionId: missing.id })).toBe(moved)
    expect(disk.calls.readdir - before).toBe(listing())
  })
})

describe('558 r2 (Codex REVIEW-CODEX 558-r1): a pane\'s OWN transcript is never hidden by the listing', () => {
  // Codex's probe, kept as written: brief receipts and liveness wait for a pane's transcript as it is created, often
  // with no cwd (agent-receipt's assigned-session fallback). The 60 s listing must not answer them.
  it('review: own-pane transcript without cwd appears after the existing one-second negative TTL', async () => {
    const sessions = founderShape()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1_000_000)
    const { resolveConversationPath } = await import('./conversation-tail')
    const missing = sessions.find(s => !s.copies.length)!
    expect(await resolveConversationPath({ sessionId: missing.id, ownPane: true })).toBeNull()
    const path = `${disk.roots[0]}/${disk.folders.get(disk.roots[0])![0]}/${missing.id}.jsonl`
    put(path, 9e9)
    clock.mockReturnValue(1_001_001)
    expect(await resolveConversationPath({ sessionId: missing.id, ownPane: true })).toBe(path)
  })

  it('with a cwd whose own folder misses, too; and the background listing it shares nothing with stays as it was', async () => {
    const sessions = founderShape()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(2_000_000)
    const { resolveConversationPath } = await import('./conversation-tail')
    const missing = sessions.filter(s => !s.copies.length)[1]
    // A background miss first: it builds the listing (without the transcript) and caches its own 1 s miss.
    expect(await resolveConversationPath({ sessionId: missing.id, cwd: missing.cwd })).toBeNull()
    const elsewhere = `${disk.roots[3]}/${disk.folders.get(disk.roots[3])![7]}/${missing.id}.jsonl`
    put(elsewhere, 9e9)
    // The own-pane lookup does not share the background miss: found at once, by the per-folder search.
    expect(await resolveConversationPath({ sessionId: missing.id, cwd: missing.cwd, ownPane: true })).toBe(elsewhere)
    // The background still reads its listing (no per-folder search): seen once the listing is a minute old.
    clock.mockReturnValue(2_001_001)
    const before = disk.calls.stat
    expect(await resolveConversationPath({ sessionId: missing.id, cwd: missing.cwd })).toBeNull()
    expect(disk.calls.stat - before).toBe(7)
  })
})
