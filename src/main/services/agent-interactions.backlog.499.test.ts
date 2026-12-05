import { mkdtemp, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { expect, it, vi } from 'vitest'
import { trackTempDir } from '../test-support/temp-dirs'
vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))
import { InteractionStore } from './agent-interactions'

// Timing assertions are run separately with a HEAVY ticket, never in the ordinary closure gate.
it.runIf(process.env.HW_INTERACTION_PERF === '1')('accepts a sustained 130k pending backlog with begin p95 below 5ms', async () => {
  const dir = trackTempDir(await mkdtemp(join(tmpdir(), 'hw499-backlog-')))
  const path = join(dir, 'history.json')
  const input = { kind: 'delegation' as const, text: 'backlog', source: { paneId: 'a', sessionId: 'a', title: 'A' }, target: { paneId: 'b', sessionId: 'b', title: 'B' } }
  await writeFile(path, JSON.stringify({ version: 1, items: Array.from({ length: 130000 }, (_, i) => ({ ...input, text: `task ${i}`, taskId: `T-${i}`, id: `r${i}`, at: i, updatedAt: i, status: 'pending', truncated: false })) }))
  const store = new InteractionStore(path)
  // Also a RED probe of the former spread/cap failure, before the timed steady-state sample.
  await expect(store.begin(input)).resolves.toMatchObject({ status: 'pending' })
  const times: number[] = []
  for (let i = 0; i < 100; i++) {
    const start = performance.now()
    await store.begin({ ...input, text: `new message ${i}` })
    times.push(performance.now() - start)
  }
  times.sort((a,b) => a-b)
  const metrics = JSON.stringify({ rows: 130101, p95Ms: times[94], maxMs: times[99] })
  console.log(metrics)
  if (process.env.HW_INTERACTION_PERF_REPORT) await writeFile(process.env.HW_INTERACTION_PERF_REPORT, metrics + '\n')
  expect(times[94]).toBeLessThan(5)
  expect(await store.stats()).toMatchObject({ pending: 130101 })
  expect(await store.get('r0')).toBeDefined()
  await store.dispose()
}, 120000)
