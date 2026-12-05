/**
 * E1 (357) · Home's Work list and Tasks drawer say "running" only while the lane's debtor works (founder, 3 Dec: "Are these
 * shown here actually being done? It seems they're all stuck."). The real Home: lanes from the lane store, owners from the
 * saved tabs (three archived, one suspended until shown), live agents from the map's rows. RED on 75878475c: the four
 * lanes sat under Working and read "running · waiting on <owner>" (`lane-rows.ts` GROUP, `home-task-rows.ts`
 * TASK_STATE_WORD, `tasks-drawer.tsx`), whatever their owners were doing.
 */
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HomeActivityMap } from './HomeActivityMap'
import { useHomeWorkSlot } from '../lib/home-work-slot'
import { useTerminalStore, type TerminalTab } from '../stores/terminalStore'
import { lanesStore } from '../stores/lanes'
import { resetDrawerSeenForTests } from './home/drawer-seen'
import type { LaneRecord } from '../../shared/lanes'
import { ASLEEP_AT, HEALTHY_LANE, LANES_3DEC, NOW_3DEC, OWNER, PM_PANE, unheld } from './home/lane-debtor.357.fixture'

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const day = (ms: number) => { const d = new Date(ms); return `${d.getDate()}\u00a0${MONTHS[d.getMonth()]}` }
const leaf = (id: string, archivedAt?: number) => ({ id, kind: 'leaf', sessionId: `pty-${id}`, paneKind: 'claude', cwd: '/w', ...(archivedAt ? { archived: { at: archivedAt, reason: 'suspend' } } : {}) })
const tab = (id: string, group: string, tree: unknown): TerminalTab => ({ id, domainId: 'hw', title: id, cwd: '/w', tree, activePaneId: 'x', group } as unknown as TerminalTab)
const agents = [
  { paneId: PM_PANE, sessionId: 'pty-pm', tabId: 't-pm', title: 'Hormesis Workspace PM', displayName: 'Hormesis Workspace PM', state: 'idle', group: 'Lead', projectId: 'hw' },
  { paneId: OWNER.healthy, sessionId: 'pty-healthy', tabId: 't-healthy', title: 'Ada K. (3) — Builder', displayName: 'Ada K. (3) — Builder', state: 'working', group: 'Frontend', projectId: 'hw' },
  // 539's owner: a live row, suspended until shown (no process, no archive stamp).
  { paneId: OWNER.ravi, sessionId: 'pty-ravi', tabId: 't-ravi', title: 'Ravi F. (2) — Backend (Codex)', displayName: 'Ravi F. (2) — Backend (Codex)', state: 'idle', availability: 'suspended', group: 'Backend', projectId: 'hw' },
]

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  localStorage.clear(); resetDrawerSeenForTests()
  const slot = document.createElement('div'); document.body.appendChild(slot); useHomeWorkSlot.setState({ element: slot })
  useTerminalStore.setState({ tabs: Object.fromEntries([
    tab('t-pm', 'Lead', leaf(PM_PANE)), tab('t-healthy', 'Frontend', leaf(OWNER.healthy)), tab('t-ravi', 'Backend', leaf(OWNER.ravi)),
    tab('t-lena', 'Backend', leaf(OWNER.lena, ASLEEP_AT[OWNER.lena])), tab('t-will', 'Backend', leaf(OWNER.will, ASLEEP_AT[OWNER.will])),
    tab('t-nora', 'Frontend', leaf(OWNER.nora, ASLEEP_AT[OWNER.nora])),
  ].map(t => [t.id, t])) })
})
afterEach(() => {
  cleanup(); lanesStore.__set([]); useTerminalStore.setState({ tabs: {} })
  useHomeWorkSlot.getState().element?.remove(); useHomeWorkSlot.setState({ element: null })
  vi.unstubAllGlobals(); localStorage.clear()
})

function mount(lanes: LaneRecord[]) {
  lanesStore.__set(lanes)
  render(<HomeActivityMap runs={[]} agents={agents as never} receipts={[]} query="" now={NOW_3DEC} onAgent={vi.fn()} onRun={vi.fn()} />)
  const work = (id: string) => {
    const row = document.querySelector(`[data-work-row="lane:${CSS.escape(id)}"]`)
    expect(row, `Work row lane:${id}`).not.toBeNull()
    return { group: row!.closest('section[data-group]')!.getAttribute('data-group'), word: row!.querySelector('.home-work-state')?.textContent ?? '', tip: row!.getAttribute('title') ?? '' }
  }
  fireEvent.click(document.querySelector('[data-drawer="tasks"]')!)
  for (const fold of [...document.querySelectorAll('.home-tasks-drawer-fold[aria-expanded="false"]')]) fireEvent.click(fold)
  const task = (id: string) => {
    const row = document.querySelector(`.home-tasks-drawer-row[data-task="lane:${CSS.escape(id)}"]`)
    expect(row, `Tasks drawer row lane:${id}`).not.toBeNull()
    return row!.textContent ?? ''
  }
  return { work, task }
}

describe('E1 · a lane reads "running" only while its debtor works', () => {
  it('the four real lanes of 3 Dec, held: "stopped: <the hold reason>", under Waiting; the healthy lane still runs', () => {
    const { work, task } = mount([...LANES_3DEC, HEALTHY_LANE])
    // 715's reason names a lane slug ("stuck-panes-hold-slots", 22 characters with no space): the allow test refuses it
    // (`shared/text-allowed.ts`, LANE-RULES L294: fail closed), so the row says the hold's end as the lane service does,
    // the UTC day (`open-work.ts:70`: until 8 Dec 23:59:59Z, never "9 Dec" east of UTC).
    const stopped: Record<string, string> = Object.fromEntries(LANES_3DEC.map(l => [l.id, `stopped: ${l.hold!.reason}`]))
    stopped['715/codex-stuck'] = 'stopped: held until 8\u00a0Dec' // day and month joined by a no-break space
    for (const lane of LANES_3DEC) {
      const w = work(lane.id), t = task(lane.id)
      expect(w.group, lane.id).toBe('Waiting')
      expect(w.word, lane.id).toBe('Stopped')
      expect(w.tip, lane.id).toContain(stopped[lane.id])
      expect(t, lane.id).not.toMatch(/running/)
      expect(t, lane.id).toContain(stopped[lane.id])
    }
    const h = work(HEALTHY_LANE.id)
    expect(h.group).toBe('Working')
    expect(h.word).toBe('Working')
    expect(task(HEALTHY_LANE.id)).toMatch(/running\s*· waiting on Ada K\. \(3\)/)
  })

  it('the same lanes unheld: each names its owner and since when it sleeps, from the saved tabs, never "running"', () => {
    const { work, task } = mount([...unheld(LANES_3DEC), HEALTHY_LANE])
    const expected: Record<string, string> = {
      'auto/721-shared-conversations-58e0496b': `waiting: Lena Y. (3) asleep since ${day(ASLEEP_AT[OWNER.lena])}`,
      '715/codex-stuck': `waiting: Will B. (3) asleep since ${day(ASLEEP_AT[OWNER.will])}`,
      'auto/612-arrange-gaps-in-groups-3c716e04': `waiting: Nora N. (2) asleep since ${day(ASLEEP_AT[OWNER.nora])}`,
      'auto/539-capacity-aware-routing-524a2358': 'waiting: Ravi F. (2) asleep',
    }
    for (const [id, words] of Object.entries(expected)) {
      const w = work(id), t = task(id)
      expect(w.group, id).toBe('Waiting')
      expect(w.word, id).toMatch(/^Asleep/)
      expect(t, id).not.toMatch(/running/)
      expect(t, id).toContain(words)
    }
    expect(work(HEALTHY_LANE.id).group).toBe('Working')
    expect(task(HEALTHY_LANE.id)).toContain('running')
  })
})
