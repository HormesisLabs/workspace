import { describe, expect, it } from 'vitest'
import type { PaneLiveness } from '../../../shared/pulse'
import { PulseService, type PulsePaneInfo, type PulsePorts, type SendStatus } from './service'
import { MemoryPulseStore } from './store'

// 505 Part 2: a Fable/Codex lead's routine stall lines go to its Opus approvals helper (the `coordinator` port), who may
// take (ack) them. The lead keeps the digest and every other right; the founder's deadline is unchanged.
const MIN = 60_000
const at = (h: number, mi = 0) => new Date(2026, 9, 26, h, mi, 0, 0).getTime()
const gone: PaneLiveness = { exists: false, archived: false, exited: false, state: 'unknown', lastOutputAt: null, transcriptAt: null, turnStartedAt: null, progressAt: null, parked: null }

function rig(withHelper: boolean) {
  let now = at(10, 0)
  const panes = new Map<string, PulsePaneInfo>()
  const add = (paneId: string, extra: Partial<PulsePaneInfo> = {}) => panes.set(paneId, { paneId, name: paneId, projectId: 'hw', sessionId: `s-${paneId}`, isLead: false, archived: false, ...extra })
  add('lena', { isLead: true }); add('helper'); add('worker')
  const sent: Array<{ to: string; text: string }> = [], escalations: string[] = [], digests: Array<string | null> = []
  const ports: PulsePorts = {
    store: new MemoryPulseStore(),
    pane: (id) => panes.get(id) ?? null,
    lead: () => panes.get('lena')!,
    ...(withHelper ? { coordinator: (lead: PulsePaneInfo) => (lead.paneId === 'lena' ? panes.get('helper')! : lead) } : {}),
    liveness: (id) => (id === 'worker' ? gone : { ...gone, exists: true, state: 'idle', lastOutputAt: now - MIN }),
    laneStall: () => null,
    send: async (p, text): Promise<SendStatus> => { sent.push({ to: p.paneId, text }); return 'delivered' },
    escalate: (t) => { escalations.push(t.id); return `key:${t.id}` },
    resolveEscalation: () => {},
    interrupt: () => false,
    openAsks: () => [],
    publishDigest: async (_d, lead) => { digests.push(lead?.paneId ?? null) },
    projectName: () => 'HW',
    changed: () => {},
    now: () => now,
    log: { info: () => {}, warn: () => {} },
  }
  return { svc: new PulseService(ports), sent, escalations, digests, set: (t: number) => { now = t } }
}

describe('505 · Pulse stall lines go to the routine coordinator', () => {
  it.each([[true, 'helper'], [false, 'lena']])('helper attached %s → the line goes to %s', async (withHelper, to) => {
    const r = rig(withHelper)
    r.svc.update({ thread: 'x', title: 'X' }, { paneId: 'worker' })
    r.set(at(10, 1)); await r.svc.tick()
    expect(r.sent.map((s) => s.to)).toEqual([to])
    expect(r.svc.get('hw', 'x')!.events[0]!.text).toContain(`told ${to}`)
  })
  it('the helper may ack the stall it was told about; the founder hears nothing within the lease', async () => {
    const r = rig(true)
    r.svc.update({ thread: 'x', title: 'X' }, { paneId: 'worker' })
    r.set(at(10, 1)); await r.svc.tick()
    expect(r.svc.ack('hw', 'x', { paneId: 'helper' }).ok).toBe(true)
    r.set(at(10, 40)); await r.svc.tick()
    expect(r.escalations).toHaveLength(0)
  })
  it('without the port a non-lead pane still may not ack (unchanged)', async () => {
    const r = rig(false)
    r.svc.update({ thread: 'x', title: 'X' }, { paneId: 'worker' })
    r.set(at(10, 1)); await r.svc.tick()
    expect(r.svc.ack('hw', 'x', { paneId: 'helper' })).toMatchObject({ ok: false, code: 'not-owner' })
  })
  it('the helper gets no other lead right: it cannot open a thread for another agent', () => {
    const r = rig(true)
    expect(r.svc.update({ thread: 'y', title: 'Y', owner: 'worker' }, { paneId: 'helper' })).toMatchObject({ ok: false, code: 'not-owner' })
  })
  it('the founder deadline still runs from the helper being told: 30 min unacked → the founder', async () => {
    const r = rig(true)
    r.svc.update({ thread: 'x', title: 'X' }, { paneId: 'worker' })
    r.set(at(10, 1)); await r.svc.tick()
    r.set(at(10, 20)); await r.svc.tick()
    expect(r.escalations).toHaveLength(0)
    r.set(at(10, 32)); await r.svc.tick()
    expect(r.escalations).toEqual(['x'])
  })
  it('the digest stays on the lead', async () => {
    const r = rig(true)
    r.svc.update({ thread: 'x', title: 'X' }, { paneId: 'worker' })
    r.set(at(17, 31)); await r.svc.digestTick()
    expect(r.digests).toEqual(['lena'])
  })
})
