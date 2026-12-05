import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Domain } from '../../../shared/types'
import type { SplitNode } from '../../../shared/splitTree'
import { useTerminalStore, type TerminalTab } from '../../stores/terminalStore'

/**
 * 559: the grid keeps every LIVE tab mounted (xterm buffers, PTY output, drafts survive project switches), but a tab whose
 * panes are all archived holds no PTY and no xterm: its placeholder (PaneArchived) has nothing to keep warm. Mounting all
 * 2,617 of the founder's panes as hidden stacked tabs was ~20 elements each (the 514 rig at his fleet shape: 1,443 tabs →
 * 28,888 nodes, the largest block of his 63k–76k). A fully archived tab is in the DOM only while it is on screen.
 */
vi.mock('./TerminalPane', () => ({ TerminalPane: ({ paneId }: { paneId: string }) => <textarea data-pane={paneId} /> }))
const { TerminalGrid } = await import('./TerminalGrid')

const live = (id: string) => ({ kind: 'leaf', id, sessionId: `${id}-s`, paneKind: 'claude' }) as SplitNode
const asleep = (id: string) => ({ kind: 'leaf', id, sessionId: `${id}-s`, paneKind: 'claude', archived: { at: 1_000, reason: 'idle' } }) as SplitNode
const shell = (id: string) => ({ kind: 'leaf', id, sessionId: `${id}-s`, paneKind: 'shell' }) as SplitNode
const ssh = (id: string) => ({ kind: 'leaf', id, sessionId: `${id}-s`, paneKind: 'ssh' }) as SplitNode
const view = (id: string) => ({ kind: 'leaf', id, paneKind: 'view', viewKind: 'preview' }) as SplitNode
const branch = (id: string, a: SplitNode, b: SplitNode) => ({ kind: 'branch', id, direction: 'right', a, b }) as SplitNode
const tab = (id: string, domainId: string, tree: SplitNode, activePaneId: string): TerminalTab => ({ id, domainId, cwd: '/w', title: id, tree, activePaneId })
const billy = { id: 'd-billy', name: 'BirdBite', isActive: true } as Domain
const gridTabs = () => [...document.querySelectorAll<HTMLElement>('[data-grid-tab]')].map(e => e.dataset.gridTab!).sort()

beforeEach(() => {
  Object.assign(window.workspace, { listAgentAdapters: vi.fn(async () => []), tabs: { setActivePane: vi.fn(async () => {}), unarchivePane: vi.fn(async () => ({ ok: true })) }, archive: { counts: vi.fn(async () => null) } })
  const tabs: Record<string, TerminalTab> = {
    a: tab('a', 'd-billy', live('pa'), 'pa'),
    b: tab('b', 'd-robo', live('pb'), 'pb'),
    // A split with one live and one asleep pane: live, stays mounted.
    mixed: tab('mixed', 'd-robo', branch('br', live('ml'), asleep('ma')), 'ml'),
    // r2 (review P1): an archived agent beside a live helper shell, an SSH pane, or a view pane: the tab is live, whatever
    // `tabArchiveState.fullyArchived` says of its agent leaves.
    helper: tab('helper', 'd-robo', branch('bh', asleep('ha'), shell('hs')), 'hs'),
    remote: tab('remote', 'd-robo', branch('bs', asleep('sa'), ssh('ss')), 'ss'),
    viewer: tab('viewer', 'd-robo', branch('bv', asleep('va'), view('vv')), 'vv'),
    // Two archived agents and nothing else: archived, leaves the stack.
    pair: tab('pair', 'd-robo', branch('bp', asleep('pa1'), asleep('pa2')), 'pa1'),
  }
  for (let i = 0; i < 40; i++) tabs[`z${i}`] = tab(`z${i}`, i % 2 ? 'd-billy' : 'd-robo', asleep(`pz${i}`), `pz${i}`)
  useTerminalStore.getState().hydrate({
    tabs,
    tabsByDomain: { 'd-billy': Object.keys(tabs).filter(id => tabs[id].domainId === 'd-billy'), 'd-robo': Object.keys(tabs).filter(id => tabs[id].domainId === 'd-robo') },
    activeTabByDomain: { 'd-billy': 'a', 'd-robo': 'b' },
  })
})
afterEach(() => cleanup())

describe('559: hidden fully-archived tabs are not in the grid', () => {
  it('mounts every live tab of every project and no hidden asleep tab', () => {
    render(<TerminalGrid domain={billy} />)
    expect(gridTabs()).toEqual(['a', 'b', 'helper', 'mixed', 'remote', 'viewer'])
    expect(document.querySelector('[data-pane="pa"]')).not.toBeNull()
    expect(document.querySelector('[data-pane="pb"]'), 'another project\'s live tab stays warm').not.toBeNull()
    expect(document.querySelector('[data-pane="ml"]'), 'a split with a live pane stays warm').not.toBeNull()
    expect(document.querySelector('[data-pane="hs"]'), 'a live helper shell beside an archived agent stays warm').not.toBeNull()
    expect(document.querySelector('[data-pane="ss"]'), 'a live SSH pane beside an archived agent stays warm').not.toBeNull()
    expect(document.querySelector('[data-grid-tab="viewer"]'), 'a view pane beside an archived agent stays mounted').not.toBeNull()
    expect([...document.querySelectorAll<HTMLElement>('[data-pane-archived]')].map(e => e.dataset.paneArchived).sort(), 'archived placeholders only inside mounted live tabs').toEqual(['ha', 'ma', 'sa', 'va'])
  })

  it('an asleep tab mounts (its placeholder on screen) when it becomes the active tab, and leaves again when hidden', async () => {
    render(<TerminalGrid domain={billy} />)
    await act(async () => { useTerminalStore.setState(s => ({ activeTabByDomain: { ...s.activeTabByDomain, 'd-billy': 'z1' } })) })
    expect(gridTabs()).toEqual(['a', 'b', 'helper', 'mixed', 'remote', 'viewer', 'z1'])
    const shown = document.querySelector<HTMLElement>('[data-grid-tab="z1"]')!
    expect(shown.style.visibility).toBe('visible')
    expect(shown.querySelector('[data-pane-archived="pz1"]'), 'the archived placeholder is what shows').not.toBeNull()
    await act(async () => { useTerminalStore.setState(s => ({ activeTabByDomain: { ...s.activeTabByDomain, 'd-billy': 'a' } })) })
    expect(gridTabs()).toEqual(['a', 'b', 'helper', 'mixed', 'remote', 'viewer'])
  })

  it('a hidden live tab\'s pane header is an empty strip of the same height; the shown tab has the full header', () => {
    render(<TerminalGrid domain={billy} />)
    const hidden = document.querySelector<HTMLElement>('[data-grid-tab="b"]')!, shown = document.querySelector<HTMLElement>('[data-grid-tab="a"]')!
    expect(hidden.style.visibility).toBe('hidden')
    const strip = hidden.querySelector<HTMLElement>('[data-pane-strip-hidden]')!
    expect(strip, 'the strip keeps the header\'s place').not.toBeNull()
    expect(strip.className).toContain('h-7')
    expect(hidden.querySelector('button[title^="Close pane"]'), 'no header controls in a hidden tab').toBeNull()
    expect(shown.querySelector('[data-pane-strip-hidden]')).toBeNull()
    expect(shown.querySelector('button[title^="Close pane"]')).not.toBeNull()
  })

  it('review (Codex r1): a live helper shell beside an archived agent keeps its element and state when its tab hides', () => {
    const view = render(<TerminalGrid domain={billy} focusTabId="helper" focusPaneId="hs" />)
    const shellPane = document.querySelector<HTMLTextAreaElement>('[data-pane="hs"]')!
    expect(shellPane).not.toBeNull()
    shellPane.value = 'retained terminal state'
    view.rerender(<TerminalGrid domain={billy} focusTabId="a" focusPaneId="pa" />)
    const after = document.querySelector<HTMLTextAreaElement>('[data-pane="hs"]')
    expect(after, 'the live helper shell stays mounted when its archived-agent tab hides').toBe(shellPane)
    expect(after?.value).toBe('retained terminal state')
    expect(document.querySelector<HTMLElement>('[data-grid-tab="helper"]')!.style.visibility).toBe('hidden')
  })

  it('the Home dock focus mounts an asleep tab too, and a woken tab stays mounted once it is live', async () => {
    const view = render(<TerminalGrid domain={billy} focusTabId="z2" focusPaneId="pz2" />)
    expect(gridTabs()).toEqual(['a', 'b', 'helper', 'mixed', 'remote', 'viewer', 'z2'])
    // Main wakes it: the leaf gets a fresh session and loses `archived`; the tab is live now and stays mounted when the dock moves on.
    await act(async () => { useTerminalStore.setState(s => ({ tabs: { ...s.tabs, z2: { ...s.tabs.z2, tree: live('pz2') } } })) })
    view.rerender(<TerminalGrid domain={billy} focusTabId="a" focusPaneId="pa" />)
    expect(gridTabs()).toEqual(['a', 'b', 'helper', 'mixed', 'remote', 'viewer', 'z2'])
    expect(document.querySelector('[data-pane="pz2"]')).not.toBeNull()
  })
})
