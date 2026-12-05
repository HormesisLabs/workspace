// T-X9K1PJ: the sidebar's project tree reads the tier stamps DEFERRED and acks each committed value; the store applies
// main's stamps one slice (TIERS_SLICE) per committed tree render, so a 1,141-stamp burst never re-files the tree in one
// synchronous commit a key echo waits behind. r2 (Opus S1, his probe ported): time-paced slices coalesce behind the
// deferred read once the tree's render nears the gap (r3, Opus S2: a slowed parent render gave ONE 1,141-row commit), so
// r3 paces from the renderer on the tree's commit ack: the cap holds whatever the host load. Rows carry a synthetic cost.
import { act, cleanup, render, screen } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { memo, useDeferredValue, useEffect, useLayoutEffect, useRef } from 'react'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { TIERS_SLICE } from '../../shared/tab-tiers'
import { __resetTierQueue, useArchiveTierStore } from './archiveTierStore'

const N = 1141
const stamps = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => ({ tabId: `t-${from + i}`, panes: [`p-${from + i}`], tierAt: { [`p-${from + i}`]: 7 }, mainLeads: [] }))
const busy = (ms: number) => { const until = performance.now() + ms; while (performance.now() < until) { /* a slow render */ } }
const Row = memo(function Row({ i }: { i: number }) { let x = 0; for (let k = 0; k < 20_000; k++) x += k; return <div className="row"><span>{`tab ${i}${x % 2}`}</span></div> })
const commits: number[] = []
let parentCostMs = 0
/** The project tree's shape: a deferred read of the stamps, an ack of each committed value, rows that cost something. */
function Tree() {
  const tierAt = useDeferredValue(useArchiveTierStore((s) => s.tierAt))
  useLayoutEffect(() => { useArchiveTierStore.getState().committed(tierAt) }, [tierAt])
  useEffect(() => useArchiveTierStore.getState().treeMounted(), [])
  const prev = useRef(0)
  if (parentCostMs) busy(parentCostMs)
  const live: number[] = []
  for (let i = 0; i < N; i++) if (!tierAt[`p-${i}`]) live.push(i)
  useLayoutEffect(() => { const moved = N - live.length - prev.current; if (moved) commits.push(moved); prev.current = N - live.length })
  return <output>{live.map((i) => <Row key={i} i={i} />)}</output>
}
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
const outsideAct = async (fn: () => Promise<void>) => {
  const g = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  g.IS_REACT_ACT_ENVIRONMENT = false
  try { await fn() } finally { g.IS_REACT_ACT_ENVIRONMENT = true }
}
beforeEach(() => { commits.length = 0; parentCostMs = 0; __resetTierQueue(); useArchiveTierStore.setState({ tierAt: {}, mainLead: {} }) })
afterEach(() => { cleanup(); __resetTierQueue(); useArchiveTierStore.setState({ tierAt: {}, mainLead: {} }) })

it('the project tree reads tierAt through useDeferredValue and acks what it committed (WorkspaceLayout); App enqueues', () => {
  const layout = readFileSync('src/renderer/layouts/WorkspaceLayout.tsx', 'utf8') // vitest cwd = the tree
  expect(layout).toContain('useDeferredValue(useArchiveTierStore((s) => s.tierAt))')
  expect(layout).toContain('useArchiveTierStore.getState().committed(tierAt)')
  expect(readFileSync('src/renderer/App.tsx', 'utf8')).toContain('useArchiveTierStore.getState().enqueue(tiers)')
})

it(`1,141 stamps arriving at once: applied one slice per committed render, largest commit ≤ ${TIERS_SLICE} rows`, async () => {
  await outsideAct(async () => {
    render(<Tree />)
    await sleep(100)
    useArchiveTierStore.getState().enqueue(stamps(0, N))
    for (let i = 0; i < 100 && commits.reduce((a, b) => a + b, 0) < N; i++) await sleep(50)
  })
  expect(commits.reduce((a, b) => a + b, 0)).toBe(N)
  expect(Math.max(...commits)).toBeLessThanOrEqual(TIERS_SLICE)
  expect(commits.length).toBeGreaterThanOrEqual(Math.ceil(N / TIERS_SLICE))
  await act(async () => {})
  expect(screen.getByRole('status').querySelectorAll('.row')).toHaveLength(0)
}, 20_000)

it.each([200, 400, 800])('Opus S2/S3: a tree render of %i ms (a loaded host) still commits ≤ 128 rows at a time: the store waits for the ack, not the 400 ms fallback', async (cost) => {
  parentCostMs = cost
  await outsideAct(async () => {
    render(<Tree />)
    await sleep(cost + 100)
    useArchiveTierStore.getState().enqueue(stamps(0, N))
    for (let i = 0; i < 600 && commits.reduce((a, b) => a + b, 0) < N; i++) await sleep(50)
  })
  expect(commits.reduce((a, b) => a + b, 0)).toBe(N)
  expect(Math.max(...commits)).toBeLessThanOrEqual(TIERS_SLICE)
}, 90_000)

it('the layout registers its tree (WorkspaceLayout treeMounted)', () => {
  expect(readFileSync('src/renderer/layouts/WorkspaceLayout.tsx', 'utf8')).toContain('useArchiveTierStore.getState().treeMounted()')
})

it('no tree mounted (sidebar hidden): the slices still land, by the fallback timer', async () => {
  useArchiveTierStore.getState().enqueue(stamps(0, 300))
  expect(Object.keys(useArchiveTierStore.getState().tierAt)).toHaveLength(TIERS_SLICE)
  await sleep(1300)
  expect(Object.keys(useArchiveTierStore.getState().tierAt)).toHaveLength(300)
})

it('hydrate (a reload) drops queued slices: the snapshot is newer', () => {
  useArchiveTierStore.getState().enqueue(stamps(0, 300))
  useArchiveTierStore.getState().hydrate({})
  expect(Object.keys(useArchiveTierStore.getState().tierAt)).toHaveLength(0)
  useArchiveTierStore.getState().committed(useArchiveTierStore.getState().tierAt)
  expect(Object.keys(useArchiveTierStore.getState().tierAt)).toHaveLength(0)
})
