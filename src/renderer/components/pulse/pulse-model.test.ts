import { describe, expect, it } from 'vitest'
import type { ThreadRecord } from '../../../shared/pulse'
import type { WorkPrompt, WorkRow } from '../../views/home-work-model'
import { awayLine, boardModel, etaWords, unthreadedAgents, projectAsks, pulseAskGroups, shownState, stallIncident, waitingThreadKeys } from './pulse-model'

const H = 3_600_000
const NOW = new Date(2026, 9, 7, 14, 20).getTime()
const thread = (id: string, o: Partial<ThreadRecord> = {}): ThreadRecord => ({
  id, projectId: 'bb', title: id, area: 'bug', state: 'working', next: '', blockedOn: '', note: '', eta: '', etaAt: null, links: [],
  owner: { paneId: `p-${id}`, name: `Owner ${id}` }, helpers: [], lanes: [], laneStates: {}, asks: [], expectEveryMs: null, createdAt: 0, saidAt: NOW - H, saidBy: 'x',
  stateSince: NOW - H, events: [], stall: null, seenAt: NOW - 60_000, ownerState: 'working', parked: 0, ...o,
})
const row = (o: Partial<WorkRow> & { id: string }): WorkRow => ({ source: 'prompt', task: o.id, group: 'Needs you', state: 'Needs you', glyph: 'needs-you', ...o })

describe('projectAsks', () => {
  const threads = [thread('591'), thread('pilot', { asks: [{ kind: 'judge', id: 'c-other-project', at: 0 }] })]
  it('keeps this project\'s Needs-you rows, Pulse stall escalations and cards a thread here linked; drops the rest', () => {
    const rows = [
      row({ id: 'judge:c1', judgeCardId: 'c1', projectId: 'bb', owner: { paneId: 'p-pilot', sessionId: '', title: 'Elena' } }),
      row({ id: 'judge:c-other-project', judgeCardId: 'c-other-project', projectId: 'roboshop' }),
      row({ id: 'prompt:k-stall', projectId: undefined }),
      row({ id: 'prompt:k-other', projectId: 'roboshop' }),
      row({ id: 'working', group: 'Working', projectId: 'bb' }),
    ]
    const prompts: WorkPrompt[] = [{ id: 't1', attentionKey: 'k-stall', title: 'Needs you', createdAt: NOW, pending: true, agentNotice: { kind: 'question', incidentId: 'pulse:bb:591:hung-turn' } as WorkPrompt['agentNotice'] }]
    const asks = projectAsks(rows, prompts, threads, 'bb')
    expect(asks.map((a) => [a.id, a.kind, a.need])).toEqual([['judge:c1', 'judge', 'decision'], ['judge:c-other-project', 'judge', 'decision'], ['prompt:k-stall', 'stall', 'unstick']])
    expect(asks[2]).toMatchObject({ red: true, threadKey: 'bb/591' })
  })
  it('stallIncident reads only Pulse\'s own incident ids', () => {
    expect(stallIncident('pulse:bb:591:hung-turn')).toEqual({ projectId: 'bb', threadId: '591', kind: 'hung-turn' })
    expect(stallIncident('escalation:abc')).toBeNull()
  })
})

describe('boardModel', () => {
  const threads = [
    thread('working-late', { etaAt: NOW + H }),
    thread('working-soon', { etaAt: NOW + 10 * 60_000 }),
    thread('blocked', { state: 'blocked', blockedOn: 'DNS' }),
    thread('red', { stall: { kind: 'hung-turn', tone: 'red', text: 'Hung turn 12 h', since: 0 } }),
    thread('amber', { stall: { kind: 'silent', tone: 'amber', text: 'Silent 5 h', since: 0 } }),
    thread('asked'),
    thread('paused', { state: 'paused' }),
    thread('done-today', { state: 'done', stateSince: NOW - 2 * H }),
    thread('done-old', { state: 'done', stateSince: NOW - 50 * H }),
  ]
  const waiting = new Set(['bb/asked'])
  it('orders waiting on you, red, amber, blocked, then working by ETA; folds paused and today\'s done; counts', () => {
    const m = boardModel(threads, waiting, 'state', null, NOW)
    const all = m.groups.flatMap((g) => g.rows.map((r) => r.thread.id))
    expect(all).toEqual(['asked', 'blocked', 'red', 'amber', 'working-soon', 'working-late'])
    expect(m.groups.map((g) => g.label)).toEqual(['Waiting on you', 'Blocked', 'Working'])
    expect(m.quiet.map((r) => r.thread.id)).toEqual(['paused', 'done-today'])
    expect(m.olderDone).toBe(1)
    expect(m.counts).toEqual({ waiting: 1, stalled: 2, blocked: 1, working: 4, doneToday: 1 })
  })
  it('an open ask shows Waiting on you over the agent\'s word; paused and done keep theirs', () => {
    expect(shownState(thread('asked'), waiting)).toBe('waiting-you')
    expect(shownState(thread('asked', { state: 'paused' }), waiting)).toBe('paused')
  })
  it('the Stalled filter keeps only stalled open threads', () => {
    expect(boardModel(threads, waiting, 'area', 'stalled', NOW).groups.flatMap((g) => g.rows.map((r) => r.thread.id))).toEqual(['red', 'amber'])
  })
  it('a red stall ask does not turn its thread into Waiting on you (the stall says what is wrong)', () => {
    const groups = pulseAskGroups([row({ id: 'prompt:s' })], [{ id: 's', attentionKey: 's', title: '', createdAt: NOW, pending: true, agentNotice: { kind: 'question', incidentId: 'pulse:bb:red:hung-turn' } as WorkPrompt['agentNotice'] }], threads, 'bb')
    expect(groups).toHaveLength(1)
    expect([...waitingThreadKeys(groups)]).toEqual([])
  })
})

describe('awayLine', () => {
  it('says what moved since the last look, only after 2 h away', () => {
    const threads = [thread('ef', { title: 'e-Factura', state: 'done', stateSince: NOW - H }), thread('310', { title: '#310' }), thread('reels', { title: 'Reels', stall: { kind: 'silent', tone: 'amber', text: 'Silent 5 h', since: NOW - 2 * H } })]
    expect(awayLine(threads, new Set(['bb/310']), NOW - H, NOW)).toBeNull()
    expect(awayLine(threads, new Set(['bb/310']), new Date(2026, 9, 7, 9, 0).getTime(), NOW)).toBe('since 09:00: 1 done · #310 waits on you · Reels: Silent 5 h')
    expect(awayLine(threads, new Set(), null, NOW)).toBeNull()
  })
})

describe('etaWords', () => {
  it('shows the ETA relative to now, not as the agent worded it a day earlier', () => {
    expect(etaWords({ eta: 'tomorrow 12:00', etaAt: new Date(2026, 9, 7, 12, 0).getTime() }, NOW)).toBe('today 12:00')
    expect(etaWords({ eta: 'fri', etaAt: new Date(2026, 9, 9, 23, 59).getTime() }, NOW)).toBe('Fri')
    expect(etaWords({ eta: 'tomorrow', etaAt: new Date(2026, 9, 8, 23, 59).getTime() }, NOW)).toBe('tomorrow')
    expect(etaWords({ eta: 'after review', etaAt: null }, NOW)).toBe('after review')
  })
})

describe('unthreadedAgents', () => {
  it('lists live agents that own or help on no running thread', () => {
    const ts = [thread('a', { helpers: [{ paneId: 'kip', name: 'Kip' }] }), thread('b', { state: 'paused' })]
    expect(unthreadedAgents([{ paneId: 'p-a', name: 'A' }, { paneId: 'kip', name: 'Kip' }, { paneId: 'p-b', name: 'B' }, { paneId: 'hana', name: 'Hana' }], ts).map((a) => a.name)).toEqual(['B', 'Hana'])
  })
})
