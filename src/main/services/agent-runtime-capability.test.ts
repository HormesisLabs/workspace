import { afterEach, expect, it, vi } from 'vitest'
import { mkdtemp, writeFile, chmod, rm, stat, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadedExecutionHost, probeExecutionCapability, reportedMissingHost, RuntimeCapabilityProbe, RUNTIME_READS_PER_SWEEP } from './agent-runtime-capability'
import { classifyPaneLiveness, isDeliverable } from './agent-liveness'
import { pickVacancies, newWatchdogState } from './role-watchdog'
const dirs: string[] = []
afterEach(async () => { await Promise.all(dirs.splice(0).map(p => rm(p, { recursive: true, force: true }))) })
it('detects a removed host while preserving healthy loaded-host and permission controls', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hw-runtime-test-')); dirs.push(dir)
  const hostPath = join(dir, 'codex-code-mode-host')
  await writeFile(hostPath, '#!/bin/sh\nexit 0\n'); await chmod(hostPath, 0o700)
  const input = { state: 'idle' as const, now: 1, reportedHost: hostPath }
  expect((await probeExecutionCapability(input)).state).toBe('unknown') // executable ≠ proven tool success
  await rm(hostPath)
  expect(await probeExecutionCapability(input)).toMatchObject({ state: 'runtime-unavailable', reason: 'missing-host' })
  expect((await probeExecutionCapability({ ...input, loadedHost: hostPath })).state).toBe('available')
  expect((await probeExecutionCapability({ ...input, state: 'blocked' })).state).toBe('permission-wait')
  expect((await probeExecutionCapability({ state: 'idle', now: 1 })).state).toBe('unknown')
  expect((await probeExecutionCapability({ state: 'working', now: 1 })).state).toBe('unknown')
})
it('requires the exact pane root host; another worker or a nested guardian is not capability evidence', () => {
  const rows = [{ pid: 1, ppid: 0, command: 'zsh' }, { pid: 2, ppid: 1, command: 'codex' }, { pid: 3, ppid: 2, command: 'codex' }, { pid: 4, ppid: 3, command: '/wrong/codex-code-mode-host' }, { pid: 5, ppid: 99, command: '/other/codex-code-mode-host' }]
  expect(loadedExecutionHost(rows, 1)).toBeUndefined()
  rows.push({ pid: 6, ppid: 2, command: '/right/codex-code-mode-host' })
  expect(loadedExecutionHost(rows, 1)).toBe('/right/codex-code-mode-host')
})
it('a missing-host report must belong to the current completed turn and is never enough without independent checks', async () => {
  const msg = { text: 'execution host missing: `/fixture/codex-code-mode-host`', timestamp: 3, turnEnded: true, turnStartedAt: 2, fromCurrentTurn: true }
  expect(reportedMissingHost(msg)).toBe('/fixture/codex-code-mode-host')
  expect(reportedMissingHost({ ...msg, fromCurrentTurn: false })).toBeUndefined()
  expect(reportedMissingHost({ ...msg, turnEnded: false })).toBeUndefined()
  const probe = new RuntimeCapabilityProbe({ processes: async () => { throw new Error('ps denied') }, mtime: async () => 3, message: async () => msg, executable: async () => { throw Object.assign(new Error('missing'), { code: 'ENOENT' }) } })
  expect((await probe.observe([{ sessionId: 's', kind: 'codex', pid: 1, state: 'idle', path: '/record' }], 5)).get('s')?.state).toBe('unknown')
})
it('caps transcript reads, covers the whole fleet without starvation and does not retain a replaced provider identity', async () => {
  const message = vi.fn(async () => ({ text: 'host missing `/fixture/codex-code-mode-host`', timestamp: 3, turnEnded: true, turnStartedAt: 2, fromCurrentTurn: true }))
  const processes = vi.fn(async () => [{ pid: 1, ppid: 0, command: 'codex' }])
  const probe = new RuntimeCapabilityProbe({ processes, mtime: async () => 1, message, executable: async () => { throw Object.assign(new Error('missing'), { code: 'ENOENT' }) } })
  const panes = Array.from({ length: 387 }, (_, i) => ({ sessionId: `s${i}`, kind: 'codex', pid: 1, state: 'idle' as const, path: `/record/${i}` }))
  let result = await probe.observe(panes, 60_000)
  expect(message).toHaveBeenCalledTimes(RUNTIME_READS_PER_SWEEP)
  for (let i = 1; i < Math.ceil(panes.length / RUNTIME_READS_PER_SWEEP); i++) result = await probe.observe(panes, (i + 1) * 60_000)
  expect(message).toHaveBeenCalledTimes(387)
  expect([...result.values()].every(v => v.state === 'runtime-unavailable')).toBe(true)
  await probe.observe(panes, 1_000_000); expect(message).toHaveBeenCalledTimes(387)
  await probe.observe([{ ...panes[0], path: '/different-root' }], 1_060_000); expect(message).toHaveBeenCalledTimes(388)
  expect(processes).toHaveBeenCalledTimes(15)
})
it('capability blocks routing without changing CLI liveness or spawning a duplicate role holder', () => {
  const capability = { state: 'runtime-unavailable' as const, checkedAt: 1, reason: 'missing-host' }
  const v = classifyPaneLiveness({ kind: 'codex', startedAt: 1, now: 1_000_000, lastAgentOutputAt: 1, agentProcessAlive: true, conversationPath: '/root', conversationWrittenAt: 1, capability })
  expect(v.liveness).toBe('live'); expect(isDeliverable(v)).toBe(false)
  const held = { role: 'reviewer', scope: 'workspace' as const, holder: 'Worker', paneId: 'p', sessionId: 's', live: true, dormant: false, handoff: '/report', capability }
  expect(pickVacancies([held], newWatchdogState(), 1_000_000).vacancies).toEqual([])
})

it('failed transcript reads cannot monopolize later sweeps', async () => {
  const visited = new Set<string>()
  const probe = new RuntimeCapabilityProbe({ processes: async () => [], mtime: async () => 1, message: async pane => { visited.add(pane.sessionId); throw new Error('unreadable') } })
  const panes = Array.from({ length: 70 }, (_, i) => ({ sessionId: `s${i}`, kind: 'codex', pid: 1, state: 'idle' as const, path: `/record/${i}` }))
  for (let i = 1; i <= 3; i++) await probe.observe(panes, i * 60_000)
  expect(visited.size).toBe(70)
})
it('measures bounded fleet IO independently of simulated sweep deadlines', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hw-fleet-measure-')); dirs.push(dir)
  const path = join(dir, 'rollout.jsonl')
  await writeFile(path, JSON.stringify({ text: 'missing `/fixture/codex-code-mode-host`', timestamp: 3, turnEnded: true, turnStartedAt: 2, fromCurrentTurn: true }))
  for (const count of [23, 387]) {
    let scans = 0, stats = 0, reads = 0
    const probe = new RuntimeCapabilityProbe({ processes: async () => { scans++; return [{ pid: 1, ppid: 0, command: 'codex' }] }, mtime: async p => { stats++; return (await stat(p)).mtimeMs }, message: async p => { reads++; return JSON.parse(await readFile(p.path!, 'utf8')) }, executable: async () => { throw Object.assign(new Error('missing'), { code: 'ENOENT' }) } })
    const panes = Array.from({ length: count }, (_, i) => ({ sessionId: `s${i}`, kind: 'codex', pid: 1, state: 'idle' as const, path }))
    const start = performance.now(), cpu = process.cpuUsage(), sweeps = Math.ceil(count / RUNTIME_READS_PER_SWEEP)
    let found = 0
    for (let i = 1; i <= sweeps; i++) found = [...(await probe.observe(panes, i * 60_000)).values()].filter(v => v.state === 'runtime-unavailable').length
    const used = process.cpuUsage(cpu)
    process.stdout.write(JSON.stringify({ fleetMeasurement: count, sweeps, scans, stats, reads, wallMs: +(performance.now() - start).toFixed(2), cpuMs: (used.user + used.system) / 1000, syntheticScheduleMs: sweeps * 60_000 }) + '\n')
    expect(found).toBe(count); expect(reads).toBe(count); expect(scans).toBe(sweeps)
  }
})
