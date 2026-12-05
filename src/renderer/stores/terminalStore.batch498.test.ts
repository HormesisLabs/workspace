import { beforeEach, expect, it, vi } from 'vitest'
import { useTerminalStore } from './terminalStore'
import { makeLeaf } from '../utils/splitTree'
import { useDomainStore } from './domainStore'
const row = (id: string) => ({ id, domainId: null, cwd: '/synthetic', title: id, tree: makeLeaf(`pane-${id}`, `pty-${id}`), activePaneId: `pane-${id}` })
beforeEach(() => {
  useTerminalStore.setState({ tabs: {}, tabsByDomain: {}, activeTabByDomain: {} })
  useDomainStore.setState({ domains: [], unknownDomainIds: new Set() })
})
it('applies 1161 canonical rows in one store publication and one IPC fetch', async () => {
  const changes = Array.from({ length: 1161 }, (_, i) => ({ id: `tab-${i}`, kind: 'updated' as const }))
  const getMany = vi.fn(async (ids: string[]) => Object.fromEntries(ids.map(id => [id, row(id)])))
  window.workspace = { tabs: { get: vi.fn(async (id: string) => row(id)), getMany } } as unknown as typeof window.workspace
  const notify = vi.fn(), unsubscribe = useTerminalStore.subscribe(notify)
  try {
    await useTerminalStore.getState().reconcileTabs(changes)
    expect(Object.keys(useTerminalStore.getState().tabs)).toHaveLength(1161)
    expect(notify).toHaveBeenCalledTimes(1)
    expect(getMany).toHaveBeenCalledTimes(1)
    expect(window.workspace.tabs.get).not.toHaveBeenCalled()
  } finally { unsubscribe() }
})
it('preserves unchanged domain ordering and active references for metadata-only updates', async () => {
  const original = row('a'), order = { __global__: ['a'] }, active = { __global__: 'a' }
  useTerminalStore.setState({ tabs: { a: original }, tabsByDomain: order, activeTabByDomain: active })
  window.workspace = { tabs: { getMany: async () => ({ a: { ...original, title: 'new' } }), get: async () => ({ ...original, title: 'new' }) } } as unknown as typeof window.workspace
  await useTerminalStore.getState().reconcileTabs([{ id: 'a', kind: 'updated' }])
  expect(useTerminalStore.getState().tabsByDomain).toBe(order)
  expect(useTerminalStore.getState().activeTabByDomain).toBe(active)
})
