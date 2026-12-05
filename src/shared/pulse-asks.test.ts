import { describe, expect, it } from 'vitest'
import { groupAsks, threadForAsk, waitingThreadKeys, type AskLike } from './pulse-asks'
import type { ThreadRecord } from './pulse'

const thread = (id: string, owner: string, o: Partial<ThreadRecord> = {}): ThreadRecord => ({
  id, projectId: 'p', title: id, area: 'bug', state: 'working', next: '', blockedOn: '', note: '', eta: '', etaAt: null, links: [],
  owner: { paneId: owner, name: owner }, helpers: [], lanes: [], laneStates: {}, asks: [], expectEveryMs: null, createdAt: 0, saidAt: 0, saidBy: owner, stateSince: 0, events: [], stall: null, seenAt: null, ownerState: null, parked: 0, ...o,
})
const ask = (o: Partial<AskLike> & { id: string }): AskLike => ({ need: 'decision', at: 0, ...o })

describe('threadForAsk', () => {
  const threads = [thread('pilot', 'elena', { asks: [{ kind: 'judge', id: 'card-1', at: 0 }] }), thread('310', 'leo'), thread('a', 'ravi'), thread('b', 'ravi')]
  it('explicit link first, then the single open thread its pane owns', () => {
    expect(threadForAsk(ask({ id: 'x', judgeCardId: 'card-1', paneId: 'someone' }), threads)?.id).toBe('pilot')
    expect(threadForAsk(ask({ id: 'x', paneId: 'leo' }), threads)?.id).toBe('310')
  })
  it('a pane on two open threads with no link stays unlinked (never guessed)', () => {
    expect(threadForAsk(ask({ id: 'x', paneId: 'ravi' }), threads)).toBeNull()
  })
  it('a paused thread never takes an unlinked ask (a lead whose only thread is paused asks about something else)', () => {
    expect(threadForAsk(ask({ id: 'x', paneId: 'lead' }), [thread('ph', 'lead', { state: 'paused' })])).toBeNull()
  })
  it('helpers count as on the thread; done threads do not', () => {
    expect(threadForAsk(ask({ id: 'x', paneId: 'kip' }), [thread('seo', 'norah', { helpers: [{ paneId: 'kip', name: 'Kip' }] })])?.id).toBe('seo')
    expect(threadForAsk(ask({ id: 'x', paneId: 'tom' }), [thread('ef', 'tom', { state: 'done' })])).toBeNull()
  })
})

describe('groupAsks (design §5)', () => {
  const threads = [thread('pilot', 'elena'), thread('591', 'isaac'), thread('310', 'leo'), thread('wb', 'sofia')]
  it('the same identity is one row: a judge card and the escalation pointing at it ("2 asks merged")', () => {
    const g = groupAsks([ask({ id: 'judge:c1', judgeCardId: 'c1', paneId: 'elena', at: 1 }), ask({ id: 'prompt:k', judgeCardId: 'c1', paneId: 'elena', at: 2 })], threads)
    expect(g).toHaveLength(1)
    expect(g[0]!.merged).toHaveLength(1)
    expect(g[0]!.thread?.id).toBe('pilot')
  })
  it('the same thread and need collapse to +N; a different need on the same thread stays separate', () => {
    const g = groupAsks([
      ask({ id: 'stall', incidentId: 'pulse:591', threadKey: 'p/591', need: 'unstick', red: true, at: 5 }),
      ask({ id: 'relay', paneId: 'isaac', need: 'unstick', at: 6 }),
      ask({ id: 'perm', paneId: 'isaac', need: 'permission', at: 7 }),
    ], threads)
    expect(g).toHaveLength(2)
    expect(g[0]!.head.id).toBe('stall')
    expect(g[0]!.more.map((m) => m.id)).toEqual(['relay'])
  })
  it('ranks red first, then what it holds up, then oldest', () => {
    const g = groupAsks([
      ask({ id: 'young', paneId: 'sofia', at: 30 }),
      ask({ id: 'old', paneId: 'leo', at: 10 }),
      ask({ id: 'merged-a', judgeCardId: 'cx', paneId: 'elena', at: 20 }), ask({ id: 'merged-b', judgeCardId: 'cx', paneId: 'elena', at: 21 }),
      ask({ id: 'red', threadKey: 'p/591', need: 'unstick', red: true, at: 40 }),
    ], threads)
    expect(g.map((x) => x.head.id)).toEqual(['red', 'merged-a', 'old', 'young'])
  })
  it('threads an open ask holds show as waiting on you (red stall asks do not change the state word)', () => {
    const g = groupAsks([ask({ id: 'a', paneId: 'leo' }), ask({ id: 'r', threadKey: 'p/591', red: true, need: 'unstick' })], threads)
    expect([...waitingThreadKeys(g)]).toEqual(['p/310'])
  })
})
