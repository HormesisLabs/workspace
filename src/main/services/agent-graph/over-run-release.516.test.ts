// 516 C (27 Oct, founder via BirdBite's lead): a run that finished other than completed releases its node panes by
// itself. Measured the same morning (graph.cleanupStale dry run): 4 abandoned/stopped runs whose panes only a hand-run
// cleanup would archive, and 7 already-archived runs whose live node panes were each held by "not-resumable" and
// "monitor-or-loop: process tree unreadable: PTY runtime missing" (one also "transcript not found"): panes with no
// terminal and no conversation, so nothing runs in them and archiving loses nothing. Even force:true kept them.
import { describe, expect, it, vi } from 'vitest'
import { releasedRun, releaseOverRunPanes, releaseWaivable, RELEASE_RETRY_MS, type ReleaseDeps } from './stale-run-cleanup'
import { SCHEDULE_NO_TRANSCRIPT } from '../pane-archive-signals'
import { OWNERSHIP_UNKNOWN_NO_TRANSCRIPT } from '../pane-own-edits'
import type { StaleRunView } from './runner'

const NOW = 1_800_000_000_000
const k = (code: string, detail: string) => ({ code, detail })

describe('516 C: which runs release their panes', () => {
  it.each([
    [{ ok: false, reason: 'abandoned', at: 1 }, true],
    [{ ok: false, reason: 'failed', at: 1 }, true],
    [{ ok: false, reason: 'stopped', at: 1 }, true],
    [{ ok: false, at: 1 }, true], // an action threw: failed, no reason recorded
    [{ ok: true, reason: 'completed', at: 1 }, false],
    [undefined, false],
  ])('finished %j → %s', (finished, out) => {
    expect(releasedRun({ finished } as StaleRunView)).toBe(out)
  })
})

describe('516 C: what a released node pane sets aside', () => {
  const noTerminal = releaseWaivable(true)
  const live = releaseWaivable(false)

  it('no terminal: "not resumable" and a monitor keep resting only on the missing runtime (and transcript)', () => {
    expect(noTerminal(k('not-resumable', 'no resumable conversation; archiving would lose it'))).toBe(true)
    expect(noTerminal(k('monitor-or-loop', 'process tree unreadable: PTY runtime missing'))).toBe(true)
    expect(noTerminal(k('monitor-or-loop', `process tree unreadable: PTY runtime missing; ${SCHEDULE_NO_TRANSCRIPT}`))).toBe(true)
  })

  it('never a live child, a failed ps, a schedule the transcript shows, own edits, human input or the screen', () => {
    for (const keep of [
      k('monitor-or-loop', 'live child process: sleep 600'),
      k('monitor-or-loop', 'process tree unreadable: ps timed out'),
      k('monitor-or-loop', 'process tree unreadable: PTY runtime missing; pending ScheduleWakeup at 07:00'),
      k('unstaged-work', 'uncommitted changes in its own working tree: a.ts'),
      k('recent-human-input', 'you typed here 1h ago'),
      k('visible', 'on screen'),
    ]) expect(noTerminal(keep), keep.detail).toBe(false)
  })

  it('a pane with a terminal keeps "not resumable" (its live agent holds the context); the missing-transcript keeps yield', () => {
    expect(live(k('not-resumable', 'no resumable conversation; archiving would lose it'))).toBe(false)
    expect(live(k('monitor-or-loop', 'process tree unreadable: PTY runtime missing'))).toBe(false)
    expect(live(k('monitor-or-loop', SCHEDULE_NO_TRANSCRIPT))).toBe(true)
    expect(live(k('unstaged-work', OWNERSHIP_UNKNOWN_NO_TRANSCRIPT))).toBe(true)
  })
})

describe('516 C: the release pass', () => {
  const run = (runId: string, finished: StaleRunView['finished'], paneIds: string[]): StaleRunView =>
    ({ runId, graph: 'g', root: '/r', scheduled: false, finished, interrupted: false, nodes: paneIds.map((paneId, i) => ({ nodeId: `n${i}`, paneId })) }) as unknown as StaleRunView

  function deps(o: Partial<ReleaseDeps> = {}) {
    const calls: Array<{ paneIds: string[]; waived: boolean[] }> = []
    const probe = [k('not-resumable', 'no resumable conversation; archiving would lose it')]
    const d: ReleaseDeps = {
      now: () => NOW,
      runs: () => [
        run('r-failed', { ok: false, reason: 'failed', at: NOW - 60_000 }, ['w-live', 'w-asleep']),
        run('r-done', { ok: true, reason: 'completed', at: NOW - 60_000 }, ['w-completed']),
        run('r-running', undefined, ['w-running']),
      ],
      archivedRuns: () => [{ runId: 'r-old', graph: 'g', nodes: [{ nodeId: 'audit', paneId: 'w-old' }] }],
      paneLive: (paneId) => ({ live: paneId !== 'w-gone' }),
      hasTerminal: (paneId) => paneId === 'w-live',
      archivePanes: vi.fn(async (paneIds: string[], waive: (k: { code: string; detail: string }) => boolean) => {
        calls.push({ paneIds, waived: probe.map(waive) })
        return paneIds.map((paneId) => ({ paneId, outcome: 'archived' }))
      }),
      ...o,
    }
    return { d, calls }
  }

  it('archives the over run\'s panes and the archived run\'s, never a completed or running run\'s; no terminal waives more', async () => {
    const { d, calls } = deps()
    const out = await releaseOverRunPanes(d, new Map(), { archivedScan: true })
    expect(out.map((r) => r.paneId).sort()).toEqual(['w-asleep', 'w-live', 'w-old'])
    expect(calls).toEqual(expect.arrayContaining([
      { paneIds: ['w-live'], waived: [false] },
      { paneIds: ['w-asleep', 'w-old'], waived: [true] },
    ]))
  })

  it('retries a pane no sooner than every 10 minutes', async () => {
    const tried = new Map<string, number>()
    const first = deps()
    await releaseOverRunPanes(first.d, tried, { archivedScan: false })
    const again = deps()
    expect(await releaseOverRunPanes(again.d, tried, { archivedScan: false })).toEqual([])
    const later = deps({ now: () => NOW + RELEASE_RETRY_MS })
    expect((await releaseOverRunPanes(later.d, tried, { archivedScan: false })).map((r) => r.paneId).sort()).toEqual(['w-asleep', 'w-live'])
  })

  it('a pane no longer live is not tried', async () => {
    const { d } = deps({ paneLive: () => ({ live: false }) })
    expect(await releaseOverRunPanes(d, new Map(), { archivedScan: true })).toEqual([])
  })
})
