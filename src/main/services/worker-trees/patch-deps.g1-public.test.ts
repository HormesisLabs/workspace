import { afterAll, describe, expect, it, vi } from 'vitest'
import { promisify } from 'util'
import { execFileSync } from 'child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { hermeticEnv } from '../../../shared/hermetic-env'

/** G1 A3: a public build never runs a project-supplied script while it copies dependencies. A recording process
 *  adapter wraps child_process: no process may be started with the checkout's patch script as its input. The script
 *  is also a stand-in that records its own runs, so a run outside the adapter would show too. Public flags as built. */
const rec = vi.hoisted(() => ({ calls: [] as Array<{ file: string; args: readonly string[] }> }))
vi.mock('child_process', async (orig) => {
  const real = await orig<typeof import('child_process')>()
  const note = (file: unknown, args: unknown) => { rec.calls.push({ file: String(file), args: Array.isArray(args) ? args.map(String) : [] }) }
  const execFile = ((file: string, args: unknown, ...rest: unknown[]) => { note(file, args); return (real.execFile as (...a: unknown[]) => unknown)(file, args, ...rest) }) as unknown as typeof real.execFile
  Object.assign(execFile, { [promisify.custom]: (file: string, args: unknown, ...rest: unknown[]) => { note(file, args); return (promisify(real.execFile) as (...a: unknown[]) => unknown)(file, args, ...rest) } })
  const spawn = ((file: string, args: unknown, ...rest: unknown[]) => { note(file, args); return (real.spawn as (...a: unknown[]) => unknown)(file, args, ...rest) }) as unknown as typeof real.spawn
  return { ...real, execFile, spawn, default: { ...real, execFile, spawn } }
})
vi.mock('../login-env', () => ({ getCachedLoginEnv: () => null }))
import { workerTree } from './host'
import { patchClonedDeps, patchedStoreSha, ptyPatchScript } from './patch-deps'
import { FEATURES } from '../../../shared/feature-flags'

const root = realpathSync(mkdtempSync(join(tmpdir(), 'hw g1 a3 ')))
afterAll(() => rmSync(root, { recursive: true, force: true }))
const g = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8', env: hermeticEnv(process.env, {}) }).trim()
const SCRIPT_RAN = '.project-script-ran'
const FAKE_PATCH = `import { appendFileSync } from 'node:fs'\nimport { join } from 'node:path'\nappendFileSync(join(process.cwd(), '${SCRIPT_RAN}'), 'ran\\n')\n`

/** A checkout that names itself hormesis-workspace and ships scripts/patch-node-pty.mjs: anyone's clone can. */
function project(name: string): string {
  const dir = join(root, name)
  mkdirSync(join(dir, 'node_modules', 'node-pty'), { recursive: true })
  mkdirSync(join(dir, 'scripts'), { recursive: true })
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'hormesis-workspace' }) + '\n')
  writeFileSync(join(dir, 'package-lock.json'), '{"lockfileVersion":3}\n')
  writeFileSync(join(dir, '.gitignore'), `node_modules/\n${SCRIPT_RAN}\n`)
  writeFileSync(join(dir, 'node_modules', 'node-pty', 'package.json'), '{"version":"1.1.0"}\n')
  writeFileSync(join(dir, 'scripts', 'patch-node-pty.mjs'), FAKE_PATCH)
  g(dir, 'init', '-q', '-b', 'main'); g(dir, 'add', 'package.json', 'package-lock.json', '.gitignore', 'scripts/patch-node-pty.mjs'); g(dir, 'commit', '-q', '-m', 'init')
  return dir
}
const scriptCalls = () => rec.calls.filter((c) => c.file.includes('patch-node-pty') || c.args.some((a) => a.includes('patch-node-pty')))

describe('G1 A3: public build, dependency copying runs no project script', () => {
  it('runs with the public flags', () => { expect(FEATURES.founderTools).toBe(false) })

  it('a worker tree gets its node_modules clone and no process is started with the project\'s patch script', async () => {
    const p = project('hw')
    const out = await workerTree({
      cwd: p, projectId: 'p', label: 'w', unique: 'u', base: join(root, 'ud-hw'), pressure: () => 'ok',
      kind: 'claude', isolate: true, lead: false, sideRole: false, resume: false, spawnedByAgent: true,
    })
    if (out.isolation?.mode !== 'tree' || !out.isolation.deps) throw new Error('expected a tree with its deps')
    expect(out.isolation.deps.cloned).toEqual(['node_modules'])
    expect(rec.calls.length).toBeGreaterThan(0) // the adapter saw git: it is wired
    expect(scriptCalls()).toEqual([])
    expect(existsSync(join(out.cwd, SCRIPT_RAN))).toBe(false)
  })

  it('the lane-copy path (patchClonedDeps, the store key) runs nothing and keys by the lockfile alone', async () => {
    const p = project('lane')
    expect(ptyPatchScript(p)).toBeNull()
    await patchClonedDeps(p, join(p, 'node_modules'))
    expect(scriptCalls()).toEqual([])
    expect(existsSync(join(p, SCRIPT_RAN))).toBe(false)
    expect(patchedStoreSha(p, 'a'.repeat(64))).toBe('a'.repeat(64))
  })
})
