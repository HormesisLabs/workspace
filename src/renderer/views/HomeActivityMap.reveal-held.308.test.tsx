/**
 * 308 B (the agent, 3 Oct): "selecting or opening a deferred pane from its map card must count as a human reveal: the
 * founder looked at the stuck BirdBite panes and the log shows no origin=human wake". The map card of a held pane —
 * queued in the restore scheduler (`pending`), held by the live-agent budget (`launch-deferred`), suspended until shown
 * (`suspended`) — shows no terminal, so its selection reached main as nothing. A click or Enter on it now asks main to
 * reveal it (tabs.revealPane → origin=human). Same harness as asleep-look.270.test.tsx.
 */
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HomeActivityMap } from './HomeActivityMap'
import type { HomeAgent } from './home-map-model'
import { holdsForReveal } from './home/lead-and-wake'

const base = { projectId: 'bb', projectName: 'BirdBite', group: 'Ops' }
const restoring: HomeAgent = { ...base, paneId: 'bb-1', sessionId: 'pty-1', tabId: 'tab-1', title: 'capture · debug-capture-queue', displayName: 'Kip Q. — Agent', state: 'starting', availability: 'pending' }
const queued: HomeAgent = { ...base, paneId: 'bb-2', sessionId: 'pty-2', tabId: 'tab-2', title: 'Nils R.', state: 'queued', availability: 'launch-deferred', budget: { live: 60, budget: 60 } }
const suspended: HomeAgent = { ...base, paneId: 'bb-3', sessionId: 'pty-3', tabId: 'tab-3', title: 'Suspended helper', state: 'unknown', availability: 'suspended' }
const idle: HomeAgent = { ...base, paneId: 'bb-4', sessionId: 'pty-4', tabId: 'tab-4', title: 'Idle scout', state: 'idle' }
const archived: HomeAgent = { ...base, paneId: 'bb-5', sessionId: 'pty-5', tabId: 'tab-5', title: 'Asleep', state: 'asleep', asleep: true }

const tileOf = (paneId: string | undefined) => document.querySelector<SVGGElement>(`[data-home-agent][data-layout-key*="${paneId}"]`)!

describe('308 B: a held pane\'s map card is a human reveal', () => {
  const props = { runs: [], receipts: [], query: '', onAgent: vi.fn(), onRun: vi.fn(), onInspect: vi.fn() }
  let resolveReveal: (v: { ok: boolean; action: string }) => void = () => {}
  const revealPane = vi.fn((_paneId: string) => new Promise<{ ok: boolean; action: string }>(r => { resolveReveal = r }))
  const unarchivePane = vi.fn(async () => ({ ok: true }))
  beforeEach(() => {
    vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} }); localStorage.clear(); vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
    const w = window as unknown as { workspace?: Record<string, unknown> }
    w.workspace = { ...(w.workspace ?? {}), tabs: { ...((w.workspace?.tabs as object) ?? {}), revealPane, unarchivePane }, archive: { counts: async () => ({ total: 0 }) } }
    revealPane.mockClear(); unarchivePane.mockClear()
  })
  afterEach(() => { resolveReveal({ ok: true, action: 'restore' }); cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

  it.each([['restore-queued', restoring], ['budget-held', queued], ['suspended until shown', suspended]])('selecting a %s card asks main to reveal it, once while in flight', (_l, agent) => {
    render(<HomeActivityMap {...props} agents={[agent, idle]} />)
    fireEvent.click(tileOf(agent.paneId))
    expect(revealPane).toHaveBeenCalledTimes(1)
    expect(revealPane).toHaveBeenCalledWith(agent.paneId)
    fireEvent.click(tileOf(agent.paneId))
    expect(revealPane).toHaveBeenCalledTimes(1)
    expect(unarchivePane).not.toHaveBeenCalled()
  })

  it('opening it with Enter is the same reveal', () => {
    render(<HomeActivityMap {...props} agents={[queued]} />)
    fireEvent.keyDown(tileOf(queued.paneId), { key: 'Enter' })
    expect(revealPane).toHaveBeenCalledWith(queued.paneId)
  })

  it('a live card is never revealed this way, and an archived one keeps its own wake (unarchive)', () => {
    render(<HomeActivityMap {...props} agents={[idle, archived]} />)
    fireEvent.click(tileOf(idle.paneId))
    expect(revealPane).not.toHaveBeenCalled()
    fireEvent.click(tileOf(archived.paneId))
    expect(revealPane).not.toHaveBeenCalled()
    expect(unarchivePane).toHaveBeenCalledWith('tab-5', 'bb-5')
  })

  it('holdsForReveal: exactly the held availabilities', () => {
    expect([restoring, queued, suspended, idle, archived].map(holdsForReveal)).toEqual([true, true, true, false, false])
  })
})
