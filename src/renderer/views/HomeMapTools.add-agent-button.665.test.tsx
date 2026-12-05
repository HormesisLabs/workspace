/** 665 (first-run walk 664, snag 3): once a project has an agent, the overview's "Start an agent" is gone and the only way
 *  to a second one was the palette's unlabelled A tool, which refuses a click on empty canvas. The project's header keeps a
 *  "+ Agent" button: the A tool's own popover, opened for that project. On the real map. */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Domain } from '../../shared/types'
import { useDomainStore } from '../stores/domainStore'
import { HomeActivityMap } from './HomeActivityMap'
import { HOME_LAYOUT_KEY, readLayout } from './home-layout'
import type { HomeAgent } from './home-map-model'

const NOW = 1_800_000_000_000
const domain = (id: string, name: string, projectPath: string | null) => ({ id, name, projectPath, createdAt: '2026-05-01', parentId: null, icon: null, iconDataUrl: null, colorId: null, isActive: true, trashedAt: null, pinOrder: 0 }) as unknown as Domain
const grouped: HomeAgent[] = [
  { paneId: 'worker', sessionId: 's1', tabId: 't1', title: 'Worker', state: 'working', projectId: 'project', projectName: 'BirdBite', group: 'Team' },
  { paneId: 'peer', sessionId: 's2', tabId: 't2', title: 'Peer', state: 'working', projectId: 'project', projectName: 'BirdBite', group: 'Team' },
]
/** The walk's map: one project, its first agent, no group. */
const firstRun: HomeAgent[] = [{ paneId: 'first', sessionId: 's1', tabId: 't1', title: 'Nora', state: 'working', projectId: 'project', projectName: 'BirdBite' }]
const props = { runs: [], receipts: [], query: '', now: NOW, onAgent: vi.fn(), onRun: vi.fn(), onInspect: vi.fn() }
const pressed = () => ['Select', 'Hand', 'Add agent'].filter(n => within(screen.getByRole('toolbar', { name: 'Map tools' })).getByRole('button', { name: n }).getAttribute('aria-pressed') === 'true')
const addButton = () => screen.getByRole('button', { name: 'Add an agent to BirdBite' })
const boundary = (kind: 'project' | 'group') => { const r = document.querySelector(`rect.home-container-boundary[data-container-kind="${kind}"]`)!; const x = +r.getAttribute('x')!, y = +r.getAttribute('y')!; return { left: x, top: y, right: x + +r.getAttribute('width')!, bottom: y + +r.getAttribute('height')! } }
const cardRect = (name: string) => { const el = screen.getByRole('button', { name }); const x = Number(el.getAttribute('data-world-x')), y = Number(el.getAttribute('data-world-y')), w = Number(el.getAttribute('data-world-w')), h = Number(el.getAttribute('data-world-h')); return { left: x - w / 2, right: x + w / 2, top: y - h / 2, bottom: y + h / 2 } }
const saved = () => readLayout(localStorage.getItem(HOME_LAYOUT_KEY)).positions['node:["pane","pane-new"]']

let bridge: { createTerminal: ReturnType<typeof vi.fn>; tabs: { add: ReturnType<typeof vi.fn>; setGroup: ReturnType<typeof vi.fn>; renamePane: ReturnType<typeof vi.fn> } }
beforeEach(() => {
  vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  localStorage.clear(); vi.clearAllMocks(); vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
  const rect = HTMLElement.prototype.getBoundingClientRect
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function(this: HTMLElement) {
    return this.classList.contains('home-map-surface') ? { x: 0, y: 0, left: 0, top: 0, width: 900, height: 550, right: 900, bottom: 550, toJSON() {} } as DOMRect : rect.call(this)
  })
  useDomainStore.setState({ domains: [domain('project', 'BirdBite', '/repo/birdbite')] })
  bridge = { createTerminal: vi.fn(async () => 'pty-new'), tabs: { add: vi.fn(async () => ({ id: 'tab-new', activePaneId: 'pane-new' })), setGroup: vi.fn(async () => undefined), renamePane: vi.fn(async () => undefined) } }
  ;(window as unknown as { workspace: unknown }).workspace = bridge
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); useDomainStore.setState({ domains: [] }); delete (window as unknown as { workspace?: unknown }).workspace })

describe('665: "+ Agent" on a project that already has an agent', () => {
  it('the first-run map: the project header offers "+ Agent"; it opens the Add agent popover for that project and ↵ starts a second agent in it', async () => {
    render(<HomeActivityMap {...props} agents={firstRun} />)
    expect(addButton()).toHaveTextContent('+Agent') // "+" and "Agent" are two parts (a column gap apart): a narrow header keeps the "+"
    expect(addButton().closest('.home-map-project-header')).not.toBeNull()
    fireEvent.click(addButton())
    const dialog = screen.getByRole('dialog', { name: 'New agent in BirdBite' })
    expect(bridge.createTerminal).not.toHaveBeenCalled() // the click only opens the popover; the human starts the agent
    await act(async () => { fireEvent.keyDown(within(dialog).getByLabelText('Name'), { key: 'Enter' }) })
    expect(bridge.createTerminal).toHaveBeenCalledTimes(1)
    expect(bridge.createTerminal).toHaveBeenCalledWith(expect.objectContaining({ cwd: '/repo/birdbite', domainId: 'project', kind: 'claude' }))
    expect(bridge.tabs.add).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'pty-new', domainId: 'project', paneKind: 'claude' }))
    expect(bridge.tabs.setGroup).not.toHaveBeenCalled()
    expect(saved().parents).toEqual(['header:["project","project"]', 'header:["group","project::Ungrouped"]'])
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(pressed()).toEqual(['Select'])
  })

  it('never picks a group for the human: with a group in the project the agent is added loose, inside the project and off its cards', async () => {
    render(<HomeActivityMap {...props} agents={grouped} />)
    const project = boundary('project'), cards = [cardRect('Worker · Working'), cardRect('Peer · Working')]
    fireEvent.click(addButton())
    const dialog = screen.getByRole('dialog', { name: 'New agent in BirdBite' })
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: /Spawn/ })) })
    expect(bridge.tabs.setGroup).not.toHaveBeenCalled()
    const at = saved()
    expect(at).toMatchObject({ manual: true })
    expect(at.parents).toEqual(['header:["project","project"]', 'header:["group","project::Ungrouped"]'])
    expect(at.x > project.left && at.x < project.right && at.y > project.top && at.y < project.bottom, `(${at.x}, ${at.y}) is inside the project`).toBe(true)
    for (const c of cards) expect(at.x > c.left && at.x < c.right && at.y > c.top && at.y < c.bottom, 'the spot is not on a card').toBe(false)
  })

  it('Escape closes the popover: nothing starts, nothing is written', () => {
    render(<HomeActivityMap {...props} agents={firstRun} />)
    const writes = vi.spyOn(localStorage, 'setItem')
    fireEvent.click(addButton())
    fireEvent.keyDown(within(screen.getByRole('dialog')).getByLabelText('Name'), { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(bridge.createTerminal).not.toHaveBeenCalled()
    expect(writes.mock.calls.filter(([k]) => k === HOME_LAYOUT_KEY)).toHaveLength(0)
    expect(pressed()).toEqual(['Select'])
  })

  it('a press on the button neither selects nor drags the project', () => {
    render(<HomeActivityMap {...props} agents={firstRun} />)
    const before = boundary('project')
    fireEvent.pointerDown(addButton(), { pointerId: 1, button: 0, clientX: 100, clientY: 20 })
    fireEvent.pointerUp(addButton(), { pointerId: 1, clientX: 100, clientY: 20 })
    expect(document.querySelector('rect.home-container-boundary[data-container-kind="project"]')).toHaveAttribute('data-multiselected', 'false')
    expect(boundary('project')).toEqual(before)
  })
})
