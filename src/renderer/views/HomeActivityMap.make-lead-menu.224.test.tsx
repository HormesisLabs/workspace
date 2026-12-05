import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HomeActivityMap } from './HomeActivityMap'
import type { HomeAgent } from './home-map-model'

/** 224 · the founder (founder-62.png): "make lead should be on right click never like this". 211 drew a gold "Make
 *  lead" button in the header of a project with no lead. It moves to the agent card's right-click menu; the header
 *  states the fact quietly (GUIDELINES §32: a live fact, no call-to-action). */
const amira: HomeAgent = { paneId: 'labs-1', sessionId: 'pty-labs', tabId: 'tab-labs', title: 'Finish LogRaven landing page', displayName: 'Amira N. — Agent',
  agentIdentity: { name: 'Amira N. — Agent', role: 'Agent', source: 'automatic' }, state: 'working', projectId: 'labs', projectName: 'HormesisLabs', group: null }
const scout: HomeAgent = { paneId: 'labs-2', sessionId: 'pty-scout', tabId: 'tab-scout', title: 'Revenue scout', state: 'idle', projectId: 'labs', projectName: 'HormesisLabs', group: 'Research' }
const sleeper: HomeAgent = { paneId: 'labs-3', sessionId: 'pty-sleep', tabId: 'tab-sleep', title: 'Old notes', state: 'asleep', asleep: true, projectId: 'labs', projectName: 'HormesisLabs', group: 'Research' }
const hwLead: HomeAgent = { paneId: 'hw-1', sessionId: 'pty-hw', tabId: 'tab-hw', title: 'HW PM', state: 'working', projectId: 'hw', projectName: 'HormesisWorkspace', group: 'Lead' }

const props = { runs: [], receipts: [], query: '', onAgent: vi.fn(), onRun: vi.fn(), onInspect: vi.fn() }
const promoteLead = vi.fn(async () => ({ tabId: 'tab-scout', paneId: 'labs-2', group: 'Lead', changed: true }))
const demoteLead = vi.fn(async () => ({ tabId: 'tab-hw', paneId: 'hw-1', group: null, changed: true }))
beforeEach(() => {
  vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} }); localStorage.clear(); vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
  const w = window as unknown as { workspace?: Record<string, unknown> }
  w.workspace = { ...(w.workspace ?? {}), tabs: { ...((w.workspace?.tabs as object) ?? {}), unarchivePane: vi.fn() }, agents: { ...((w.workspace?.agents as object) ?? {}), promoteLead, demoteLead }, archive: { counts: async () => ({ total: 0 }) } }
  promoteLead.mockClear(); demoteLead.mockClear()
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

const card = (label: RegExp) => [...document.querySelectorAll<SVGGElement>('[data-home-agent]')].find(el => label.test(el.getAttribute('aria-label') ?? ''))!
const menu = () => screen.queryByRole('menu', { name: /^Agent / })

describe('224 · Make lead', () => {
  it('R1 · the header has no Make lead button, and says "no lead" quietly with the right-click hint', () => {
    render(<HomeActivityMap {...props} agents={[amira, scout, hwLead]} />)
    expect(screen.queryByRole('button', { name: /Make .* lead/i })).toBeNull()
    expect(document.querySelector('.home-project-make-lead')).toBeNull()
    const fact = document.querySelectorAll('.home-project-no-lead')
    expect(fact).toHaveLength(1) // HormesisLabs only; HormesisWorkspace has its lead
    expect(fact[0].textContent).toBe('no lead')
    expect(fact[0].getAttribute('title')).toMatch(/right-click an agent → Make lead/)
  })

  it('R2 · right-click ANY live agent → "Make lead of <project>" → promoteLead on that agent; the menu closes', async () => {
    render(<HomeActivityMap {...props} agents={[amira, scout, hwLead]} />)
    fireEvent.contextMenu(card(/Revenue scout/))
    const m = menu()!
    expect(m).not.toBeNull()
    expect(screen.queryByRole('menu', { name: 'Map' })).toBeNull() // not the canvas menu
    const item = within(m).getByRole('menuitem', { name: /Make lead of HormesisLabs/ })
    expect(item).toBeEnabled()
    fireEvent.click(item)
    expect(promoteLead).toHaveBeenCalledWith('labs-2')
    expect(menu()).toBeNull()
  })

  // 335 (founder, 5 Oct: "promoting or demoting is one click on the card"): the lead's row is the inverse, enabled.
  it('R3 · the lead itself: ONE enabled row, "Remove as lead of <project>" → demoteLead; the menu closes', () => {
    render(<HomeActivityMap {...props} agents={[amira, hwLead]} />)
    fireEvent.contextMenu(card(/HW PM/))
    expect(menu()!.children).toHaveLength(1)
    const item = within(menu()!).getByRole('menuitem', { name: 'Remove as lead of HormesisWorkspace' })
    expect(item).toBeEnabled()
    fireEvent.click(item)
    expect(demoteLead).toHaveBeenCalledWith('hw-1')
    expect(promoteLead).not.toHaveBeenCalled()
    expect(menu()).toBeNull()
  })

  it('R4 · an asleep agent: disabled, wake it first', () => {
    render(<HomeActivityMap {...props} agents={[amira, sleeper]} />)
    fireEvent.contextMenu(card(/Old notes/))
    const item = within(menu()!).getByRole('menuitem', { name: /Make lead of HormesisLabs/ })
    expect(item).toBeDisabled()
    expect(menu()!.children).toHaveLength(1)
    expect(within(item).getByText('asleep · wake it first')).toBeTruthy()
  })

  it('R5 · Escape closes it; a right-click on empty canvas still opens the canvas menu', () => {
    render(<HomeActivityMap {...props} agents={[amira, scout]} />)
    fireEvent.contextMenu(card(/Revenue scout/))
    fireEvent.keyDown(menu()!, { key: 'Escape' })
    expect(menu()).toBeNull()
    fireEvent.contextMenu(screen.getByLabelText('Workspace activity map'))
    expect(screen.getByRole('menu', { name: 'Map' })).toBeTruthy()
    expect(menu()).toBeNull()
  })
})
