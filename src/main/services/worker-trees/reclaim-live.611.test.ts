import { expect, it, vi } from 'vitest'
const state = vi.hoisted(() => ({ awake: false, commit: null as string | null, rows: [] as any[] }))
vi.mock('electron', () => ({ app: { getPath: () => '/app' } }))
vi.mock('../lanes/host', () => ({ lanes: () => ({ list: () => state.rows }) }))
vi.mock('../tab-store', () => ({ tabStore: { paneAwake: () => state.awake } }))
vi.mock('../build-commit', () => ({ buildCommit: () => state.commit }))
import { reclaimLane, reclaimFreeBytes } from './reclaim-live'
import type { TreeRecord } from './sweep'

it('requires a unique mapping and an owner that is not awake and holds no open lane', () => {
  const record = { main: '/repo', branch: 'hw/test' } as TreeRecord
  const lane = { id: '611', owner: { paneId: 'owner', name: 'Worker' }, reviewer: { paneId: 'rev' }, state: 'shipped', shippedIn: { sha: 'proof' }, artifacts: { branch: { main: '/repo', name: 'hw/test' } } }
  state.rows = [lane]; state.awake = false
  expect(reclaimLane(record)).toEqual({ id: '611', owner: 'Worker', state: 'shipped', proof: 'proof' })
  state.awake = true; expect(reclaimLane(record)).toBeNull()
  state.awake = false; state.rows = [lane, lane]; expect(reclaimLane(record)).toBeNull()
  state.rows = []; expect(reclaimLane(record)).toBeNull()
  // 717: the archived owner of another, open lane keeps its tree.
  state.rows = [lane, { ...lane, id: '700', state: 'working', artifacts: {} }]; expect(reclaimLane(record)).toBeNull()
  state.rows = [lane, { ...lane, id: '700', state: 'reviewing', owner: { paneId: 'other' }, reviewer: { paneId: 'owner' }, artifacts: {} }]; expect(reclaimLane(record)).toBeNull()
})

it('717: a closed lane with no recorded proof is proved against the installed build, else not at all', () => {
  const record = { main: '/repo', branch: 'hw/test' } as TreeRecord
  const dropped = { id: '717', owner: { paneId: 'owner', name: 'Worker' }, reviewer: { paneId: 'rev' }, state: 'dropped', artifacts: { branch: { main: '/repo', name: 'hw/test' } } }
  state.rows = [dropped]; state.awake = false; state.commit = null
  expect(reclaimLane(record)).toBeNull()
  state.commit = 'installed'
  expect(reclaimLane(record)).toEqual({ id: '717', owner: 'Worker', state: 'dropped', proof: 'installed', released: true })
  state.rows = [{ ...dropped, state: 'passed' }]; expect(reclaimLane(record)).toBeNull()
  state.commit = null
})

it('measures actual df availability on the fixture volume', async () => {
  expect(await reclaimFreeBytes(process.cwd())).toBeGreaterThan(0)
})
