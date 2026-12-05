import { describe, expect, it } from 'vitest'
import { agentWaits, agentWaitSummary, rollUp, waitKeys, paneKey } from './human-actions'
import { answerLine, answersByPane, authorNames, inboxAnswers, isAssignment, resolvePane, turnAnswered } from './wait-closes'
import { finalLine, type WorkRow } from '../home-work-model'
import type { HomeAgent } from '../home-map-model'

const H = 3_600_000
const agent = (paneId: string, over: Partial<HomeAgent> = {}): HomeAgent => ({ paneId, sessionId: `s-${paneId}`, title: paneId, state: 'working', projectId: 'hw', group: 'Backend', displayName: paneId[0].toUpperCase() + paneId.slice(1), ...over })
const pm = { paneId: 'pm', sessionId: 's-pm', title: 'PM' }
const row = (id: string, owner: { paneId?: string; sessionId: string; title: string }, at: number, over: Partial<WorkRow> = {}): WorkRow =>
  ({ id: `delivery:${id}`, receiptId: id, source: 'delivery', group: 'Waiting', glyph: 'waiting', state: 'Sent', task: `task ${id}`, sender: pm, owner, at, ...over })

describe('answer lines (152 §5.2)', () => {
  it('recognises every real format', () => {
    expect(answerLine('DELIVERED: hr-icons-r2 patch abc')?.kind).toBe('delivered')
    expect(answerLine('- NOT DELIVERED: waiting on CI')?.kind).toBe('not-delivered')
    expect(answerLine('VERDICT: PASS')?.kind).toBe('verdict')
    expect(answerLine('**VERDICT** FAIL — 3 required')?.kind).toBe('verdict')
    expect(answerLine('ACK, starting now')?.kind).toBe('ack')
    expect(answerLine('Delivered the goods')).toBeUndefined()
    expect(answerLine('ACKNOWLEDGED')).toBeUndefined()
  })
  it('the Work rail final line closes on VERDICT and ACK too, FAIL as the unhappy close', () => {
    expect(finalLine('Report written.\nVERDICT: PASS')).toEqual({ kind: 'delivered', summary: 'PASS' })
    expect(finalLine('**VERDICT: FAIL** — R1 R2')).toMatchObject({ kind: 'not-delivered' })
    expect(finalLine('ACK')).toMatchObject({ kind: 'delivered' })
    expect(finalLine('still working')).toBeUndefined()
  })
  it('reads inbox entries: heading time, author and the answer kinds in the body', () => {
    const fileAt = new Date(2026, 8, 16, 9, 30).getTime()
    const text = `# Inbox\n\n## 20:31 hr-icons (Omar A.) → Orchestrator: DELIVERED: hr-icons-r2\n- details\n\n## 06:20 hr-icons (Omar A.) → Orchestrator: DELIVERED: hr-live-badge-counts\n- x\n\n## 09:10 Daniel A. → Orchestrator: review\n**VERDICT** FAIL\n\n## Ben G. → Orchestrator: status\nstill on it\n`
    const answers = inboxAnswers(text, fileAt)
    // Every entry an agent writes answers its lead; kinds carry the explicit lines.
    expect(answers.map(a => [a.author, a.kinds])).toEqual([['hr-icons (Omar A.)', ['delivered']], ['hr-icons (Omar A.)', ['delivered']], ['Daniel A.', ['verdict']], ['Ben G.', []]])
    expect(new Date(answers[0].at).getDate()).toBe(15) // 20:31 is after the file's 09:30 clock → yesterday
    expect(new Date(answers[1].at).getHours()).toBe(6)
    expect(authorNames('hr-icons (Omar A.)')).toEqual(['hr-icons', 'omar a.'])
    expect(authorNames('Release Integrator (Claude)')).toEqual(['release integrator'])
    const dated = inboxAnswers('## 2026-09-16 07:30 Quill B. → Release Integrator (Nora D.) / Orchestrator: founder.151 composition PASS\n', fileAt)
    expect(new Date(dated[0].at).getHours()).toBe(7); expect(new Date(dated[0].at).getDate()).toBe(16)
  })
  it('matches inbox authors to live panes by name and keeps the latest answer', () => {
    const omar = agent('omar', { displayName: 'Omar A.' }), ben = agent('ben', { displayName: 'Ben G.' })
    const by = answersByPane([{ author: 'hr-icons (Omar A.)', at: 10, kinds: ['delivered'], text: '' }, { author: 'Omar A.', at: 20, kinds: ['ack'], text: '' }, { author: 'Priya Z.', at: 30, kinds: ['verdict'], text: '' }], [omar, ben])
    expect([...by]).toEqual([['omar', 20]])
  })
})

describe('what counts as waiting (152 §5)', () => {
  const now = 10 * H
  it('§5.1 dedupes by pane identity: the same agent under a new session id after a restart is one recipient', () => {
    const amira = agent('amira', { displayName: 'Amira A.', sessionId: 's-new' })
    const rows = [row('old', { sessionId: 's-old', title: 'Amira A.', paneId: undefined }, now - 2 * H), row('new', { paneId: 'amira', sessionId: 's-new', title: 'Amira A.' }, now - H)]
    const waits = agentWaits({ rows, agents: [agent('pm', { group: 'Lead' }), amira], now })
    expect(waits.map(w => [w.otherPaneId, w.text])).toEqual([['amira', 'Waiting for Amira A.: task new (+1 earlier)']])
    expect(resolvePane({ sessionId: 's-old', title: 'Amira A.', projectId: 'hw' }, [amira])?.paneId).toBe('amira')
  })
  it('§5.2 an inbox answer from the recipient closes every older hand-off to it', () => {
    const omar = agent('omar')
    const rows = [row('a', omar, now - 3 * H), row('b', omar, now - 2 * H), row('c', omar, now - 30 * 60_000)]
    const answeredAt = new Map([['omar', now - H]])
    const waits = agentWaits({ rows, agents: [agent('pm'), omar], now, answeredAt })
    expect(waits.map(w => w.id)).toEqual(['delivery:c:sender'])
    expect(agentWaits({ rows, agents: [agent('pm'), omar], now, answeredAt: new Map([['omar', now]]) })).toEqual([])
  })
  it('§5.2b a recipient turn that ended after the hand-off answers it, with or without a DELIVERED line', () => {
    expect(turnAnswered({ turnEnded: true, timestamp: 200, turnStartedAt: 150 }, 100)).toBe(200)
    expect(turnAnswered({ turnEnded: true, timestamp: 200, turnStartedAt: 50 }, 100)).toBeUndefined() // was already running
    expect(turnAnswered({ turnEnded: false, timestamp: 200 }, 100)).toBeUndefined()
    expect(turnAnswered({ turnEnded: true, timestamp: 90 }, 100)).toBeUndefined()
  })
  it('§5.3 archived or exited recipients do not count', () => {
    const lena = agent('lena', { archived: true } as Partial<HomeAgent>), gone = agent('gone', { state: 'gone' }), live = agent('live')
    const rows = [row('v', lena, now - H), row('g', gone, now - H), row('x', { paneId: 'exited', sessionId: 's-x', title: 'Exited' }, now - H), row('l', live, now - H)]
    expect(agentWaits({ rows, agents: [agent('pm'), lena, gone, live], now }).map(w => w.otherPaneId)).toEqual(['live'])
  })
  it('§5.4 pre-assignments are not waits', () => {
    expect(isAssignment('review', "You're pre-assigned for the containers patch; I'll ping you when it lands")).toBe(true)
    expect(isAssignment('review', 'Prepare your checks for the sidebar lane')).toBe(true)
    expect(isAssignment('review', 'Review tmp/next152/hr-live-2/hr-live-badges-v3.patch (sha a07b91ce) against BRIEF §1')).toBe(false)
    expect(isAssignment('delegation', 'Fix the container overlap in src/renderer/views/home/container.css')).toBe(false)
    const kip = agent('kip')
    const rows = [row('pre', kip, now - H, { glyph: 'review', state: 'In review' }), row('real', kip, now - 2 * H, { glyph: 'review', state: 'In review' })]
    const text = new Map([['pre', 'You are pre-assigned as reviewer; standby'], ['real', 'Review tmp/x/REPORT.md round 2']])
    const waits = agentWaits({ rows, agents: [agent('pm'), kip], now, textOf: id => text.get(id) })
    expect(waits.map(w => w.id)).toEqual(['delivery:real:sender'])
  })
  it('the tooltip names who and since when', () => {
    const waits = agentWaits({ rows: [row('a', agent('amira', { displayName: 'Amira A.' }), now - 2 * H), row('s', agent('sam', { displayName: 'Sam' }), now - 14 * 60_000)], agents: [agent('pm'), agent('amira', { displayName: 'Amira A.' }), agent('sam', { displayName: 'Sam' })], now })
    expect(agentWaitSummary(waits, now)).toBe('Waiting for Amira A. (2 h), Sam (14 min)')
    expect(rollUp(waits, waitKeys).get(paneKey('pm'))).toHaveLength(2)
  })
})
