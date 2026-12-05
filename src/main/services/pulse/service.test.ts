import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { describe, expect, it } from 'vitest'
import type { DigestAsk, PaneLiveness, PulseDigestData, StallEpisode, ThreadRecord } from '../../../shared/pulse'
import { PulseService, type PulsePaneInfo, type PulsePorts, type SendStatus } from './service'
import { FilePulseStore, MemoryPulseStore } from './store'

const MIN = 60_000, H = 60 * MIN
const at = (h: number, mi = 0, d = 7) => new Date(2026, 9, d, h, mi, 0, 0).getTime()

function rig(o: { now?: number; lead?: string | null; store?: MemoryPulseStore } = {}) {
  let now = o.now ?? at(14, 20)
  const panes = new Map<string, PulsePaneInfo>()
  const add = (paneId: string, name: string, extra: Partial<PulsePaneInfo> = {}) => panes.set(paneId, { paneId, name, projectId: 'bb', sessionId: `s-${paneId}`, isLead: false, archived: false, ...extra })
  add('lead', 'BigLead', { isLead: true }); add('isaac', 'Isaac N.'); add('ana', 'Ana Z.'); add('kip', 'Kip X.'); add('other', 'Other', { projectId: 'roboshop' })
  const liveness = new Map<string, PaneLiveness>()
  const sent: Array<{ to: string; text: string }> = []
  const escalations: Array<{ thread: string; kind: string; at: number }> = []
  const resolved: string[] = []
  const digests: PulseDigestData[] = []
  const changed: string[] = []
  const interrupts: string[] = []
  const asks: DigestAsk[] = []
  const store = o.store ?? new MemoryPulseStore()
  const ports: PulsePorts = {
    store,
    pane: (id) => panes.get(id) ?? null,
    lead: () => (o.lead === null ? null : panes.get(o.lead ?? 'lead') ?? null),
    liveness: (id) => liveness.get(id) ?? (panes.has(id) ? { exists: true, archived: false, exited: false, state: 'idle', lastOutputAt: now - MIN, transcriptAt: null, turnStartedAt: null, progressAt: null, parked: null } : null),
    laneStall: () => null,
    send: async (p, text): Promise<SendStatus> => { sent.push({ to: p.paneId, text }); return 'delivered' },
    escalate: (t: ThreadRecord, e: StallEpisode) => { escalations.push({ thread: t.id, kind: e.kind, at: now }); return `key:${t.id}:${e.kind}` },
    resolveEscalation: (k) => { resolved.push(k) },
    interrupt: (id) => { interrupts.push(id); return liveness.get(id)?.state === 'working' },
    openAsks: () => asks,
    publishDigest: async (d) => { digests.push(d) },
    projectName: () => 'BirdBite',
    changed: (p) => { changed.push(p) },
    now: () => now,
    log: { info: () => {}, warn: () => {} },
  }
  const svc = new PulseService(ports)
  return { svc, ports, store, panes, liveness, sent, escalations, resolved, digests, changed, interrupts, asks, set: (t: number) => { now = t }, get now() { return now } }
}

describe('threads.update: identity (design §3)', () => {
  it('the first call creates the thread with the caller as owner; others are refused, helpers and the lead allowed', () => {
    const r = rig()
    const c = r.svc.update({ thread: '591', title: '#591 Outlook token refresh loop', area: 'bug', state: 'working', next: 'reproduce', eta: 'today 12:00' }, { paneId: 'isaac' })
    expect(c.ok && c.thread.owner).toEqual({ paneId: 'isaac', name: 'Isaac N.' })
    expect(r.svc.update({ thread: '591', next: 'hijack' }, { paneId: 'ana' })).toMatchObject({ ok: false, code: 'not-owner' })
    expect(r.svc.update({ thread: '591', next: 'triage' }, { paneId: 'lead' }).ok).toBe(true)
    expect(r.svc.update({ thread: '591', helpers: ['kip'] }, { paneId: 'isaac' }).ok).toBe(true)
    expect(r.svc.update({ thread: '591', next: 'from a helper' }, { paneId: 'kip' }).ok).toBe(true)
    expect(r.svc.update({ thread: '591', next: 'the human' }, { paneId: null, projectId: 'bb' }).ok).toBe(true)
  })
  it('only the lead (or the human) opens a thread for another agent; a new thread needs a title', () => {
    const r = rig()
    expect(r.svc.update({ thread: 'reels', title: 'Reels', owner: 'ana' }, { paneId: 'isaac' })).toMatchObject({ ok: false, code: 'not-owner' })
    const ok = r.svc.update({ thread: 'reels', title: 'Reels', owner: 'ana' }, { paneId: 'lead' })
    expect(ok.ok && ok.thread.owner.name).toBe('Ana Z.')
    expect(r.svc.update({ thread: 'x' }, { paneId: 'isaac' })).toMatchObject({ ok: false, code: 'bad-input' })
  })
  it('blocked needs blockedOn; ETA words that are not a time warn and never go late', () => {
    const r = rig()
    r.svc.update({ thread: 'mc', title: 'Morning card' }, { paneId: 'ana' })
    expect(r.svc.update({ thread: 'mc', state: 'blocked' }, { paneId: 'ana' })).toMatchObject({ ok: false, code: 'bad-input' })
    const b = r.svc.update({ thread: 'mc', state: 'blocked', blockedOn: 'Postmark DKIM', eta: 'after DNS' }, { paneId: 'ana' })
    expect(b.ok && b.thread.etaAt).toBeNull()
    expect(b.ok && b.warnings[0]).toMatch(/not a time/)
  })
  it('a same-state update within 2 min replaces the last event instead of stacking', () => {
    const r = rig()
    r.svc.update({ thread: 'seo', title: 'SEO', next: 'page 6' }, { paneId: 'ana' })
    r.svc.update({ thread: 'seo', next: 'page 7' }, { paneId: 'ana' })
    r.set(r.now + 30_000)
    r.svc.update({ thread: 'seo', next: 'page 8' }, { paneId: 'ana' })
    const t = r.svc.get('bb', 'seo')!
    expect(t.events.map((e) => e.text)).toEqual(['next: page 8', 'Opened · next: page 6'])
  })
  it('a pane of another project writes into its own project, never this one, even when it names this one', () => {
    const r = rig()
    r.svc.update({ thread: 'x', title: 'X', project: 'bb' }, { paneId: 'other', projectId: 'bb' })
    expect(r.svc.list('bb')).toHaveLength(0)
    expect(r.svc.list('roboshop')).toHaveLength(1)
  })
})

describe('links from other calls (free feeds)', () => {
  it('lanes, asks and helpers link; an unknown thread or a stranger is ignored, never thrown', () => {
    const r = rig()
    r.svc.update({ thread: 'v41', title: 'v41 release' }, { paneId: 'isaac' })
    expect(r.svc.link('bb', 'v41', { lane: '41/peppol' }, 'isaac')).toBe(true)
    expect(r.svc.link('bb', 'v41', { ask: { kind: 'judge', id: 'card-9' } }, 'isaac')).toBe(true)
    expect(r.svc.link('bb', 'v41', { helperPaneId: 'kip' }, 'lead')).toBe(true)
    expect(r.svc.link('bb', 'nope', { lane: 'x' }, 'isaac')).toBe(false)
    expect(r.svc.link('bb', 'v41', { lane: 'evil' }, 'ana')).toBe(false)
    const t = r.svc.get('bb', 'v41')!
    expect(t.lanes).toEqual(['41/peppol']); expect(t.asks[0]).toMatchObject({ kind: 'judge', id: 'card-9' }); expect(t.helpers.map((h) => h.name)).toEqual(['Kip X.'])
  })
})

describe('stalls: board now, lead first, founder at the deadline (the 12 h replay)', () => {
  it('hung turn: red at 02:51 with one lead line, the founder once at 03:21, recovery resolves it', async () => {
    const r = rig({ now: at(2, 14) })
    r.svc.update({ thread: '591', title: '#591', state: 'working' }, { paneId: 'isaac' })
    r.liveness.set('isaac', { exists: true, archived: false, exited: false, state: 'working', turnStartedAt: at(2, 14), progressAt: at(2, 31), lastOutputAt: at(14, 0), transcriptAt: at(2, 31), parked: null })
    r.set(at(2, 50)); expect(await r.svc.tick()).toEqual({ leadLines: 0, escalated: 0 })
    r.set(at(2, 52)); expect(await r.svc.tick()).toEqual({ leadLines: 1, escalated: 0 })
    expect(r.svc.get('bb', '591')!.stall).toMatchObject({ kind: 'hung-turn', tone: 'red' })
    expect(r.sent.filter((s) => s.to === 'lead')).toHaveLength(1)
    expect(r.sent[0]!.text).toContain('#591 (Isaac N.): Hung turn')
    for (const m of [3, 10, 20]) { r.set(at(3, m)); await r.svc.tick() }
    expect(r.escalations).toHaveLength(0)
    r.set(at(3, 22)); await r.svc.tick()
    r.set(at(4, 0)); await r.svc.tick()
    expect(r.escalations).toEqual([{ thread: '591', kind: 'hung-turn', at: at(3, 22) }])
    expect(r.sent.filter((s) => s.to === 'lead')).toHaveLength(1) // no repeat lead line while it stays hung
    // Recovery: output again.
    r.liveness.set('isaac', { exists: true, archived: false, exited: false, state: 'working', turnStartedAt: at(4, 5), progressAt: at(4, 6), lastOutputAt: at(4, 6), transcriptAt: at(4, 6), parked: null })
    r.set(at(4, 7)); await r.svc.tick()
    expect(r.svc.get('bb', '591')!.stall).toBeNull()
    expect(r.resolved).toEqual(['key:591:hung-turn'])
  })
  it('a lead ack within 30 min holds the founder off for the lease', async () => {
    const r = rig({ now: at(10, 0) })
    r.svc.update({ thread: 'x', title: 'X' }, { paneId: 'isaac' })
    r.liveness.set('isaac', { exists: false, archived: false, exited: false, state: 'unknown', lastOutputAt: null, transcriptAt: null, turnStartedAt: null, progressAt: null, parked: null })
    r.set(at(10, 1)); await r.svc.tick()
    expect(r.svc.ack('bb', 'x', { paneId: 'lead' }).ok).toBe(true)
    r.set(at(10, 40)); await r.svc.tick()
    expect(r.escalations).toHaveLength(0)
    r.set(at(12, 2)); await r.svc.tick() // the 2 h lease ended
    expect(r.escalations).toHaveLength(1)
  })
  it('no lead: a red stall reaches the founder at once; amber never does', async () => {
    const r = rig({ now: at(10, 0), lead: null })
    r.svc.update({ thread: 'gone', title: 'Gone' }, { paneId: 'isaac' })
    r.svc.update({ thread: 'quiet', title: 'Quiet' }, { paneId: 'ana' })
    r.liveness.set('isaac', { exists: false, archived: false, exited: false, state: 'unknown', lastOutputAt: null, transcriptAt: null, turnStartedAt: null, progressAt: null, parked: null })
    r.liveness.set('ana', { exists: true, archived: false, exited: false, state: 'idle', lastOutputAt: at(10, 0), transcriptAt: null, turnStartedAt: null, progressAt: null, parked: null })
    r.set(at(14, 0)); await r.svc.tick()
    expect(r.svc.get('bb', 'quiet')!.stall?.kind).toBe('silent')
    expect(r.escalations.map((e) => e.thread)).toEqual(['gone'])
  })
  it('the founder deadline survives a restart (persisted episode, no fresh 30 min)', async () => {
    const store = new MemoryPulseStore()
    const a = rig({ now: at(10, 0), store })
    a.svc.update({ thread: 'x', title: 'X' }, { paneId: 'isaac' })
    a.liveness.set('isaac', { exists: false, archived: false, exited: false, state: 'unknown', lastOutputAt: null, transcriptAt: null, turnStartedAt: null, progressAt: null, parked: null })
    a.set(at(10, 1)); await a.svc.tick()
    const b = rig({ now: at(10, 32), store })
    b.liveness.set('isaac', { exists: false, archived: false, exited: false, state: 'unknown', lastOutputAt: null, transcriptAt: null, turnStartedAt: null, progressAt: null, parked: null })
    await b.svc.tick()
    expect(b.escalations).toHaveLength(1)
    expect(b.sent.filter((s) => s.to === 'lead')).toHaveLength(0)
  })
  it('pausing a thread clears its stall and resolves the founder item', async () => {
    const r = rig({ now: at(10, 0), lead: null })
    r.svc.update({ thread: 'x', title: 'X' }, { paneId: 'isaac' })
    r.liveness.set('isaac', { exists: false, archived: false, exited: false, state: 'unknown', lastOutputAt: null, transcriptAt: null, turnStartedAt: null, progressAt: null, parked: null })
    r.set(at(10, 1)); await r.svc.tick()
    expect(r.svc.setState('bb', 'x', 'paused').ok).toBe(true)
    expect(r.resolved).toEqual(['key:x:owner-gone'])
    expect(r.svc.get('bb', 'x')!.stall).toBeNull()
  })
})

describe('founder actions', () => {
  it('nudge sends one draft-safe line to the owner and records it', async () => {
    const r = rig()
    r.svc.update({ thread: 'seo', title: 'SEO' }, { paneId: 'ana' })
    expect(await r.svc.nudge('bb', 'seo')).toMatchObject({ ok: true, status: 'delivered' })
    expect(r.sent[0]).toMatchObject({ to: 'ana' })
    expect(r.sent[0]!.text).toContain('workspace.threads.update({ thread: "seo"')
    expect(r.svc.get('bb', 'seo')!.events[0]!.source).toBe('you')
  })
  it('interrupt refuses when the owner is not mid-turn; sends Esc then the resume line when it is', async () => {
    const r = rig()
    r.svc.update({ thread: '591', title: '#591' }, { paneId: 'isaac' })
    expect(await r.svc.interrupt('bb', '591', 0)).toMatchObject({ ok: false })
    r.liveness.set('isaac', { exists: true, archived: false, exited: false, state: 'working', turnStartedAt: r.now - H, progressAt: r.now - H, lastOutputAt: r.now - H, transcriptAt: null, parked: null })
    expect(await r.svc.interrupt('bb', '591', 0)).toMatchObject({ ok: true })
    expect(r.interrupts).toEqual(['isaac', 'isaac'])
    expect(r.sent.at(-1)!.text).toContain('Summarise where you are')
  })
})

describe('digest', () => {
  it('once per slot per project, caught up after a restart within 6 h, never an empty one', async () => {
    const r = rig({ now: at(8, 0) })
    r.svc.update({ thread: 'v41', title: 'v41 release', eta: 'today 17:00' }, { paneId: 'isaac' })
    r.set(at(9, 0)); expect(await r.svc.digestTick()).toBe(1)
    expect(await r.svc.digestTick()).toBe(0)
    expect(r.digests[0]).toMatchObject({ runId: 'pulse-2026-10-07-0900', severity: 'info' })
    r.set(at(17, 30) + 3 * H); expect(await r.svc.digestTick()).toBe(1) // 20:30: the 17:30 slot, caught up
    r.set(at(17, 30, 8) + 7 * H); expect(await r.svc.digestTick()).toBe(0) // too late for the 17:30 slot of the 8th
  })
  it('an ask older than 12 h makes it bad (the one case it pops)', async () => {
    const r = rig({ now: at(8, 0) })
    r.svc.update({ thread: 'pilot', title: 'Pilot' }, { paneId: 'isaac' })
    r.asks.push({ title: 'Pilot pricing', at: at(18, 0, 6) })
    r.set(at(9, 0)); await r.svc.digestTick()
    expect(r.digests[0]!.severity).toBe('bad')
  })
})

// 360 r2: the Codex final review's probes (the agent, verifier360-service.test.ts), adopted, plus the lane feed and digest asks.
describe('r2 · review findings', () => {
  it('F1: a pane moved to another project can no longer ack, link or update the old project\'s thread', async () => {
    const r = rig({ lead: null })
    r.svc.update({ thread: 'x', title: 'X' }, { paneId: 'isaac' })
    r.liveness.set('isaac', { exists: false, archived: false, exited: false, state: 'unknown', lastOutputAt: null, transcriptAt: null, turnStartedAt: null, progressAt: null, parked: null })
    await r.svc.tick()
    r.panes.get('isaac')!.projectId = 'roboshop'
    expect(r.svc.ack('bb', 'x', { paneId: 'isaac', projectId: 'bb' }).ok).toBe(false)
    expect(r.svc.link('bb', 'x', { ask: { kind: 'judge', id: 'foreign-card' } }, 'isaac')).toBe(false)
    expect(r.svc.get('bb', 'x')!.asks).toEqual([])
  })
  it('F1: owners and helpers must belong to the thread\'s project', () => {
    const r = rig()
    expect(r.svc.update({ thread: 'y', title: 'Y', owner: 'other' }, { paneId: 'lead' })).toMatchObject({ ok: false, code: 'bad-input' })
    const h = r.svc.update({ thread: 'z', title: 'Z', helpers: ['other'] }, { paneId: 'isaac' })
    expect(h.ok && h.thread.helpers).toEqual([])
    expect(h.ok && h.warnings[0]).toMatch(/another project/)
  })
  it.each(['paused', 'done'] as const)('F2: the agent setting %s resolves the open founder item at once', async (state) => {
    const r = rig({ lead: null })
    r.svc.update({ thread: 'x', title: 'X' }, { paneId: 'isaac' })
    r.liveness.set('isaac', { exists: false, archived: false, exited: false, state: 'unknown', lastOutputAt: null, transcriptAt: null, turnStartedAt: null, progressAt: null, parked: null })
    await r.svc.tick()
    expect(r.escalations).toHaveLength(1)
    expect(r.svc.update({ thread: 'x', state }, { paneId: 'isaac' }).ok).toBe(true)
    expect(r.resolved).toEqual(['key:x:owner-gone'])
    await r.svc.tick()
    expect(r.resolved).toEqual(['key:x:owner-gone'])
  })
  it('F3: completed history is bounded (newest 100 done, 30 days, 20 events each); open threads untouched', () => {
    const r = rig()
    r.svc.update({ thread: 'open', title: 'Open' }, { paneId: 'isaac' })
    for (let i = 0; i < 1000; i++) { r.set(r.now + 1000); r.svc.update({ thread: `done-${i}`, title: 'Completed fixture', state: 'done' }, { paneId: 'isaac' }) }
    const ts = r.svc.list('bb')
    expect(ts.filter((t) => t.state === 'done')).toHaveLength(100)
    expect(ts.some((t) => t.id === 'done-999') && !ts.some((t) => t.id === 'done-0')).toBe(true)
    expect(ts.find((t) => t.id === 'open')).toBeTruthy()
    expect(JSON.stringify(r.store.data.get('bb')).length).toBeLessThan(200_000)
    r.set(r.now + 31 * 24 * H); r.svc.update({ thread: 'open', next: 'later' }, { paneId: 'isaac' })
    expect(r.svc.list('bb').map((t) => t.id)).toEqual(['open'])
  })
  it('F6: creating a blocked thread requires its blocker; nothing is stored', () => {
    const r = rig()
    expect(r.svc.update({ thread: 'blocked-new', title: 'Blocked', state: 'blocked' }, { paneId: 'isaac' })).toMatchObject({ ok: false, code: 'bad-input' })
    expect(r.svc.get('bb', 'blocked-new')).toBeNull()
    expect(r.svc.update({ thread: 'blocked-ok', title: 'Blocked', state: 'blocked', blockedOn: 'DNS' }, { paneId: 'isaac' }).ok).toBe(true)
  })
  it('lane transitions feed the thread that links the lane (state + one timeline line per change)', () => {
    const r = rig()
    r.svc.update({ thread: 'v41', title: 'v41', lane: '41/peppol' }, { paneId: 'isaac' })
    r.svc.laneChanged({ id: '41/peppol', project: 'bb', state: 'reviewing' })
    r.svc.laneChanged({ id: '41/peppol', project: 'bb', state: 'reviewing' })
    r.svc.laneChanged({ id: '41/peppol', project: 'bb', state: 'passed' })
    r.svc.laneChanged({ id: 'other', project: 'bb', state: 'passed' })
    const t = r.svc.get('bb', 'v41')!
    expect(t.laneStates).toEqual({ '41/peppol': 'passed' })
    expect(t.events.filter((e) => e.source === 'lane').map((e) => e.text)).toEqual(['Lane 41/peppol: passed', 'Lane 41/peppol: reviewing'])
  })
  it('the digest counts Pulse\'s own open founder items as asks (old ones make it bad)', async () => {
    const r = rig({ now: at(8, 0), lead: null })
    r.svc.update({ thread: 'x', title: 'X' }, { paneId: 'isaac' })
    r.liveness.set('isaac', { exists: false, archived: false, exited: false, state: 'unknown', lastOutputAt: null, transcriptAt: null, turnStartedAt: null, progressAt: null, parked: null })
    r.set(at(8, 1)); await r.svc.tick()
    r.set(at(9, 0)); await r.svc.digestTick()
    expect(r.digests[0]!.lines.find((l) => l[0] === 'For you')?.[1]).toContain('X')
  })
})

// 694 lane 1 (tmp/next191/694-pulse-review/BRIEF-1.md): an ack that holds across a flap, folds, old files.
describe('694 · stall rules v2 (service)', () => {
  const working = (r: ReturnType<typeof rig>, pane: string, progressAt: number) => r.liveness.set(pane, { exists: true, archived: false, exited: false, state: 'working', turnStartedAt: null, progressAt, lastOutputAt: progressAt, transcriptAt: progressAt, parked: null })
  const gone: PaneLiveness = { exists: false, archived: false, exited: false, state: 'unknown', lastOutputAt: null, transcriptAt: null, turnStartedAt: null, progressAt: null, parked: null }
  const leadLines = (r: ReturnType<typeof rig>) => r.sent.filter((s) => s.to === 'lead').map((s) => s.text)
  const openEpisodes = (r: ReturnType<typeof rig>, thread: string) => Object.values(r.store.data.get('bb')!.episodes).filter((e) => e.threadKey === thread && e.recoveredAt == null)
  const step = async (r: ReturnType<typeof rig>, t: number) => { r.set(t); return r.svc.tick() }

  it('flap: stall, ack, recover, the same kind again inside the lease: no lead line, no founder item, the ack kept and not extended', async () => {
    const r = rig({ now: at(10, 0) })
    r.svc.update({ thread: '591', title: '#591' }, { paneId: 'isaac' })
    working(r, 'isaac', at(10, 0))
    await step(r, at(10, 21))
    expect(leadLines(r)).toHaveLength(1)
    r.set(at(10, 22)); expect(r.svc.ack('bb', '591', { paneId: 'lead' }).ok).toBe(true)
    working(r, 'isaac', at(10, 30)); await step(r, at(10, 31))
    expect(r.svc.get('bb', '591')!.stall).toBeNull()
    await step(r, at(10, 52))
    expect(r.svc.get('bb', '591')!.stall?.kind).toBe('hung-turn')
    await step(r, at(11, 23)); await step(r, at(12, 0))
    expect(leadLines(r)).toHaveLength(1)
    expect(r.escalations).toHaveLength(0)
    expect(openEpisodes(r, '591')).toEqual([expect.objectContaining({ kind: 'hung-turn', ackedBy: 'BigLead', ackedUntil: at(12, 22) })])
    // The lease is the lead's two hours, not more: the founder hears of the red stall still open when it ends.
    await step(r, at(12, 23))
    expect(r.escalations).toEqual([{ thread: '591', kind: 'hung-turn', at: at(12, 23) }])
  })

  it('flap after the lease ends: the lead hears again (an ack does not live forever); no "recovered" line inside the lease', async () => {
    const r = rig({ now: at(10, 0) })
    r.svc.update({ thread: '591', title: '#591' }, { paneId: 'isaac' })
    working(r, 'isaac', at(10, 0)); await step(r, at(10, 21))
    r.set(at(10, 22)); r.svc.ack('bb', '591', { paneId: 'lead' })
    working(r, 'isaac', at(10, 30)); await step(r, at(10, 31))
    working(r, 'isaac', at(12, 10)); await step(r, at(12, 11))
    await step(r, at(12, 31))
    expect(leadLines(r).slice(1)).toEqual([expect.stringContaining('#591 (Isaac N.): Hung turn')])
    expect(openEpisodes(r, '591')).toEqual([expect.objectContaining({ kind: 'hung-turn', ackedBy: null, ackedUntil: null })])
  })

  it('guard: an ack is never carried to another stall kind or another thread', async () => {
    const r = rig({ now: at(10, 0) })
    r.svc.update({ thread: '591', title: '#591' }, { paneId: 'isaac' })
    r.svc.update({ thread: 'seo', title: 'SEO' }, { paneId: 'ana' })
    working(r, 'isaac', at(10, 0)); working(r, 'ana', at(10, 0)); await step(r, at(10, 21))
    r.set(at(10, 22)); r.svc.ack('bb', '591', { paneId: 'lead' })
    working(r, 'isaac', at(10, 30)); working(r, 'ana', at(10, 30)); await step(r, at(10, 31))
    r.liveness.set('isaac', gone); await step(r, at(10, 40))
    working(r, 'ana', at(10, 30)); await step(r, at(10, 52))
    // SEO was never acked: its recovery is still told; #591's (acked) is not.
    expect(leadLines(r).slice(1)).toEqual([expect.stringMatching(/: SEO: recovered\./), expect.stringContaining('#591 (Isaac N.): Owner pane closed'), expect.stringContaining('SEO (Ana Z.): Hung turn')])
    expect(openEpisodes(r, '591')).toEqual([expect.objectContaining({ kind: 'owner-gone', ackedBy: null })])
    expect(openEpisodes(r, 'seo')).toEqual([expect.objectContaining({ kind: 'hung-turn', ackedBy: null })])
  })

  it('fold: 48 h with nobody on it pauses the thread with one event and one lead line; the next tick adds nothing', async () => {
    const r = rig({ now: at(10, 0, 5) })
    r.svc.update({ thread: 'old', title: 'Old release', eta: 'today 12:00' }, { paneId: 'isaac' })
    // Isaac holds a second open thread and is busy (default liveness: output a minute ago): that is not life on "old".
    r.svc.update({ thread: 'fresh', title: 'Fresh' }, { paneId: 'isaac' })
    await step(r, at(13, 0, 6))
    expect(r.svc.get('bb', 'old')!.stall?.kind).toBe('late')
    expect(leadLines(r)).toHaveLength(1)
    const before = r.svc.get('bb', 'old')!.events.length
    expect(await step(r, at(10, 1, 7))).toEqual({ leadLines: 1, escalated: 0 })
    const t = r.svc.get('bb', 'old')!
    expect(t).toMatchObject({ state: 'paused', stall: null, stateSince: at(10, 1, 7) })
    expect(t.events).toHaveLength(before + 1)
    expect(t.events[0]).toMatchObject({ source: 'hw', text: 'Folded after 48 h with nobody on it' })
    expect(leadLines(r)[1]).toContain('Old release (Isaac N.): folded after 48 h with nobody on it')
    expect(await step(r, at(10, 2, 7))).toEqual({ leadLines: 0, escalated: 0 })
    expect(r.svc.get('bb', 'old')!.events).toHaveLength(before + 1)
    expect(r.svc.get('bb', 'fresh')!.state).toBe('working')
    expect(Object.keys(r.store.data.get('bb')!.episodes)).toEqual([])
  })

  it('guard: a fold resolves the founder\'s item; a live helper or an ack lease holds it off', async () => {
    const r = rig({ now: at(10, 0, 5), lead: null })
    r.svc.update({ thread: 'x', title: 'X' }, { paneId: 'isaac' })
    r.svc.update({ thread: 'h', title: 'H', eta: 'today 12:00', helpers: ['kip'] }, { paneId: 'ana' })
    r.liveness.set('isaac', gone)
    // Ana went quiet the day she opened "h"; only her helper Kip is seen at the fold.
    r.liveness.set('ana', { exists: true, archived: false, exited: false, state: 'idle', turnStartedAt: null, progressAt: at(10, 0, 5), lastOutputAt: at(10, 0, 5), transcriptAt: at(10, 0, 5), parked: null })
    await step(r, at(10, 1, 5))
    expect(r.escalations.map((e) => e.thread)).toEqual(['x'])
    working(r, 'kip', at(9, 55, 7)); await step(r, at(10, 1, 7))
    expect(r.svc.get('bb', 'x')!.state).toBe('paused')
    expect(r.resolved).toEqual(['key:x:owner-gone'])
    expect(r.svc.get('bb', 'h')).toMatchObject({ state: 'working', stall: { kind: 'late' } })
    const a = rig({ now: at(10, 0, 5) })
    a.svc.update({ thread: 'x', title: 'X' }, { paneId: 'isaac' })
    a.liveness.set('isaac', gone)
    await step(a, at(9, 0, 7))
    a.set(at(9, 30, 7)); expect(a.svc.ack('bb', 'x', { paneId: 'lead' }).ok).toBe(true)
    await step(a, at(11, 0, 7))
    expect(a.svc.get('bb', 'x')!.state).toBe('working')
    await step(a, at(11, 31, 7))
    expect(a.svc.get('bb', 'x')!.state).toBe('paused')
  })

  it('rule 1 through the host port: an ask the host reports open holds late off; once it is answered, late returns', async () => {
    const r = rig({ now: at(10, 0) })
    let open = true
    r.ports.askOpen = (a) => a.kind === 'judge' && a.id === 'card-9' && open
    r.svc.update({ thread: 'v41', title: 'v41', eta: 'today 11:00' }, { paneId: 'isaac' })
    r.svc.link('bb', 'v41', { ask: { kind: 'judge', id: 'card-9' } }, 'isaac')
    await step(r, at(12, 0))
    expect(r.svc.get('bb', 'v41')!.stall).toBeNull()
    open = false; await step(r, at(12, 1))
    expect(r.svc.get('bb', 'v41')!.stall?.kind).toBe('late')
  })

  it('review: Pulse\'s own stall notice never counts as the human ask that silences a stall', async () => {
    const r = rig({ now: at(10, 0) })
    r.ports.askOpen = () => true
    r.svc.update({ thread: 'v41', title: 'v41', eta: 'today 11:00' }, { paneId: 'isaac' })
    r.svc.link('bb', 'v41', { ask: { kind: 'incident', id: 'pulse:bb:v41:late' } }, 'isaac')
    await step(r, at(12, 0))
    expect(r.svc.get('bb', 'v41')!.stall?.kind).toBe('late')
  })

  it('review (a): the open-thread count is taken once, at the start of the tick: siblings fold together in either order', async () => {
    for (const order of [['a', 'b'], ['b', 'a']]) {
      const r = rig({ now: at(10, 0, 5) })
      for (const id of order) r.svc.update({ thread: id, title: id.toUpperCase(), eta: 'today 12:00' }, { paneId: 'isaac' })
      await step(r, at(10, 1, 7))
      expect(['a', 'b'].map((id) => r.svc.get('bb', id)!.state)).toEqual(['paused', 'paused'])
      expect(leadLines(r)).toEqual([expect.stringMatching(/(A|B) \(Isaac N\.\): folded after 48 h with nobody on it · (B|A) \(Isaac N\.\): folded after 48 h/)])
    }
  })

  it('review (a): a sole owner that is monitoring keeps its thread open; with a second open thread it does not', async () => {
    const r = rig({ now: at(10, 0, 5) })
    r.svc.update({ thread: 'soak', title: 'Soak', eta: 'today 12:00' }, { paneId: 'isaac' })
    r.liveness.set('isaac', { exists: true, archived: false, exited: false, state: 'working', monitoring: true, turnStartedAt: null, progressAt: at(10, 0, 5), lastOutputAt: at(10, 0, 5), transcriptAt: at(10, 0, 5), parked: null })
    await step(r, at(10, 1, 7))
    expect(r.svc.get('bb', 'soak')).toMatchObject({ state: 'working', stall: { kind: 'silent' } })
    r.svc.update({ thread: 'other', title: 'Other' }, { paneId: 'isaac' })
    r.svc.update({ thread: 'soak', next: 'still soaking' }, { paneId: 'lead' })
    await step(r, at(10, 2, 9))
    expect(r.svc.get('bb', 'soak')!.state).toBe('paused')
  })

  it('review (a): a helper shared by two threads keeps both open while it is seen; both fold once it has been gone 48 h', async () => {
    const r = rig({ now: at(10, 0, 5) })
    r.svc.update({ thread: 'a', title: 'A', eta: 'today 12:00', helpers: ['kip'] }, { paneId: 'isaac' })
    r.svc.update({ thread: 'b', title: 'B', eta: 'today 12:00', helpers: ['kip'] }, { paneId: 'isaac' })
    working(r, 'kip', at(9, 50, 7)); await step(r, at(10, 1, 7))
    expect(['a', 'b'].map((id) => r.svc.get('bb', id)!.stall?.kind)).toEqual(['late', 'late'])
    await step(r, at(9, 51, 9))
    expect(['a', 'b'].map((id) => r.svc.get('bb', id)!.state)).toEqual(['paused', 'paused'])
  })

  it('r2: an unreadable ask store leaves the stall on the board and raises no new founder item until it is known', async () => {
    const r = rig({ now: at(10, 0), lead: null })
    let answer: boolean | 'unknown' = 'unknown'
    r.ports.askOpen = () => answer
    r.svc.update({ thread: 'x', title: 'X' }, { paneId: 'isaac' })
    r.svc.link('bb', 'x', { ask: { kind: 'judge', id: 'card-1' } }, 'isaac')
    r.liveness.set('isaac', gone)
    await step(r, at(10, 1))
    expect(r.svc.get('bb', 'x')!.stall?.kind).toBe('owner-gone')
    expect(r.escalations).toHaveLength(0)
    answer = false; await step(r, at(10, 2))
    expect(r.escalations).toEqual([{ thread: 'x', kind: 'owner-gone', at: at(10, 2) }])
  })

  it('r2: a recent thread report holds the fold; expectEvery 72 h widens the window', async () => {
    const r = rig({ now: at(10, 0, 5) })
    r.svc.update({ thread: 'a', title: 'A', eta: 'today 12:00' }, { paneId: 'isaac' })
    r.svc.update({ thread: 'slow', title: 'Slow', eta: 'today 12:00', expectEvery: '72h' }, { paneId: 'isaac' })
    r.svc.update({ thread: 'c', title: 'C' }, { paneId: 'isaac' }) // keeps Isaac on several open threads throughout
    r.set(at(9, 0, 7)); r.svc.update({ thread: 'a', note: 'still on it' }, { paneId: 'isaac' })
    const states = () => ['a', 'slow'].map((id) => r.svc.get('bb', id)!.state)
    await step(r, at(10, 1, 7)) // "slow" 48 h 1 min old; "a" reported 61 min ago
    expect(states()).toEqual(['working', 'working'])
    await step(r, at(9, 59, 8)) // "slow" at 71 h 59 min
    expect(states()).toEqual(['working', 'working'])
    await step(r, at(10, 1, 8)) // 72 h 1 min
    expect(states()).toEqual(['working', 'paused'])
    await step(r, at(9, 1, 9)) // "a": 48 h 1 min after its report
    expect(states()).toEqual(['paused', 'paused'])
  })

  it('r2: restart mid-episode: a held ack and a fold both survive, and the inherited ack still holds', async () => {
    const store = new MemoryPulseStore()
    const a = rig({ now: at(10, 0), store })
    a.svc.update({ thread: '591', title: '#591' }, { paneId: 'isaac' })
    working(a, 'isaac', at(10, 0)); await step(a, at(10, 21))
    a.set(at(10, 22)); a.svc.ack('bb', '591', { paneId: 'lead' })
    working(a, 'isaac', at(10, 30)); await step(a, at(10, 31))
    const b = rig({ now: at(10, 52), store })
    working(b, 'isaac', at(10, 30)); await b.svc.tick()
    expect(b.svc.get('bb', '591')!.stall?.kind).toBe('hung-turn')
    expect(leadLines(b)).toEqual([])
    await step(b, at(11, 30))
    expect(b.escalations).toEqual([])
    expect(openEpisodes(b, '591')).toEqual([expect.objectContaining({ ackedBy: 'BigLead', ackedUntil: at(12, 22) })])

    const c = rig({ now: at(10, 0, 5), store: new MemoryPulseStore() })
    c.svc.update({ thread: 'old', title: 'Old', eta: 'today 12:00' }, { paneId: 'isaac' })
    c.svc.update({ thread: 'fresh', title: 'Fresh' }, { paneId: 'isaac' })
    await step(c, at(10, 1, 7))
    const d = rig({ now: at(10, 2, 7), store: c.store })
    await d.svc.tick()
    expect(d.svc.get('bb', 'old')).toMatchObject({ state: 'paused', foldedAt: at(10, 1, 7), foldedFrom: 'working' })
    expect(leadLines(d)).toEqual([])
    d.set(at(11, 0, 7)); d.svc.update({ thread: 'old', next: 'back on it' }, { paneId: 'isaac' })
    expect(d.svc.get('bb', 'old')).toMatchObject({ state: 'working', foldedAt: null, stateSince: at(11, 0, 7) })
  })

  it('r2: a folded thread reopens in its prior state on an update, a new ask or a helper\'s progress', async () => {
    const r = rig({ now: at(10, 0, 5) })
    r.svc.update({ thread: 'u', title: 'U', state: 'blocked', blockedOn: 'DNS', eta: 'today 12:00' }, { paneId: 'isaac' })
    r.svc.update({ thread: 'k', title: 'K', eta: 'today 12:00' }, { paneId: 'isaac' })
    r.svc.update({ thread: 'h', title: 'H', eta: 'today 12:00', helpers: ['kip'] }, { paneId: 'isaac' })
    r.liveness.set('kip', { exists: true, archived: false, exited: false, state: 'idle', turnStartedAt: null, progressAt: at(10, 0, 5), lastOutputAt: at(10, 0, 5), transcriptAt: at(10, 0, 5), parked: null })
    await step(r, at(10, 1, 8))
    expect(['u', 'k', 'h'].map((id) => r.svc.get('bb', id)!.state)).toEqual(['paused', 'paused', 'paused'])
    r.set(at(11, 0, 8)); r.svc.update({ thread: 'u', note: 'DNS still pending' }, { paneId: 'lead' })
    expect(r.svc.get('bb', 'u')).toMatchObject({ state: 'blocked', blockedOn: 'DNS', foldedAt: null })
    r.svc.link('bb', 'k', { ask: { kind: 'judge', id: 'card-2' } }, 'isaac')
    expect(r.svc.get('bb', 'k')).toMatchObject({ state: 'working', foldedAt: null })
    working(r, 'kip', at(11, 5, 8)); await step(r, at(11, 6, 8))
    expect(r.svc.get('bb', 'h')).toMatchObject({ state: 'working', foldedAt: null })
    expect(r.svc.get('bb', 'h')!.events.map((e) => e.text)).toContain('Reopened (Working): Kip X. is on it')
    // A reopen is somebody acting on the thread: the next tick does not fold it straight back.
    await step(r, at(11, 7, 8))
    expect(['u', 'k', 'h'].map((id) => r.svc.get('bb', id)!.state)).toEqual(['blocked', 'working', 'working'])
  })

  it('r2: a pause set by an agent or the founder is never reopened by this rule', async () => {
    const r = rig({ now: at(10, 0, 5) })
    r.liveness.set('kip', { exists: true, archived: false, exited: false, state: 'idle', turnStartedAt: null, progressAt: at(10, 0, 5), lastOutputAt: at(10, 0, 5), transcriptAt: at(10, 0, 5), parked: null })
    r.svc.update({ thread: 'a', title: 'A', helpers: ['kip'] }, { paneId: 'isaac' })
    r.svc.update({ thread: 'a', state: 'paused' }, { paneId: 'isaac' })
    r.svc.update({ thread: 'b', title: 'B', eta: 'today 12:00', helpers: ['kip'] }, { paneId: 'isaac' })
    r.svc.update({ thread: 'c', title: 'C' }, { paneId: 'isaac' })
    await step(r, at(10, 1, 7))
    expect(r.svc.get('bb', 'b')!.state).toBe('paused')
    expect(r.svc.setState('bb', 'b', 'paused').ok).toBe(true) // the founder keeps the folded thread paused: now his pause
    working(r, 'kip', at(11, 0, 7)); await step(r, at(11, 1, 7))
    expect(['a', 'b'].map((id) => r.svc.get('bb', id)).map((t) => [t!.state, t!.foldedAt])).toEqual([['paused', null], ['paused', null]])
    r.set(at(12, 0, 7)); r.svc.update({ thread: 'a', note: 'parked on purpose' }, { paneId: 'isaac' })
    expect(r.svc.get('bb', 'a')!.state).toBe('paused')
  })

  it('episodes saved before 694 load with the new field defaulted, and a read writes nothing', async () => {
    const a = rig({ now: at(10, 0) })
    a.svc.update({ thread: 'x', title: 'X' }, { paneId: 'isaac' })
    a.liveness.set('isaac', gone)
    await step(a, at(10, 1))
    const old = structuredClone(a.store.data.get('bb')!)
    for (const e of Object.values(old.episodes)) delete (e as Partial<StallEpisode>).recoveredAt
    const dir = mkdtempSync(join(tmpdir(), 'pulse-694-'))
    try {
      const file = join(dir, 'bb.json')
      writeFileSync(file, JSON.stringify({ projectId: 'bb', ...old }))
      const bytes = readFileSync(file, 'utf8')
      const b = rig({ now: at(10, 32) })
      const svc = new PulseService({ ...b.ports, store: new FilePulseStore(dir) })
      expect(svc.list('bb').map((t) => t.id)).toEqual(['x'])
      expect(readFileSync(file, 'utf8')).toBe(bytes)
      b.liveness.set('isaac', gone)
      await svc.tick()
      expect(b.escalations).toHaveLength(1)
      const saved = JSON.parse(readFileSync(file, 'utf8')) as { episodes: Record<string, StallEpisode> }
      expect(Object.values(saved.episodes)).toEqual([expect.objectContaining({ kind: 'owner-gone', founderToldAt: at(10, 32), recoveredAt: null })])
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})

// Append this block to src/main/services/pulse/service.test.ts in a review checkout.
// 694 r1 review (tmp/reviews/694-pulse-stall-r1/service-probes.txt), adopted verbatim as RED for round 2.
describe('694 reviewer boundaries', () => {
  function start(state: 'working' | 'waiting-you' = 'working') {
    const r = rig({ now: at(9, 0, 5) })
    r.svc.update({ thread: 'x', title: 'Review fixture', state, eta: 'today 08:00' }, { paneId: 'isaac' })
    return r
  }
  function parked(r: ReturnType<typeof rig>, count: number, archived = false) {
    r.liveness.set('isaac', { exists: true, archived, exited: false, state: 'idle',
      transcriptAt: r.now, lastOutputAt: r.now, turnStartedAt: null, progressAt: r.now,
      parked: { count, oldestAt: r.now - 45 * MIN, draft: false } })
  }
  function link(r: ReturnType<typeof rig>, value: true | 'unknown') {
    r.ports.askOpen = () => value
    r.svc.link('bb', 'x', { ask: { kind: 'judge', id: 'review-card' } }, 'isaac')
  }
  it('keeps an open ask and a gone owner visible together at 49 hours', async () => {
    const r = start('waiting-you')
    link(r, true)
    r.liveness.set('isaac', { exists: false, archived: false, exited: false, state: 'unknown', progressAt: null, lastOutputAt: null, transcriptAt: null, turnStartedAt: null, parked: null })
    r.set(r.now + 49 * H)
    await r.svc.tick()
    expect(r.svc.get('bb', 'x')).toMatchObject({ state: 'waiting-you', stall: {kind: 'owner-gone'}, foldedAt: null })
  })
  it('keeps the board visible during an unknown ask reading in the self-report grace period', async () => {
    const r = start('waiting-you')
    link(r, 'unknown')
    r.set(r.now + 45 * MIN)
    await r.svc.tick()
    expect(r.svc.get('bb', 'x')?.stall?.kind).toBe('late')
  })
  it('rules out parked for an archived leaf whose last state reads idle', async () => {
    const r = start()
    parked(r, 2, true)
    await r.svc.tick()
    expect(r.svc.get('bb', 'x')?.stall?.kind).not.toBe('parked')
  })
  it('preserves the same-kind ack across a recovery followed by a change of tone', async () => {
    const r = start()
    r.svc.update({ thread: 'x', eta: '' }, { paneId: 'isaac' })
    parked(r, 2)
    await r.svc.tick()
    expect(r.svc.ack('bb', 'x', { paneId: 'lead' }).ok).toBe(true)
    const before = Object.values(r.store.data.get('bb')!.episodes)[0]!.ackedUntil
    r.liveness.clear()
    r.set(r.now + MIN)
    await r.svc.tick()
    parked(r, 7)
    r.set(r.now + MIN)
    await r.svc.tick()
    expect(Object.values(r.store.data.get('bb')!.episodes)[0]).toMatchObject({kind:'parked', tone:'red', ackedUntil:before})
    expect(r.sent.filter(x=>x.to === 'lead')).toHaveLength(1)
  })
  it('never escalates a persisted pre-694 red parked deadline on restart', async () => {
    const r = start()
    parked(r, 7)
    await r.svc.tick()
    const saved = r.store.data.get('bb')!
    const episode = Object.values(saved.episodes)[0]!
    expect(episode.kind).toBe('parked')
    episode.founderAt = episode.openedAt + 30 * MIN // pre-694 founderDeadline for red parked with a lead
    delete episode.recoveredAt
    r.set(r.now + 31 * MIN)
    const restarted = new PulseService(r.ports)
    await restarted.tick()
    expect(r.escalations).toEqual([])
  })
  it('a red parked queue alone does not trigger a bad founder digest', async () => {
    const r = start()
    parked(r, 7)
    await r.svc.tick()
    await r.svc.digestTick()
    expect(r.digests.filter(d => d.severity === 'bad')).toHaveLength(0)
  })
  it('keeps a folded overdue thread out of later due-today digests', async () => {
    const r = start()
    parked(r, 2)
    r.set(r.now + 72 * H)
    await r.svc.tick()
    expect(r.svc.get('bb', 'x')!.foldedAt).toBe(r.now)
    await r.svc.digestTick()
    expect(r.digests.flatMap(d => d.lines).filter(([label]) => label === 'Due today')).toEqual([])
  })
})
it('694 reviewer boundaries: closing a recovered episode clears its lease even when reopened before a tick', async () => {
  const r = rig({now: at(10, 0)})
  r.svc.update({thread:'x', title:'X'}, {paneId:'isaac'})
  const owner = {exists:false, archived:false, exited:false, state:'unknown' as const, lastOutputAt:null,
    progressAt:null, transcriptAt:null, turnStartedAt:null, parked:null}
  r.liveness.set('isaac', owner)
  await r.svc.tick()
  expect(r.svc.ack('bb','x',{paneId:'lead'}).ok).toBe(true)
  r.set(r.now + MIN)
  r.liveness.clear()
  await r.svc.tick()
  expect(r.svc.setState('bb','x','done').ok).toBe(true)
  expect(r.svc.setState('bb','x','working').ok).toBe(true)
  r.set(r.now + MIN)
  r.liveness.set('isaac', owner)
  await r.svc.tick()
  expect(Object.values(r.store.data.get('bb')!.episodes)[0]!.ackedUntil).toBeNull()
})

// 694 r2 review (tmp/reviews/694-pulse-stall-r2/service-probes.txt). The two link probes are verbatim. The parked one
// is seeded from a pre-694 episode record instead of importing the release346 service from a `prior/` checkout.
describe('694 round two integration', () => {
  it.each(['another pane', 'legacy retry'])('recognizes the open incident after %s reuses the id on one thread', async (mode) => {
    const r = rig({now: at(9)})
    const inputs = {thread: 'x', title: 'Release', helpers: ['ana'], eta: 'today 08:00'}
    const who = {paneId: 'isaac'}
    expect(r.svc.update(inputs, who).ok).toBe(true)
    const ask = {kind: 'incident' as const, id: 'approval'}
    expect(r.svc.link('bb', 'x', {ask}, 'isaac')).toBe(true)
    const thread = r.store.data.get('bb')!.threads.x!
    if (mode === 'legacy retry') delete thread.asks[0]!.paneId
    const currentAsker = mode === 'legacy retry' ? 'isaac' : 'ana'
    const svc = new PulseService(r.ports)
    r.ports.askOpen = a => a.kind === 'incident' && a.id === 'approval' && a.paneId === currentAsker
    expect(svc.link('bb', 'x', {ask}, currentAsker)).toBe(true)
    await svc.tick()
    expect(svc.get('bb', 'x')!.stall, JSON.stringify(svc.get('bb', 'x')!.asks)).toBeNull()
  })

  it('retires a parked founder item already sent before 694, and keeps it out of the digest\'s "For you"', async () => {
    const r = rig({ now: at(19, 0, 5), lead: null })
    r.svc.update({ thread: 'x', title: 'Parked only' }, { paneId: 'isaac' })
    const pile = () => r.liveness.set('isaac', { exists: true, archived: false, exited: false, state: 'idle', progressAt: r.now, lastOutputAt: r.now, transcriptAt: null, turnStartedAt: null, parked: { count: 7, oldestAt: at(18, 15, 5), draft: false } })
    pile(); await r.svc.tick()
    // The record release346 left: a red parked episode its founder deadline already sent (no 694 fields).
    const saved = r.store.data.get('bb')!
    const e = Object.values(saved.episodes)[0]!
    expect(e.kind).toBe('parked')
    Object.assign(e, { founderAt: e.openedAt, founderToldAt: e.openedAt, attentionKey: 'key:x:parked' })
    delete (e as Partial<StallEpisode>).recoveredAt
    r.set(at(9, 0, 6)); pile()
    const candidate = new PulseService(r.ports)
    await candidate.tick()
    await candidate.digestTick()
    expect(r.resolved).toContain('key:x:parked')
    expect(r.escalations).toEqual([])
    expect(r.digests).toHaveLength(1)
    expect(r.digests[0]!.severity).toBe('info')
    expect(r.digests[0]!.lines.some(([label]) => label === 'For you')).toBe(false)
  })
})

// 694 r3 review (tmp/reviews/694-pulse-stall-r3/boundary-probes.txt). The first probe is verbatim; the second is seeded
// from a pre-694 episode record instead of importing the release346 service from a `prior/` checkout.
describe('694 round three boundary checks', () => {
  it('reopens an auto-fold when the owner raises a fresh incident using a helper’s legacy ref', async () => {
    const r = rig({now: at(9, 0, 2)})
    const ask = {kind:'incident' as const, id:'approval'}
    r.svc.update({thread:'x', title:'Release', helpers:['ana'], eta:'today 08:00'}, {paneId:'isaac'})
    expect(r.svc.link('bb','x',{ask},'ana')).toBe(true)
    delete r.store.data.get('bb')!.threads.x!.asks[0]!.paneId // actual shape before lane 694
    r.ports.liveness = () => ({exists:true, archived:false, exited:false, state:'idle', progressAt:null, transcriptAt:null, lastOutputAt:null, turnStartedAt:null, parked:null})
    r.ports.askOpen = a => a.paneId === 'isaac' // the helper's old incident was closed
    const svc = new PulseService(r.ports)
    r.set(r.now + 49 * H)
    await svc.tick()
    expect(svc.get('bb','x')!.foldedAt).toBe(r.now)
    r.set(r.now + MIN)
    expect(svc.link('bb','x',{ask},'isaac')).toBe(true)
    await svc.tick()
    expect(svc.get('bb','x')!.asks.some(a => a.paneId === 'isaac' && r.ports.askOpen!(a) === true)).toBe(true)
    expect(svc.get('bb','x')).toMatchObject({state:'working', foldedAt:null})
  })

  it('a manual pause stays paused when a known pane claims a legacy link', async () => {
    const r = rig({ now: at(9, 0, 2) })
    const ask = { kind: 'incident' as const, id: 'approval' }
    r.svc.update({ thread: 'x', title: 'Release', helpers: ['ana'] }, { paneId: 'isaac' })
    expect(r.svc.link('bb', 'x', { ask }, 'ana')).toBe(true)
    delete r.store.data.get('bb')!.threads.x!.asks[0]!.paneId
    const svc = new PulseService(r.ports)
    expect(svc.setState('bb', 'x', 'paused').ok).toBe(true)
    expect(svc.link('bb', 'x', { ask }, 'isaac')).toBe(true)
    expect(svc.get('bb', 'x')).toMatchObject({ state: 'paused', foldedAt: null })
  })

  it('can retry a parked notice retirement after the resolver throws once (seeded pre-694 record)', async () => {
    const r = rig({ now: at(19, 0, 5), lead: null })
    r.svc.update({ thread: 'x', title: 'Parked' }, { paneId: 'isaac' })
    r.liveness.set('isaac', { exists: true, archived: false, exited: false, state: 'idle', progressAt: r.now, lastOutputAt: r.now, transcriptAt: null, turnStartedAt: null, parked: { count: 7, oldestAt: r.now - 45 * MIN, draft: false } })
    await r.svc.tick()
    const e = Object.values(r.store.data.get('bb')!.episodes)[0]!
    Object.assign(e, { founderAt: e.openedAt, founderToldAt: e.openedAt, attentionKey: 'key:x:parked' })
    delete (e as Partial<StallEpisode>).recoveredAt
    let attempts = 0
    r.ports.resolveEscalation = (k) => { if (++attempts === 1) throw new Error('notice delivery interrupted'); r.resolved.push(k) }
    const svc = new PulseService(r.ports)
    await svc.tick()
    expect(r.resolved).toEqual([])
    await new PulseService(r.ports).tick()
    expect(r.resolved).toEqual(['key:x:parked'])
    expect(Object.values(r.store.data.get('bb')!.episodes)[0]!.attentionKey).toBeNull()
  })
})

// 694 r3 audit (the PM's ask): every place that folds, unfolds, clears a founder key or marks something sent, checked for
// "written before the side effect succeeded" and "reopen skipped on one path".
describe('694 r3 audit', () => {
  const gone: PaneLiveness = { exists: false, archived: false, exited: false, state: 'unknown', lastOutputAt: null, transcriptAt: null, turnStartedAt: null, progressAt: null, parked: null }
  /** The notice store refuses every resolve while `down` (as many attempts as the service makes); then it works. */
  const outage = (r: ReturnType<typeof rig>) => { const o = { down: true }; r.ports.resolveEscalation = (k) => { if (o.down) throw new Error('notice store busy'); r.resolved.push(k) }; return o }
  const episodes = (r: ReturnType<typeof rig>) => Object.values(r.store.data.get('bb')!.episodes)

  it('a recovery whose founder item cannot be resolved keeps the key and retries it at the next tick', async () => {
    const r = rig({ now: at(10, 0), lead: null })
    r.svc.update({ thread: 'x', title: 'X' }, { paneId: 'isaac' })
    r.liveness.set('isaac', gone); r.set(at(10, 1)); await r.svc.tick()
    expect(r.escalations).toHaveLength(1)
    const store = outage(r); r.liveness.delete('isaac'); r.set(at(10, 2)); await r.svc.tick()
    expect(r.svc.get('bb', 'x')!.stall).toBeNull()
    expect(r.resolved).toEqual([])
    expect(episodes(r)).toEqual([expect.objectContaining({ attentionKey: 'key:x:owner-gone', ackedUntil: null })])
    store.down = false; r.set(at(10, 3)); await r.svc.tick()
    expect(r.resolved).toEqual(['key:x:owner-gone'])
    expect(episodes(r)).toEqual([])
  })

  it('a fold whose founder item cannot be resolved still folds, and the key is retried until it is', async () => {
    const r = rig({ now: at(10, 0, 5), lead: null })
    r.svc.update({ thread: 'x', title: 'X' }, { paneId: 'isaac' })
    r.liveness.set('isaac', gone); r.set(at(10, 1, 5)); await r.svc.tick()
    const store = outage(r); r.set(at(10, 2, 7)); await r.svc.tick()
    expect(r.svc.get('bb', 'x')).toMatchObject({ state: 'paused', foldedAt: at(10, 2, 7) })
    expect(r.resolved).toEqual([])
    r.set(at(10, 3, 7)); await r.svc.tick()
    expect(r.resolved).toEqual([])
    expect(episodes(r)).toEqual([expect.objectContaining({ attentionKey: 'key:x:owner-gone' })])
    store.down = false; r.set(at(10, 4, 7)); await r.svc.tick()
    expect(r.resolved).toEqual(['key:x:owner-gone'])
    expect(episodes(r)).toEqual([])
  })

  it('a founder escalation that throws is not marked as told; the next tick sends it, once', async () => {
    const r = rig({ now: at(10, 0), lead: null })
    const real = r.ports.escalate
    let n = 0
    r.ports.escalate = (t, e, o) => { if (++n === 1) throw new Error('toast window gone'); return real(t, e, o) }
    r.svc.update({ thread: 'x', title: 'X' }, { paneId: 'isaac' })
    r.liveness.set('isaac', gone); r.set(at(10, 1)); expect(await r.svc.tick()).toEqual({ leadLines: 0, escalated: 0 })
    expect(episodes(r)).toEqual([expect.objectContaining({ founderToldAt: null, attentionKey: null })])
    r.set(at(10, 2)); expect(await r.svc.tick()).toEqual({ leadLines: 0, escalated: 1 })
    r.set(at(10, 3)); expect(await r.svc.tick()).toEqual({ leadLines: 0, escalated: 0 })
    expect(r.escalations).toEqual([{ thread: 'x', kind: 'owner-gone', at: at(10, 2) }])
    expect(r.svc.get('bb', 'x')!.events.filter((e) => e.text.startsWith('Needs you'))).toHaveLength(1)
  })

  it('closing a thread whose founder item cannot be resolved yet leaves no lease behind for reopened work', async () => {
    const r = rig({ now: at(10, 0), lead: null })
    r.svc.update({ thread: 'x', title: 'X' }, { paneId: 'isaac' })
    r.liveness.set('isaac', gone); r.set(at(10, 1)); await r.svc.tick()
    expect(r.svc.ack('bb', 'x', { paneId: null }).ok).toBe(true)
    const store = outage(r)
    expect(r.svc.setState('bb', 'x', 'done').ok).toBe(true)
    expect(r.svc.setState('bb', 'x', 'working').ok).toBe(true)
    store.down = false; r.set(at(10, 2)); await r.svc.tick()
    const open = episodes(r).filter((e) => e.recoveredAt == null)
    expect(open).toEqual([expect.objectContaining({ kind: 'owner-gone', ackedBy: null, ackedUntil: null })])
    expect(r.resolved).toEqual(['key:x:owner-gone'])
  })

  it('the same asker raising its incident id again reopens a folded thread', async () => {
    const r = rig({ now: at(9, 0, 2) })
    const ask = { kind: 'incident' as const, id: 'approval' }
    r.svc.update({ thread: 'x', title: 'Release', eta: 'today 08:00' }, { paneId: 'isaac' })
    r.svc.update({ thread: 'y', title: 'Other' }, { paneId: 'isaac' })
    expect(r.svc.link('bb', 'x', { ask }, 'isaac')).toBe(true)
    r.set(r.now + 49 * H); await r.svc.tick()
    expect(r.svc.get('bb', 'x')!.state).toBe('paused')
    r.set(r.now + MIN)
    expect(r.svc.link('bb', 'x', { ask }, 'isaac')).toBe(true)
    expect(r.svc.get('bb', 'x')).toMatchObject({ state: 'working', foldedAt: null })
    expect(r.svc.get('bb', 'x')!.asks).toHaveLength(1)
  })
})
