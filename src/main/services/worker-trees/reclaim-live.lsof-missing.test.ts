import { beforeEach, expect, it } from 'vitest'
import { vi } from 'vitest'
vi.mock('electron', () => ({ app: { getPath: () => '/app' } }))
vi.mock('../lanes/host', () => ({ lanes: () => ({ list: () => [] }) }))
vi.mock('../tab-store', () => ({ tabStore: { paneAwake: () => false } }))
vi.mock('../build-commit', () => ({ buildCommit: () => null }))
import { reclaimOpenFiles } from './reclaim-live'
import { lsofKnownMissing, LSOF_MISSING_MESSAGE, resetLsofMissingForTests } from '../lsof-missing'

type Done = (err: unknown, stdout: string, stderr: string) => void
const enoent = () => Object.assign(new Error('spawn lsof ENOENT'), { code: 'ENOENT', syscall: 'spawn lsof', path: 'lsof' })
const runner = (err: unknown, stdout = '', stderr = '') => (_cmd: string, _args: string[], _opts: object, done: Done) => { done(err, stdout, stderr) }
const sink = () => { const lines: string[] = []; return { lines, warn: (m: string) => { lines.push(m) } } }

beforeEach(() => resetLsofMissingForTests())

it('Linux without lsof: the tree counts as in use ("cannot tell"), so it is kept, and the log says why once', async () => {
  const log = sink()
  expect(await reclaimOpenFiles('/work/tree', { run: runner(enoent()), platform: 'linux', log })).toBe(true)
  expect(await reclaimOpenFiles('/work/tree-2', { run: runner(enoent()), platform: 'linux', log })).toBe(true)
  expect(log.lines).toEqual([LSOF_MISSING_MESSAGE])
  expect(lsofKnownMissing()).toBe(true)
})

it('an lsof that ran and found nothing (exit 1, no output) is still "not in use"; one that printed names is in use', async () => {
  const log = sink()
  expect(await reclaimOpenFiles('/work/tree', { run: runner(Object.assign(new Error('x'), { code: 1 })), platform: 'linux', log })).toBe(false)
  expect(await reclaimOpenFiles('/work/tree', { run: runner(null, 'p1\nn/work/tree/f\n'), platform: 'linux', log })).toBe(true)
  expect(lsofKnownMissing()).toBe(false)
  expect(log.lines).toEqual([])
})
