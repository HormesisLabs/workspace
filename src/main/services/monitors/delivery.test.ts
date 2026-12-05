import { describe, expect, it, vi } from 'vitest'
import type { LeadRef, MonitorIncident, MonitorIntent, MonitorManifest, MonitorRecord } from '../../../shared/monitors'
import { classifyNeedsYou } from '../../../shared/needs-you-class'
import { emptyRecord } from './engine'
import { ack, createMonitorDelivery, MonitorDelivery, resolveLead, tick, type DeliveryPorts, type DeliveryReceipt } from './delivery'

const lead: LeadRef = { kind: 'perma', projectId: 'p', definitionId: 'lead', name: 'PM' }
const manifest = { name: 'daily', title: 'daily report', shadow: false, fail: { to: 'lead', needsYouAfterMin: 20, ackLeaseMin: 120 } } as MonitorManifest
const incident = (): MonitorIncident => ({ id: 'p:daily|run', kind: 'run', rule: null, entity: null, episode: 1, state: 'open', openedAt: 100, lastFailAt: 100, detail: 'collector failed', deadlineAt: 1_200_100, lead: null, delivery: null, ack: null, needsYou: null, okStreak: 0, resolvedAt: null })
function fixture() {
  let record: MonitorRecord = { ...emptyRecord('p:daily', 'p', 'daily'), incidents: { 'p:daily|run': incident() } }
  let now = 100
  const delivered = new Map<string, DeliveryReceipt>(), inbox = new Set<string>(), raised = new Set<string>(), cleared = new Set<string>()
  const ports: DeliveryPorts = {
    now: () => now,
    permas: () => [{ projectId: 'p', id: 'lead', displayName: 'PM', role: 'lead', enabled: true }],
    panes: () => [], paneForPerma: () => 'lead-pane', projectName: () => 'Roboshop',
    sendLead: vi.fn(async (_lead, _text, meta) => { const r: DeliveryReceipt = { id: meta.key, status: 'delivered' }; delivered.set(meta.key, r); return r }),
    resolved: vi.fn(async (_lead, _text, key) => { inbox.add(key) }),
    raise: vi.fn((p) => { raised.add(p.incidentId); return p.incidentId }),
    clear: vi.fn((key) => { cleared.add(key) }),
  }
  const update = (fn: (r: MonitorRecord) => MonitorRecord) => (record = fn(record))
  return { ports, delivered, inbox, raised, cleared, update, get record() { return record }, setNow: (n: number) => { now = n }, get inc() { return record.incidents['p:daily|run'] } }
}
const message: MonitorIntent = { kind: 'lead-message', incidentId: 'p:daily|run', episode: 1, text: 'Roboshop daily failed' }

describe('monitor delivery and leases', () => {
  it('resolves enabled project perma leads first, then live project lead membership', () => {
    const f = fixture()
    expect(resolveLead('p', f.ports)).toEqual(lead)
    f.ports.permas = () => [{ projectId: 'p', id: 'disabled', displayName: 'disabled', role: 'lead', enabled: false }]
    f.ports.panes = () => [
      { paneId: 'other-project', domainId: 'other', displayName: 'other', group: 'Lead', lastActivityMs: 100 },
      { paneId: 'identity', domainId: 'p', displayName: 'Lead', agentIdentity: { role: 'Lead', source: 'user' }, lastActivityMs: 2 },
      { paneId: 'old', domainId: 'p', displayName: 'Old', group: 'Lead', lastActivityMs: 1 },
    ]
    expect(resolveLead('p', f.ports)).toEqual({ kind: 'pane', paneId: 'identity', name: 'Lead' })
  })
  it('FAIL dispatch twice, concurrently and after restart, produces one lead message', async () => {
    const f = fixture(), d = new MonitorDelivery(f.ports)
    await Promise.all([d.dispatch(f.record, message, f.update), d.dispatch(f.record, message, f.update)])
    await new MonitorDelivery(f.ports).dispatch(f.record, message, f.update)
    expect(f.ports.sendLead).toHaveBeenCalledTimes(1)
    expect(f.inc.lead).toEqual(lead); expect(f.inc.delivery?.status).toBe('delivered')
    expect(f.raised.size).toBe(0); expect(f.inc.deadlineAt).toBe(1_200_100)
  })
  it('parked waits; deadline survives restart and raises only once', async () => {
    const f = fixture(); f.ports.sendLead = vi.fn(async () => ({ id: 'parked', status: 'parked' as const }))
    await new MonitorDelivery(f.ports).dispatch(f.record, message, f.update)
    const restart = new MonitorDelivery(f.ports)
    expect(restart.tick(f.record, manifest, 1_200_099).filter((i) => i.kind === 'needs-you-raise')).toEqual([])
    f.setNow(1_200_100)
    const intents = restart.tick(f.record, manifest, 1_200_100)
    const raise = intents.find((i) => i.kind === 'needs-you-raise')!
    await restart.dispatch(f.record, raise, f.update); await restart.dispatch(f.record, raise, f.update)
    expect(f.ports.raise).toHaveBeenCalledTimes(1)
    expect(f.raised).toEqual(new Set(['p:daily|run#1']))
    expect(restart.tick(f.record, manifest, 9_000_000).filter((i) => i.kind === 'needs-you-raise')).toEqual([])
  })
  it('ack is authorized ownership, expires, ignores stale episodes, and never means recovered', () => {
    const f = fixture(); f.inc.lead = lead
    expect(ack(f.record, manifest, f.inc.id, 0, { human: true, paneId: null }, 100).ok).toBe(false)
    expect(ack(f.record, manifest, f.inc.id, 1, { human: false, paneId: 'stranger' }, 100, f.ports.paneForPerma).ok).toBe(false)
    const accepted = ack(f.record, manifest, f.inc.id, 1, { human: false, paneId: 'lead-pane' }, 100, f.ports.paneForPerma)
    expect(accepted.ok).toBe(true)
    if (!accepted.ok) throw new Error(accepted.error)
    expect(accepted.record.incidents[f.inc.id].state).toBe('open')
    expect(tick(accepted.record, manifest, accepted.leaseUntil - 1).filter((i) => i.kind === 'needs-you-raise')).toEqual([])
    expect(tick(accepted.record, manifest, accepted.leaseUntil).filter((i) => i.kind === 'needs-you-raise')).toHaveLength(1)
    expect(f.inc.ack).toBeNull() // input is immutable
  })
  it('rechecks ack/recovery against persisted state after an intent was computed', async () => {
    const f = fixture(), d = new MonitorDelivery(f.ports); f.inc.lead = lead; f.setNow(1_200_100)
    const staleIntent = tick(f.record, manifest, 1_200_100).find((i) => i.kind === 'needs-you-raise')!
    const staleRecord = structuredClone(f.record)
    const a = d.ack(f.record, manifest, f.inc.id, 1, { human: true, paneId: null }, 1_200_100)
    if (!a.ok) throw new Error(a.error)
    f.update(() => a.record)
    await d.dispatch(staleRecord, staleIntent, f.update)
    expect(f.ports.raise).not.toHaveBeenCalled()
    f.inc.ack = null; f.inc.state = 'resolved'
    await d.dispatch(staleRecord, staleIntent, f.update)
    expect(f.ports.raise).not.toHaveBeenCalled()
  })
  it('absent or confirmed unreachable lead escalates now; failed retries preserve deadline', async () => {
    const f = fixture(), d = new MonitorDelivery(f.ports)
    f.ports.sendLead = vi.fn(async () => ({ id: 'x', status: 'failed' as const }))
    await d.dispatch(f.record, message, f.update)
    await d.dispatch(f.record, message, f.update) // inside the 15 s backoff: no second attempt
    expect(f.inc.delivery?.attempts).toBe(1)
    f.setNow(100 + 15_000); await d.dispatch(f.record, message, f.update)
    expect(f.inc.delivery?.attempts).toBe(2); expect(f.inc.deadlineAt).toBe(1_200_100)
    expect(d.tick(f.record, manifest, 101).filter((i) => i.kind === 'needs-you-raise')).toHaveLength(0)
    f.inc.delivery!.status = 'unreachable'
    expect(d.tick(f.record, manifest, 101).filter((i) => i.kind === 'needs-you-raise')).toHaveLength(1)
    const absent = fixture(); absent.ports.permas = () => []
    await new MonitorDelivery(absent.ports).dispatch(absent.record, message, absent.update)
    expect(absent.inc.delivery?.status).toBe('unreachable'); expect(absent.raised.size).toBe(1)
  })
  it('receipt updates are episode- and attempt-bound, and pending is not delivered', async () => {
    const f = fixture(), d = new MonitorDelivery(f.ports)
    let receipt!: (r: DeliveryReceipt) => void
    f.ports.sendLead = vi.fn(async (_lead, _text, meta) => { receipt = meta.receipt; return { id: meta.key, status: 'pending' as const } })
    await d.dispatch(f.record, message, f.update)
    expect(f.inc.delivery?.status).toBe('pending')
    receipt({ id: f.inc.delivery!.id!, status: 'delivered' })
    expect(f.inc.delivery?.status).toBe('delivered')
    f.inc.episode = 2; f.inc.delivery = null
    receipt({ id: 'late', status: 'unreachable' })
    expect(f.inc.delivery).toBeNull()
  })
  it('a slow lead wake cannot block the independent deadline escalation', async () => {
    const f = fixture(), d = new MonitorDelivery(f.ports)
    let finish!: (r: DeliveryReceipt) => void
    f.ports.sendLead = vi.fn(() => new Promise<DeliveryReceipt>((resolve) => { finish = resolve }))
    const sending = d.dispatch(f.record, message, f.update)
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
    f.setNow(f.inc.deadlineAt)
    const raise = d.tick(f.record, manifest, f.inc.deadlineAt).find((i) => i.kind === 'needs-you-raise')!
    await d.dispatch(f.record, raise, f.update)
    expect(f.raised.size).toBe(1)
    finish({ id: 'late-lead', status: 'delivered' }); await sending
  })
  it('reconstructs the crash between the pending save and durable transport', async () => {
    const f = fixture(); f.inc.lead = lead
    f.inc.delivery = { id: 'p:daily|run#1:lead-message', status: 'pending', at: 100, attempts: 1 }
    const restart = new MonitorDelivery(f.ports)
    const intent = restart.tick(f.record, manifest, 101).find((i) => i.kind === 'lead-message')!
    await restart.dispatch(f.record, intent, f.update)
    expect(f.delivered.size).toBe(1); expect(f.inc.delivery?.status).toBe('delivered')
    expect(f.inc.deadlineAt).toBe(1_200_100)
  })
  it('resolved reaches a durable inbox without wake, clears Needs you, and is idempotent', async () => {
    const f = fixture(), d = new MonitorDelivery(f.ports)
    await d.dispatch(f.record, message, f.update)
    f.inc.state = 'resolved'; f.inc.resolvedAt = 100 - 30 * 60_000; f.inc.needsYou = { itemId: 'p:daily|run#1', raisedAt: 150 }
    for (const i of d.tick(f.record, manifest, 200)) await d.dispatch(f.record, i, f.update)
    for (const i of new MonitorDelivery(f.ports).tick(f.record, manifest, 201)) await d.dispatch(f.record, i, f.update)
    expect(f.inbox.size).toBe(1); expect(f.cleared.size).toBe(1)
    expect(f.ports.sendLead).toHaveBeenCalledTimes(1)
  })
})

describe('live delivery factory adapters (no Electron or PTY)', () => {
  it('uses supervisor deliverTo, durable inbox, receipt, and the existing escalation identity', async () => {
    const files = new Map<string, string>(), updates = new Map<string, { requestKey: string; content: string }>()
    // toast.ts's key is (origin, incident, kind, responder) since 341; delivery must keep what pushToast returns.
    const toastKey = (inc: string) => JSON.stringify(['domain:p', inc, 'question', 'human'])
    const pushToast = vi.fn((t: { agentNotice: { incidentId: string } }) => toastKey(t.agentNotice.incidentId)), resolveAttentionNotice = vi.fn(), deliverTo = vi.fn(), independentEscalation = vi.fn()
    let cannotWake = false
    const pane = { paneId: 'lead-pane', domainId: 'p', permaAgentId: 'lead', archived: true, sessionId: 's' }
    const queueInput = vi.fn(() => ({ itemId: 'inbox-1', decided: Promise.resolve({ parked: false }), delivery: Promise.resolve({ method: 'hook', submitted: true, typed: false }) }))
    let windows = 1
    vi.doMock('electron', () => ({ app: { getPath: () => '/mock-user-data' }, BrowserWindow: { getAllWindows: () => Array.from({ length: windows }, () => ({})) } }))
    vi.doMock('fs', () => ({
      existsSync: (p: string) => files.has(p), readFileSync: (p: string) => files.get(p), mkdirSync: vi.fn(),
      writeFileSync: (p: string, data: string) => files.set(p, data), renameSync: (a: string, b: string) => { files.set(b, files.get(a)!); files.delete(a) },
    }))
    vi.doMock('../perma-agents/host', () => ({
      permaRoots: () => [{ root: '/project', domainId: 'p' }],
      permaLiveHost: { load: () => [{ agent: { id: 'lead', displayName: 'PM', role: 'lead', enabled: true } }], log: { warn: vi.fn() }, deliver: vi.fn(), escalate: independentEscalation },
    }))
    vi.doMock('../perma-agents/supervisor', () => ({ PermaSupervisor: class {
      constructor(private host: { deliver(s: string, text: string, agent: unknown): Promise<unknown>; escalate(e: unknown): void }) {}
      async deliverTo(root: string, project: string, id: string, text: string) {
        deliverTo(root, project, id, text); pane.archived = false
        if (cannotWake) { this.host.escalate({ incidentId: 'perma:independent' }); return { ok: false, detail: 'wake failed' } }
        await this.host.deliver('s', text, {})
        return { ok: true, sessionId: 's', detail: 'submitted' }
      }
    } }))
    vi.doMock('../tab-store', () => ({ tabStore: {
      listActiveAgentPanes: () => [], listPermaPanes: () => [pane], findPaneBySessionId: () => undefined,
    } }))
    vi.doMock('../pty-manager', () => ({ ptyManager: { queueInput, getAssignedClaudeSessionId: () => null }, sanitizePasteBody: (s: string) => s }))
    vi.doMock('../agent-receipt', () => ({ transcriptTargetForPane: () => null, watchAgentTranscript: vi.fn() }))
    vi.doMock('../memory', () => ({ memoryRequest: async ({ action, params }: { action: string; params: Record<string, string> }) => {
      const key = `${params.recipientId}:${params.requestKey}`
      if (action === 'listUpdates') return [...updates.entries()].filter(([k]) => k.startsWith(`${params.recipientId}:`)).map(([, v]) => v)
      const old = updates.get(key)
      if (old && old.content !== params.content) throw new Error('conflicting payload')
      const entry = { requestKey: params.requestKey, content: params.content }; updates.set(key, entry); return entry
    } }))
    vi.doMock('../toast', () => ({ pushToast, resolveAttentionNotice }))
    vi.doMock('../database', () => ({ domains: {}, getDb: () => ({ select: () => ({ from: () => ({ all: () => [{ id: 'p', name: 'Roboshop' }] }) }) }) }))
    const f = fixture(), live = createMonitorDelivery()
    await live.dispatch(f.record, message, f.update)
    expect(deliverTo).toHaveBeenCalledTimes(1)
    expect(queueInput).toHaveBeenCalledTimes(1)
    expect(f.inc.delivery?.status).toBe('delivered')
    expect(pushToast).not.toHaveBeenCalled()
    const now = Date.now()
    windows = 0
    const pendingRaise = live.tick(f.record, manifest, now).find((i) => i.kind === 'needs-you-raise')!
    await expect(live.dispatch(f.record, pendingRaise, f.update)).rejects.toThrow('awaits a Workspace window')
    expect(f.inc.needsYou?.itemId).toBeNull()
    windows = 1
    for (const i of live.tick(f.record, manifest, now)) await live.dispatch(f.record, i, f.update)
    expect(pushToast).toHaveBeenCalledWith(expect.objectContaining({ agentNotice: expect.objectContaining({ incidentId: 'p:daily|run#1' }), detail: 'collector failed' }))
    expect(f.inc.needsYou?.itemId).toBe(toastKey('p:daily|run#1'))
    // The raise is a declared ask, so 341's classifier puts it in Needs you whatever its wording.
    expect(classifyNeedsYou(pushToast.mock.calls[0][0].agentNotice as never)).toMatchObject({ ask: true, kind: 'escalation', need: 'review' })
    f.inc.state = 'resolved'; f.inc.resolvedAt = now - 30 * 60_000; pane.archived = true
    for (const i of live.tick(f.record, manifest, now)) await live.dispatch(f.record, i, f.update)
    for (const i of live.tick(f.record, manifest, now)) await live.dispatch(f.record, i, f.update)
    expect(pane.archived).toBe(true); expect(deliverTo).toHaveBeenCalledTimes(1)
    expect([...updates.keys()].some((k) => k.startsWith('pane:lead-pane:') && k.endsWith(':lead-resolved'))).toBe(true)
    expect(resolveAttentionNotice).toHaveBeenCalledExactlyOnceWith(toastKey('p:daily|run#1'))
    cannotWake = true
    f.inc.episode = 2; f.inc.state = 'open'; f.inc.delivery = null; f.inc.needsYou = null
    await live.dispatch(f.record, { ...message, episode: 2 }, f.update)
    expect(independentEscalation).not.toHaveBeenCalled()
    expect((f.inc as { delivery: { status: string } | null }).delivery?.status).toBe('unreachable')
    expect(pushToast).toHaveBeenCalledWith(expect.objectContaining({ agentNotice: expect.objectContaining({ incidentId: 'p:daily|run#2' }) }))
  })
})
