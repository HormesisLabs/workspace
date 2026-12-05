import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { SupervisorStore, type Owner, type Notice } from './store'
// Execute the MCP-owned implementation; mcp-server/tsconfig.json checks its source.
const supervisorWaitPath = '../../../../../mcp-server/supervisor-wait'
type WaitResult = { status: string; [key: string]: unknown }
const { supervisorWait }: {
  supervisorWait: (request: (signal: AbortSignal) => Promise<WaitResult>, signal: AbortSignal, delay?: (ms: number) => Promise<void>) => Promise<WaitResult>
} = await import(supervisorWaitPath)

const owner: Owner = { paneId: 'leaf-lead', ptyId: 'pty-lead', provider: 'codex', providerSessionId: 'rollout-lead' }
let dir: string, file: string, now: number, store: SupervisorStore
const event = (key: string, extra: Partial<Notice> = {}) => ({ key, runId: `child-${key}`, parentRunId: 'parent-run', parentNodeId: 'lead', owner, type: 'completed' as const, audience: 'lead' as const, action: 'Inspect evidence', evidence: 'Full evidence', ...extra })
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'supervisor-')); file = join(dir, 'events.json'); now = 1000; store = new SupervisorStore(file, () => now, { coalesceMs: 0 }) })
afterEach(() => { rmSync(dir, { recursive: true, force: true }); vi.useRealTimers() })

describe('durable supervisor delivery', () => {
  it.each(['claude', 'codex'] as const)('wait -> child -> exactly one tool response -> explicit ack (%s), no PTY writes', async provider => {
    const recipient = { ...owner, provider, providerSessionId: `${provider}-conversation` }
    const waiting = store.wait(recipient, new AbortController().signal, () => undefined)
    const notice = store.publish(event('a', { owner: recipient }))
    const batch = await waiting
    expect(batch.status).toBe('batch'); expect(batch.events?.map(e => e.id)).toEqual([notice.id])
    expect(store.drain(recipient).status).toBe('in_flight')
    expect(store.evidence(recipient, notice.id).acknowledgedAt).toBeUndefined()
    store.acknowledge(recipient, batch.batch!.id, [notice.id])
    expect(store.status(recipient).pending).toBe(0)
  })
  it('busy lead accumulates distinct simultaneous children; duplicate key is idempotent', () => {
    const first = store.publish(event('a'))
    expect(store.publish(event('a')).id).toBe(first.id)
    store.publish(event('b', { type: 'failed' })); store.publish(event('c', { type: 'question' }))
    expect(store.status(owner).reason).toContain('no_active_tool_wait')
    store.register(owner)
    const result = store.drain(owner)
    expect(result.events?.map(e => e.type)).toEqual(['completed', 'failed', 'question'])
    expect(result.events?.map(e => e.sequence)).toEqual([1, 2, 3])
    expect(() => store.publish(event('a', { evidence: 'different business event' }))).toThrow('different evidence')
  })
  it('new events during handling/partial ack stay for next batch; empty wait has race-free recheck', async () => {
    store.register(owner); const a = store.publish(event('a')); const b = store.publish(event('b'))
    const batch = store.drain(owner).batch!
    const c = store.publish(event('c'))
    store.acknowledge(owner, batch.id, [a.id])
    expect(store.drain(owner).status).toBe('in_flight')
    store.acknowledge(owner, batch.id, [b.id])
    const next = store.drain(owner); expect(next.events?.map(e => e.id)).toEqual([c.id])
    store.acknowledge(owner, next.batch!.id, [c.id])
    const waiting = store.wait(owner, new AbortController().signal, () => undefined)
    const d = store.publish(event('d'))
    expect((await waiting).events?.[0].id).toBe(d.id)
  })
  it('send/ack crash replays same uncertain batch only after lease; bounds duplicate deliveries', () => {
    store.register(owner); const a = store.publish(event('a')); const batch = store.drain(owner).batch!
    store = new SupervisorStore(file, () => now, { coalesceMs: 0 })
    expect(store.status(owner).batch?.uncertain).toBe(true)
    expect(store.drain(owner).status).toBe('in_flight')
    now = batch.leaseUntil
    expect(store.drain(owner).batch).toMatchObject({ id: batch.id, uncertain: true })
    expect(store.drain(owner).status).toBe('in_flight')
    now += 120000; expect(store.drain(owner).status).toBe('batch')
    now += 120000; expect(store.drain(owner).status).toBe('uncertain')
    store.acknowledge(owner, batch.id, [a.id])
    store.acknowledge(owner, batch.id, [a.id])
    expect(new SupervisorStore(file, () => now).status(owner).pending).toBe(0)
  })
  it('restart before dispatch replays pending event; closed/replaced owner cannot receive', async () => {
    store.publish(event('a')); store = new SupervisorStore(file, () => now, { coalesceMs: 0 })
    expect((await store.wait(owner, new AbortController().signal, () => 'owner_closed')).reason).toBe('owner_closed')
    expect(store.status(owner).pending).toBe(1)
    expect(() => store.register({ ...owner, ptyId: 'replacement-pty' })).toThrow('stale_session')
    store.register(owner, true); expect(store.drain(owner).status).toBe('batch')
  })
  it('human draft input wins before child event, cancellation and explicit resume retain backlog', async () => {
    const waiting = store.wait(owner, new AbortController().signal, () => undefined)
    store.humanInput(owner.ptyId)
    const a = store.publish(event('a'))
    expect((await waiting).reason).toContain('handling_user')
    expect(store.drain(owner).status).toBe('paused')
    store.register(owner); expect(store.drain(owner).status).toBe('paused')
    store.register(owner, true)
    const batch = store.drain(owner); expect(batch.events?.[0].id).toBe(a.id)
    store.humanInput(owner.ptyId)
    store.acknowledge(owner, batch.batch!.id, [a.id])
    expect(store.status(owner).status).toBe('paused')
    expect(store.status(owner).pending).toBe(0)
  })
  it('user submit coincident with reserved batch marks ambiguity and prevents another wake', async () => {
    const waiting = store.wait(owner, new AbortController().signal, () => undefined)
    store.publish(event('a'))
    await Promise.resolve() // dispatcher reserves tool response
    store.humanInput(owner.ptyId)
    await waiting
    expect(store.status(owner).status).toBe('paused')
    expect(store.status(owner).batch?.uncertain).toBe(true)
    store.publish(event('b')); expect(store.drain(owner).status).toBe('paused')
  })
  it('one consumer, abort releases wait and never auto-resumes cancelled work', async () => {
    const controller = new AbortController()
    const waiting = store.wait(owner, controller.signal, () => undefined)
    expect((await store.wait(owner, new AbortController().signal, () => undefined)).status).toBe('consumer_exists')
    controller.abort(); expect((await waiting).status).toBe('paused')
    store.publish(event('a')); expect(store.drain(owner).status).toBe('paused')
  })
  it('bounded fixed coalescing gathers simultaneous arrivals, preserves full evidence and byte budget', async () => {
    vi.useFakeTimers(); now = Date.now()
    store = new SupervisorStore(file, Date.now, { coalesceMs: 100, maxEvents: 2, maxBytes: 2400 })
    const wait = store.wait(owner, new AbortController().signal, () => undefined)
    const a = store.publish(event('a', { evidence: 'x'.repeat(60000) }))
    await vi.advanceTimersByTimeAsync(50)
    store.publish(event('b')); store.publish(event('c'))
    await vi.advanceTimersByTimeAsync(50)
    const batch = await wait
    expect(batch.events).toHaveLength(2)
    expect(Buffer.byteLength(JSON.stringify(batch))).toBeLessThanOrEqual(2400)
    expect(store.evidence(owner, a.id).evidence).toHaveLength(60000)
    expect(batch.pending).toBe(3)
  })
  it('FIFO budgets prevent starvation; fairness yields after bounded batches and preserves remainder', () => {
    store = new SupervisorStore(file, () => now, { coalesceMs: 0, maxEvents: 1, maxBatches: 2 })
    store.register(owner)
    for (let i = 0; i < 4; i++) store.publish(event(String(i), { type: i ? 'failed' : 'completed' }))
    for (let i = 0; i < 2; i++) {
      const batch = store.drain(owner)
      expect(batch.events?.[0].sequence).toBe(i + 1)
      store.acknowledge(owner, batch.batch!.id, batch.batch!.ids)
    }
    expect(store.drain(owner).reason).toContain('fairness_yield')
    expect(store.status(owner).pending).toBe(2)
    store.register(owner, true); expect(store.drain(owner).events?.[0].sequence).toBe(3)
  })
  it('human-directed questions remain distinct and are not sent to lead or auto-answered', () => {
    const human = store.publish(event('human', { type: 'question', audience: 'human' }))
    store.register(owner); expect(store.drain(owner).status).toBe('waiting')
    expect(store.unresolved().map(e => e.id)).toEqual([human.id])
  })
  it('transport renewals and bounded retries stay inside one tool call, return batch to provider', async () => {
    const request = vi.fn().mockRejectedValueOnce(new Error('fetch failed')).mockResolvedValueOnce({ status: 'waiting', reason: 'transport_renewal' }).mockResolvedValueOnce({ status: 'batch', batch: { id: 'stable' } })
    expect(await supervisorWait(request, new AbortController().signal, async () => {})).toMatchObject({ status: 'batch' })
    expect(request).toHaveBeenCalledTimes(3)
    const failed = vi.fn().mockRejectedValue(new Error('fetch failed'))
    expect(await supervisorWait(failed, new AbortController().signal, async () => {})).toMatchObject({ status: 'disconnected', pendingRetained: true })
    expect(failed).toHaveBeenCalledTimes(3)
  })
})

it('release hold blocks every wake/resume action and permits status/evidence', async () => {
  const { supervisorDeliveryBlocked, SUPERVISOR_TOOL_DELIVERY_ENABLED } = await import('./capabilities')
  expect(SUPERVISOR_TOOL_DELIVERY_ENABLED).toBe(false)
  for (const action of ['wait', 'acknowledgeAndWait', 'resume']) expect(supervisorDeliveryBlocked(action)).toBe(true)
  for (const action of ['status', 'evidence', 'pause', 'acknowledge', 'question']) expect(supervisorDeliveryBlocked(action)).toBe(false)
})
it('human input after reservation suppresses batch at actual response boundary', () => {
  store.register(owner); store.publish(event('a'))
  const response = store.drain(owner)
  store.humanInput(owner.ptyId)
  expect(store.response(owner, response)).toMatchObject({ status: 'paused', pending: 1 })
  expect(store.response(owner, response).events).toBeUndefined()
})
it('immutable evidence keeps the complete snapshot and rejects path traversal', async () => {
  const { saveOutcomeEvidence, readOutcomeEvidence } = await import('./evidence')
  const snapshot = { report: 'e'.repeat(100000) }
  const id = saveOutcomeEvidence(dir, 'terminal-key', snapshot)
  expect(saveOutcomeEvidence(dir, 'terminal-key', { report: 'later mutation' })).toBe(id)
  expect(readOutcomeEvidence(dir, id)).toEqual(snapshot)
  expect(() => readOutcomeEvidence(dir, '../outside')).toThrow('Invalid evidence')
})
it('caller mutation cannot change persisted owner or leased batch', () => {
  const input = event('a', { owner: { ...owner } })
  store.publish(input); input.owner!.ptyId = 'bad-mutation'
  store.register(owner)
  const response = store.drain(owner)
  response.batch!.ids.length = 0
  expect(store.status(owner).batch!.ids).toHaveLength(1)
  expect(new SupervisorStore(file, () => now).status(owner).batch!.ids).toHaveLength(1)
})
