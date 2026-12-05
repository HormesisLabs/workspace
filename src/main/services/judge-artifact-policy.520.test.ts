import { linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync, existsSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

/**
 * 520: an isolated worker's tree lives in userData by design (435), so the fence let no
 * worker post a still from its own tree. Inside userData exactly two folders are now
 * admitted: the posting pane's REGISTERED tree and the project's judge-assets folder.
 * Everything else in userData stays refused, and so do symlinks and hard links out of them.
 */

const leaves = new Map<string, { leaf: Record<string, unknown> }>()
vi.mock('./tab-store', () => ({ tabStore: { findPaneById: (id: string) => leaves.get(id) ?? null } }))
vi.mock('./database', () => ({ getDb: () => { throw new Error('no db in this test') }, domains: {} }))

const { checkArtifactPath, judgeAssetsDir } = await import('./judge-artifact-policy')
const { admitArtifact, ArtifactError } = await import('./artifact-snapshot')
const { callerScope } = await import('./agent-provenance')

const UD = '/Users/f/Library/Application Support/hormesis-workspace'
const TREE_A = `${UD}/worker-trees/proj1/520-a-1111`
const TREE_B = `${UD}/worker-trees/proj1/520-b-2222`
const ASSETS = `${UD}/judge-assets/proj1`
const base = { home: '/Users/f', userData: UD, roots: [TREE_A], isFile: true, userExec: false, ownTrees: [TREE_A], assetDirs: [ASSETS] }
const check = (real: string, over: Partial<Parameters<typeof checkArtifactPath>[0]> = {}) => checkArtifactPath({ given: real, real, ...base, ...over })

describe('520 policy (pure)', () => {
  it('admits a still in the posting pane\'s own registered tree', () => {
    expect(check(`${TREE_A}/tmp/judge/after.png`)).toEqual({ ok: true })
  })
  it('admits a still in the project\'s judge-assets folder, even when the cwd is elsewhere', () => {
    expect(check(`${ASSETS}/520/before.png`, { roots: ['/Users/f/Work/HW'] })).toEqual({ ok: true })
  })
  it('refuses another pane\'s tree, even when the poster\'s cwd (a root) is that tree', () => {
    const r = check(`${TREE_B}/tmp/after.png`, { roots: [TREE_B] })
    expect(r.ok).toBe(false)
    expect(!r.ok && r.error).toMatch(/workspace's own data folder/)
    expect(!r.ok && r.error).toContain(TREE_A)
  })
  it('refuses a symlink from the own tree to another tree or to userData (the real path is checked)', () => {
    expect(checkArtifactPath({ ...base, given: `${TREE_A}/shot.png`, real: `${TREE_B}/shot.png` }).ok).toBe(false)
    expect(checkArtifactPath({ ...base, given: `${TREE_A}/shot.png`, real: `${UD}/api-key` }).ok).toBe(false)
  })
  it.each(['api-key', 'secrets/BILLY_KEY.json', 'account-profiles.json', 'account-identity.key', 'settings.json', 'workspace.db', 'judge-cards.json',
    'agent-interactions.json', 'scrollback/x.txt', 'judge-assets/proj2/x.png', 'worker-trees/proj1/x.png', 'worker-trees/proj1.hw-tree.json'])('still refuses userData/%s', (rel) => {
    expect(check(`${UD}/${rel}`).ok).toBe(false)
  })
  it.each(['.env', '.env.local', 'credentials.json', 'deploy/id_ed25519', 'certs/server.pem', '.npmrc', 'login.keychain-db', 'api-key'])('keeps the deny list inside the own tree: %s', (rel) => {
    expect(check(`${TREE_A}/${rel}`).ok).toBe(false)
  })
  it('refuses transcripts and account folders whatever the trees say', () => {
    expect(check('/Users/f/.claude-accounts/acct_x/projects/p/s.jsonl', { roots: ['/Users/f'], ownTrees: ['/Users/f'] }).ok).toBe(false)
    expect(check('/Users/f/.codex/sessions/2026/10/r.jsonl', { roots: ['/Users/f'], ownTrees: ['/Users/f'] }).ok).toBe(false)
  })
  it('a registered "tree" that is userData itself, the worker-trees root or a project folder unlocks nothing', () => {
    for (const t of [UD, `${UD}/worker-trees`, `${UD}/worker-trees/proj1`, `${UD}/judge`]) {
      expect(check(`${UD}/worker-trees/proj1/x.png`, { ownTrees: [t], assetDirs: [] }).ok).toBe(false)
      expect(check(`${UD}/judge/c1/a.png`, { ownTrees: [t], assetDirs: [] }).ok).toBe(false)
    }
  })
  it('an asset dir that is not exactly judge-assets/<id> unlocks nothing', () => {
    for (const a of [UD, `${UD}/judge-assets`, `${UD}/judge`, `${UD}/judge-assets/proj1/../../secrets`]) {
      expect(check(`${UD}/secrets/k.json`, { ownTrees: [], assetDirs: [a] }).ok).toBe(false)
    }
  })
  it('refuses a hard-linked file inside userData (a second name for a file elsewhere)', () => {
    expect(check(`${TREE_A}/shot.png`, { links: 2 }).ok).toBe(false)
    expect(check(`${TREE_A}/shot.png`, { links: 1 })).toEqual({ ok: true })
  })
  it('outside userData nothing changes: roots still decide', () => {
    expect(check('/Users/f/Work/HW/tmp/a.png', { roots: ['/Users/f/Work/HW'] })).toEqual({ ok: true })
    expect(check('/Users/f/Desktop/a.png').ok).toBe(false)
  })
  it('judgeAssetsDir names userData/judge-assets/<id> and refuses an id that could leave it', () => {
    expect(judgeAssetsDir(UD, 'proj1')).toBe(ASSETS)
    for (const bad of [null, '', '..', '../secrets', 'a/b', 'x'.repeat(65)]) expect(judgeAssetsDir(UD, bad)).toBeNull()
  })
})

describe('520 admitArtifact on a real folder (symlinks and hard links resolved by the fs)', () => {
  let root: string, ud: string, treeA: string, treeB: string, assets: string
  beforeAll(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'hw-520-')))
    ud = join(root, 'userData'); treeA = join(ud, 'worker-trees', 'proj1', 'a'); treeB = join(ud, 'worker-trees', 'proj1', 'b'); assets = join(ud, 'judge-assets', 'proj1')
    for (const d of [treeA, treeB, assets, join(ud, 'secrets')]) mkdirSync(d, { recursive: true })
    writeFileSync(join(treeA, 'shot.png'), 'png-a'); writeFileSync(join(treeB, 'shot.png'), 'png-b'); writeFileSync(join(assets, 'still.png'), 'png')
    writeFileSync(join(ud, 'api-key'), 'k'); writeFileSync(join(ud, 'secrets', 's.json'), '{}')
    symlinkSync(join(treeB, 'shot.png'), join(treeA, 'to-b.png'))
    symlinkSync(join(ud, 'api-key'), join(treeA, 'to-key.png'))
    symlinkSync(join(ud, 'secrets'), join(treeA, 'secrets-dir'))
    linkSync(join(ud, 'secrets', 's.json'), join(treeA, 'hard.png'))
  })
  afterAll(() => rmSync(root, { recursive: true, force: true }))
  const scope = () => ({ roots: [treeA], home: root, userData: ud, ownTrees: [treeA], assetDirs: [assets] })

  it('admits the own tree\'s file and the judge-assets file', () => {
    expect(admitArtifact(join(treeA, 'shot.png'), scope(), 1e6).real).toBe(join(treeA, 'shot.png'))
    expect(admitArtifact(join(assets, 'still.png'), scope(), 1e6).real).toBe(join(assets, 'still.png'))
  })
  it.each(['to-b.png', 'to-key.png', 'secrets-dir/s.json', 'hard.png'])('refuses %s from the own tree', (rel) => {
    expect(() => admitArtifact(join(treeA, rel), scope(), 1e6)).toThrow(ArtifactError)
  })
  it('refuses the other tree directly', () => {
    expect(() => admitArtifact(join(treeB, 'shot.png'), { ...scope(), roots: [treeB] }, 1e6)).toThrow(/own data folder/)
  })

  it('callerScope takes the tree from the pane\'s isolation record, not its cwd, and makes the judge-assets folder', () => {
    leaves.set('pane-a', { leaf: { isolation: { mode: 'tree', tree: treeA, branch: 'hw/a', baseBranch: 'main', baseSha: 'x', main: '/m', at: 1 } } })
    leaves.set('pane-s', { leaf: { isolation: { mode: 'shared', reason: 'lead', why: 'w', at: 1 } } })
    // r2: the pane comes from the token-proven principal (520r2 tests the token half).
    const s = callerScope('proj1', treeB, ud, { paneId: 'pane-a', projectId: 'proj1' })
    expect(s.ownTrees).toEqual([treeA])
    expect(s.assetDirs).toEqual([join(ud, 'judge-assets', 'proj1')])
    expect(existsSync(join(ud, 'judge-assets', 'proj1'))).toBe(true)
    expect(() => admitArtifact(join(treeB, 'shot.png'), s, 1e6)).toThrow(/own data folder/)
    expect(admitArtifact(join(treeA, 'shot.png'), s, 1e6).real).toBe(join(treeA, 'shot.png'))
    expect(callerScope('proj1', treeA, ud, { paneId: 'pane-s', projectId: 'proj1' }).ownTrees).toEqual([])
    expect(callerScope('proj1', treeA, ud, null).ownTrees).toEqual([])
    expect(callerScope('proj1', treeA, ud, { paneId: 'pane-a', projectId: null }).assetDirs).toEqual([])
  })
})
