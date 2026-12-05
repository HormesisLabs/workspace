/** 580 (founder, 5 Nov): the real map draws what age and state keep, shows the rest on demand, and never loses history. */
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentInteraction } from '../../shared/agent-interactions'
import type { Domain } from '../../shared/types'
import { WIRE_QUIET_MS } from '../../shared/wire-quiet'
import { useDomainStore } from '../stores/domainStore'
import { HomeActivityMap } from './HomeActivityMap'
import { homeMapModel, type HomeAgent } from './home-map-model'
import { HOVER_INTENT_MS } from './home/HoverWires'
import { __resetTraceMemo } from './home/trace-routing'

const NOW = 1_800_000_000_000
const MIN = 60_000
const domain = (id: string, name: string) => ({ id, name, createdAt: '2026-05-01', parentId: null, icon: null, iconDataUrl: null, colorId: null, isActive: true, trashedAt: null, pinOrder: 0 }) as unknown as Domain
const agent = (i: number, group: string, extra: Partial<HomeAgent> = {}): HomeAgent => ({ paneId: `pane-${i}`, sessionId: `pane-${i}`, tabId: `t-${i}`, title: `Agent ${i}`, state: 'idle', projectId: 'project', group, ...extra }) as HomeAgent
const end = (a: HomeAgent) => ({ paneId: a.paneId, sessionId: a.sessionId!, title: a.title, projectId: a.projectId })
const message = (id: string, from: HomeAgent, to: HomeAgent, at: number): AgentInteraction => ({ id, at, updatedAt: at, kind: 'message', status: 'delivered', text: 'x', truncated: false, source: end(from), target: end(to) }) as AgentInteraction
const props = { runs: [], query: '', now: NOW, onAgent: vi.fn(), onRun: vi.fn(), onInspect: vi.fn() }
const wires = () => [...document.querySelectorAll('[data-trace^="link:"]')].map(w => w.getAttribute('data-trace')!)
const hoverWires = () => document.querySelectorAll('[data-hover-wire]').length
const card = (name: string) => [...document.querySelectorAll('[data-home-agent]')].find(c => c.textContent?.includes(name))!

const lead = agent(1, 'Lead', { agentIdentity: { name: 'Lead', role: 'Lead', source: 'user' } })
const quiet = agent(2, 'Backend', { spawnedBy: 'pane-1' }), busy = agent(3, 'Backend', { spawnedBy: 'pane-1' }), peer = agent(4, 'Frontend'), plain = agent(5, 'Backend')

beforeEach(() => {
  vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  localStorage.clear(); vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
  useDomainStore.setState({ domains: [domain('project', 'HormesisWorkspace')] }); __resetTraceMemo()
})
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); useDomainStore.setState({ domains: [] }) })

describe('at rest', () => {
  it('a creator line with fresh traffic stays; a quiet one has left the map', () => {
    render(<HomeActivityMap {...props} agents={[lead, quiet, busy, peer]} receipts={[message('m1', lead, busy, NOW - MIN), message('m2', lead, quiet, NOW - WIRE_QUIET_MS - MIN)]} />)
    expect(wires()).toHaveLength(1)
    expect(wires()[0]).toContain('pane-3')
  })
  it('one fresh message draws its wire: no count decides', () => {
    render(<HomeActivityMap {...props} agents={[lead, plain, peer]} receipts={[message('m1', plain, peer, NOW - MIN)]} />)
    expect(wires()).toHaveLength(1)
  })
  it('a request main says is still waiting keeps its wire past the quiet window', () => {
    const waiting = agent(4, 'Frontend', { handoffWait: { on: 'Agent 5', onPaneId: 'pane-5', since: NOW - 5 * WIRE_QUIET_MS, undelivered: false, more: 0, open: [{ paneId: 'pane-5', receiptId: 'old' }] } })
    render(<HomeActivityMap {...props} agents={[lead, plain, waiting]} receipts={[message('old', waiting, plain, NOW - 5 * WIRE_QUIET_MS)]} />)
    expect(wires()).toHaveLength(1)
  })
  it('the same old request with no wait has left', () => {
    render(<HomeActivityMap {...props} agents={[lead, plain, peer]} receipts={[message('old', peer, plain, NOW - 5 * WIRE_QUIET_MS)]} />)
    expect(wires()).toHaveLength(0)
  })
})

describe('on demand', () => {
  const receipts = [message('m2', lead, quiet, NOW - 2 * WIRE_QUIET_MS)]
  it('selecting a card draws its quiet wires', () => {
    render(<HomeActivityMap {...props} agents={[lead, quiet, peer]} receipts={receipts} selectedPaneId="pane-2" />)
    expect(wires()).toHaveLength(1)
  })
  it('hovering a card shows its quiet wires after the intent delay, moves no drawn wire, and clears on leave', () => {
    vi.useFakeTimers()
    render(<HomeActivityMap {...props} agents={[lead, quiet, busy, peer]} receipts={[...receipts, message('m1', lead, busy, NOW - MIN)]} />)
    const drawn = document.querySelector('[data-trace^="link:"] path')!.getAttribute('d')
    fireEvent.pointerEnter(card('Agent 2'))
    expect(hoverWires()).toBe(0)
    act(() => { vi.advanceTimersByTime(HOVER_INTENT_MS) })
    expect(hoverWires()).toBe(1)
    expect(wires()).toHaveLength(1)
    expect(document.querySelector('[data-trace^="link:"] path')!.getAttribute('d')).toBe(drawn)
    fireEvent.pointerLeave(card('Agent 2'))
    expect(hoverWires()).toBe(0)
  })
  it('a pointer passing over a card routes nothing', () => {
    vi.useFakeTimers()
    render(<HomeActivityMap {...props} agents={[lead, quiet, peer]} receipts={receipts} />)
    fireEvent.pointerEnter(card('Agent 2'))
    act(() => { vi.advanceTimersByTime(HOVER_INTENT_MS - 1) })
    fireEvent.pointerLeave(card('Agent 2'))
    act(() => { vi.advanceTimersByTime(HOVER_INTENT_MS) })
    expect(hoverWires()).toBe(0)
  })
})

describe('history', () => {
  it('the model keeps every quiet link: only drawing changes', () => {
    const m = homeMapModel([], [lead, quiet], [message('m2', lead, quiet, NOW - 5 * WIRE_QUIET_MS)], { now: NOW })
    expect(m.links.filter(l => l.kind === 'message')).toHaveLength(1)
    expect(m.links.filter(l => l.kind === 'spawned')).toHaveLength(1)
  })
})
