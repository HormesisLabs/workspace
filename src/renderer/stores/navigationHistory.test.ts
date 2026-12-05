import { describe, it, expect, beforeEach, vi } from 'vitest'
import { useNavigationHistory } from './navigationHistory'
import { useTerminalStore, type TerminalTab } from './terminalStore'
import { emptyStack } from '../lib/visit-stack'

/**
 * TASK AO — the WIRING, not the rules.
 *
 * lib/visit-stack.test.ts proves the stack behaves; this proves the app feeds
 * it correctly. Everything goes through terminalStore.setActiveTab — strip
 * click, sidebar, ⌘1-9, toast, agent, Back itself — so if the source is
 * dropped anywhere along that path the stack silently records the wrong
 * history, which is the failure mode that makes Back worse than useless.
 */

const activeTabCalls: Array<{ domainId: string | null; tabId: string; source?: string }> = []

function tab(id: string, domainId: string): TerminalTab {
  return {
    id,
    domainId,
    cwd: '/w',
    title: id,
    tree: { kind: 'leaf', id: `${id}-p`, sessionId: `${id}-s` } as TerminalTab['tree'],
    activePaneId: `${id}-p`,
  }
}

beforeEach(() => {
  activeTabCalls.length = 0
  useNavigationHistory.setState({ stack: emptyStack() })
  const w = window.workspace as unknown as Record<string, unknown>
  w.tabs = {
    setActiveTab: vi.fn(async (domainId: string | null, tabId: string, source?: string) => {
      activeTabCalls.push({ domainId, tabId, source })
    }),
    get: vi.fn(async () => null),
  }
  useTerminalStore.getState().hydrate({
    tabs: {
      ingest: tab('ingest', 'billy'),
      dedupe: tab('dedupe', 'billy'),
      reels: tab('reels', 'robo'),
      collatz: tab('collatz', 'pnp'),
    },
    tabsByDomain: { billy: ['ingest', 'dedupe'], robo: ['reels'], pnp: ['collatz'] },
    activeTabByDomain: {},
  })
})

const trail = () => useNavigationHistory.getState().stack.entries.map((e) => e.tabId)
const at = () => {
  const { entries, index } = useNavigationHistory.getState().stack
  return entries[index]?.tabId ?? null
}
const focus = (domainId: string, tabId: string, source?: 'human' | 'agent' | 'history' | 'restore') =>
  useTerminalStore.getState().setActiveTab(domainId, tabId, source)

describe('focus history wiring (TASK AO)', () => {
  it('records a cross-project visit sequence and walks it back and forward', async () => {
    await focus('billy', 'ingest')
    await focus('pnp', 'collatz')
    await focus('robo', 'reels')
    expect(trail()).toEqual(['ingest', 'collatz', 'reels'])

    const nav = useNavigationHistory.getState()
    expect(nav.stepBack()).toEqual({ tabId: 'collatz', domainId: 'pnp' })
    expect(nav.stepBack()).toEqual({ tabId: 'ingest', domainId: 'billy' })
    expect(nav.stepBack()).toBeNull() // start of history
    expect(nav.stepForward()).toEqual({ tabId: 'collatz', domainId: 'pnp' })
  })

  it('tells MAIN the source, so Recent can ignore what the human did not do', async () => {
    await focus('billy', 'ingest')
    await focus('robo', 'reels', 'agent')
    expect(activeTabCalls.map((c) => c.source)).toEqual(['human', 'agent'])
  })

  it('truncates the forward branch when a new tab is picked after going back', async () => {
    await focus('billy', 'ingest')
    await focus('billy', 'dedupe')
    await focus('robo', 'reels')
    useNavigationHistory.getState().stepBack()
    useNavigationHistory.getState().stepBack() // back at 'ingest'
    expect(useNavigationHistory.getState().canGoForward()).toBe(true)

    await focus('pnp', 'collatz') // a new choice abandons the future not taken
    expect(trail()).toEqual(['ingest', 'collatz'])
    expect(useNavigationHistory.getState().canGoForward()).toBe(false)
  })

  it('drops a closed tab so Back can never land on it', async () => {
    await focus('billy', 'ingest')
    await focus('robo', 'reels')
    await focus('pnp', 'collatz')
    // Whatever closes it — strip ×, ⌘W, an agent, a deleted project — every
    // removal reaches reconcileTab.
    await useTerminalStore.getState().reconcileTab('reels', 'removed')
    expect(trail()).toEqual(['ingest', 'collatz'])
    expect(useNavigationHistory.getState().stepBack()).toEqual({
      tabId: 'ingest',
      domainId: 'billy',
    })
  })

  it('does not record back/forward navigation as a new visit', async () => {
    // If `history` pushed, the stack would grow on every Back and the cursor
    // would never move — Back would look broken after one press.
    await focus('billy', 'ingest')
    await focus('robo', 'reels')
    const target = useNavigationHistory.getState().stepBack()!
    await focus(target.domainId!, target.tabId, 'history')
    expect(trail()).toEqual(['ingest', 'reels'])
    expect(at()).toBe('ingest')
    expect(useNavigationHistory.getState().canGoForward()).toBe(true)
  })

  it('lets Back undo an agent jump, and lands where the human actually was', async () => {
    // An agent's activateTab moved the view, so Back has to be able to return.
    await focus('billy', 'ingest')
    await focus('robo', 'reels', 'agent')
    expect(trail()).toEqual(['ingest', 'reels'])
    expect(useNavigationHistory.getState().stepBack()).toEqual({
      tabId: 'ingest',
      domainId: 'billy',
    })
  })

  it('does not let a boot restore push a visit', async () => {
    // The seed is a POSITION, not a move. A restore that pushed would leave a
    // phantom first entry and make the first Back go nowhere the human chose.
    await focus('billy', 'ingest', 'restore')
    expect(trail()).toEqual([])
    expect(useNavigationHistory.getState().canGoBack()).toBe(false)
  })

  it('does not grow the stack when the same tab is re-activated', async () => {
    // Clicking the tab you are already on, or a second ⌘1.
    await focus('billy', 'ingest')
    await focus('billy', 'ingest')
    await focus('billy', 'ingest')
    expect(trail()).toEqual(['ingest'])
  })
})
