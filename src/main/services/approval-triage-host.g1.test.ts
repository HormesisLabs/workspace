import { EventEmitter } from 'node:events'
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, expect, it, vi } from 'vitest'

/** G1 A9: with default settings in a public build, an eligible command (a named test script, the model row) never
 *  starts a Claude process: the local rules still decide, and what they cannot allow escalates to the human. A fake
 *  CLI, a fresh quota and a signed-in account are all present, so only the setting can keep the process from starting.
 *  Settings are the real module with nothing saved (a fresh install). */
const f = vi.hoisted(() => ({ spawn: vi.fn(), founder: false, tree: '' }))
vi.mock('./agent-adapters', () => ({ getAvailability: async () => [{ name: 'claude', available: true, binaryPath: '/fake/bin/claude' }] }))
vi.mock('./login-env', () => ({ whenLoginEnvReady: async () => ({ PATH: '/fake/bin' }) }))
vi.mock('./accounts/capacity-host', () => ({ lastCapacitySnapshot: () => ({ accounts: [{ gauge: { observedAt: Date.now(), stale: false }, weekLeftPercent: 90, fiveHourLeftPercent: 90, profileIds: ['acct'] }] }) }))
vi.mock('./accounts/profiles', () => ({ accountStore: () => ({ snapshot: () => ({ profiles: [{ id: 'acct', provider: 'claude', configDir: null }] }) }) }))
vi.mock('node:child_process', async (orig) => {
  const real = await orig<typeof import('node:child_process')>()
  const spawn = (...args: unknown[]) => {
    f.spawn(...args)
    const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), kill: vi.fn(), stdin: Object.assign(new EventEmitter(), { end: () => {
      queueMicrotask(() => { child.stdout.emit('data', Buffer.from(JSON.stringify({ result: '{"outcome":"allow","reason":"local test"}' }))); child.emit('close', 0) })
    } }) })
    return child
  }
  return { ...real, spawn, default: { ...real, spawn } }
})
vi.mock('../../shared/feature-flags', async (orig) => {
  const real = await orig<typeof import('../../shared/feature-flags')>()
  return { ...real, FEATURES: new Proxy(real.FEATURES, { get: (t, k) => k === 'founderTools' ? f.founder : Reflect.get(t, k) }) }
})
vi.mock('./tab-store', () => ({ tabStore: { findPaneBySessionId: () => ({ leaf: { id: 'leaf-1', isolation: { mode: 'tree', tree: f.tree, at: 1 } } }) } }))
vi.mock('./lanes/host', () => ({ lanes: () => ({ list: () => [] }) }))
import { triagePermission } from './approval-triage-host'
import type { ApprovalEpisode } from './permission-approvals'

const base = realpathSync(mkdtempSync(join(tmpdir(), 'hw-g1-a9-')))
f.tree = join(base, 'tree')
mkdirSync(join(f.tree, 'node_modules', '.bin'), { recursive: true })
writeFileSync(join(f.tree, 'node_modules', '.bin', 'vitest'), '')
writeFileSync(join(f.tree, 'package.json'), JSON.stringify({ scripts: { 'test:lane': 'vitest run' } }))
afterAll(() => rmSync(base, { recursive: true, force: true }))
afterEach(() => { f.spawn.mockClear(); f.founder = false })

const ep = { pane: { sessionId: 's-1', leafId: 'leaf-1' }, tool: 'Bash', action: 'npm run test:lane', cwd: f.tree } as unknown as ApprovalEpisode

it('public build, default settings: the model row escalates to the human and no Claude process starts', async () => {
  const verdict = await triagePermission(ep)
  expect(verdict).toMatchObject({ outcome: 'escalate', tier: 3, rule: 'lane-test' })
  expect(f.spawn).not.toHaveBeenCalled()
})

it('public build, default settings: a local rule still allows on its own (tier 1), with no process', async () => {
  expect(await triagePermission({ ...ep, action: 'npx vitest run' } as ApprovalEpisode)).toMatchObject({ outcome: 'allow', tier: 1 })
  expect(f.spawn).not.toHaveBeenCalled()
})

it('the founder build keeps the model tier: the fake CLI is started once', async () => {
  f.founder = true
  expect(await triagePermission(ep)).toMatchObject({ outcome: 'allow', tier: 2, rule: 'lane-test' })
  expect(f.spawn).toHaveBeenCalledTimes(1)
  expect(f.spawn.mock.calls[0][0]).toBe('/fake/bin/claude')
})
