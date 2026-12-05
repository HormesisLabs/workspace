import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join, sep } from 'path'
import { hermeticEnv } from '../../../shared/hermetic-env'
import { trackTempDir } from '../../test-support/temp-dirs'
import { gitRun, workerTree } from './host'
import { assertTreeFree, beginTreeRemoval, endTreeRemoval, holdTreeRemoval, TreeBeingRemovedError, treeUnderRemoval } from './lock'
import { foldPath, pathInside } from './path-case'
import { cwdUses, MIN_AGE_MS, sweepWorkerTrees } from './sweep'

/**
 * J4 (port of an earlier contributor’s 67b4e2527, C1-05, with the macOS branch): "nobody works in this tree" compared paths
 * case-sensitively, and the JS `realpathSync` keeps the case it is given. A pane cwd that differs from the tree only by
 * case did not count as using it: the tree read as eligible, and `assertTreeFree` let a pane open in a tree being
 * removed. the contributor fixed win32; the same probe was RED on macOS (APFS), 3 Dec.
 * Runs wherever the temp folder's filesystem folds case (macOS, Windows); the pure rules below run everywhere.
 */
const root = realpathSync.native(trackTempDir(mkdtempSync(join(tmpdir(), 'Case-435-'))))
afterAll(() => rmSync(root, { recursive: true, force: true }))
const folds = existsSync(root.toLowerCase()) && existsSync(root.toUpperCase())

describe.skipIf(!folds)('J4 / C1-05: tree paths compare case-insensitively where the filesystem does', () => {
  const tree = join(root, 'Proj', 'Ava-V-1234')
  mkdirSync(join(tree, 'src'), { recursive: true })
  const lower = tree.toLowerCase()
  const upper = tree.toUpperCase()
  afterEach(() => { endTreeRemoval(tree) })

  it('cwdUses: the same folder in another case uses the tree; a sibling with the same prefix does not', () => {
    expect(cwdUses(tree, tree)).toBe(true)
    expect(cwdUses(lower, tree)).toBe(true)
    expect(cwdUses(upper, tree)).toBe(true)
    expect(cwdUses(join(lower, 'src'), tree)).toBe(true)
    expect(cwdUses(join(lower, 'not-made-yet', 'deeper'), tree)).toBe(true)
    expect(cwdUses(tree, lower)).toBe(true)
    mkdirSync(tree + 'X', { recursive: true })
    expect(cwdUses((tree + 'X').toLowerCase(), tree)).toBe(false)
    expect(cwdUses(join(root, 'Proj', 'Other'), tree)).toBe(false)
  })

  it('the removal mark: a pane path in another case is in the tree being removed, and is refused', () => {
    expect(beginTreeRemoval(tree)).toBe(true)
    expect(beginTreeRemoval(lower)).toBe(false)
    expect(treeUnderRemoval(lower)).toBe(tree)
    expect(treeUnderRemoval(join(upper, 'src'))).toBe(tree)
    expect(() => assertTreeFree(join(lower, 'src'))).toThrow(TreeBeingRemovedError)
    expect(treeUnderRemoval((tree + 'X').toLowerCase())).toBeNull()
    endTreeRemoval(lower)
    expect(treeUnderRemoval(tree)).toBeNull()
  })

  it('overlapping removals stay exclusive across case (534: a folder around or inside a marked one)', () => {
    expect(beginTreeRemoval(tree)).toBe(true)
    expect(beginTreeRemoval(join(lower, 'src'))).toBe(false)
    expect(beginTreeRemoval(join(root, 'proj'))).toBe(false)
    endTreeRemoval(tree)
    const release = holdTreeRemoval(lower, 'working copy')
    expect(release).not.toBeNull()
    expect(treeUnderRemoval(tree)).toBe(tree)
    release!()
    expect(treeUnderRemoval(tree)).toBeNull()
  })

  it('the sweep: an archived pane whose cwd differs only by case keeps its tree ("a pane works in it")', async () => {
    const home = join(root, 'sweep'), main = join(home, 'main'), base = join(home, 'ud')
    mkdirSync(main, { recursive: true })
    const g = (...a: string[]) => execFileSync('git', ['-c', 'user.name=P', '-c', 'user.email=p@example.invalid', ...a], { cwd: main, encoding: 'utf8', env: hermeticEnv(process.env, {}) })
    g('init', '-qb', 'main'); writeFileSync(join(main, 'tracked'), 'base'); g('add', '.'); g('commit', '-qm', 'base')
    const out = await workerTree({ cwd: main, projectId: 'p', label: 'case', unique: 'u1', base, pressure: () => 'ok', now: () => 1, kind: 'claude', isolate: true, lead: false, sideRole: false, resume: false, spawnedByAgent: true, prepare: async () => ({ cloned: [], copied: [], lacks: [], lacksMore: 0, setup: null, notes: [] }) })
    if (out.isolation?.mode !== 'tree') throw Error('fixture did not create a tree')
    const t = out.isolation.tree
    const row = async (cwds: string[]) => (await sweepWorkerTrees({ base, git: gitRun, now: () => 1 + MIN_AGE_MS + 1, paneCwds: () => cwds })).rows.find((r) => r.tree === t)!
    expect((await row([])).action).toBe('eligible')
    expect(await row([t.toLowerCase()])).toMatchObject({ action: 'keep', reason: 'a pane works in it' })
    expect(await row([t.toUpperCase()])).toMatchObject({ action: 'keep', reason: 'a pane works in it' })
  }, 60_000)
})

describe('J4: the fold rule by platform (pure)', () => {
  it('macOS and Windows fold case and Unicode form; Linux compares as written', () => {
    expect(foldPath('/Users/A/Tree', 'darwin')).toBe('/users/a/tree')
    expect(foldPath('C:\\Users\\A', 'win32')).toBe('c:\\users\\a')
    expect(foldPath('/home/A/Tree', 'linux')).toBe('/home/A/Tree')
    expect(foldPath('/t/caf\u0065\u0301', 'darwin')).toBe(foldPath('/t/caf\u00e9', 'darwin'))
    expect(pathInside('/t/TREE/src', '/t/tree', sep, 'darwin')).toBe(true)
    expect(pathInside('/t/treeX', '/t/tree', sep, 'darwin')).toBe(false)
    expect(pathInside('/t/TREE/src', '/t/tree', sep, 'linux')).toBe(false)
  })
})
