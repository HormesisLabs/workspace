import { afterAll, describe, expect, it } from 'vitest'
import { execFileSync } from 'child_process'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { hermeticEnv } from '../../../shared/hermetic-env'
import { lacksList, parseWorktreeConfig, prepareTree, safeRelPath, sameLockfile } from './deps'
import { gitRun, workerTree } from './host'
import { depsBriefLine, isolationBriefLine } from './plan'

/** 435 S2 r3: what a new tree gets (node_modules cloned only on an equal lockfile, nothing else) and what it is
 *  told it lacks. Real git and real `cp -c` in a temp folder. */
const root = realpathSync(mkdtempSync(join(tmpdir(), 'hw-435-s2-')))
afterAll(() => rmSync(root, { recursive: true, force: true }))
const g = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8', env: hermeticEnv(process.env, {}) }).trim()

/** A project: tracked package.json + lockfile + .gitignore; ignored node_modules, .env, dist; optional worktree.json. */
function project(name: string, cfg?: object): string {
  const dir = join(root, name)
  mkdirSync(join(dir, 'node_modules', 'left-pad'), { recursive: true })
  writeFileSync(join(dir, 'package.json'), '{"name":"p"}\n')
  writeFileSync(join(dir, 'package-lock.json'), '{"lockfileVersion":3}\n')
  writeFileSync(join(dir, '.gitignore'), 'node_modules/\n.env\ndist/\n.secrets/\n')
  writeFileSync(join(dir, 'node_modules', 'left-pad', 'index.js'), 'module.exports = 1\n')
  writeFileSync(join(dir, '.env'), 'TOKEN=main-only\n')
  mkdirSync(join(dir, 'dist'), { recursive: true }); writeFileSync(join(dir, 'dist', 'app.js'), '1')
  mkdirSync(join(dir, '.secrets'), { recursive: true }); writeFileSync(join(dir, '.secrets', 'key'), 'k')
  const tracked = ['package.json', 'package-lock.json', '.gitignore']
  if (cfg) { mkdirSync(join(dir, '.hormesis'), { recursive: true }); writeFileSync(join(dir, '.hormesis', 'worktree.json'), JSON.stringify(cfg)); tracked.push('.hormesis/worktree.json') }
  g(dir, 'init', '-q', '-b', 'main'); g(dir, 'add', ...tracked); g(dir, 'commit', '-q', '-m', 'init')
  return dir
}
const tree = async (dir: string, over: { pressure?: () => 'ok' | 'gc' | 'pause'; unique?: string } = {}) => workerTree({
  cwd: dir, projectId: 'p', label: 'w', unique: over.unique ?? 'u', base: join(root, 'ud-' + dir.split('/').pop()), pressure: over.pressure ?? (() => 'ok'),
  kind: 'claude', isolate: true, lead: false, sideRole: false, resume: false, spawnedByAgent: true,
})

describe('435 S2: the tree gets its own node_modules, and is told what it lacks', () => {
  it('node_modules is CLONED (its own copy, not a link) when the lockfile is equal; .env is named, never copied by default', async () => {
    const p = project('equal')
    const out = await tree(p)
    if (out.isolation?.mode !== 'tree') throw new Error('expected a tree')
    const nm = join(out.cwd, 'node_modules')
    expect(lstatSync(nm).isSymbolicLink()).toBe(false)
    expect(readFileSync(join(nm, 'left-pad', 'index.js'), 'utf8')).toBe('module.exports = 1\n')
    // Its own copy: writing in the tree never reaches main.
    writeFileSync(join(nm, 'left-pad', 'index.js'), 'changed in the tree\n')
    expect(readFileSync(join(p, 'node_modules', 'left-pad', 'index.js'), 'utf8')).toBe('module.exports = 1\n')
    expect(statSync(join(nm, 'left-pad', 'index.js')).ino).not.toBe(statSync(join(p, 'node_modules', 'left-pad', 'index.js')).ino)
    expect(existsSync(join(out.cwd, '.env'))).toBe(false)
    expect(out.isolation.deps).toEqual({ cloned: ['node_modules'], copied: [], lacks: ['.env', '.secrets'], lacksMore: 0, setup: null, notes: [] })
    expect(isolationBriefLine(out.isolation, true)).toContain('Workspace cloned node_modules from the main checkout (your own copy). This tree lacks: .env, .secrets (ignored files the main checkout has; ask your lead before copying any).')
  })

  it('a lockfile that differs (main has an uncommitted change): not cloned, and the brief says to install', async () => {
    const p = project('differs')
    writeFileSync(join(p, 'package-lock.json'), '{"lockfileVersion":3,"changed":true}\n')
    const out = await tree(p)
    if (out.isolation?.mode !== 'tree') throw new Error('expected a tree')
    expect(existsSync(join(out.cwd, 'node_modules'))).toBe(false)
    expect(out.isolation.deps?.notes).toEqual(["node_modules was not cloned: package-lock.json in your tree is not byte-equal to the main checkout's (or could not be read); install it yourself."])
    expect(out.isolation.deps?.lacks).toEqual(['.env', '.secrets', 'node_modules'])
  })

  it('the disk at pause: the tree is still made (gc) but nothing is cloned at pause', async () => {
    const p = project('pause')
    let calls = 0
    // ok for the tree, pause for the clone: the clone asks again.
    const out = await tree(p, { pressure: () => (calls++ === 0 ? 'ok' : 'pause') })
    if (out.isolation?.mode !== 'tree') throw new Error('expected a tree')
    expect(existsSync(join(out.cwd, 'node_modules'))).toBe(false)
    expect(out.isolation.deps?.notes).toEqual(['node_modules was not cloned: the disk is nearly full; install it yourself.'])
  })

  it('r3: a copy list is never acted on (said once); nothing listed is copied; setup is the worker\'s first step', async () => {
    const p = project('listed', { copy: ['.env', '.secrets', 'node_modules', '../escape'], setup: 'npm ci' })
    const out = await tree(p)
    if (out.isolation?.mode !== 'tree') throw new Error('expected a tree')
    expect(existsSync(join(out.cwd, '.env'))).toBe(false)
    expect(existsSync(join(out.cwd, '.secrets'))).toBe(false)
    expect(out.isolation.deps).toEqual({ cloned: ['node_modules'], copied: [], lacks: ['.env', '.secrets'], lacksMore: 0, setup: 'npm ci',
      notes: ['(.hormesis/worktree.json: copy is not supported (copying a path a project names is unsafe): no file is copied into a tree; the brief names what it lacks.)'] })
    expect(isolationBriefLine(out.isolation, true)).toContain("Before anything else, run this project's setup for a new tree: npm ci")
    expect(existsSync(join(root, 'escape'))).toBe(false)
  })

  it('r3: node_modules only from the FIXED path, a real folder: a node_modules that is a link is never cloned', async () => {
    const p = project('linked-nm')
    rmSync(join(p, 'node_modules'), { recursive: true, force: true })
    mkdirSync(join(root, 'elsewhere-nm', 'x'), { recursive: true })
    symlinkSync(join(root, 'elsewhere-nm'), join(p, 'node_modules'))
    const out = await tree(p)
    if (out.isolation?.mode !== 'tree') throw new Error('expected a tree')
    expect(out.isolation.deps?.cloned).toEqual([])
    expect(existsSync(join(out.cwd, 'node_modules'))).toBe(false)
  })

  it('a project with no lockfile: nothing cloned, said', async () => {
    const dir = join(root, 'nolock')
    mkdirSync(join(dir, 'node_modules', 'x'), { recursive: true })
    writeFileSync(join(dir, '.gitignore'), 'node_modules/\n'); writeFileSync(join(dir, 'a.txt'), 'a')
    g(dir, 'init', '-q', '-b', 'main'); g(dir, 'add', '.gitignore', 'a.txt'); g(dir, 'commit', '-q', '-m', 'i')
    const out = await tree(dir)
    if (out.isolation?.mode !== 'tree') throw new Error('expected a tree')
    expect(out.isolation.deps?.notes).toEqual(['node_modules was not cloned: the project has no lockfile to compare.'])
  })

  it('a failing clone is a note, never a failed tree', async () => {
    const p = project('clonefail')
    const out = await prepareTree({ main: p, tree: join(root, 'nowhere-tree'), git: gitRun, pressure: () => 'ok', clone: async () => ({ ok: false, err: 'clonefile failed: Operation not supported' }) })
    expect(out.notes[0]).toBe("node_modules was not cloned: package-lock.json in your tree is not byte-equal to the main checkout's (or could not be read); install it yourself.")
    mkdirSync(join(root, 'cf-tree'), { recursive: true }); writeFileSync(join(root, 'cf-tree', 'package-lock.json'), '{"lockfileVersion":3}\n')
    const out2 = await prepareTree({ main: p, tree: join(root, 'cf-tree'), git: gitRun, pressure: () => 'ok', clone: async () => ({ ok: false, err: 'clonefile failed: Operation not supported' }) })
    expect(out2.notes[0]).toBe('node_modules was not cloned (clonefile failed: Operation not supported); install it yourself.')
  })
})

describe('435 S2: the pure parts', () => {
  it('safeRelPath refuses absolute paths, `..`, `.git` and empty ones', () => {
    expect(['.env', 'config/local.json', './.env', 'a//b/'].map(safeRelPath)).toEqual(['.env', 'config/local.json', '.env', 'a/b'])
    expect(['/etc/passwd', '../x', 'a/../../x', '.git/config', 'a/.git', '', '.', 'C:\\x', 3, null].map(safeRelPath)).toEqual(Array(10).fill(null))
  })
  it('parseWorktreeConfig: defaults on nothing, junk dropped with a problem each, never a throw', () => {
    expect(parseWorktreeConfig(null)).toEqual({ config: { setup: null }, problems: [] })
    expect(parseWorktreeConfig('nope').problems).toEqual(['.hormesis/worktree.json is not valid JSON'])
    expect(parseWorktreeConfig('[]').problems).toEqual(['.hormesis/worktree.json is not an object'])
    expect(parseWorktreeConfig('{"copy":".env"}').problems).toEqual(['copy is not supported (copying a path a project names is unsafe): no file is copied into a tree; the brief names what it lacks'])
    expect(parseWorktreeConfig('{"setup":"npm ci\\nrm -rf /"}')).toEqual({ config: { setup: null }, problems: ['setup must be one command line of at most 300 characters'] })
    expect(parseWorktreeConfig('{"setup":" npm ci "}').config).toEqual({ setup: 'npm ci' })
  })
  it('lacksList skips build output and what was handled, and caps at 6', () => {
    expect(lacksList(['dist/', '.env', 'node_modules/', 'coverage/', 'app.log', '.next/'], ['node_modules'])).toEqual({ names: ['.env'], more: 0 })
    expect(lacksList(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'], [])).toEqual({ names: ['a', 'b', 'c', 'd', 'e', 'f'], more: 2 })
  })
  it('r2: sameLockfile needs two regular files read and equal; a missing or unreadable one is never equal', () => {
    const d = join(root, 'locks'); mkdirSync(join(d, 'dir-a'), { recursive: true }); mkdirSync(join(d, 'dir-b'), { recursive: true })
    writeFileSync(join(d, 'a'), 'x'); writeFileSync(join(d, 'b'), 'x'); writeFileSync(join(d, 'c'), 'y')
    expect(sameLockfile(join(d, 'a'), join(d, 'b'))).toBe(true)
    expect(sameLockfile(join(d, 'a'), join(d, 'c'))).toBe(false)
    expect(sameLockfile(join(d, 'dir-a'), join(d, 'dir-b'))).toBe(false)
    expect(sameLockfile(join(d, 'none-1'), join(d, 'none-2'))).toBe(false)
  })
  it('depsBriefLine says nothing when there is nothing to say', () => {
    expect(depsBriefLine({ cloned: [], copied: [], lacks: [], lacksMore: 0, setup: null, notes: [] })).toBeNull()
  })
})
