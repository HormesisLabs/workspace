import { afterAll, describe, expect, it, vi } from 'vitest'
import { randomBytes } from 'crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { storeRootFor } from './plan'

vi.mock('../logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('../scratch-gc/host', () => ({ scratchRegistry: () => ({ register: () => ({ ok: true }) }) }))
vi.mock('../login-env', () => ({ getCachedLoginEnv: () => null }))
// RC F3 (Opus R1): G1 made the patch a founder-build step (`worker-trees/patch-deps.ts:21`); the 506 cases pin that
// build, and the public case below pins the other one.
const flags = vi.hoisted(() => ({ founder: true }))
vi.mock('../../../shared/feature-flags', async (orig) => {
  const real = await orig<typeof import('../../../shared/feature-flags')>()
  return { ...real, FEATURES: new Proxy(real.FEATURES, { get: (t, k) => k === 'founderTools' ? flags.founder : Reflect.get(t, k) }) }
})

/** 506: a test lane links to the shared toolchain store; a store cloned from an unpatched base leaked in every lane on
 *  its key. The base's patch script runs on the private clone before it is published. A random key under the real store
 *  root (removed after); the script is a stand-in that records where it ran. */
const root = realpathSync(mkdtempSync(join(tmpdir(), 'hw 506 store ')))
const keys: string[] = []
afterAll(() => {
  rmSync(root, { recursive: true, force: true })
  for (const k of keys) rmSync(storeRootFor(k), { recursive: true, force: true })
})
const FAKE_PATCH = `import { appendFileSync, existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const dir = process.argv[process.argv.indexOf('--dir') + 1]
appendFileSync(join(process.cwd(), '.patch-calls.jsonl'), JSON.stringify(process.argv.slice(2)) + '\\n')
if (existsSync(join(process.cwd(), 'FAIL-PATCH'))) { console.error('gyp: No Xcode or CLT version detected!'); process.exit(1) }
writeFileSync(join(dir, 'PATCHED-BY-BASE'), 'yes')
`
function base(name: string, fail = false): string {
  const dir = join(root, name)
  mkdirSync(join(dir, 'node_modules', 'node-pty'), { recursive: true })
  mkdirSync(join(dir, 'scripts'), { recursive: true })
  writeFileSync(join(dir, 'package.json'), '{"name":"hormesis-workspace"}\n')
  writeFileSync(join(dir, 'node_modules', 'node-pty', 'package.json'), '{"version":"1.1.0"}\n')
  writeFileSync(join(dir, 'scripts', 'patch-node-pty.mjs'), FAKE_PATCH)
  if (fail) writeFileSync(join(dir, 'FAIL-PATCH'), '')
  return dir
}
const key = () => { const k = randomBytes(32).toString('hex'); keys.push(k); return k }
const calls = (dir: string) => readFileSync(join(dir, '.patch-calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as string[])

describe('506: the lane-copy store is patched before it is published', () => {
  it('the base\'s script patches the private clone (--ensure), then the store appears', async () => {
    const { materialiseStore } = await import('./host')
    const b = base('ok')
    const k = key()
    const store = await materialiseStore(k, join(b, 'node_modules'), b)
    expect(store.materialised).toBe(true)
    expect(readFileSync(join(store.link, 'node-pty', 'PATCHED-BY-BASE'), 'utf8')).toBe('yes')
    const [args] = calls(b)
    expect(args[args.indexOf('--dir') + 1]).toMatch(new RegExp(`^${storeRootFor(k)}/node_modules\\.partial-\\d+-\\d+/node-pty$`))
    expect(args).toContain('--ensure')
    expect(existsSync(join(b, 'node_modules', 'node-pty', 'PATCHED-BY-BASE'))).toBe(false)
  })

  it('a failed patch publishes nothing and leaves no partial clone', async () => {
    const { materialiseStore } = await import('./host')
    const b = base('fail', true)
    const k = key()
    await expect(materialiseStore(k, join(b, 'node_modules'), b)).rejects.toThrow(/the node-pty patch failed: gyp: No Xcode/)
    expect(readdirSync(storeRootFor(k))).toEqual([])
  })

  it('public build: no script runs, nothing records a call, and the store still appears (RC F3)', async () => {
    flags.founder = false
    try {
      const { materialiseStore } = await import('./host')
      const b = base('public')
      const k = key()
      const store = await materialiseStore(k, join(b, 'node_modules'), b)
      expect(store.materialised).toBe(true)
      expect(existsSync(join(store.link, 'node-pty', 'package.json'))).toBe(true)
      expect(existsSync(join(b, '.patch-calls.jsonl'))).toBe(false)
      expect(existsSync(join(store.link, 'node-pty', 'PATCHED-BY-BASE'))).toBe(false)
    } finally { flags.founder = true }
  })
})
