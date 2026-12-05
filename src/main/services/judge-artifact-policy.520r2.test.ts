import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, describe, expect, it, vi } from 'vitest'

/**
 * 520 r2 (Kip G.'s Codex security review, tmp/reviews/520-r1/REVIEW.md):
 * R1: the userData read grants follow the pane TOKEN (secrets/caller.ts), never the
 *     x-hormesis-source-pane header, the pid hints or the cwd; no principal, no grant.
 * R2: a grant keeps its identity through canonicalisation: a registered tree or an asset
 *     folder that is itself a symlink (to another tree or project) grants nothing.
 */

const leaves = new Map<string, { leaf: Record<string, unknown> }>()
vi.mock('./tab-store', () => ({ tabStore: { findPaneById: (id: string) => leaves.get(id) ?? null } }))
vi.mock('./database', () => ({ getDb: () => { throw new Error('no db in this test') }, domains: {} }))
const tokens: Record<string, string> = {}
vi.mock('./pane-token', () => ({ PANE_TOKEN_HEADER: 'x-hormesis-pane-token', sessionForPaneToken: (t: unknown) => (typeof t === 'string' && tokens[t]) || null }))

const { admitArtifact } = await import('./artifact-snapshot')
const { callerScope } = await import('./agent-provenance')
const { secretsCallerOf } = await import('./secrets/caller')

let root = ''
function fixture() {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'hw-520r2-')))
  const ud = join(root, 'userData'), a = join(ud, 'worker-trees', 'p', 'a'), b = join(ud, 'worker-trees', 'p', 'b')
  mkdirSync(b, { recursive: true }); writeFileSync(join(b, 'shot.png'), 'other pane image')
  return { ud, a, b }
}
afterEach(() => { if (root) rmSync(root, { recursive: true, force: true }); root = ''; leaves.clear(); for (const k of Object.keys(tokens)) delete tokens[k] })
const tree = (t: string) => ({ leaf: { isolation: { mode: 'tree', tree: t, branch: 'hw/x', baseBranch: 'main', baseSha: 'x', main: '/m', at: 1 } } })

describe('R2: canonicalisation keeps the grant\'s identity', () => {
  it('X1: a registered root that is a symlink to another registered tree grants nothing', () => {
    const { ud, a, b } = fixture()
    symlinkSync(b, a)
    leaves.set('pane-a', tree(a))
    expect(() => admitArtifact(join(a, 'shot.png'), callerScope('p', a, ud, { paneId: 'pane-a', projectId: 'p' }), 1000)).toThrow(/own data folder/)
  })
  it('X2: a project asset folder that is a symlink to another project grants nothing', () => {
    const { ud } = fixture()
    const q = join(ud, 'judge-assets', 'q'), p = join(ud, 'judge-assets', 'p')
    mkdirSync(q, { recursive: true }); writeFileSync(join(q, 'shot.png'), 'project q image'); symlinkSync(q, p)
    expect(() => admitArtifact(join(p, 'shot.png'), callerScope('p', null, ud, { paneId: null, projectId: 'p' }), 1000)).toThrow(/own data folder/)
  })
  it('a redirected parent (worker-trees/p → elsewhere) grants nothing either', () => {
    const { ud } = fixture()
    const elsewhere = join(root, 'elsewhere', 'a'); mkdirSync(elsewhere, { recursive: true }); writeFileSync(join(elsewhere, 'shot.png'), 'x')
    const p2 = join(ud, 'worker-trees', 'p2'); symlinkSync(join(root, 'elsewhere'), p2)
    leaves.set('pane-a', tree(join(p2, 'a')))
    // The file is outside userData once resolved, so only the roots could admit it: none given.
    expect(() => admitArtifact(join(p2, 'a', 'shot.png'), { ...callerScope('p', null, ud, { paneId: 'pane-a', projectId: 'p' }), roots: [] }, 1000)).toThrow()
  })
  it('common ancestors still canonicalise (userData reached through a symlinked parent works)', () => {
    const { ud, a } = fixture()
    mkdirSync(a, { recursive: true }); writeFileSync(join(a, 'shot.png'), 'mine')
    const alias = join(root, 'alias'); symlinkSync(root, alias)
    const udAlias = join(alias, 'userData'), aAlias = join(udAlias, 'worker-trees', 'p', 'a')
    leaves.set('pane-a', tree(aAlias))
    expect(admitArtifact(join(aAlias, 'shot.png'), callerScope('p', null, udAlias, { paneId: 'pane-a', projectId: 'p' }), 1000).real).toBe(join(a, 'shot.png'))
    expect(ud).toBe(realpathSync(udAlias))
  })
})

describe('R1: the grant follows the pane token, not the attribution headers', () => {
  const principalOf = (h: Record<string, string>) => secretsCallerOf(n => h[n], {
    leafForSession: (s) => ({ 'session-a': { tabId: 'tab-a', paneId: 'pane-a' }, 'session-b': { tabId: 'tab-b', paneId: 'pane-b' } } as Record<string, { tabId: string; paneId: string }>)[s] ?? null,
    projectForTab: () => 'p',
  })
  it('authenticated A with a forged B header: B\'s image refused, A\'s admitted', () => {
    const { ud, a, b } = fixture()
    mkdirSync(a, { recursive: true }); writeFileSync(join(a, 'shot.png'), 'mine')
    leaves.set('pane-a', tree(a)); leaves.set('pane-b', tree(b))
    tokens['tok-a'] = 'session-a'
    const principal = principalOf({ 'x-hormesis-pane-token': 'tok-a', 'x-hormesis-source-pane': 'session-b' })
    expect(principal.paneId).toBe('pane-a')
    const scope = callerScope('p', b, ud, principal)
    expect(() => admitArtifact(join(b, 'shot.png'), scope, 1000)).toThrow(/own data folder/)
    expect(admitArtifact(join(a, 'shot.png'), scope, 1000).real).toBe(join(a, 'shot.png'))
  })
  it('fails closed: no token (header only), an unknown token, or a token whose pane is gone grant nothing', () => {
    const { ud, a } = fixture()
    mkdirSync(a, { recursive: true }); writeFileSync(join(a, 'shot.png'), 'mine')
    mkdirSync(join(ud, 'judge-assets', 'p'), { recursive: true }); writeFileSync(join(ud, 'judge-assets', 'p', 's.png'), 'x')
    leaves.set('pane-a', tree(a))
    tokens['tok-orphan'] = 'session-gone'
    const cases: Array<Record<string, string>> = [{ 'x-hormesis-source-pane': 'session-a' }, { 'x-hormesis-pane-token': 'tok-nope', 'x-hormesis-source-pane': 'session-a' }, { 'x-hormesis-pane-token': 'tok-orphan' }]
    for (const h of cases) {
      const scope = callerScope('p', a, ud, principalOf(h))
      expect(scope.ownTrees).toEqual([])
      expect(scope.assetDirs).toEqual([])
      expect(() => admitArtifact(join(a, 'shot.png'), scope, 1000)).toThrow(/own data folder/)
      expect(() => admitArtifact(join(ud, 'judge-assets', 'p', 's.png'), scope, 1000)).toThrow(/own data folder/)
    }
    expect(callerScope('p', a, ud, null).ownTrees).toEqual([])
    expect(callerScope('p', a, ud).assetDirs).toEqual([])
  })
  it('the asset folder is the principal\'s project, never the request\'s', () => {
    const { ud } = fixture()
    expect(callerScope('q', null, ud, { paneId: null, projectId: 'p' }).assetDirs).toEqual([join(ud, 'judge-assets', 'p')])
    expect(callerScope('q', null, ud, { paneId: null, projectId: null }).assetDirs).toEqual([])
  })
  it('judge and surface post/update take the grant from caller.principal, and the routes resolve it from the token', () => {
    const src = (f: string) => readFileSync(join(__dirname, f), 'utf8')
    for (const f of ['judge-service.ts', 'surface-service.ts']) {
      const text = src(f)
      const calls = text.split('callerScope(').length - 1
      expect(calls, f).toBeGreaterThan(0)
      expect(text.split('userData(), caller.principal)').length - 1, f).toBe(calls)
    }
    const api = src('api-server.ts')
    for (const route of ["'/api/judge/request'", "'/api/surfaces'", "'/api/surfaces/:id/update'"]) {
      const at = api.indexOf(`app.post(${route}`)
      expect(at, route).toBeGreaterThan(0)
      expect(api.slice(at, api.indexOf('app.', at + 10)), route).toContain('principal: secretsCaller(req)')
    }
  })
})
