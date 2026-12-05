/** 414 in the Work list: one row per TASK; the ledger alone closes a task row, so the rail and the counts read one open
 *  set (the agent, 398 FINDINGS part 3: after "VERDICT: PASS" the rail said "Done today 2" beside "2 open"); an open row
 *  whose assignee's turn ended without a completion line says "Reported, not marked done". */
import { describe, expect, it } from 'vitest'
import type { AgentInteraction } from '../../shared/agent-interactions'
import { workStateWord } from '../components/workpanel/work-panel-model'
import { openRequests } from './home-overview-model'
import { applyWorkReports, finalLine, REPORTED_NOT_DONE, workRows } from './home-work-model'

const now = new Date(2026, 9, 11, 15, 0).getTime()
const agent = { paneId: 'pane', sessionId: 'pty', title: 'Worker', state: 'idle', projectId: 'p', displayName: 'Nora' }
const receipt = (id: string, extra: Partial<AgentInteraction> = {}): AgentInteraction => ({ id, kind: 'delegation', status: 'delivered', at: now - 60_000, updatedAt: now - 60_000,
  source: { sessionId: 'lead', paneId: 'lead', title: 'Lead' }, target: agent, text: `Lena T. (PM): look into ${id}.`, truncated: false, ...extra })
const rows = (receipts: AgentInteraction[], state = 'idle') => workRows({ runs: [], agents: [{ ...agent, state }], receipts, now }).rows
const openRows = (receipts: AgentInteraction[]) => rows(receipts).filter(r => r.source === 'delivery' && r.group !== 'Done today')

describe('414: one row per task', () => {
  it('a brief sent again, or continued, is the same row: its newest brief; the tooltip carries the task id', () => {
    const got = rows([receipt('first', { taskId: 'T-PARSER', at: now - 300_000 }), receipt('again', { taskId: 'T-PARSER', at: now - 120_000 }), receipt('other', { taskId: 'T-EXPQRT' })])
    expect(got.map(r => [r.id, r.taskId])).toEqual(expect.arrayContaining([['delivery:again', 'T-PARSER'], ['delivery:other', 'T-EXPQRT']]))
    expect(got.filter(r => r.source === 'delivery')).toHaveLength(2)
  })
  it('a retry that failed to deliver does not hide the brief that did', () => {
    const got = rows([receipt('sent', { taskId: 'T-PARSER', at: now - 300_000 }), receipt('refused', { taskId: 'T-PARSER', status: 'failed' })])
    expect(got.filter(r => r.source === 'delivery').map(r => r.id)).toEqual(['delivery:sent'])
  })
  it('five open briefs that are five tasks are five rows: none is hidden', () => {
    expect(openRows(Array.from({ length: 5 }, (_, i) => receipt(`b${i}`, { taskId: `T-AAAAA${i}`, at: now - (5 - i) * 60_000 })))).toHaveLength(5)
  })
})

describe('414: "Reported, not marked done" is a note on an open row', () => {
  const noted = receipt('a', { taskId: 'T-PARSER', reported: { at: now - 1_000, line: 'Integration tests are still running.' } })
  it('shows on the resting agent\'s open row with the turn\'s last line, and counts as open', () => {
    const [row] = rows([noted])
    expect(row).toMatchObject({ group: 'Waiting', glyph: 'waiting', state: REPORTED_NOT_DONE, reason: 'Integration tests are still running.' })
    expect(workStateWord(row)).toBe('Reported, not marked done')
    expect(openRequests([noted])).toHaveLength(1)
  })
  it('gives way to "Working" while the agent works on, and is gone once the task closes', () => {
    expect(rows([noted], 'working')[0]).toMatchObject({ group: 'Working', state: 'Working' })
    expect(rows([{ ...noted, closed: { at: now - 500, by: 'delivered', evidence: 'turn: DELIVERED T-PARSER: done' } }])[0]).toMatchObject({ group: 'Done today', state: 'Delivered' })
  })
})

describe('414: the ledger alone closes a task row, so the rail and the counts agree', () => {
  const verdict = { pane: { text: 'notes\nVERDICT: PASS', timestamp: now - 1_000, turnEnded: true } }
  it('a last message does not close a task row in the rail while the ledger has it open (the counts read the ledger)', () => {
    const receipts = [receipt('a', { taskId: 'T-PARSER' }), receipt('b', { taskId: 'T-EXPQRT' })]
    const rail = applyWorkReports(rows(receipts), verdict as never, now).filter(r => r.source === 'delivery' && r.group !== 'Done today')
    expect(rail.map(r => r.id).sort()).toEqual(['delivery:a', 'delivery:b'])
    expect(rail).toHaveLength(openRequests(receipts).length)
    expect(rail.every(r => r.reason === undefined), 'and no "finished a turn without reporting" guess on a task row').toBe(true)
  })
  it('once the ledger closes one task, both read one open', () => {
    const receipts = [receipt('a', { taskId: 'T-PARSER', closed: { at: now - 500, by: 'delivered', evidence: 'turn: VERDICT T-PARSER: PASS' } }), receipt('b', { taskId: 'T-EXPQRT' })]
    const rail = applyWorkReports(rows(receipts), verdict as never, now)
    expect(rail.filter(r => r.source === 'delivery' && r.group !== 'Done today').map(r => r.id)).toEqual(['delivery:b'])
    expect(openRequests(receipts).map(r => r.id)).toEqual(['b'])
    expect(rail.find(r => r.id === 'delivery:a')).toMatchObject({ group: 'Done today', state: 'Delivered' })
  })
  it('a task with two briefs counts once in both', () => {
    const receipts = [receipt('first', { taskId: 'T-PARSER', at: now - 300_000 }), receipt('again', { taskId: 'T-PARSER' })]
    expect(openRows(receipts)).toHaveLength(1)
    expect(openRequests(receipts)).toHaveLength(1)
  })
  it('a hand-off from before task ids keeps the rail\'s own close, as today', () => {
    const rail = applyWorkReports(rows([receipt('old')]), verdict as never, now)
    expect(rail.find(r => r.id === 'delivery:old')).toMatchObject({ group: 'Done today', state: 'Finished' })
  })
})

describe('414: how a closed task reads', () => {
  it('NOT DELIVERED / VERDICT FAIL → Done today, failed glyph, "Not delivered"', () => {
    const [row] = rows([receipt('a', { taskId: 'T-PARSER', closed: { at: now - 1_000, by: 'delivered', failed: true, evidence: 'turn: VERDICT T-PARSER: FAIL (2 required)' } })])
    expect(row).toMatchObject({ group: 'Done today', glyph: 'failed', state: "Couldn't finish", reason: 'turn: VERDICT T-PARSER: FAIL (2 required)' })
    expect(workStateWord(row)).toBe('Not delivered')
  })
  it('replaced → Done today as "Replaced", without an id in its reason; the replacement stays open', () => {
    const got = rows([receipt('old', { taskId: 'T-PARSER', at: now - 120_000, closed: { at: now - 1_000, by: 'superseded', evidence: 'replaced by T-CSSQQQ' } }), receipt('new', { taskId: 'T-CSSQQQ' })])
    expect(got.find(r => r.id === 'delivery:old')).toMatchObject({ group: 'Done today', state: 'Replaced by a later brief', reason: undefined })
    expect(workStateWord(got.find(r => r.id === 'delivery:old')!)).toBe('Replaced')
    expect(got.find(r => r.id === 'delivery:new')?.group).not.toBe('Done today')
  })
  it('the list\'s final line and the ledger read the same words', () => {
    expect(finalLine('notes\nDONE')).toEqual({ kind: 'delivered', summary: '' })
    expect(finalLine('**VERDICT: FAIL** — R1 R2')).toMatchObject({ kind: 'not-delivered' })
  })
})

describe('414 r2: a task row and the counts read one task state', () => {
  const two = (extra: Partial<AgentInteraction> = {}) => [receipt('first', { taskId: 'T-PARSER', at: now - 300_000, ...extra }), receipt('again', { taskId: 'T-PARSER', at: now - 120_000 })]
  it('a close recorded on the OLDER brief of a task closes its row, and nothing counts as open', () => {
    const receipts = two({ closed: { at: now - 1_000, by: 'sender', evidence: 'marked done by you' } })
    expect(openRows(receipts)).toEqual([])
    expect(openRequests(receipts)).toEqual([])
    expect(rows(receipts).filter(r => r.source === 'delivery')).toMatchObject([{ id: 'delivery:again', group: 'Done today', state: 'Marked done' }])
  })
  it('a reply to either brief of a task shows "Replied" on its one row', () => {
    for (const to of ['first', 'again']) {
      const receipts = [...two(), receipt('reply', { kind: 'reply', replyTo: to, source: agent, target: { sessionId: 'lead', paneId: 'lead', title: 'Lead' }, at: now - 1_000 })]
      expect(openRequests(receipts), to).toEqual([])
      expect(rows(receipts).filter(r => r.source === 'delivery'), to).toMatchObject([{ id: 'delivery:again', group: 'Done today', state: 'Replied' }])
    }
  })
  it('an ended graph node on the same pane does not close a task row; a hand-off from before task ids keeps that rule', () => {
    const runs = [{ id: 'run', runId: 'run', graph: 'Unrelated graph', edges: {}, verifies: {}, presentations: {}, nodes: { build: { nodeId: 'build', paneId: 'pane', state: 'passed', reportAt: now - 1_000 } }, finished: { at: now - 1_000 } }]
    const list = (receipts: AgentInteraction[]) => workRows({ runs: runs as never, agents: [agent], receipts, now }).rows.filter(r => r.source === 'delivery')
    expect(list([receipt('task', { taskId: 'T-PARSER' })])[0].group).not.toBe('Done today')
    expect(list([receipt('old')])[0].group).toBe('Done today')
  })
  it('an open task older than 72 hours is still listed, as the counts still count it; an old hand-off without an id is not', () => {
    const old = now - 73 * 3_600_000
    const task = [receipt('task', { taskId: 'T-PARSER', at: old, updatedAt: old })]
    expect(openRows(task)).toHaveLength(openRequests(task).length)
    expect(openRows(task)).toHaveLength(1)
    expect(workRows({ runs: [], agents: [agent], receipts: task, now }).unconfirmedRequests).toBe(0)
    const legacy = [receipt('old', { at: old, updatedAt: old })]
    expect(openRows(legacy)).toEqual([])
    expect(workRows({ runs: [], agents: [agent], receipts: legacy, now }).unconfirmedRequests).toBe(1)
  })
})
