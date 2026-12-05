import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { planAgentSwitch } from './agent-switch'
import { HUMAN_BUSY, humanBusy, installHumanBusy, whenHumanFree } from './human-busy'
import { clearViewUndo, pushViewUndo, undoViewChange } from './view-undo'
import { dockBesideMap, useHome } from './open-home'
import type { TerminalTab } from '../stores/terminalStore'
import type { SplitNode } from '../../shared/splitTree'

/** 359 N1: the pieces behind "an agent's switch lands beside the map", one rule each. App-level: App.agent-switch.359.test.tsx. */

const leaf = (id: string, paneKind: string, extra: Record<string, unknown> = {}) => ({ kind: 'leaf', id, sessionId: `${id}-s`, paneKind, ...extra }) as SplitNode
const split = (a: SplitNode, b: SplitNode) => ({ kind: 'branch', id: `br-${a.id}`, direction: 'right', a, b }) as SplitNode
const tab = (id: string, tree: SplitNode, activePaneId: string, extra: Partial<TerminalTab> = {}): TerminalTab => ({ id, domainId: 'd', cwd: '/w', title: id, tree, activePaneId, ...extra })

describe('planAgentSwitch: where each kind of pane lands', () => {
  const tabs = {
    agent: tab('agent', leaf('a', 'claude'), 'a'),
    codex: tab('codex', leaf('c', 'codex', { userTitle: 'Rev' }), 'c'),
    pair: tab('pair', split(leaf('p-shell', 'shell'), leaf('p-agent', 'claude')), 'p-shell'),
    beside: tab('beside', split(leaf('b-agent', 'claude'), leaf('b-view', 'view', { viewKind: 'dynamic' })), 'b-view'),
    shell: tab('shell', leaf('s', 'shell'), 's'),
    ssh: tab('ssh', leaf('h', 'ssh'), 'h'),
    graphs: tab('graphs', leaf('g', 'view', { viewKind: 'agent-graph' }), 'g'),
    preview: tab('preview', leaf('pv', 'view', { viewKind: 'preview' }), 'pv', { region: 'right', ownerTabId: 'agent' } as Partial<TerminalTab>),
  }
  it('an agent tab docks its agent; a named pane docks that pane, with its own name', () => {
    expect(planAgentSwitch(tabs, { tabId: 'agent' })).toEqual({ kind: 'dock', terminal: { tabId: 'agent', paneId: 'a', title: 'agent' } })
    expect(planAgentSwitch(tabs, { paneId: 'c' })).toEqual({ kind: 'dock', terminal: { tabId: 'codex', paneId: 'c', title: 'Rev' } })
  })
  it('a tab whose focused pane is a shell beside an agent docks the agent; the shell named on its own keeps today\'s route', () => {
    expect(planAgentSwitch(tabs, { tabId: 'pair' })).toMatchObject({ kind: 'dock', terminal: { paneId: 'p-agent' } })
    expect(planAgentSwitch(tabs, { paneId: 'p-shell' })).toBeNull()
  })
  it('a view goes to the stage (a component split beside its agent, a Graphs tab)', () => {
    expect(planAgentSwitch(tabs, { tabId: 'beside' })).toEqual({ kind: 'stage', paneId: 'b-view' })
    expect(planAgentSwitch(tabs, { tabId: 'graphs' })).toEqual({ kind: 'stage', paneId: 'g' })
  })
  it('shells, ssh panes, a preview dock and unknown targets keep today\'s route (null)', () => {
    for (const target of [{ tabId: 'shell' }, { tabId: 'ssh' }, { tabId: 'preview' }, { tabId: 'gone' }, { paneId: 'gone' }, {}]) expect(planAgentSwitch(tabs, target)).toBeNull()
  })
})

describe('human-busy: typing and dragging hold a switch; the latest one lands', () => {
  let uninstall: () => void
  const field = () => { const t = document.createElement('textarea'); document.body.appendChild(t); t.focus(); return t }
  beforeEach(() => { vi.useFakeTimers(); HUMAN_BUSY.typingIdleMs = 3000; HUMAN_BUSY.maxWaitMs = 60_000; uninstall = installHumanBusy() })
  afterEach(() => { uninstall(); vi.useRealTimers(); document.body.innerHTML = '' })

  it('free: runs at once', () => {
    const run = vi.fn()
    expect(whenHumanFree(run)).toBe(true)
    expect(run).toHaveBeenCalledTimes(1)
  })
  it('a key in a text field holds the job until the quiet time after the LAST key', () => {
    const t = field()
    t.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }))
    const run = vi.fn()
    expect(whenHumanFree(run)).toBe(false)
    vi.advanceTimersByTime(2000)
    t.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', bubbles: true }))
    vi.advanceTimersByTime(2000)
    expect(run).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1100)
    expect(run).toHaveBeenCalledTimes(1)
  })
  it('shortcuts and modifiers are not typing (⌘⌥← Back never makes the human look busy)', () => {
    const t = field()
    t.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', metaKey: true, altKey: true, bubbles: true }))
    t.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift', bubbles: true }))
    expect(humanBusy()).toBe(false)
  })
  it('a key outside any text field is not typing', () => {
    const b = document.createElement('button'); document.body.appendChild(b); b.focus()
    b.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }))
    expect(humanBusy()).toBe(false)
  })
  it('a pointer held on the map holds the job until it is released; elsewhere it does not', () => {
    const map = document.createElement('div'); map.className = 'home-map-shell'; document.body.appendChild(map)
    const other = document.createElement('div'); document.body.appendChild(other)
    other.dispatchEvent(new PointerEvent('pointerdown', { button: 0, bubbles: true }))
    expect(humanBusy()).toBe(false)
    map.dispatchEvent(new PointerEvent('pointerdown', { button: 0, bubbles: true }))
    const run = vi.fn()
    expect(whenHumanFree(run)).toBe(false)
    vi.advanceTimersByTime(30_000)
    expect(run).not.toHaveBeenCalled()
    map.dispatchEvent(new PointerEvent('pointerup', { button: 0, bubbles: true }))
    expect(run).toHaveBeenCalledTimes(1)
  })
  it('a newer job replaces the waiting one ("replaced"); a job past the limit is dropped ("expired")', () => {
    const map = document.createElement('div'); map.className = 'home-map-shell'; document.body.appendChild(map)
    map.dispatchEvent(new PointerEvent('pointerdown', { button: 0, bubbles: true }))
    const first = { run: vi.fn(), drop: vi.fn() }, second = { run: vi.fn(), drop: vi.fn() }
    whenHumanFree(first.run, first.drop)
    whenHumanFree(second.run, second.drop)
    expect(first.drop).toHaveBeenCalledWith('replaced')
    vi.advanceTimersByTime(60_001)
    expect(second.drop).toHaveBeenCalledWith('expired')
    map.dispatchEvent(new PointerEvent('pointerup', { button: 0, bubbles: true }))
    expect(first.run).not.toHaveBeenCalled()
    expect(second.run).not.toHaveBeenCalled()
  })
})

describe('view-undo: Back takes the newest step only while its result is on screen', () => {
  beforeEach(() => { clearViewUndo(); useHome.setState({ open: false, bootDefault: false, terminal: undefined, inspectionRequest: 0 }) })
  it('undoes steps newest first', () => {
    const order: string[] = []
    pushViewUndo({ current: () => true, undo: () => order.push('a') })
    pushViewUndo({ current: () => true, undo: () => order.push('b') })
    expect(undoViewChange()).toBe(true)
    expect(undoViewChange()).toBe(true)
    expect(undoViewChange()).toBe(false)
    expect(order).toEqual(['b', 'a'])
  })
  it('a step whose result is gone clears the list and lets Back walk as usual', () => {
    const undo = vi.fn()
    pushViewUndo({ current: () => true, undo })
    pushViewUndo({ current: () => false, undo })
    expect(undoViewChange()).toBe(false)
    expect(undoViewChange()).toBe(false)
    expect(undo).not.toHaveBeenCalled()
  })
  it('dockBesideMap: Home opened for the dock closes again on Back; the human moving on makes it stale', () => {
    dockBesideMap({ tabId: 't', paneId: 'p', title: 'P' }, { undoable: true })
    expect(useHome.getState()).toMatchObject({ open: true, terminal: { paneId: 'p' } })
    expect(undoViewChange()).toBe(true)
    expect(useHome.getState()).toMatchObject({ open: false, terminal: undefined })
    dockBesideMap({ tabId: 't', paneId: 'p', title: 'P' }, { undoable: true })
    useHome.getState().inspect(undefined) // the human closed the dock
    expect(undoViewChange()).toBe(false)
    expect(useHome.getState().open).toBe(true)
  })
  it('re-docking the agent already docked adds no step', () => {
    useHome.setState({ open: true, terminal: { tabId: 't', paneId: 'p', title: 'P' } })
    dockBesideMap({ tabId: 't', paneId: 'p', title: 'P' }, { undoable: true, reveal: true })
    expect(undoViewChange()).toBe(false)
  })
})
