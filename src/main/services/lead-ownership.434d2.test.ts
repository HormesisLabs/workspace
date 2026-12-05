import { describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

vi.mock('./tab-store', () => ({ tabStore: { listActiveAgentPanes: () => [] } }))
vi.mock('./brief-cover', () => ({ paneSender: () => ({}) }))
import { ownerSpokeLast } from './lead-ownership'

/** 434 D2: "you" in a worker's closing line means its lead only when the latest input the pane actually got, in its
 *  current session, came from the lead (`ownerSpokeLast`). r2 (the agent): it fails closed: delivered records only, by
 *  delivery order, current session only. The route's own expression is run in `lead-ownership.434d2-regression.test.ts`. */
const lead = { paneId: 'p-lead', sessionId: 's-lead', title: 'BirdBite BigLead', group: 'Lead', agentIdentity: { name: 'BirdBite BigLead', role: 'Lead', source: 'manual' } }
const worker = { paneId: 'p-w', sessionId: 's-w', title: 'Jules D.', group: 'Backend', spawnedByPaneId: 'p-lead' }
const rows = [lead, worker] as never
type M = { at: number; updatedAt?: number; status?: string; delivery?: { at: number }; source: { paneId?: string; sessionId?: string }; target: { paneId?: string; sessionId?: string } }
const msg = (at: number, from = 'p-lead', over: Partial<M> = {}): M => ({ at, updatedAt: at, status: 'delivered', source: { paneId: from }, target: { paneId: 'p-w', sessionId: 's-w' }, ...over })

describe('434 D2: ownerSpokeLast', () => {
  it('the lead\'s message was handed over after the human typed: yes; the human typed after: no; never typed: yes', () => {
    expect(ownerSpokeLast('s-w', { rows, humanKeyAt: 100, messages: [msg(200)] })).toBe(true)
    expect(ownerSpokeLast('s-w', { rows, humanKeyAt: 300, messages: [msg(200)] })).toBe(false)
    expect(ownerSpokeLast('s-w', { rows, messages: [msg(200)] })).toBe(true)
    expect(ownerSpokeLast('p-w', { rows, messages: [msg(200)] })).toBe(true) // the pane id resolves to the same pane
  })
  it('the latest DELIVERED input decides, by when it was handed over', () => {
    expect(ownerSpokeLast('s-w', { rows, messages: [msg(120), msg(200, 'p-other')] })).toBe(false)
    expect(ownerSpokeLast('s-w', { rows, messages: [msg(120, 'p-other'), msg(200)] })).toBe(true)
    // r2: a lead send that never landed is no input; the other agent's delivered one stands.
    for (const status of ['pending', 'failed', 'uncertain']) expect([status, ownerSpokeLast('s-w', { rows, messages: [msg(120, 'p-other'), msg(400, 'p-lead', { status })] })]).toEqual([status, false])
    // r2: sent first but handed over last wins; queued first, delivered later is later.
    expect(ownerSpokeLast('s-w', { rows, messages: [msg(400, 'p-lead', { delivery: { at: 450 } }), msg(200, 'p-other', { delivery: { at: 500 } })] })).toBe(false)
    expect(ownerSpokeLast('s-w', { rows, humanKeyAt: 420, messages: [msg(400, 'p-lead', { delivery: { at: 450 } })] })).toBe(true)
    expect(ownerSpokeLast('s-w', { rows, messages: [msg(200, 'p-lead', { source: { sessionId: 's-lead' } })] })).toBe(true)
  })
  it('r3: a record with no status, or delivered with no delivery time, proves nothing', () => {
    expect(ownerSpokeLast('s-w', { rows, messages: [msg(200, 'p-lead', { status: undefined })] })).toBe(false)
    expect(ownerSpokeLast('s-w', { rows, messages: [msg(200, 'p-lead', { updatedAt: undefined })] })).toBe(false)
    expect(ownerSpokeLast('s-w', { rows, messages: [msg(200, 'p-lead', { updatedAt: undefined, delivery: { at: 210 } })] })).toBe(true)
  })
  it('r2: fails closed after a restart: a record addressed to an earlier session of the pane is not evidence', () => {
    expect(ownerSpokeLast('s-w', { rows, messages: [msg(200, 'p-lead', { target: { paneId: 'p-w', sessionId: 's-w-before-restart' } })] })).toBe(false)
    expect(ownerSpokeLast('s-w', { rows, messages: [msg(200, 'p-lead', { target: { paneId: 'p-w' } })] })).toBe(false)
  })
  it('no lead, no lead message, another pane\'s message, or an unknown pane: no', () => {
    expect(ownerSpokeLast('s-lead', { rows, messages: [msg(200, 'p-w', { target: { paneId: 'p-lead', sessionId: 's-lead' } })] })).toBe(false)
    expect(ownerSpokeLast('s-w', { rows, messages: [] })).toBe(false)
    expect(ownerSpokeLast('s-w', { rows, messages: [msg(200, 'p-lead', { target: { paneId: 'p-other', sessionId: 's-w' } })] })).toBe(false)
    expect(ownerSpokeLast('s-nobody', { rows, messages: [msg(200)] })).toBe(false)
    expect(ownerSpokeLast(undefined, { rows, messages: [] })).toBe(false)
  })
  it('the Stop route passes the flag to both readings of the turn', () => {
    const api = readFileSync(join(__dirname, 'api-server.ts'), 'utf8')
    expect(api).toContain('finalMessageAsksQuestion(body.lastMessage, body.turnDenial, { ownerNames, youMeansOwner })')
    expect(api).toContain("body.turnDenial, { ownerNames, youMeansOwner })")
  })
})
