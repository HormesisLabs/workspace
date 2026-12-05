import { afterAll, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { hermeticEnv } from '../../../shared/hermetic-env'
import { workerTree } from './host'
import { patchedStoreSha, ptyPatchScript } from './patch-deps'

vi.mock('../login-env', () => ({ getCachedLoginEnv: () => null }))
// G1 A3: the tree's own patch script runs in the founder build only (public builds: patch-deps.g1-public.test.ts).
vi.mock('../../../shared/feature-flags', async (orig) => {
  const real = await orig<typeof import('../../../shared/feature-flags')>()
  return { ...real, FEATURES: { ...real.FEATURES, founderTools: true } }
})

/** 506: a worker tree's node_modules is cloned from the main checkout, whose node-pty was installed before the ptmx
 *  patch: every tree leaked. In the Hormesis Workspace repository the tree's own patch script now runs on the private
 *  clone, before it is placed. Real git and real `cp -c`; the script is a stand-in that records how and when it ran
 *  (the real one's --ensure is scripts/patch-node-pty.test.mjs). The folder has a space, as "Application Support". */
const root = realpathSync(mkdtempSync(join(tmpdir(), 'hw 506 deps ')))
afterAll(() => rmSync(root, { recursive: true, force: true }))
const g = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8', env: hermeticEnv(process.env, {}) }).trim()

const FAKE_PATCH = `import { appendFileSync, existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const dir = process.argv[process.argv.indexOf('--dir') + 1]
appendFileSync(join(process.cwd(), '.patch-calls.jsonl'), JSON.stringify({ args: process.argv.slice(2), placed: existsSync(join(process.cwd(), 'node_modules')) }) + '\\n')
if (existsSync(join(process.cwd(), 'FAIL-PATCH'))) { console.error('gyp: No Xcode or CLT version detected!'); process.exit(1) }
writeFileSync(join(dir, 'PATCHED-BY-TREE'), 'yes')
`

function project(name: string, opts: { pkg?: string; fail?: boolean } = {}): string {
  const dir = join(root, name)
  mkdirSync(join(dir, 'node_modules', 'node-pty'), { recursive: true })
  mkdirSync(join(dir, 'scripts'), { recursive: true })
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: opts.pkg ?? 'hormesis-workspace' }) + '\n')
  writeFileSync(join(dir, 'package-lock.json'), '{"lockfileVersion":3}\n')
  writeFileSync(join(dir, '.gitignore'), 'node_modules/\n')
  writeFileSync(join(dir, 'node_modules', 'node-pty', 'package.json'), '{"version":"1.1.0"}\n')
  writeFileSync(join(dir, 'scripts', 'patch-node-pty.mjs'), FAKE_PATCH)
  const tracked = ['package.json', 'package-lock.json', '.gitignore', 'scripts/patch-node-pty.mjs']
  if (opts.fail) { writeFileSync(join(dir, 'FAIL-PATCH'), ''); tracked.push('FAIL-PATCH') }
  g(dir, 'init', '-q', '-b', 'main'); g(dir, 'add', ...tracked); g(dir, 'commit', '-q', '-m', 'init')
  return dir
}
const tree = async (dir: string) => {
  const out = await workerTree({
    cwd: dir, projectId: 'p', label: 'w', unique: 'u', base: join(root, 'ud-' + dir.split('/').pop()), pressure: () => 'ok',
    kind: 'claude', isolate: true, lead: false, sideRole: false, resume: false, spawnedByAgent: true,
  })
  if (out.isolation?.mode !== 'tree' || !out.isolation.deps) throw new Error('expected a tree with its deps')
  const calls = existsSync(join(out.cwd, '.patch-calls.jsonl')) ? readFileSync(join(out.cwd, '.patch-calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { args: string[]; placed: boolean }) : []
  return { out, deps: out.isolation.deps, calls }
}

describe('506: a Hormesis Workspace worker tree gets a patched node-pty', () => {
  it('the tree\'s own script patches the private clone with --ensure before node_modules is placed; main is untouched', async () => {
    const p = project('hw')
    const { out, deps, calls } = await tree(p)
    expect(deps.cloned).toEqual(['node_modules'])
    expect(deps.notes).toEqual([])
    expect(calls).toHaveLength(1)
    expect(calls[0].placed).toBe(false)
    const dir = calls[0].args[calls[0].args.indexOf('--dir') + 1]
    expect(dir.startsWith(join(out.cwd, '.hw-deps-'))).toBe(true)
    expect(dir.endsWith('/node_modules/node-pty')).toBe(true)
    expect(calls[0].args).toContain('--ensure')
    expect(readFileSync(join(out.cwd, 'node_modules', 'node-pty', 'PATCHED-BY-TREE'), 'utf8')).toBe('yes')
    expect(existsSync(join(p, 'node_modules', 'node-pty', 'PATCHED-BY-TREE'))).toBe(false)
  })

  it('a failed patch keeps the clone and the brief says so, with the script\'s words and the command to run', async () => {
    const { out, deps, calls } = await tree(project('hw-fail', { fail: true }))
    expect(calls).toHaveLength(1)
    expect(deps.cloned).toEqual(['node_modules'])
    expect(existsSync(join(out.cwd, 'node_modules', 'node-pty', 'package.json'))).toBe(true)
    expect(deps.notes).toEqual([expect.stringMatching(/^node_modules was cloned, but the node-pty patch failed: gyp: No Xcode or CLT version detected!; run `npm run patch:pty` before PTY tests\.$/)])
  })

  it('another project never runs a script of its own', async () => {
    const { deps, calls } = await tree(project('other', { pkg: 'not-hw' }))
    expect(deps.cloned).toEqual(['node_modules'])
    expect(calls).toEqual([])
  })
})

describe('506: the lane-copy store key carries the patch', () => {
  it('a Hormesis Workspace base gets a new key per patch script; anything else keeps the lockfile\'s', () => {
    const p = project('keys')
    const other = project('keys-other', { pkg: 'not-hw' })
    const lock = 'a'.repeat(64)
    expect(ptyPatchScript(p)).toBe(join(p, 'scripts', 'patch-node-pty.mjs'))
    const key = patchedStoreSha(p, lock)!
    expect(key).toMatch(/^[0-9a-f]{64}$/)
    expect(key).not.toBe(lock)
    writeFileSync(join(p, 'scripts', 'patch-node-pty.mjs'), FAKE_PATCH + '// v2\n')
    expect(patchedStoreSha(p, lock)).not.toBe(key)
    expect(patchedStoreSha(other, lock)).toBe(lock)
    expect(patchedStoreSha(p, null)).toBeNull()
  })
})
