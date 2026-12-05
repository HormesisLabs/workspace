import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { __setSurfaceStorePathsForTest, getSurface, listSurfaces, markSurfaceSeen, publishSurface, setSurfacePrimary, SurfaceError, updateSurface, upsertJudgeSurface } from './surface-store'
import { ArtifactError, type ArtifactScope } from './artifact-snapshot'
import { getViewer, listViewers, registerViewer } from './viewer-registry'
import { BUILTIN_VIEWERS, canUpdateFrom, fillTemplate, normalizePublish, normalizeRegister, primarySurface, unseenByPane, type ViewerDef } from '../../shared/surfaces'
import type { AgentProvenance } from '../../shared/judge'

const prov = (over: Partial<AgentProvenance> = {}): AgentProvenance => ({
  paneId: 'pane-1', sessionId: 's1', tabId: 't1', agentName: 'Nora D.', provider: 'claude', group: 'Release', projectId: 'hw', projectName: 'HormesisWorkspace',
  runId: null, nodeId: null, cwd: '/w', git: { branch: 'main', head: 'abc', dirty: false }, ...over,
})
const V = (id: string): ViewerDef => BUILTIN_VIEWERS.find(v => v.id === id)!

describe('surface-store', () => {
  let dir: string, repo: string, userData: string, scope: ArtifactScope
  const ud = () => userData
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'hw-surf-'))
    repo = join(dir, 'repo'); userData = join(dir, 'ud')
    mkdirSync(join(repo, 'docs', 'releases'), { recursive: true }); mkdirSync(userData)
    writeFileSync(join(repo, 'docs', 'releases', 'founder.147.md'), '# founder.147\n\n- typing-latency-3')
    writeFileSync(join(repo, 'shot.png'), 'PNG')
    __setSurfaceStorePathsForTest(join(userData, 'surfaces.json'), join(userData, 'surfaces'))
    scope = { roots: [repo], home: join(dir, 'home'), userData }
  })
  afterEach(() => { __setSurfaceStorePathsForTest(null, null); rmSync(dir, { recursive: true, force: true }) })

  const pub = (over: Partial<Parameters<typeof publishSurface>[1]> = {}) => publishSurface(ud, {
    viewer: V('release-notes'), title: 'founder.147', file: join(repo, 'docs', 'releases', 'founder.147.md'), pair: null, live: false, primary: false,
    key: 'release-notes', supersedes: null, provenance: prov(), scope, now: '2026-09-15T18:34:00.000Z', ...over,
  })

  it('snapshots the file under the surface\'s v1 folder and records its format', () => {
    const { surface } = pub()
    expect(surface.content.file?.format).toBe('md')
    expect(surface.content.file?.snapshot.startsWith(join(userData, 'surfaces', surface.id, 'v1'))).toBe(true)
    expect(readFileSync(surface.content.file!.snapshot, 'utf8')).toContain('typing-latency-3')
    expect(surface.kind).toBe('document')
    expect(surface.seenAt).toBeNull()
  })

  it('refuses a file outside the agent\'s roots and writes nothing', () => {
    const outside = join(dir, 'elsewhere.md'); writeFileSync(outside, 'x')
    expect(() => pub({ file: outside })).toThrow(ArtifactError)
    expect(existsSync(join(userData, 'surfaces.json'))).toBe(false)
  })

  it('same key from the same agent = v2 that supersedes v1; v1 stays for history', () => {
    const v1 = pub().surface
    const { surface: v2, superseded } = pub({ now: '2026-09-15T19:00:00.000Z' })
    expect(v2.version).toBe(2)
    expect(v2.supersedes).toBe(v1.id)
    expect(superseded.map(s => s.id)).toEqual([v1.id])
    expect(getSurface(ud, v1.id)!.supersededBy).toBe(v2.id)
    expect(listSurfaces(ud, { paneId: 'pane-1' }).map(s => s.id)).toEqual([v2.id])
    expect(listSurfaces(ud, { paneId: 'pane-1', all: true }).length).toBe(2)
  })

  it('same key from another agent is a different surface', () => {
    pub()
    const { surface, superseded } = pub({ provenance: prov({ paneId: 'pane-2' }) })
    expect(surface.version).toBe(1)
    expect(superseded).toEqual([])
  })

  it('explicit supersedes must exist and belong to the same agent', () => {
    expect(() => pub({ supersedes: 'nope' })).toThrow(SurfaceError)
    const other = pub({ provenance: prov({ paneId: 'pane-2' }), key: null }).surface
    expect(() => pub({ supersedes: other.id, key: null })).toThrow(/another agent/)
  })

  it('primary: pinning unpins the agent\'s others; a new version inherits the pin', () => {
    const a = pub({ key: 'a', primary: true }).surface
    const b = pub({ key: 'b', title: 'other' }).surface
    expect(getSurface(ud, a.id)!.primary).toBe(true)
    setSurfacePrimary(ud, b.id, true)
    expect(getSurface(ud, a.id)!.primary).toBe(false)
    expect(getSurface(ud, b.id)!.primary).toBe(true)
    const b2 = pub({ key: 'b', title: 'other v2' }).surface
    expect(b2.primary).toBe(true)
    expect(getSurface(ud, b.id)!.primary).toBe(false)
    expect(primarySurface(listSurfaces(ud, { paneId: 'pane-1' }))?.id).toBe(b2.id)
  })

  it('update keeps history (bounded), bumps the version, resets seen, and refuses a superseded surface', () => {
    const live = pub({ viewer: V('queue'), key: 'queue', title: 'Queue', file: null, data: { depth: 3 }, live: true }).surface
    markSurfaceSeen(ud, live.id, 't')
    const u = updateSurface(ud, live.id, { data: { depth: 5 }, file: null, pair: null }, scope, '2026-09-15T19:01:00.000Z')
    expect(u.version).toBe(2)
    expect(u.content.data).toEqual({ depth: 5 })
    expect(u.history.map(h => h.content.data)).toEqual([{ depth: 3 }])
    expect(u.seenAt).toBeNull()
    for (let i = 0; i < 30; i++) updateSurface(ud, live.id, { data: { depth: i }, file: null, pair: null }, scope, 't')
    expect(getSurface(ud, live.id)!.history.length).toBe(20)
    const v1 = pub().surface; pub()
    expect(() => updateSurface(ud, v1.id, { data: {}, file: null, pair: null }, scope, 't')).toThrow(/superseded/)
  })

  it('update re-snapshots a file under v<n> and keeps data the update did not send', () => {
    const s = pub({ data: { note: 'x' } }).surface
    writeFileSync(join(repo, 'docs', 'releases', 'founder.147.md'), '# founder.147 (amended)')
    const u = updateSurface(ud, s.id, { file: join(repo, 'docs', 'releases', 'founder.147.md'), pair: null }, scope, 't')
    expect(u.content.file?.snapshot).toContain(`${s.id}/v2`)
    expect(readFileSync(u.content.file!.snapshot, 'utf8')).toContain('amended')
    expect(u.content.data).toEqual({ note: 'x' })
    expect(readFileSync(u.history[0].content.file!.snapshot, 'utf8')).toContain('typing-latency-3')
  })

  it('unseen counts per pane ignore superseded and seen surfaces', () => {
    const a = pub({ key: 'a' }).surface
    pub({ key: 'b', title: 'b' })
    pub({ key: 'b', title: 'b2' })
    markSurfaceSeen(ud, a.id, 't')
    expect(unseenByPane(listSurfaces(ud, { all: true }))).toEqual({ 'pane-1': 1 })
  })

  it('judge cards appear as interactive surfaces, idempotently, seen once decided', () => {
    const card = { id: 'c1', title: 'Export menu', question: 'Approve?', provenance: prov(), createdAt: 't0', state: 'pending', supersededBy: null }
    const s1 = upsertJudgeSurface(ud, card, 't1')
    const s2 = upsertJudgeSurface(ud, { ...card, state: 'approved' }, 't2')
    expect(s1.id).toBe(s2.id)
    expect(s2.viewer).toBe('judge')
    expect(s2.judgeCardId).toBe('c1')
    expect(s2.seenAt).toBe('t2')
    expect(listSurfaces(ud, { paneId: 'pane-1' }).length).toBe(1)
  })

  it('survives a reload', () => {
    const { surface } = pub()
    __setSurfaceStorePathsForTest(join(userData, 'surfaces.json'), join(userData, 'surfaces'))
    expect(getSurface(ud, surface.id)!.title).toBe('founder.147')
  })
})

describe('viewer-registry', () => {
  let dir: string, repo: string, userData: string
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'hw-view-')); repo = join(dir, 'repo'); userData = join(dir, 'ud'); mkdirSync(repo); mkdirSync(userData) })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('lists built-ins, then global and project viewers; project wins the same id', () => {
    expect(listViewers(userData, null).map(v => v.id)).toEqual(BUILTIN_VIEWERS.map(v => v.id))
    const g = registerViewer(userData, null, { id: 'verdict-card', title: 'Verdict card', kind: 'document', format: 'md', template: '# {{verdict}}', scope: 'global' }, 't')
    expect(g.ok && g.created).toBe(true)
    expect(g.ok && g.viewer.template?.path).toBe(join(userData, 'viewers', 'verdict-card', 'template.md'))
    const p = registerViewer(userData, { id: 'hw', path: repo }, { id: 'verdict-card', title: 'Project verdict', kind: 'document', format: 'html', template: '<b>{{verdict}}</b>', css: 'b{color:red}' }, 't')
    expect(p.ok && p.viewer.scope).toBe('project')
    expect(existsSync(join(repo, '.hormesis', 'viewers', 'verdict-card', 'viewer.json'))).toBe(true)
    expect(existsSync(join(repo, '.hormesis', 'viewers', 'verdict-card', 'style.css'))).toBe(true)
    expect(getViewer(userData, { id: 'hw', path: repo }, 'verdict-card')?.title).toBe('Project verdict')
    expect(getViewer(userData, { id: 'other', path: null }, 'verdict-card')?.title).toBe('Verdict card')
  })
  it('refuses built-in ids, bad ids and a project viewer without a project folder', () => {
    expect(registerViewer(userData, null, { id: 'document', title: 'x', kind: 'document', format: 'md', template: 'x' }, 't')).toMatchObject({ ok: false })
    expect(registerViewer(userData, null, { id: 'Bad Id', title: 'x', kind: 'document', format: 'md', template: 'x' }, 't')).toMatchObject({ ok: false })
    expect(registerViewer(userData, null, { id: 'fine', title: 'x', kind: 'document', format: 'md', template: 'x' }, 't')).toMatchObject({ ok: false, error: expect.stringContaining('project') })
  })
  it('re-registering keeps createdAt and reports created: false', () => {
    registerViewer(userData, null, { id: 'v1', title: 'a', kind: 'live', format: 'html', template: 'a', scope: 'global' }, 't1')
    const r = registerViewer(userData, null, { id: 'v1', title: 'b', kind: 'live', format: 'html', template: 'b', scope: 'global' }, 't2')
    expect(r.ok && r.created).toBe(false)
    expect(JSON.parse(readFileSync(join(userData, 'viewers', 'v1', 'viewer.json'), 'utf8')).createdAt).toBe('t1')
  })
})

describe('shared surfaces contract', () => {
  it('normalizePublish enforces what each viewer needs', () => {
    expect(normalizePublish({ viewer: 'nope', title: 't' }, undefined)).toMatchObject({ ok: false, error: expect.stringContaining('unknown viewer') })
    expect(normalizePublish({ viewer: 'media', title: 't', data: {} }, V('media'))).toMatchObject({ ok: false })
    expect(normalizePublish({ viewer: 'table', title: 't', data: { rows: [] } }, V('table'))).toMatchObject({ ok: false })
    expect(normalizePublish({ viewer: 'table', title: 't', data: { columns: ['a'], rows: [[1]] } }, V('table'))).toMatchObject({ ok: true })
    expect(normalizePublish({ viewer: 'live', title: 't', data: { x: 1 } }, V('live'))).toMatchObject({ ok: true, value: { live: true } })
    expect(normalizePublish({ viewer: 'judge', title: 't', data: {} }, V('judge'))).toMatchObject({ ok: false })
    expect(normalizePublish({ viewer: 'document', title: 't' }, V('document'))).toMatchObject({ ok: false, error: expect.stringContaining('file') })
  })
  it('normalizeRegister validates ids, kinds and templates', () => {
    expect(normalizeRegister({ id: 'ok-id', title: 't', kind: 'document', format: 'md', template: '# x' })).toMatchObject({ ok: true, value: { scope: 'project' } })
    expect(normalizeRegister({ id: 'ok-id', title: 't', kind: 'video', format: 'md', template: '# x' })).toMatchObject({ ok: false })
    expect(normalizeRegister({ id: 'ok-id', title: 't', kind: 'document', format: 'pdf', template: '# x' })).toMatchObject({ ok: false })
  })
  it('fillTemplate substitutes nested fields and escapes through the given function', () => {
    expect(fillTemplate('Hi {{who.name}} ({{n}}) {{missing}}', { who: { name: '<b>' }, n: 2 }, s => s.replace('<', '&lt;'))).toBe('Hi &lt;b> (2) ')
  })
  it('S2: update is allowed only from the surface\'s own project, for every caller', () => {
    expect(canUpdateFrom('hw', 'hw')).toEqual({ ok: true })
    expect(canUpdateFrom('hw', 'other')).toMatchObject({ ok: false, error: expect.stringContaining('own project') })
    expect(canUpdateFrom('hw', null)).toMatchObject({ ok: false, error: expect.stringContaining('no project') })
    expect(canUpdateFrom(null, null)).toMatchObject({ ok: false })
  })
})
