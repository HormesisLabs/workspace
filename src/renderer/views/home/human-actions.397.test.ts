import { describe, expect, it } from 'vitest'
import type { HomeAgent } from '../home-map-model'
import type { WorkRow } from '../home-work-model'
import type { AgentPaneRow } from '../../stores/agentPaneStates'
import { STATED_WAIT_WHY, waitHeldBy, type PaneWait } from '../../../shared/pane-wait'
import { fleetCounts } from '../../components/shared/statusbar-v2-model'
import { humanActionSummary, humanActions, humanKeys, rollUp } from './human-actions'

/**
 * 397 (B6, 393 item 6 on release287 with real agents): a worker ended its turn on a question, Workspace filed it with its
 * lead, and the worker's card, its group and its project still said "1 thing needs you: 1 question" while the top bar
 * said 0 and the Needs-you list was empty; the fleet chip said "1 waiting on you". A lead's stated wait (380: nobody
 * pinged) was counted the same way. One meaning: "needs you" only for what is with the founder.
 */
const agent = (paneId: string, over: Partial<HomeAgent> = {}): HomeAgent => ({ paneId, sessionId: paneId, title: paneId, state: 'awaiting', projectId: 'soak', group: 'soak r1', displayName: paneId, ...over })
const wait = (over: Partial<PaneWait>): PaneWait => ({ kind: 'question', on: 'Rig Lead', who: 'owner', since: 1, ...over })
const row = (over: Partial<WorkRow>): WorkRow => ({ id: 'r', source: 'prompt', task: 'Task', group: 'Needs you', state: 'x', glyph: 'needs-you', ...over })

describe('397 (B6): whose move a recorded wait is', () => {
  it('owner or lead: an agent; a stated wait on the founder: nobody; the founder, his board or no record: you', () => {
    expect(waitHeldBy(wait({ who: 'owner' }))).toBe('agent')
    expect(waitHeldBy(wait({ who: 'lead' }))).toBe('agent')
    expect(waitHeldBy(wait({ who: 'owner', why: STATED_WAIT_WHY }))).toBe('agent')
    expect(waitHeldBy(wait({ who: 'founder', on: 'you', why: STATED_WAIT_WHY }))).toBe('nobody')
    expect(waitHeldBy(wait({ who: 'founder', on: 'you' }))).toBe('you')
    expect(waitHeldBy(wait({ who: 'founder', on: 'you', why: 'Rig Lead has not answered in 30 min' }))).toBe('you')
    expect(waitHeldBy(wait({ who: 'board', on: 'you' }))).toBe('you')
    expect(waitHeldBy(undefined)).toBe('you')
    expect(waitHeldBy(null)).toBe('you')
  })
})

describe('397 (B6): the map badges count only what is with the founder', () => {
  it('the measured case: a worker whose question is with its lead puts no "needs you" on its card, group or project', () => {
    const agents = [agent('martin', { waitingOn: wait({ who: 'owner', on: 'Rig Lead', onPaneId: 'lead' }) }), agent('lead', { group: 'Leads', state: 'idle' })]
    const items = humanActions({ agents, rows: [] })
    expect(items).toEqual([])
    const by = rollUp(items, humanKeys)
    expect(by.get('pane:martin')).toBeUndefined()
    expect(by.get('group:soak::soak r1')).toBeUndefined()
    expect(by.get('project:soak')).toBeUndefined()
  })

  it('a question routed to a project lead by the attention rules: the same', () => {
    expect(humanActions({ agents: [agent('uma', { waitingOn: wait({ who: 'lead', on: 'Lena T.' }) })], rows: [] })).toEqual([])
  })

  it('a lead that only stated its wait on the founder (380, nobody pinged) is not counted', () => {
    expect(humanActions({ agents: [agent('lead', { group: 'Leads', waitingOn: wait({ who: 'founder', on: 'you', why: STATED_WAIT_WHY }) })], rows: [] })).toEqual([])
  })

  // 416 (PM ruling, 11 Oct): the hand is exactly the Needs-you rows. These four used to be counted from the pane state alone
  // ("native:" items) and gave a hand with nothing in Work; whatever is his among them has a row, and the row is the hand.
  it('416: a pane state alone is never a hand, whoever the wait names: only its Needs-you row is', () => {
    const agents = [
      agent('a', { waitingOn: wait({ who: 'founder', on: 'you' }) }),
      agent('b', { waitingOn: wait({ who: 'founder', on: 'you', why: 'Rig Lead has not answered in 30 min' }) }),
      agent('c'),
      agent('d', { state: 'blocked', waitingOn: wait({ who: 'owner' }) }),
    ]
    expect(humanActions({ agents, rows: [] })).toEqual([])
    const items = humanActions({ agents, rows: [row({ id: 'qa', owner: { paneId: 'a', sessionId: 'a', title: 'a' }, task: 'Ship it?' }), row({ id: 'pd', owner: { paneId: 'd', sessionId: 'd', title: 'd' }, task: 'run: rm -rf dist', approval: true })] })
    expect(items.map(i => [i.id, i.kind])).toEqual([['qa', 'question'], ['pd', 'approval']])
    expect(humanActionSummary(items)).toBe('2 things need you: 1 question, 1 approval')
  })

  it('a Needs-you row is the founder\'s whatever the pane wait says (the row is the ask he holds)', () => {
    const agents = [agent('martin', { waitingOn: wait({ who: 'owner' }) })]
    const items = humanActions({ agents, rows: [row({ id: 'q', owner: { paneId: 'martin', sessionId: 'm', title: 'Martin B.' }, task: 'Which shop is it for?' })] })
    expect(items.map(i => i.id)).toEqual(['q'])
  })
})

describe('397 (B6): the fleet chip\'s "waiting on you" is the same count', () => {
  const r = (state: AgentPaneRow['state'], waitingOn?: PaneWait) => ({ state, provider: 'claude', ...(waitingOn ? { waitingOn } : {}) } as AgentPaneRow)
  // 416: "waiting on you" is a pane with a Needs-you row (the hand set); every other stopped pane is waiting on something else.
  it('416: only a pane with a Needs-you row waits on him; an ask with a lead, a stated wait, an unrecorded one and a held prompt do not', () => {
    const rows = [
      r('working'),
      { ...r('awaiting', wait({ who: 'owner' })), paneId: 'o' },
      { ...r('awaiting', wait({ who: 'lead' })), paneId: 'l' },
      { ...r('awaiting', wait({ who: 'founder', on: 'you', why: STATED_WAIT_WHY })), paneId: 's' },
      { ...r('awaiting', wait({ who: 'founder', on: 'you' })), paneId: 'f' },
      { ...r('awaiting'), paneId: 'u' },
      { ...r('blocked', wait({ who: 'owner' })), paneId: 'b' },
    ] as AgentPaneRow[]
    expect(fleetCounts(rows, x => x.paneId === 'f' || x.paneId === 'b')).toEqual({ working: 1, monitoring: 0, waiting: 2, onAgents: 4, claude: 7, codex: 0, antigravity: 0 })
  })
})
