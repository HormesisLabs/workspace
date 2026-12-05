import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { hermeticEnv } from '../../shared/hermetic-env'
import { trackTempDir } from '../test-support/temp-dirs'
import { clearOwnEditsCache, dirtPredatesRun, ownEditsOf, parsePorcelainZ } from './pane-own-edits'

// 315 rule 1, on the founder's case shape (measured 3 Oct, tmp/next191/315-node-keeps/measure-dirt.txt): the scheduled
// nodes ran in the shared ~/Work/BirdBite checkout (269 uncommitted entries, untracked dirs such as .agent-backups/), a
// Codex node pane has no readable transcript, and the only dirt touched after its run started was Workspace's own
// .hormesis/graphs/<graph>.json. Before 315 every such pane was "unstaged-work … edit ownership unknown" for good.

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', env: hermeticEnv(process.env, { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' }) })
const DAY = 86_400_000
// The run starts just after the fixture's dirt was made (r2 F3: dating uses ctime too, which utimes cannot backdate, so
// a fixed past start would make every fixture look newer than the run). Founder's case: r_muslg0g9_vb7a, 3 Oct 19:15.
let RUN_START = 0
const at = (p: string, ms: number) => utimesSync(p, ms / 1000, ms / 1000)

let root: string
beforeEach(() => {
  root = trackTempDir(mkdtempSync(join(tmpdir(), 'hw-315-birdbite-')))
  git(root, 'init', '-q')
  mkdirSync(join(root, 'backend/scripts'), { recursive: true })
  writeFileSync(join(root, 'backend/scripts/prod_daily_report.py'), 'v1\n')
  git(root, 'add', '.')
  git(root, 'commit', '-qm', 'base')
  // Dirt from before the run: a modified tracked file, an untracked dir of backups, an untracked doc.
  writeFileSync(join(root, 'backend/scripts/prod_daily_report.py'), 'v2 (uncommitted, 29 Sep)\n')
  mkdirSync(join(root, '.agent-backups/x'), { recursive: true })
  writeFileSync(join(root, '.agent-backups/x/a.bak'), 'b\n')
  writeFileSync(join(root, 'notes.md'), 'n\n')
  for (const p of ['backend/scripts/prod_daily_report.py', '.agent-backups/x/a.bak', '.agent-backups/x', '.agent-backups', 'notes.md']) at(join(root, p), Date.now() - 4 * DAY)
  // Workspace's own state, written after the run started (graph.create rewrote the graph file).
  mkdirSync(join(root, '.hormesis/graphs'), { recursive: true })
  writeFileSync(join(root, '.hormesis/graphs/founder-hourly-brief.json'), '{}\n')
  RUN_START = Date.now() + 1000
})

const codexNode = (overRun?: { runId: string; startedAt: number }) => ({ kind: 'codex' as const, cwd: root, ownTree: false, transcriptPath: null, ...(overRun ? { overRun } : {}) })
const over = (startedAt = RUN_START) => ({ runId: 'r_muslg0g9_vb7a', startedAt })

describe('315 rule 1: dirt that predates a finished run is not its node pane\'s', () => {
  it('the founder\'s shape: unreadable transcript, shared tree dirty before the run, only .hormesis/ touched since → clean, with the reason', async () => {
    const r = await ownEditsOf(codexNode(over()))
    expect(r.kind).toBe('clean')
    // 516: the two untracked entries (.agent-backups/, notes.md) are not a pane's edit in a shared tree; the tracked one is dated.
    expect(r.kind === 'clean' && r.note).toMatch(/^node of run r_muslg0g9_vb7a, transcript unreadable: the 1 uncommitted entry in its shared tree all predate its run/)
    // .hormesis/ is untracked too, so it is filtered before the dating and no longer named (516).
  })

  it('a file changed AFTER the run started may be the node\'s: ownership stays unknown (kept)', async () => {
    writeFileSync(join(root, 'backend/scripts/prod_daily_report.py'), 'v3, written during the run\n')
    at(join(root, 'backend/scripts/prod_daily_report.py'), RUN_START + 60_000)
    expect((await ownEditsOf(codexNode(over()))).kind).toBe('unknown')
  })

  it('516: a change deep inside an untracked dir of a shared tree is not a node\'s edit (the walk itself: "the walk is bounded")', async () => {
    writeFileSync(join(root, '.agent-backups/x/new.bak'), 'n\n')
    at(join(root, '.agent-backups/x/new.bak'), RUN_START + 1)
    at(join(root, '.agent-backups/x'), RUN_START - DAY)
    at(join(root, '.agent-backups'), RUN_START - DAY)
    expect((await ownEditsOf(codexNode(over()))).kind).toBe('clean')
  })

  it('a deleted tracked file cannot be dated: unknown (kept)', async () => {
    rmSync(join(root, 'backend/scripts/prod_daily_report.py'))
    expect((await ownEditsOf(codexNode(over()))).kind).toBe('unknown')
  })

  it('571: not a node of a run that is over (a live node, or any other pane): an unreadable transcript is not ownership', async () => {
    expect((await ownEditsOf(codexNode())).kind).toBe('clean')
  })

  it('the walk is bounded: past its budget an entry cannot be dated (null), so the pane is kept', async () => {
    const { newestMtime } = await import('./pane-own-edits')
    mkdirSync(join(root, 'big'))
    for (let i = 0; i < 40; i++) { writeFileSync(join(root, 'big', `f${i}`), ''); at(join(root, 'big', `f${i}`), RUN_START - DAY) }
    at(join(root, 'big'), RUN_START - DAY)
    expect(await newestMtime(join(root, 'big'), { left: 10 })).toBeNull()
    expect(await newestMtime(join(root, 'big'), { left: 100 })).not.toBeNull()
    const dirty = parsePorcelainZ(git(root, 'status', '--porcelain=v1', '-z'), root)
    expect(await dirtPredatesRun(root, dirty, Date.now() + 1000)).toMatch(/predate its run/) // within DIRT_WALK_MAX
  })

  it('r2 F3: a file the node wrote after its run started, with an old mtime (cp -p, rsync -a, tar), is still newer: kept', async () => {
    await new Promise(r => setTimeout(r, 20))
    const start = Date.now()
    await new Promise(r => setTimeout(r, 20))
    expect((await ownEditsOf(codexNode(over(start)))).kind).toBe('clean') // control: the fixture's dirt predates this start
    // 516: a tracked file (an untracked one in a shared tree no longer holds anyone), copied over with an old mtime.
    writeFileSync(join(root, 'backend/scripts/prod_daily_report.py'), 'copied in by the node\n')
    at(join(root, 'backend/scripts/prod_daily_report.py'), start - 30 * DAY) // the mtime it was copied with
    clearOwnEditsCache() // the control's git status is cached per directory
    const r = await ownEditsOf(codexNode(over(start)))
    expect(r.kind).toBe('unknown')
  })
})
