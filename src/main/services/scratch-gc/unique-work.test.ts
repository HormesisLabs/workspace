import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { execFileSync } from 'child_process'
import { createHash } from 'crypto'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { containsGit, patchTargets, proveNoUniqueWork } from './unique-work'
import { hermeticEnv } from '../../../shared/hermetic-env'

/**
 * 231-r2, adversarial: Verifier D's fixtures (VERDICT-223-janitor.md) with REAL git and a real disk. A staged lane's copy
 * was deleted holding a dirty worktree and an unpushed commit. The proof must find each, and prove only what is proven.
 */

// Production unique-work proofs invoke Unix find/diff/patch; this is real-tool coverage.
const ROOT = realpathSync(mkdtempSync(join(tmpdir(), 'hw-janitor-uw-')))
const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.email=t@example.invalid', '-c', 'user.name=T', '-c', 'init.defaultBranch=main', ...a], { cwd, stdio: 'pipe', env: hermeticEnv(process.env) }).toString()
const p = (...s: string[]) => join(ROOT, ...s)
const sha = (f: string) => createHash('sha256').update(readFileSync(f)).digest('hex')

beforeAll(() => {
  if (process.platform === 'win32') return // Unix proof integration; all suites below skip Windows.
  // origin: a repo with one commit.
  mkdirSync(p('origin')); git(p('origin'), 'init', '-q'); writeFileSync(p('origin', 'a.txt'), 'a\n'); git(p('origin'), 'add', '.'); git(p('origin'), 'commit', '-qm', 'a')
})
afterAll(() => { try { git(p('origin'), 'worktree', 'prune') } catch { /* gone */ } rmSync(ROOT, { recursive: true, force: true }) })

describe.skipIf(process.platform === 'win32')('git content inside a copy', () => {
  it('a WORKTREE with an uncommitted edit and an untracked file holds work', async () => {
    git(p('origin'), 'worktree', 'add', '-q', p('dirty-wt'), '-b', 'dirty')
    writeFileSync(p('dirty-wt', 'a.txt'), 'a + edit\n'); writeFileSync(p('dirty-wt', 'new.txt'), 'unique\n')
    const r = await proveNoUniqueWork({ copy: p('dirty-wt') })
    expect(r).toMatchObject({ verdict: 'found' }); expect(r.why).toMatch(/uncommitted\/untracked/)
  })

  it('a worktree whose HEAD is detached on a commit no branch holds, holds work; one on its branch does not', async () => {
    git(p('origin'), 'worktree', 'add', '-q', '--detach', p('detached-wt'))
    writeFileSync(p('detached-wt', 'd.txt'), 'd\n'); git(p('detached-wt'), 'add', '.'); git(p('detached-wt'), 'commit', '-qm', 'lost if deleted')
    expect(await proveNoUniqueWork({ copy: p('detached-wt') })).toMatchObject({ verdict: 'found', why: expect.stringMatching(/on no branch/) })
    git(p('origin'), 'worktree', 'add', '-q', p('clean-wt'), '-b', 'clean-branch')
    expect(await proveNoUniqueWork({ copy: p('clean-wt') })).toMatchObject({ verdict: 'none' })
  })

  it('a CLONE with a commit on an unpushed branch holds work; the same clone fully pushed does not', async () => {
    git(ROOT, 'clone', '-q', p('origin'), p('clone'))
    expect(await proveNoUniqueWork({ copy: p('clone') })).toMatchObject({ verdict: 'none' })
    git(p('clone'), 'checkout', '-qb', 'unpushed'); writeFileSync(p('clone', 'b.txt'), 'b\n'); git(p('clone'), 'add', '.'); git(p('clone'), 'commit', '-qm', 'unpushed')
    expect(await proveNoUniqueWork({ copy: p('clone') })).toMatchObject({ verdict: 'found', why: expect.stringMatching(/on no remote/) })
  })

  it('a stash, a repo with no remote at all, and git-ignored non-build files all hold work', async () => {
    git(ROOT, 'clone', '-q', p('origin'), p('stash'))
    writeFileSync(p('stash', 'a.txt'), 'stashed\n'); git(p('stash'), 'stash', '-q')
    expect(await proveNoUniqueWork({ copy: p('stash') })).toMatchObject({ verdict: 'found', why: expect.stringMatching(/stash/) })
    mkdirSync(p('lonely')); git(p('lonely'), 'init', '-q'); writeFileSync(p('lonely', 'x'), 'x'); git(p('lonely'), 'add', '.'); git(p('lonely'), 'commit', '-qm', 'x')
    expect(await proveNoUniqueWork({ copy: p('lonely') })).toMatchObject({ verdict: 'found' })
    git(ROOT, 'clone', '-q', p('origin'), p('env'))
    writeFileSync(p('env', '.gitignore'), '.env\nnode_modules/\n'); git(p('env'), 'add', '.'); git(p('env'), 'commit', '-qm', 'ignore'); git(p('env'), 'push', '-q', 'origin', 'HEAD:env-ignore')
    mkdirSync(p('env', 'node_modules', 'x'), { recursive: true }); writeFileSync(p('env', 'node_modules', 'x', 'i.js'), '')
    expect(await proveNoUniqueWork({ copy: p('env') })).toMatchObject({ verdict: 'none' }) // build output only
    writeFileSync(p('env', '.env'), 'SECRET=1\n')
    expect(await proveNoUniqueWork({ copy: p('env') })).toMatchObject({ verdict: 'found', why: expect.stringMatching(/\.env/) })
  })

  it('a repo NESTED in a plain copy is checked too, and the files around it are not assumed safe', async () => {
    mkdirSync(p('nest')); git(ROOT, 'clone', '-q', p('origin'), p('nest', 'inner'))
    git(p('nest', 'inner'), 'checkout', '-qb', 'local-only'); writeFileSync(p('nest', 'inner', 'c.txt'), 'c'); git(p('nest', 'inner'), 'add', '.'); git(p('nest', 'inner'), 'commit', '-qm', 'c')
    expect(await proveNoUniqueWork({ copy: p('nest') })).toMatchObject({ verdict: 'found' })
    git(p('nest', 'inner'), 'push', '-q', 'origin', 'local-only')
    expect(await proveNoUniqueWork({ copy: p('nest') })).toMatchObject({ verdict: 'unknown', why: expect.stringMatching(/not proven/) })
  })
})

// 231-r3 (VERDICT-223-janitor-r2.md): r2 passed both of these, and a pass deleted them (rm, under pressure).
describe.skipIf(process.platform === 'win32')('231-r3: no depth limit, and a directory name is not proof', () => {
  it('a repo nested 8 levels deep in a plain copy, with its only commit, is never "none"', async () => {
    // The verifier's shape: every FILE equals the base; only the nested repo's history is new.
    const rel = ['deep', 'a', 'b', 'c', 'd', 'e', 'f', 'g'] // the .git sits at depth 9 under the copy
    const b = p('r3-base'); mkdirSync(join(b, ...rel), { recursive: true }); writeFileSync(join(b, ...rel, 'only.txt'), 'same bytes\n')
    const c = p('r3-deep'); cpSync(b, c, { recursive: true })
    const deep = join(c, ...rel)
    git(deep, 'init', '-q'); git(deep, 'add', '.'); git(deep, 'commit', '-qm', 'the only commit')
    const r = await proveNoUniqueWork({ copy: c, base: b })
    expect(r.verdict).not.toBe('none')
    expect(r.why).toMatch(/deep\/a\/b\/c\/d\/e\/f\/g.*on no remote/)
  })

  it('a .git the base lacks is divergence even when the search is not what finds it (a bare .git FILE, no repo behind it)', async () => {
    const b = p('r3-base2'); mkdirSync(b); writeFileSync(join(b, 'x'), 'x')
    const c = p('r3-gitfile'); cpSync(b, c, { recursive: true }); mkdirSync(join(c, 'sub')); writeFileSync(join(c, 'sub', '.git'), 'gitdir: /nowhere\n')
    expect((await proveNoUniqueWork({ copy: c, base: b })).verdict).not.toBe('none')
  })

  it('a clean, fully pushed clone holding a git-ignored out/REPORT.md holds work; ignored files equal to the base do not (r4: node_modules too)', async () => {
    git(ROOT, 'clone', '-q', p('origin'), p('r3-clone'))
    writeFileSync(p('r3-clone', '.gitignore'), 'out/\nbuild/\nnode_modules/\n__pycache__/\n'); git(p('r3-clone'), 'add', '.'); git(p('r3-clone'), 'commit', '-qm', 'ignore'); git(p('r3-clone'), 'push', '-q', 'origin', 'HEAD:r3-ignore')
    mkdirSync(p('r3-clone', 'node_modules', 'pkg'), { recursive: true }); writeFileSync(p('r3-clone', 'node_modules', 'pkg', 'i.js'), 'module.exports = 1\n')
    mkdirSync(p('r3-clone', 'py', '__pycache__'), { recursive: true }); writeFileSync(p('r3-clone', 'py', '__pycache__', 'm.pyc'), 'bytecode')
    // 231-r4: nothing exempt by name — dependencies with no base to compare against are not proven reproducible.
    expect(await proveNoUniqueWork({ copy: p('r3-clone') })).toMatchObject({ verdict: 'found', why: expect.stringMatching(/node_modules\/pkg\/i\.js|__pycache__/) })
    const b = p('r3-clone-base'); mkdirSync(join(b, 'node_modules', 'pkg'), { recursive: true }); writeFileSync(join(b, 'node_modules', 'pkg', 'i.js'), 'module.exports = 1\n')
    mkdirSync(join(b, 'py', '__pycache__'), { recursive: true }); writeFileSync(join(b, 'py', '__pycache__', 'm.pyc'), 'bytecode')
    expect(await proveNoUniqueWork({ copy: p('r3-clone'), base: b })).toMatchObject({ verdict: 'none' }) // equal to the base's
    mkdirSync(p('r3-clone', 'out')); writeFileSync(p('r3-clone', 'out', 'REPORT.md'), '# my findings\n')
    expect(await proveNoUniqueWork({ copy: p('r3-clone'), base: b })).toMatchObject({ verdict: 'found', why: expect.stringMatching(/out\/REPORT\.md/) })
    // …the same bytes at the same path in the base: reproducible, not unique.
    mkdirSync(join(b, 'out'), { recursive: true }); writeFileSync(join(b, 'out', 'REPORT.md'), '# my findings\n')
    expect(await proveNoUniqueWork({ copy: p('r3-clone'), base: b })).toMatchObject({ verdict: 'none' })
    writeFileSync(p('r3-clone', 'out', 'REPORT.md'), '# my findings, edited\n')
    expect(await proveNoUniqueWork({ copy: p('r3-clone'), base: b })).toMatchObject({ verdict: 'found', why: expect.stringMatching(/not in its base as-is/) })
    // an empty ignored file is nothing; a deep build/ file is not exempt by name.
    writeFileSync(p('r3-clone', 'out', 'REPORT.md'), '# my findings\n'); writeFileSync(p('r3-clone', 'out', 'empty.log'), '')
    expect(await proveNoUniqueWork({ copy: p('r3-clone'), base: b })).toMatchObject({ verdict: 'none' })
    mkdirSync(p('r3-clone', 'build', 'x'), { recursive: true }); writeFileSync(p('r3-clone', 'build', 'x', 'NOTES.md'), 'notes\n')
    expect(await proveNoUniqueWork({ copy: p('r3-clone'), base: b })).toMatchObject({ verdict: 'found', why: expect.stringMatching(/build\/x\/NOTES\.md/) })
  })

  it('a plain copy: a unique file under out/ or build/ is divergence — and so is node_modules the base lacks (r4)', async () => {
    const b = p('r3-base3'); mkdirSync(join(b, 'src'), { recursive: true }); writeFileSync(join(b, 'src', 'a.ts'), 'a\n')
    const c = p('r3-plain'); cpSync(b, c, { recursive: true })
    mkdirSync(join(c, 'node_modules', 'm'), { recursive: true }); writeFileSync(join(c, 'node_modules', 'm', 'x.js'), 'x')
    expect(await proveNoUniqueWork({ copy: c, base: b })).toMatchObject({ verdict: 'found', why: expect.stringMatching(/node_modules\/m\/x\.js/) })
    mkdirSync(join(b, 'node_modules', 'm'), { recursive: true }); writeFileSync(join(b, 'node_modules', 'm', 'x.js'), 'x')
    expect(await proveNoUniqueWork({ copy: c, base: b })).toMatchObject({ verdict: 'none' })
    mkdirSync(join(c, 'docs', 'out'), { recursive: true }); writeFileSync(join(c, 'docs', 'out', 'REPORT.md'), 'mine\n')
    expect(await proveNoUniqueWork({ copy: c, base: b })).toMatchObject({ verdict: 'found', why: expect.stringMatching(/docs\/out\/REPORT\.md/) })
  })
})

// 231-r4 (VERDICT-223-janitor-r3.md): the three places r3 still missed. Now they word the report line (never a delete).
describe.skipIf(process.platform === 'win32')('231-r4: reflog commits and files inside node_modules', () => {
  it('a clone whose local commit was reset away (it lives only in the reflog) holds work', async () => {
    git(ROOT, 'clone', '-q', p('origin'), p('r4-reflog'))
    writeFileSync(p('r4-reflog', 'lost.txt'), 'work\n'); git(p('r4-reflog'), 'add', '.'); git(p('r4-reflog'), 'commit', '-qm', 'about to be reset away')
    git(p('r4-reflog'), 'reset', '-q', '--hard', 'origin/main')
    expect(git(p('r4-reflog'), 'status', '--porcelain').trim()).toBe('') // clean, on origin/main: r3 said "none"
    expect(await proveNoUniqueWork({ copy: p('r4-reflog') })).toMatchObject({ verdict: 'found', why: expect.stringMatching(/survives only in the reflog/) })
  })

  it('a dependency edited in place, and notes saved under node_modules, hold work in an otherwise exact copy', async () => {
    const b = p('r4-base'); mkdirSync(join(b, 'src'), { recursive: true }); writeFileSync(join(b, 'src', 'a.ts'), 'a\n')
    mkdirSync(join(b, 'node_modules', 'pkg'), { recursive: true }); writeFileSync(join(b, 'node_modules', 'pkg', 'index.js'), 'module.exports = 1\n')
    const edited = p('r4-nm-edit'); cpSync(b, edited, { recursive: true }); writeFileSync(join(edited, 'node_modules', 'pkg', 'index.js'), 'module.exports = 2 // the fix under test\n')
    expect(await proveNoUniqueWork({ copy: edited, base: b })).toMatchObject({ verdict: 'found', why: expect.stringMatching(/node_modules\/pkg\/index\.js/) })
    const notes = p('r4-nm-notes'); cpSync(b, notes, { recursive: true }); mkdirSync(join(notes, 'node_modules', '.notes')); writeFileSync(join(notes, 'node_modules', '.notes', 'findings.md'), 'mine\n')
    expect(await proveNoUniqueWork({ copy: notes, base: b })).toMatchObject({ verdict: 'found', why: expect.stringMatching(/node_modules\/\.notes\/findings\.md/) })
    expect(await proveNoUniqueWork({ copy: b, base: b })).toMatchObject({ verdict: 'none' }) // untouched node_modules is fine
  })
})

describe.skipIf(process.platform === 'win32')('containsGit — the automatic pass\'s gate (231-r4)', () => {
  it('finds a .git dir or file at any depth; says "no" only after a complete search', async () => {
    mkdirSync(p('g1', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', '.git'), { recursive: true })
    expect(await containsGit(p('g1'))).toBe('yes')
    mkdirSync(p('g2', 'x'), { recursive: true }); writeFileSync(p('g2', 'x', '.git'), 'gitdir: /elsewhere\n')
    expect(await containsGit(p('g2'))).toBe('yes')
    mkdirSync(p('g3', 'node_modules', 'dep'), { recursive: true }); writeFileSync(p('g3', 'node_modules', 'dep', 'i.js'), '')
    expect(await containsGit(p('g3'))).toBe('no')
    expect(await containsGit(p('does-not-exist'))).toBe('unknown')
  })

  it('231-r5: finds a repository by CONTENT — a bare repo, a git dir under any name — and not a lone HEAD file', async () => {
    mkdirSync(p('g4')); git(p('g4'), 'init', '-q', '--bare', 'work.git') // Verifier D's r4 fixture: no `.git` name anywhere
    expect(await containsGit(p('g4'))).toBe('yes')
    mkdirSync(p('g5', 'deep', 'er'), { recursive: true }); git(p('g5', 'deep', 'er'), 'init', '-q', '--bare', 'meta')
    expect(await containsGit(p('g5'))).toBe('yes')
    mkdirSync(p('g6')); writeFileSync(p('g6', 'HEAD'), 'ref: refs/heads/main\n') // HEAD without objects/ + refs/: not a repo
    expect(await containsGit(p('g6'))).toBe('no')
    symlinkSync(p('g4'), p('g4-link'))
    expect(await containsGit(p('g4-link'))).toBe('unknown') // never followed
  })

  it('231-r6: a bare repo whose HEAD is a symlink, and a git bundle under any name, are git history', async () => {
    mkdirSync(p('g7')); git(p('g7'), 'init', '-q', '--bare', 'x.git')
    rmSync(p('g7', 'x.git', 'HEAD')); symlinkSync('refs/heads/main', p('g7', 'x.git', 'HEAD'))
    expect(await containsGit(p('g7'))).toBe('yes')
    mkdirSync(p('g8', 'deep'), { recursive: true }); git(p('origin'), 'bundle', 'create', '-q', p('g8', 'deep', 'looks-like.dat'), '--all')
    expect(await containsGit(p('g8'))).toBe('yes')
    expect(await containsGit(p('g8', 'deep', 'looks-like.dat'))).toBe('yes') // a bundle entry by itself
    mkdirSync(p('g9')); writeFileSync(p('g9', 'readme.md'), '# v1 not a bundle\n')
    expect(await containsGit(p('g9'))).toBe('no')
  })
})

describe.skipIf(process.platform === 'win32')('a plain copy (not a repo): base + the delivered patch, byte for byte', () => {
  const base = p('base'), patchFile = p('lane.patch')
  beforeAll(() => {
  if (process.platform === 'win32') return // Unix proof integration; all suites below skip Windows.
    mkdirSync(join(base, 'src'), { recursive: true }); writeFileSync(join(base, 'src', 'a.ts'), 'export const a = 1\n'); writeFileSync(join(base, 'src', 'b.ts'), 'export const b = 2\n')
    writeFileSync(patchFile, ['--- a/src/a.ts', '+++ b/src/a.ts', '@@ -1 +1 @@', '-export const a = 1', '+export const a = 42', '--- /dev/null', '+++ b/src/new.ts', '@@ -0,0 +1 @@', '+export const n = 0', ''].join('\n'))
  })
  const cut = (name: string) => { cpSync(base, p(name), { recursive: true }); writeFileSync(p(name, 'src', 'a.ts'), 'export const a = 42\n'); writeFileSync(p(name, 'src', 'new.ts'), 'export const n = 0\n'); return p(name) }

  it('equal to base + the lane patch → the report says "no unique work" (231-r4: still never deleted by a pass)', async () => {
    const c = cut('exact')
    expect(patchTargets(readFileSync(patchFile, 'utf8')).sort()).toEqual(['src/a.ts', 'src/new.ts'])
    expect(await proveNoUniqueWork({ copy: c, base, delivery: { patch: patchFile, sha: sha(patchFile) } })).toMatchObject({ verdict: 'none', why: expect.stringMatching(/base \+ the delivered patch/) })
    expect(await proveNoUniqueWork({ copy: p('base'), base })).toMatchObject({ verdict: 'none' }) // a pristine copy
  })

  it('an edit the patch does not contain, an extra file, or a patched file edited further → holds work', async () => {
    const e1 = cut('extra-edit'); writeFileSync(join(e1, 'src', 'b.ts'), 'export const b = 3 // unsent\n')
    expect(await proveNoUniqueWork({ copy: e1, base, delivery: { patch: patchFile, sha: null } })).toMatchObject({ verdict: 'found', why: expect.stringMatching(/src\/b\.ts/) })
    const e2 = cut('extra-file'); writeFileSync(join(e2, 'NOTES.md'), 'my notes\n')
    expect(await proveNoUniqueWork({ copy: e2, base, delivery: { patch: patchFile, sha: null } })).toMatchObject({ verdict: 'found', why: expect.stringMatching(/NOTES\.md/) })
    const e3 = cut('further'); writeFileSync(join(e3, 'src', 'a.ts'), 'export const a = 43\n')
    expect(await proveNoUniqueWork({ copy: e3, base, delivery: { patch: patchFile, sha: null } })).toMatchObject({ verdict: 'found', why: expect.stringMatching(/src\/a\.ts differs from base \+ the lane patch/) })
    expect(await proveNoUniqueWork({ copy: cut('no-patch'), base })).toMatchObject({ verdict: 'found', why: expect.stringMatching(/delivered no patch/) })
  })

  it('unproven is never "none": no base, a gone base, a patch changed since delivery, a patch that does not apply, a link', async () => {
    const c = cut('unproven')
    expect(await proveNoUniqueWork({ copy: c })).toMatchObject({ verdict: 'unknown', why: expect.stringMatching(/no registered base/) })
    expect(await proveNoUniqueWork({ copy: c, base: p('nowhere') })).toMatchObject({ verdict: 'unknown' })
    expect(await proveNoUniqueWork({ copy: c, base, delivery: { patch: patchFile, sha: 'f'.repeat(64) } })).toMatchObject({ verdict: 'unknown', why: expect.stringMatching(/changed since delivery/) })
    const bad = p('bad.patch'); writeFileSync(bad, ['--- a/src/a.ts', '+++ b/src/a.ts', '@@ -1 +1 @@', '-not what base has', '+export const a = 42', '--- /dev/null', '+++ b/src/new.ts', '@@ -0,0 +1 @@', '+export const n = 0', ''].join('\n'))
    expect(await proveNoUniqueWork({ copy: c, base, delivery: { patch: bad, sha: null } })).toMatchObject({ verdict: 'unknown', why: expect.stringMatching(/does not apply/) })
    symlinkSync(c, p('copy-link'))
    expect(await proveNoUniqueWork({ copy: p('copy-link'), base, delivery: { patch: patchFile, sha: null } })).toMatchObject({ verdict: 'unknown', why: expect.stringMatching(/link/) })
  })
})
