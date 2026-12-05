/**
 * Renderer-side terminal store tests.
 *
 * The store is now a read-only cache backed by the main-process TabStore via
 * IPC — mutations are fire-and-forget IPC calls that the test harness can't
 * meaningfully observe. We test only what lives in the renderer:
 *   - hydrate(): initial bulk load from a main-side snapshot
 *   - reconcileTab(): apply per-tab change broadcasts
 *   - selectors: getTabsForDomain / getActiveTab
 *
 * End-to-end mutation correctness is the main-side TabStore's responsibility
 * and is covered there.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { useTerminalStore } from './terminalStore'
import { useDomainStore } from './domainStore'
import { makeLeaf, type SplitNode } from '../utils/splitTree'
import type { Domain } from '../../shared/types'

function reset() {
  useTerminalStore.setState({
    tabsByDomain: {},
    tabs: {},
    activeTabByDomain: {},
  })
  useDomainStore.setState({ domains: [], unknownDomainIds: new Set() })
}

function mkDomain(id: string): Domain {
  return {
    id,
    parentId: null,
    name: id,
    icon: null,
    description: null,
    projectPath: `/Users/test/${id}`,
    isActive: true,
    pressure: 0,
    momentum: 0,
    healthStatus: 'healthy',
    healthData: null,
    lastSignalAt: null,
    lastCommitAt: null,
    railwayProjectId: null,
    railwayServiceId: null,
    railwayEnvironmentId: null,
    colorId: null,
    iconDataUrl: null,
    defaultPaneKind: null,
    muteToasts: false,
    defaultSshHost: null,
    defaultTmuxSession: null,
  } as Domain
}

function mkTab(id: string, domainId: string | null, paneId = 'p1', sessionId = 's1') {
  return {
    id,
    domainId,
    cwd: '/Users/test',
    title: 'shell',
    tree: makeLeaf(paneId, sessionId) as SplitNode,
    activePaneId: paneId,
  }
}

describe('terminalStore', () => {
  beforeEach(reset)

  describe('hydrate', () => {
    it('replaces the store with the supplied snapshot', () => {
      useTerminalStore.getState().hydrate({
        tabs: { t1: mkTab('t1', 'd1') },
        tabsByDomain: { d1: ['t1'] },
        activeTabByDomain: { d1: 't1' },
      })

      const state = useTerminalStore.getState()
      expect(state.tabs.t1).toBeDefined()
      expect(state.tabsByDomain.d1).toEqual(['t1'])
      expect(state.activeTabByDomain.d1).toBe('t1')
    })
  })

  describe('reconcileTab', () => {
    it('"removed" strips the tab and updates active fallback', async () => {
      useTerminalStore.getState().hydrate({
        tabs: { t1: mkTab('t1', 'd1'), t2: mkTab('t2', 'd1') },
        tabsByDomain: { d1: ['t1', 't2'] },
        activeTabByDomain: { d1: 't2' },
      })

      await useTerminalStore.getState().reconcileTab('t2', 'removed')

      const state = useTerminalStore.getState()
      expect(state.tabs.t2).toBeUndefined()
      expect(state.tabsByDomain.d1).toEqual(['t1'])
      expect(state.activeTabByDomain.d1).toBe('t1')
    })

    it('"removed" for unknown id is a no-op', async () => {
      const before = JSON.stringify(useTerminalStore.getState())
      await useTerminalStore.getState().reconcileTab('does-not-exist', 'removed')
      expect(JSON.stringify(useTerminalStore.getState())).toBe(before)
    })

    it('"added" fetches the canonical row from main and inserts it', async () => {
      const fetched = mkTab('t1', 'd1', 'p1', 's1')
      globalThis.window = globalThis.window ?? {}
      window.workspace = {
        tabs: { get: vi.fn(async () => fetched) },
      } as unknown as Window['workspace']

      await useTerminalStore.getState().reconcileTab('t1', 'added')

      const state = useTerminalStore.getState()
      expect(state.tabs.t1).toEqual(fetched)
      expect(state.tabsByDomain.d1).toEqual(['t1'])
      // Auto-promotes when nothing was active
      expect(state.activeTabByDomain.d1).toBe('t1')
    })

    it('"updated" overwrites the row but leaves active untouched', async () => {
      const initial = mkTab('t1', 'd1', 'p1', 's1')
      useTerminalStore.getState().hydrate({
        tabs: { t1: initial, t2: mkTab('t2', 'd1') },
        tabsByDomain: { d1: ['t1', 't2'] },
        activeTabByDomain: { d1: 't2' }, // t2 active, NOT t1
      })

      const updated = { ...initial, title: 'renamed' }
      window.workspace = {
        tabs: { get: vi.fn(async () => updated) },
      } as unknown as Window['workspace']

      await useTerminalStore.getState().reconcileTab('t1', 'updated')

      const state = useTerminalStore.getState()
      expect(state.tabs.t1.title).toBe('renamed')
      // Active didn't change
      expect(state.activeTabByDomain.d1).toBe('t2')
    })

    it('treats "added" with null row from main as a removal', async () => {
      useTerminalStore.getState().hydrate({
        tabs: { t1: mkTab('t1', 'd1') },
        tabsByDomain: { d1: ['t1'] },
        activeTabByDomain: { d1: 't1' },
      })

      window.workspace = {
        tabs: { get: vi.fn(async () => null) },
      } as unknown as Window['workspace']

      await useTerminalStore.getState().reconcileTab('t1', 'added')
      expect(useTerminalStore.getState().tabs.t1).toBeUndefined()
    })
  })

  // ── #92: a tab must never be placed against a stale domains list ──
  //
  // An agent that calls createProject then openClaudePane in one tick makes the
  // tab broadcast arrive while the DOMAINS_UPDATED round-trip is still in
  // flight. Reconciling against the pre-create list rendered the pane under a
  // fallback project for a beat before it jumped home.
  describe('reconcileTab vs. a domains list that has not caught up', () => {
    it('waits for the tab’s brand-new domain to land, then places it there', async () => {
      // The renderer only knows the OLD project; main already has both.
      useDomainStore.setState({ domains: [mkDomain('d-old')] })
      const fetched = mkTab('t-new', 'd-new')
      const listDomains = vi.fn(async () => [mkDomain('d-old'), mkDomain('d-new')])
      window.workspace = {
        listDomains,
        tabs: { get: vi.fn(async () => fetched) },
      } as unknown as Window['workspace']

      // Ordering assertion: the moment the tab lands in the terminal store, the
      // domain store must ALREADY know its project — otherwise there is a frame
      // where the tab renders with nowhere to belong.
      let domainKnownWhenTabAppeared: boolean | null = null
      const unsub = useTerminalStore.subscribe((state) => {
        if (state.tabs['t-new'] && domainKnownWhenTabAppeared === null) {
          domainKnownWhenTabAppeared = useDomainStore.getState().getDomain('d-new') !== null
        }
      })

      await useTerminalStore.getState().reconcileTab('t-new', 'added')
      unsub()

      expect(listDomains).toHaveBeenCalledTimes(1)
      expect(domainKnownWhenTabAppeared).toBe(true)
      const state = useTerminalStore.getState()
      expect(state.tabsByDomain['d-new']).toEqual(['t-new'])
      expect(state.tabsByDomain['d-old'] ?? []).toEqual([])
      expect(state.activeTabByDomain['d-new']).toBe('t-new')
    })

    it('does not refetch domains for a global (null-domain) tab', async () => {
      const fetched = mkTab('t-global', null)
      const listDomains = vi.fn(async () => [])
      window.workspace = {
        listDomains,
        tabs: { get: vi.fn(async () => fetched) },
      } as unknown as Window['workspace']

      await useTerminalStore.getState().reconcileTab('t-global', 'added')

      expect(listDomains).not.toHaveBeenCalled()
      const state = useTerminalStore.getState()
      expect(state.tabsByDomain.__global__).toEqual(['t-global'])
      expect(state.activeTabByDomain.__global__).toBe('t-global')
    })

    it('does not refetch when the domain is already known', async () => {
      useDomainStore.setState({ domains: [mkDomain('d1')] })
      const listDomains = vi.fn(async () => [mkDomain('d1')])
      window.workspace = {
        listDomains,
        tabs: { get: vi.fn(async () => mkTab('t1', 'd1')) },
      } as unknown as Window['workspace']

      await useTerminalStore.getState().reconcileTab('t1', 'added')

      expect(listDomains).not.toHaveBeenCalled()
      expect(useTerminalStore.getState().tabsByDomain.d1).toEqual(['t1'])
    })

    it('places the tab anyway, refetching once, when its domain never appears', async () => {
      // A tab for a deleted (or archived) project: main still hands us the row,
      // but no fetch will ever produce the domain. Must not loop.
      const listDomains = vi.fn(async () => [mkDomain('d-old')])
      window.workspace = {
        listDomains,
        tabs: { get: vi.fn(async () => mkTab('t-orphan', 'd-gone')) },
      } as unknown as Window['workspace']

      await useTerminalStore.getState().reconcileTab('t-orphan', 'added')
      // Subsequent broadcasts for the same tab (title changes, pane updates)
      // must not each trigger another round-trip.
      for (let i = 0; i < 5; i++) {
        await useTerminalStore.getState().reconcileTab('t-orphan', 'updated')
      }

      expect(listDomains).toHaveBeenCalledTimes(1)
      expect(useTerminalStore.getState().tabsByDomain['d-gone']).toEqual(['t-orphan'])
    })

    it('still places the tab when the domains refetch itself fails', async () => {
      window.workspace = {
        listDomains: vi.fn(async () => {
          throw new Error('IPC down')
        }),
        tabs: { get: vi.fn(async () => mkTab('t1', 'd-new')) },
      } as unknown as Window['workspace']

      await useTerminalStore.getState().reconcileTab('t1', 'added')

      expect(useTerminalStore.getState().tabsByDomain['d-new']).toEqual(['t1'])
    })
  })

  describe('selectors', () => {
    beforeEach(() => {
      useTerminalStore.getState().hydrate({
        tabs: {
          a1: mkTab('a1', 'd1'),
          a2: mkTab('a2', 'd1'),
          b1: mkTab('b1', 'd2'),
        },
        tabsByDomain: { d1: ['a1', 'a2'], d2: ['b1'] },
        activeTabByDomain: { d1: 'a2', d2: 'b1' },
      })
    })

    it('getTabsForDomain returns tabs in insertion order', () => {
      const tabs = useTerminalStore.getState().getTabsForDomain('d1')
      expect(tabs.map((t) => t.id)).toEqual(['a1', 'a2'])
    })

    it('getActiveTab returns the currently active tab object', () => {
      expect(useTerminalStore.getState().getActiveTab('d1')?.id).toBe('a2')
      expect(useTerminalStore.getState().getActiveTab('d2')?.id).toBe('b1')
    })

    it('getActiveTab returns null for domains with no active', () => {
      expect(useTerminalStore.getState().getActiveTab('d-nope')).toBeNull()
    })

    it('getTabsForDomain returns empty array for unknown domain', () => {
      expect(useTerminalStore.getState().getTabsForDomain('d-nope')).toEqual([])
    })
  })
})
