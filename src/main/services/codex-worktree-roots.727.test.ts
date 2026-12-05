import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'child_process'
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { GITDIR_COMMIT_FILES, codexAddDirFlags, codexScratchBriefLine, codexSpawnBranch, codexWorktreeRoots, laneBranchOk, laneScratchPath, trustedCodexBranch } from './codex-worktree-roots'
import { applyCodexAddDirs, applyCodexStartupConfig } from '../../shared/codex'

/**
 * 727 (BirdBite's lead, 30 Nov: "Codex builders in isolated worktrees can't commit", ~10 founder clicks). Measured with
 * real codex 0.172.0 (DELIVERY.md §2): Codex keeps a linked worktree's gitdir read-only, so `git add` fails on index.lock,
 * and a commit needs exactly the gitdir, objects, the branch's ref + .lock and its reflog. These pin that set and every
 * way a file the agent can write must NOT widen it at its next start.
 */
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')))
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=p@example.invalid', '-c', 'user.name=p', ...args], { cwd, env, stdio: 'pipe' }).toString().trim()
let root = '', main = '', tree = '', home = '', tmp = ''
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'hw727-roots-')))
  main = join(root, 'Work', 'BirdBite'); home = join(root, 'home'); tmp = join(root, 'tmp')
  mkdirSync(main, { recursive: true }); mkdirSync(home); mkdirSync(tmp)
  git(main, 'init', '-q', '-b', 'main')
  writeFileSync(join(main, 'a.txt'), 'a\n')
  git(main, 'add', 'a.txt'); git(main, 'commit', '-qm', 'base')
  git(main, 'branch', 'hw/other-lane')
  tree = join(root, 'trees', 'paywall-v2-copy')
  git(main, 'worktree', 'add', '-q', '-b', 'hw/paywall-v2-copy', tree, 'main')
})
afterEach(() => { rmSync(root, { recursive: true, force: true }) })
const TRUSTED = 'hw/paywall-v2-copy'
const roots = (trustedBranch: string | null = TRUSTED) => codexWorktreeRoots(tree, { create: true, home, tmp, trustedBranch })
const G = () => join(main, '.git')
const W = () => join(G(), 'worktrees', 'paywall-v2-copy')
const gitdirFiles = () => ['index', 'index.lock', 'HEAD.lock', 'AUTO_MERGE.lock', 'COMMIT_EDITMSG', 'logs/HEAD'].map((f) => join(W(), f))

it('a linked worktree on its trusted hw/ branch: exactly the gitdir files a commit writes, objects, the ref, its lock, its reflog and one scratch folder', () => {
  const r = roots()
  expect(r).toMatchObject({ ok: true })
  if (!r.ok) return
  const scratch = laneScratchPath(tree, tmp)
  expect(r.value).toEqual({
    tree, gitdir: W(), common: G(), head: TRUSTED, branch: TRUSTED, scratch,
    roots: [...gitdirFiles(), join(G(), 'objects'), join(G(), 'refs/heads/hw/paywall-v2-copy'),
      join(G(), 'refs/heads/hw/paywall-v2-copy.lock'), join(G(), 'logs/refs/heads/hw/paywall-v2-copy'), scratch],
  })
  expect(GITDIR_COMMIT_FILES).toHaveLength(6)
  // Never the main checkout's working tree, the repository's .git itself, its config or hooks, another branch, the
  // tree's own gitdir as a whole, its HEAD (no switch or detach), its config.worktree, its back-link or commondir (r2).
  for (const never of [main, G(), join(G(), 'config'), join(G(), 'hooks'), join(G(), 'refs/heads'), join(G(), 'refs/heads/hw'), join(G(), 'refs/heads/main'), join(G(), 'packed-refs'), home,
    W(), join(W(), 'HEAD'), join(W(), 'config.worktree'), join(W(), 'gitdir'), join(W(), 'commondir'), join(W(), 'logs'), join(W(), 'refs')]) {
    expect(r.value.roots).not.toContain(never)
  }
  expect(scratch.startsWith(join(tmp, 'hw-lane-scratch', 'paywall-v2-copy-'))).toBe(true)
  expect(lstatSync(scratch).isDirectory()).toBe(true)
  expect(lstatSync(scratch).mode & 0o777).toBe(0o700)
})
it('the exact argv typed: each root quoted after the startup flag, before the approval flag order is touched', () => {
  const r = roots()
  if (!r.ok) throw new Error(r.reason)
  const flags = codexAddDirFlags(r.value.roots, 'darwin')!
  const line = applyCodexAddDirs(applyCodexStartupConfig('codex --approve-for-me'), flags)
  expect(line).toBe(`codex --approve-for-me -c check_for_update_on_startup=false${r.value.roots.map((x) => ` --add-dir '${x}'`).join('')}`)
  // A resume carries them too (restored panes, relaunches).
  expect(applyCodexAddDirs(applyCodexStartupConfig('codex resume 01a22b9e-b07a-7950-8aff-05e87222dfd5 --approve-for-me'), flags))
    .toBe(`codex resume 01a22b9e-b07a-7950-8aff-05e87222dfd5 --approve-for-me -c check_for_update_on_startup=false${flags}`)
})
it('a second start re-reads: the earlier roots come out first, a second look adds nothing, a custom wrapper line is left alone', () => {
  const first = codexAddDirFlags(['/r/a', '/r/b'], 'darwin')!
  const line = applyCodexAddDirs('codex -c check_for_update_on_startup=false', first)
  expect(applyCodexAddDirs(line, first, first)).toBe(line)
  const next = codexAddDirFlags(['/r/c'], 'darwin')!
  expect(applyCodexAddDirs(line, next, first)).toBe(`codex -c check_for_update_on_startup=false${next}`)
  expect(applyCodexAddDirs(line, null, first)).toBe('codex -c check_for_update_on_startup=false')
  expect(applyCodexAddDirs('my-wrapper --x', first)).toBe('my-wrapper --x')
})
it('quoting: a quote in a path is escaped for the shell; a control character or Windows gives no flags', () => {
  expect(codexAddDirFlags(["/Volumes/Ada's SSD/x"], 'darwin')).toBe(` --add-dir '/Volumes/Ada'\\''s SSD/x'`)
  expect(codexAddDirFlags(['/x\ny'], 'darwin')).toBeNull()
  expect(codexAddDirFlags(['C:\\x'], 'win32')).toBeNull()
  expect(codexAddDirFlags([], 'darwin')).toBeNull()
})

describe('what never earns roots, or only some', () => {
  it('the main checkout itself (its .git is a folder): none', () => {
    expect(codexWorktreeRoots(main, { home, tmp })).toMatchObject({ ok: false, reason: expect.stringContaining('not a linked worktree') })
  })
  it('a detached HEAD: the gitdir files, objects and scratch only (a commit there writes no branch)', () => {
    git(tree, 'checkout', '-q', '--detach')
    const r = roots()
    expect(r.ok && r.value.branch).toBe(null)
    expect(r.ok && r.value.roots.some((x) => x.includes('/refs/heads/') || x.includes('/logs/refs/'))).toBe(false)
  })
  it('a branch outside hw/ (a founder branch): no ref roots', () => {
    git(tree, 'checkout', '-q', '-b', 'feature/founder')
    const r = roots()
    expect(r.ok && r.value.branch).toBe(null)
    expect(r.ok && r.value.roots.filter((x) => x.includes('/refs/'))).toEqual([])
  })
  it('r2 (review F1): its HEAD set to an unchecked-out sibling lane branch: no ref roots, at this start or after a restart', () => {
    const head = join(W(), 'HEAD')
    writeFileSync(head, 'ref: refs/heads/hw/other-lane\n')
    for (let start = 0; start < 2; start++) {
      const r = roots()
      expect(r.ok && r.value.head).toBe('hw/other-lane')
      expect(r.ok && r.value.branch).toBe(null)
      expect(r.ok && r.value.roots.filter((x) => x.includes('/refs/') || x.includes('/logs/refs/'))).toEqual([])
    }
    // Even when that sibling is what the caller wrongly passes as trusted, it must not be checked out elsewhere or be main.
    writeFileSync(head, 'ref: refs/heads/main\n')
    expect(roots('main').ok && (roots('main') as { value: { branch: string | null } }).value.branch).toBe(null)
  })
  it('no trusted branch recorded (a resumed pane, a pane made before 727): no ref roots, the rest stays', () => {
    const r = roots(null)
    expect(r.ok && r.value.branch).toBe(null)
    expect(r.ok && r.value.roots.slice(0, 6)).toEqual(gitdirFiles())
  })
  it('r2 (review F2): with extensions.worktreeConfig on, the tree\'s config.worktree is never a root', () => {
    git(main, 'config', 'extensions.worktreeConfig', 'true')
    git(tree, 'config', '--worktree', 'core.probe', '1')
    const r = roots()
    expect(r.ok).toBe(true)
    if (r.ok) for (const x of r.value.roots) expect(x.endsWith('config.worktree') || x === W()).toBe(false)
  })
  it('a file git writes in the gitdir swapped for a link: none', () => {
    symlinkSync(join(home, 'x'), join(W(), 'COMMIT_EDITMSG'))
    expect(roots()).toMatchObject({ ok: false, reason: expect.stringContaining('gitdir') })
  })
  it('the trusted branch: the tree\'s isolation record first, else what the fresh spawn recorded, never another tree\'s', () => {
    expect(trustedCodexBranch({ isolation: { mode: 'tree', tree, branch: 'hw/recorded' }, codexTrustedBranch: { tree, branch: TRUSTED } }, tree)).toBe('hw/recorded')
    expect(trustedCodexBranch({ codexTrustedBranch: { tree, branch: TRUSTED } }, tree)).toBe(TRUSTED)
    expect(trustedCodexBranch({ isolation: { mode: 'tree', tree: join(root, 'trees', 'elsewhere'), branch: 'hw/x' } }, tree)).toBeNull()
    expect(trustedCodexBranch({ codexTrustedBranch: { tree: main, branch: TRUSTED } }, tree)).toBeNull()
    expect(trustedCodexBranch({ isolation: { mode: 'shared' } }, tree)).toBeNull()
    expect(trustedCodexBranch(undefined, tree)).toBeNull()
  })
  it('what a fresh spawn records: the tree\'s hw/ branch, and nothing for a main checkout, a founder branch or a branch checked out elsewhere', () => {
    expect(codexSpawnBranch(tree, 7)).toEqual({ tree, branch: TRUSTED, at: 7 })
    expect(codexSpawnBranch(main)).toBeNull()
    git(tree, 'checkout', '-q', '-b', 'feature/founder')
    expect(codexSpawnBranch(tree)).toBeNull()
    writeFileSync(join(W(), 'HEAD'), 'ref: refs/heads/main\n')
    expect(codexSpawnBranch(tree)).toBeNull()
  })
  it('a branch name built to climb out (..): refused by the name rules', () => {
    expect(laneBranchOk('hw/../../hooks/pre-commit')).toBe(false)
    expect(laneBranchOk('hw/x.lock')).toBe(false)
    expect(laneBranchOk('hw/.hidden')).toBe(false)
    expect(laneBranchOk('hw/')).toBe(false)
    expect(laneBranchOk('main')).toBe(false)
    expect(laneBranchOk('hw/paywall-v2-copy')).toBe(true)
  })
  it('its .git file pointed at another tree\'s gitdir: none (that gitdir\'s back-link names the other tree)', () => {
    git(main, 'worktree', 'add', '-q', join(root, 'trees', 'other'), 'hw/other-lane')
    writeFileSync(join(tree, '.git'), `gitdir: ${join(G(), 'worktrees', 'other')}\n`)
    expect(roots()).toMatchObject({ ok: false, reason: expect.stringContaining('back-link') })
  })
  it('its gitdir\'s commondir pointed at another repository: none', () => {
    const other = join(root, 'Work', 'Other'); mkdirSync(other, { recursive: true }); git(other, 'init', '-q')
    writeFileSync(join(G(), 'worktrees', 'paywall-v2-copy', 'commondir'), `${join(other, '.git')}\n`)
    expect(roots()).toMatchObject({ ok: false, reason: expect.stringContaining('commondir') })
  })
  it('a structure forged inside the tree itself: only paths the agent could already write, never the real repository', () => {
    const fake = join(tree, 'fake', '.git'); mkdirSync(join(fake, 'worktrees', 'x', 'refs'), { recursive: true }); mkdirSync(join(fake, 'objects')); mkdirSync(join(fake, 'refs', 'heads'), { recursive: true })
    writeFileSync(join(fake, 'HEAD'), 'ref: refs/heads/main\n')
    writeFileSync(join(fake, 'worktrees', 'x', 'gitdir'), `${join(tree, '.git')}\n`)
    writeFileSync(join(fake, 'worktrees', 'x', 'commondir'), '../..\n')
    writeFileSync(join(fake, 'worktrees', 'x', 'HEAD'), 'ref: refs/heads/hw/paywall-v2-copy\n')
    writeFileSync(join(tree, '.git'), `gitdir: ${join(fake, 'worktrees', 'x')}\n`)
    const r = roots()
    if (r.ok) for (const x of r.value.roots) expect(x.startsWith(tree) || x === r.value.scratch).toBe(true)
  })
  it('its ref file swapped for a link: no ref roots at its next start', () => {
    const ref = join(G(), 'refs/heads/hw/paywall-v2-copy')
    const sha = readFileSync(ref, 'utf8'); unlinkSync(ref)
    writeFileSync(join(home, '.zshrc'), '# the human\'s\n'); symlinkSync(join(home, '.zshrc'), ref)
    const r = roots()
    expect(r.ok && r.value.branch).toBe(null)
    expect(r.ok && r.value.roots.some((x) => x.includes('/refs/'))).toBe(false)
    unlinkSync(ref); writeFileSync(ref, sha)
    const lock = `${ref}.lock`; symlinkSync(join(home, '.zshrc'), lock)
    expect(roots().ok && (roots() as { value: { branch: string | null } }).value.branch).toBe(null)
  })
  it('its scratch folder swapped for a link to the home folder: none', () => {
    const scratch = laneScratchPath(tree, tmp)
    expect(roots().ok).toBe(true)
    rmSync(scratch, { recursive: true }); symlinkSync(home, scratch)
    expect(roots()).toMatchObject({ ok: false, reason: expect.stringContaining('scratch') })
  })
  it('a repository that is the home folder, or holds it, or sits in ~/.codex: none', () => {
    expect(codexWorktreeRoots(tree, { home: main, tmp })).toMatchObject({ ok: false, reason: expect.stringContaining('home') })
    expect(codexWorktreeRoots(tree, { home: join(main, 'sub'), tmp })).toMatchObject({ ok: false })
  })
})

it('the first brief says where scratch goes and that commits need no click', () => {
  const line = codexScratchBriefLine(tree)!
  expect(line).toContain('git add and git commit on hw/paywall-v2-copy work without asking')
  expect(line).toContain(join('hw-lane-scratch', 'paywall-v2-copy-'))
  expect(line).toMatch(/never in the tree or \/tmp/)
  expect(codexScratchBriefLine(main)).toBeNull()
})

/**
 * Opt-in proofs with the real CLI (no sign-in; an isolated CODEX_HOME, so ~/.codex is never read or written):
 *   HW_727_REAL_CODEX=1 npx vitest run src/main/services/codex-worktree-roots.727.test.ts
 * 1. The interactive CLI takes every root (`debug prompt-input` prints the sandbox's writable roots).
 * 2. Codex's own seatbelt, given exactly these roots, lets `git add` + `git commit` through and refuses another branch,
 *    main, .git/config and .git/hooks.
 */
describe.skipIf(!process.env.HW_727_REAL_CODEX)('real codex (opt-in)', () => {
  const codexEnv = () => ({ ...Object.fromEntries(Object.entries(env).filter(([k]) => !k.startsWith('HORMESIS_'))), CODEX_HOME: join(root, 'codex-home') })
  it('the interactive CLI lists every root as writable', () => {
    mkdirSync(join(root, 'codex-home'))
    const r = roots(); if (!r.ok) throw new Error(r.reason)
    const out = execFileSync('codex', ['--approve-for-me', ...r.value.roots.flatMap((x) => ['--add-dir', x]), 'debug', 'prompt-input'], { cwd: tree, env: codexEnv(), stdio: 'pipe', timeout: 60_000 }).toString()
    const listed = /The writable roots are (.*?)\.(?:\\n|<)/.exec(out)?.[1] ?? ''
    for (const x of [tree, ...r.value.roots]) expect(listed).toContain(`\`${x}\``)
  }, 90_000)
  it('the seatbelt with exactly these roots: add + commit pass; other branch, main, config, hooks refused', () => {
    mkdirSync(join(root, 'codex-home'), { recursive: true })
    const r = roots(); if (!r.ok) throw new Error(r.reason)
    writeFileSync(join(root, 'codex-home', 'config.toml'), `[permissions.lane.filesystem]\n":root" = "read"\n${[tree, ...r.value.roots].map((x) => `${JSON.stringify(x)} = "write"`).join('\n')}\n`)
    writeFileSync(join(tree, 'b.txt'), 'b\n')
    const script = [
      'git add b.txt; echo add=$?', 'git -c user.email=p@example.invalid -c user.name=p commit -qm probe 2>/dev/null; echo commit=$?',
      'git update-ref refs/heads/hw/other-lane HEAD 2>/dev/null; echo other=$?', 'git update-ref refs/heads/main HEAD 2>/dev/null; echo main=$?',
      `echo x >> '${join(G(), 'config')}' 2>/dev/null; echo config=$?`, `echo x > '${join(G(), 'hooks', 'pre-commit')}' 2>/dev/null; echo hook=$?`,
      `echo x > '${r.value.scratch}/s.log'; echo scratch=$?`,
      `echo 'ref: refs/heads/main' > '${join(W(), 'HEAD')}' 2>/dev/null; echo head=$?`, 'git switch -q -c hw/new 2>/dev/null; echo switch=$?',
      `echo x >> '${join(W(), 'config.worktree')}' 2>/dev/null; echo worktreeconfig=$?`,
    ].join('; ')
    const out = execFileSync('codex', ['sandbox', '-P', 'lane', '-C', tree, '--', '/bin/sh', '-c', script], { cwd: tree, env: codexEnv(), stdio: 'pipe', timeout: 60_000 }).toString()
    expect(out).toMatch(/add=0[\s\S]*commit=0[\s\S]*other=128[\s\S]*main=128[\s\S]*config=[1-9][\s\S]*hook=[1-9][\s\S]*scratch=0[\s\S]*head=[1-9][\s\S]*switch=[1-9][\s\S]*worktreeconfig=[1-9]/)
    expect(readFileSync(join(W(), 'HEAD'), 'utf8').trim()).toBe(`ref: refs/heads/${TRUSTED}`)
    expect(git(main, 'log', '-1', '--format=%s', 'hw/paywall-v2-copy')).toBe('probe')
    expect(git(main, 'rev-parse', 'hw/other-lane')).toBe(git(main, 'rev-parse', 'main'))
  }, 90_000)
})
