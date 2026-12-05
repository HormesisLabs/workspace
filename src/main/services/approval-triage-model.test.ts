import { EventEmitter } from 'node:events'
import { beforeEach, expect, it, vi } from 'vitest'
const f = vi.hoisted(() => ({ quota: true, spawn: vi.fn(), output: JSON.stringify({ result: '{"outcome":"allow","reason":"local test"}' }) }))
vi.mock('./agent-adapters', () => ({ getAvailability: async () => [{ name: 'claude', available: true, binaryPath: '/provider/claude' }] }))
vi.mock('./login-env', () => ({ whenLoginEnvReady: async () => ({ PATH: '/provider/bin' }) }))
vi.mock('./accounts/capacity-host', () => ({ lastCapacitySnapshot: () => ({ accounts: f.quota ? [{ gauge: { observedAt: Date.now(), stale: false }, weekLeftPercent: 70, fiveHourLeftPercent: 80, profileIds: ['account'] }] : [] }) }))
vi.mock('./accounts/profiles', () => ({ accountStore: () => ({ snapshot: () => ({ profiles: [{ id: 'account', provider: 'claude', configDir: null }] }) }) }))
vi.mock('node:child_process', () => { const spawn = (...args: unknown[]) => {
  f.spawn(...args)
  const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), stdin: Object.assign(new EventEmitter(), { end: (_text: string) => {
    queueMicrotask(() => { child.stdout.emit('data', Buffer.from(f.output)); child.emit('close', 0) })
  } }), kill: vi.fn() })
  return child
}; return { spawn, default: { spawn } } })
import { cheapApprovalModel } from './approval-triage-model'
beforeEach(() => { f.quota = true; f.spawn.mockClear(); f.output = JSON.stringify({ result: '{"outcome":"allow","reason":"local test"}' }) })
const run = () => cheapApprovalModel('haiku')({ command: 'npm run test:lane', cwd: '/worker', tree: '/worker', briefPath: '/brief.md' }, [], new AbortController().signal)
it('uses one tool-free model turn outside the worker tree with no Workspace environment', async () => {
  expect(await run()).toEqual({ outcome: 'allow', reason: 'local test', model: 'haiku' })
  const [binary, argv, options] = f.spawn.mock.calls[0]
  expect(binary).toBe('/provider/claude')
  expect(argv).toEqual(expect.arrayContaining(['--model', 'haiku', '--max-turns', '1', '--tools', '', '--strict-mcp-config', '--no-session-persistence']))
  expect(options.cwd).not.toBe('/worker')
  expect(Object.keys(options.env).some(key => key.startsWith('HORMESIS_'))).toBe(false)
})
it('unknown quota never silently launches a model', async () => {
  f.quota = false
  await expect(run()).rejects.toThrow('quota')
  expect(f.spawn).not.toHaveBeenCalled()
})
it('rejects provider errors and malformed output', async () => {
  f.output = JSON.stringify({ is_error: true, result: 'allow' })
  await expect(run()).rejects.toThrow('invalid model result')
  f.output = 'not JSON'
  await expect(run()).rejects.toThrow()
})
