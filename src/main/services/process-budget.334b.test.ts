import { expect, it } from 'vitest'
import { paneProcessTasks, type ProcessRow } from './pane-archive-signals'

it('a 785-pane sweep reuses the process index and leaves the event loop within 50 ms', async () => {
  const rows: ProcessRow[] = Array.from({ length: 785 }, (_, i) => [
    { pid: 10 + i * 3, ppid: 1, comm: 'zsh', command: '/bin/zsh' },
    { pid: 11 + i * 3, ppid: 10 + i * 3, comm: 'claude', command: 'claude' },
    { pid: 12 + i * 3, ppid: 11 + i * 3, comm: 'node', command: 'node /rig/hook-toast.js poll' },
  ]).flat()
  // A moderately busy workstation, including processes outside this fleet.
  rows.push(...Array.from({ length: 4000 }, (_, i) => ({ pid: 10000 + i, ppid: 1, comm: 'unrelated', command: 'unrelated' })))
  let visits = 0
  const iterator = rows[Symbol.iterator].bind(rows)
  rows[Symbol.iterator] = function* () { for (const row of iterator()) { visits++; yield row } return undefined }
  let beatAt = 0
  const start = performance.now()
  const heartbeat = new Promise<void>(resolve => setTimeout(() => { beatAt = performance.now(); resolve() }, 0))
  const results = Array.from({ length: 785 }, (_, i) => paneProcessTasks(rows, 10 + i * 3, 'claude'))
  const sweepMs = performance.now() - start
  await heartbeat
  console.info('[334b] process sweep', { panes: results.length, rows: rows.length, visits, sweepMs, heartbeatMs: beatAt - start })
  expect(results.every(r => r.agentTasks.length === 0 && r.shellTasks.length === 0)).toBe(true)
  expect(visits, 'index the process table once, not twice per pane').toBeLessThanOrEqual(rows.length * 2)
  expect(sweepMs, '785-pane synchronous sweep budget').toBeLessThan(50)
  expect(beatAt - start, 'main-loop heartbeat budget').toBeLessThan(50)
})
