/** 200: the map's tool palette (Select V / Hand H / Add agent A, Space = temporary Hand) and "add an agent where you
 *  click" (A tool or right-click → Add agent here), on the real map. Judge 0e514751 (bottom-centre) + f03b5720. */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Domain } from '../../shared/types'
import { useDomainStore } from '../stores/domainStore'
import { HomeActivityMap } from './HomeActivityMap'
import { HOME_LAYOUT_KEY, readLayout } from './home-layout'
import { saveLooseMap } from './home-layout-invariants.fixtures'
import type { HomeAgent } from './home-map-model'

const NOW = 1_800_000_000_000
const domain = (id: string, name: string, projectPath: string | null) => ({ id, name, projectPath, createdAt: '2026-05-01', parentId: null, icon: null, iconDataUrl: null, colorId: null, isActive: true, trashedAt: null, pinOrder: 0 }) as unknown as Domain
const agents: HomeAgent[] = [
  { paneId: 'worker', sessionId: 's1', tabId: 't1', title: 'Worker', state: 'working', projectId: 'project', projectName: 'BirdBite', group: 'Team' },
  { paneId: 'peer', sessionId: 's2', tabId: 't2', title: 'Peer', state: 'working', projectId: 'project', projectName: 'BirdBite', group: 'Team' },
]
const props = { runs: [], receipts: [], query: '', now: NOW, agents, onAgent: vi.fn(), onRun: vi.fn(), onInspect: vi.fn() }
const svg = () => screen.getByLabelText('Workspace activity map')
const shell = () => document.querySelector('.home-map-shell')!
const tool = (name: 'Select' | 'Hand' | 'Add agent') => within(screen.getByRole('toolbar', { name: 'Map tools' })).getByRole('button', { name })
const pressed = () => ['Select', 'Hand', 'Add agent'].filter(n => tool(n as 'Select').getAttribute('aria-pressed') === 'true')
const worker = () => screen.getByRole('button', { name: 'Worker · Working' })
const cam = () => { const [x, y, w] = svg().getAttribute('viewBox')!.split(' ').map(Number); return { x, y, zoom: 900 / w } }
/** Screen point for a world point (getScreenCTM is null in jsdom: world = client / zoom + camera). */
const client = (wx: number, wy: number) => { const c = cam(); return { clientX: (wx - c.x) * c.zoom, clientY: (wy - c.y) * c.zoom } }
const box = (kind: 'project' | 'group') => { const r = document.querySelector(`rect.home-container-boundary[data-container-kind="${kind}"]`)!; const x = +r.getAttribute('x')!, y = +r.getAttribute('y')!; return { left: x, top: y, right: x + +r.getAttribute('width')!, bottom: y + +r.getAttribute('height')! } }
/** Inside the Team group, near its lower-right corner (the group hugs its cards, so the new card's footprint overlaps Peer). */
const inGroup = () => { const g = box('group'); return { x: Math.round(g.right - 30), y: Math.round(g.bottom - 20) } }

let bridge: { createTerminal: ReturnType<typeof vi.fn>; tabs: { add: ReturnType<typeof vi.fn>; setGroup: ReturnType<typeof vi.fn>; renamePane: ReturnType<typeof vi.fn> } }
beforeEach(() => {
  vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  localStorage.clear(); vi.clearAllMocks(); vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
  // A2 (358): a fresh map now opens arranged (slotted groups); these interactions are on a map saved before slots (`saveLooseMap`).
  saveLooseMap({ runs: [], agents, receipts: [] }, { width: 900, height: 550 })
  // A measured map (as in the app): the layout is authoritative, so every card has its saved anchor before anything is added.
  const rect = HTMLElement.prototype.getBoundingClientRect
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function(this: HTMLElement) {
    return this.classList.contains('home-map-surface') ? { x: 0, y: 0, left: 0, top: 0, width: 900, height: 550, right: 900, bottom: 550, toJSON() {} } as DOMRect : rect.call(this)
  })
  useDomainStore.setState({ domains: [domain('project', 'BirdBite', '/repo/birdbite')] })
  bridge = { createTerminal: vi.fn(async () => 'pty-new'), tabs: { add: vi.fn(async () => ({ id: 'tab-new', activePaneId: 'pane-new' })), setGroup: vi.fn(async () => undefined), renamePane: vi.fn(async () => undefined) } }
  ;(window as unknown as { workspace: unknown }).workspace = bridge
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); useDomainStore.setState({ domains: [] }); delete (window as unknown as { workspace?: unknown }).workspace })

// 424-select-regress: after a pointer press the V / H / A keys no longer pick a tool (the map's focus came from the
// pointer), so a step that follows a press picks it in the palette, as a person would.
const pickTool = (label: 'Select' | 'Hand' | 'Add agent') => fireEvent.click(within(screen.getByRole('toolbar', { name: 'Map tools' })).getByRole('button', { name: label }))

describe('tool palette', () => {
  it('Select is the default; V / H / A and the buttons switch the tool, and the pressed button and the cursor agree', () => {
    render(<HomeActivityMap {...props} />)
    expect(pressed()).toEqual(['Select'])
    expect(svg()).toHaveAttribute('data-map-tool', 'select')
    fireEvent.keyDown(svg(), { key: 'h' })
    expect(pressed()).toEqual(['Hand'])
    expect(svg()).toHaveAttribute('data-map-tool', 'hand'); expect(svg().style.cursor).toBe('grab')
    fireEvent.keyDown(svg(), { key: 'a' })
    expect(pressed()).toEqual(['Add agent']); expect(svg().style.cursor).toBe('crosshair')
    fireEvent.keyDown(svg(), { key: 'v' })
    expect(pressed()).toEqual(['Select']); expect(svg().style.cursor).toBe('default')
    fireEvent.click(tool('Hand'))
    expect(pressed()).toEqual(['Hand'])
    fireEvent.keyDown(svg(), { key: 'Escape' })
    expect(pressed()).toEqual(['Select'])
  })

  it('moves Zoom and Fit into the palette: one of each on screen, none left in the top bar', () => {
    render(<HomeActivityMap {...props} />)
    const palette = screen.getByRole('toolbar', { name: 'Map tools' })
    for (const name of ['Zoom in', 'Zoom out', 'Fit']) { expect(screen.getAllByRole('button', { name })).toHaveLength(1); expect(within(palette).getByRole('button', { name })).toBeTruthy() }
    expect(screen.queryByRole('button', { name: 'Select area' })).toBeNull()
    const before = cam().zoom
    fireEvent.click(within(palette).getByRole('button', { name: 'Zoom in' }))
    expect(cam().zoom).toBeCloseTo(before * 1.25)
    expect(within(palette).getByRole('button', { name: /^Zoom \d+%/ })).toHaveTextContent(`${Math.round(cam().zoom * 100)}%`)
  })

  it('Space held is the Hand from any tool, at once; releasing Space returns to the tool before it', () => {
    render(<HomeActivityMap {...props} />)
    fireEvent.keyDown(svg(), { key: 'a' })
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ' })) })
    expect(pressed()).toEqual(['Hand']); expect(svg()).toHaveAttribute('data-map-tool', 'hand')
    act(() => { window.dispatchEvent(new KeyboardEvent('keyup', { key: ' ' })) })
    expect(pressed()).toEqual(['Add agent']); expect(svg()).toHaveAttribute('data-map-tool', 'add-agent')
  })

  it('no tool shortcut fires while typing in a field', () => {
    render(<HomeActivityMap {...props} />)
    const field = document.createElement('input'); shell().appendChild(field)
    for (const key of ['h', 'a', 'v']) fireEvent.keyDown(field, { key })
    const area = document.createElement('div'); area.className = 'xterm'; const ta = document.createElement('textarea'); area.appendChild(ta); shell().appendChild(area)
    fireEvent.keyDown(ta, { key: 'h' })
    expect(pressed()).toEqual(['Select'])
    fireEvent.keyDown(svg(), { key: 'h', metaKey: true })
    expect(pressed()).toEqual(['Select'])
  })

  it('Select: a drag on empty canvas draws the selection box; Hand: the same drag pans, even over a card, and nothing moves or selects', () => {
    render(<HomeActivityMap {...props} />)
    const p = box('project'), empty = client(p.right + 200, p.bottom + 200)
    fireEvent.pointerDown(svg(), { pointerId: 1, button: 0, ...empty })
    fireEvent.pointerMove(svg(), { pointerId: 1, clientX: empty.clientX + 60, clientY: empty.clientY + 40 })
    expect(document.querySelector('.home-marquee')).not.toBeNull()
    fireEvent.pointerUp(svg(), { pointerId: 1, clientX: empty.clientX + 60, clientY: empty.clientY + 40 })

    pickTool('Hand')
    const camera = svg().getAttribute('viewBox'), at = [worker().getAttribute('data-world-x'), worker().getAttribute('data-world-y')]
    fireEvent.pointerDown(worker(), { pointerId: 2, button: 0, clientX: 300, clientY: 300 })
    fireEvent.pointerMove(svg(), { pointerId: 2, clientX: 360, clientY: 340 })
    expect(document.querySelector('.home-marquee')).toBeNull()
    expect(svg()).toHaveAttribute('data-panning', 'true')
    fireEvent.pointerUp(svg(), { pointerId: 2, clientX: 360, clientY: 340 })
    expect(svg().getAttribute('viewBox')).not.toEqual(camera)
    expect([worker().getAttribute('data-world-x'), worker().getAttribute('data-world-y')]).toEqual(at)
    fireEvent.click(worker())
    expect(worker()).toHaveAttribute('data-multiselected', 'false')
    expect(props.onInspect).not.toHaveBeenCalled()
  })
})

describe('add an agent where you click', () => {
  it('A, click inside a group: the popover names the group; ↵ spawns into that project and group and the card lands exactly at the click', async () => {
    const r = render(<HomeActivityMap {...props} />)
    const at = inGroup()
    fireEvent.keyDown(svg(), { key: 'a' })
    fireEvent.pointerDown(svg(), { pointerId: 1, button: 0, ...client(at.x, at.y) })
    const dialog = screen.getByRole('dialog', { name: 'New agent in BirdBite › Team' })
    expect(within(dialog).getByRole('radio', { name: /Claude/ })).toHaveAttribute('aria-checked', 'true')
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Ada' } })
    fireEvent.change(within(dialog).getByLabelText('Brief'), { target: { value: 'Fix the flaky test' } })
    await act(async () => { fireEvent.keyDown(within(dialog).getByLabelText('Brief'), { key: 'Enter' }) })

    expect(bridge.createTerminal).toHaveBeenCalledTimes(1)
    const spawn = bridge.createTerminal.mock.calls[0][0]
    expect(spawn).toMatchObject({ cwd: '/repo/birdbite', domainId: 'project', kind: 'claude' })
    expect(spawn.autoCommand).toMatch(/^.*claude .*'Fix the flaky test'$/)
    expect(bridge.tabs.add).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'pty-new', domainId: 'project', paneKind: 'claude' }))
    expect(bridge.tabs.setGroup).toHaveBeenCalledWith('tab-new', 'Team')
    expect(bridge.tabs.renamePane).toHaveBeenCalledWith('tab-new', 'pane-new', 'Ada')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(pressed()).toEqual(['Select'])
    // Persisted like a dragged card: a manual anchor at the click, in the group, before the agent arrives.
    const saved = readLayout(localStorage.getItem(HOME_LAYOUT_KEY)).positions['node:["pane","pane-new"]']
    expect(saved).toMatchObject({ x: at.x, y: at.y, manual: true })
    expect(saved.parents).toEqual(['header:["project","project"]', 'header:["group","project::Team"]'])
    // It arrives: its card draws exactly there, and nothing else moved.
    const peer = () => screen.getByRole('button', { name: 'Peer · Working' })
    const others = [worker().getAttribute('data-world-x'), worker().getAttribute('data-world-y'), peer().getAttribute('data-world-x'), peer().getAttribute('data-world-y')]
    r.rerender(<HomeActivityMap {...props} agents={[...agents, { paneId: 'pane-new', sessionId: 'pty-new', tabId: 'tab-new', title: 'Ada', state: 'working', projectId: 'project', projectName: 'BirdBite', group: 'Team' }]} />)
    const card = screen.getByRole('button', { name: 'Ada · Working' })
    expect([Number(card.getAttribute('data-world-x')), Number(card.getAttribute('data-world-y'))]).toEqual([at.x, at.y])
    expect(card.getAttribute('data-group-key')).toBe('header:["group","project::Team"]')
    // §30.3: the placed card stays put; a neighbour its footprint lands on is pushed clear (as a drop does), nothing else moves.
    expect([worker().getAttribute('data-world-x'), worker().getAttribute('data-world-y')]).toEqual(others.slice(0, 2))
    const rectOf = (el: Element) => { const x = Number(el.getAttribute('data-world-x')), y = Number(el.getAttribute('data-world-y')), w = Number(el.getAttribute('data-world-w')), h = Number(el.getAttribute('data-world-h')); return { l: x - w / 2, r: x + w / 2, t: y - h / 2, b: y + h / 2 } }
    const [a, b] = [rectOf(card), rectOf(peer())]
    expect(a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b).toBe(false)
  })

  it('Codex is one click away; a click in the project but outside any group adds it loose', async () => {
    render(<HomeActivityMap {...props} />)
    const g = box('group'), p = box('project'), at = { x: Math.round((p.left + p.right) / 2), y: Math.round(g.bottom + (p.bottom - g.bottom) / 2) }
    expect(at.y).toBeGreaterThan(g.bottom); expect(at.y).toBeLessThan(p.bottom)
    fireEvent.keyDown(svg(), { key: 'a' })
    fireEvent.pointerDown(svg(), { pointerId: 1, button: 0, ...client(at.x, at.y) })
    const dialog = screen.getByRole('dialog', { name: 'New agent in BirdBite' })
    fireEvent.click(within(dialog).getByRole('radio', { name: /Codex/ }))
    await act(async () => { fireEvent.keyDown(within(dialog).getByLabelText('Name'), { key: 'Enter' }) })
    expect(bridge.createTerminal).toHaveBeenCalledWith(expect.objectContaining({ kind: 'codex', autoCommand: 'codex', domainId: 'project' }))
    expect(bridge.tabs.setGroup).not.toHaveBeenCalled()
    expect(bridge.tabs.renamePane).not.toHaveBeenCalled()
    expect(readLayout(localStorage.getItem(HOME_LAYOUT_KEY)).positions['node:["pane","pane-new"]'].parents).toEqual(['header:["project","project"]', 'header:["group","project::Ungrouped"]'])
  })

  it('Escape cancels: nothing spawns, nothing is written, and the tool returns to Select', () => {
    render(<HomeActivityMap {...props} />)
    fireEvent.keyDown(svg(), { key: 'a' })
    const at = inGroup()
    fireEvent.pointerDown(svg(), { pointerId: 1, button: 0, ...client(at.x, at.y) })
    const writes = vi.spyOn(localStorage, 'setItem')
    fireEvent.keyDown(within(screen.getByRole('dialog')).getByLabelText('Name'), { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(bridge.createTerminal).not.toHaveBeenCalled()
    expect(writes.mock.calls.filter(([k]) => k === HOME_LAYOUT_KEY)).toHaveLength(0)
    expect(pressed()).toEqual(['Select'])
  })

  it('right-click on empty canvas → "Add agent here" opens the same popover at that point', async () => {
    render(<HomeActivityMap {...props} />)
    const at = inGroup()
    fireEvent.contextMenu(svg(), { button: 2, ...client(at.x, at.y) })
    fireEvent.click(screen.getByRole('menuitem', { name: /Add agent here/ }))
    const dialog = screen.getByRole('dialog', { name: 'New agent in BirdBite › Team' })
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: /Spawn/ })) })
    expect(bridge.createTerminal).toHaveBeenCalledWith(expect.objectContaining({ kind: 'claude', domainId: 'project' }))
    expect(readLayout(localStorage.getItem(HOME_LAYOUT_KEY)).positions['node:["pane","pane-new"]']).toMatchObject({ x: at.x, y: at.y, manual: true })
  })

  it('a click on no project says why, in place, and spawns nothing', () => {
    render(<HomeActivityMap {...props} />)
    const p = box('project')
    fireEvent.keyDown(svg(), { key: 'a' })
    fireEvent.pointerDown(svg(), { pointerId: 1, button: 0, ...client(p.right + 300, p.bottom + 300) })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByRole('status')).toHaveTextContent('Click inside a project to add an agent there')
    expect(bridge.createTerminal).not.toHaveBeenCalled()
  })

  it('a failed spawn is shown in the popover, which keeps what was typed', async () => {
    bridge.createTerminal.mockRejectedValueOnce(new Error('Host is busy'))
    render(<HomeActivityMap {...props} />)
    fireEvent.keyDown(svg(), { key: 'a' })
    const at = inGroup()
    fireEvent.pointerDown(svg(), { pointerId: 1, button: 0, ...client(at.x, at.y) })
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Ada' } })
    await act(async () => { fireEvent.keyDown(screen.getByLabelText('Name'), { key: 'Enter' }) })
    expect(screen.getByRole('alert')).toHaveTextContent('Host is busy')
    expect(screen.getByLabelText('Name')).toHaveValue('Ada')
    expect(readLayout(localStorage.getItem(HOME_LAYOUT_KEY)).positions['node:["pane","pane-new"]']).toBeUndefined()
  })
})

/** 203 rebase (Verifier F, VERDICT-203-map-tools decisions 2 and 3): the tools against 201's group controls and 203's
 *  "the drag target matches the drop". */
describe('tools with 201 group controls and 203 drop targets', () => {
  const teamKey = 'header:["group","project::Team"]', opsKey = 'header:["group","project::Ops"]'
  const withOps: HomeAgent[] = [...agents, { paneId: 'ops', sessionId: 's3', tabId: 't3', title: 'Operator', state: 'working', projectId: 'project', projectName: 'BirdBite', group: 'Ops' }]
  const boundary = (key: string) => { const r = [...svg().querySelectorAll('rect.home-container-boundary')].find(e => e.getAttribute('data-container-key') === key)!; const [x, y, w, h] = ['x', 'y', 'width', 'height'].map(k => Number(r.getAttribute(k))); return { left: x, top: y, right: x + w, bottom: y + h, collapsed: r.getAttribute('data-collapsed') === 'true' } }
  const chevron = (key: string) => svg().querySelector(`[data-chevron-for='${key}'] button`)!

  it('Hand over a group chevron: a drag pans and leaves the group as it was; a plain click still collapses it (the chevron is a control, live in every tool)', () => {
    render(<HomeActivityMap {...props} />)
    fireEvent.keyDown(svg(), { key: 'h' })
    const camera = svg().getAttribute('viewBox')
    fireEvent.pointerDown(chevron(teamKey), { pointerId: 1, button: 0, clientX: 300, clientY: 300 })
    fireEvent.pointerMove(svg(), { pointerId: 1, clientX: 380, clientY: 340 })
    expect(svg()).toHaveAttribute('data-panning', 'true')
    fireEvent.pointerUp(svg(), { pointerId: 1, clientX: 380, clientY: 340 })
    fireEvent.click(chevron(teamKey)) // the click that ends the pan
    expect(svg().getAttribute('viewBox')).not.toEqual(camera)
    expect(boundary(teamKey).collapsed).toBe(false)
    // Space held (the temporary Hand) from Select is the same.
    pickTool('Select'); fireEvent.keyDown(shell(), { key: ' ', code: 'Space' })
    fireEvent.pointerDown(chevron(teamKey), { pointerId: 2, button: 0, clientX: 300, clientY: 300 })
    fireEvent.pointerMove(svg(), { pointerId: 2, clientX: 250, clientY: 280 })
    expect(svg()).toHaveAttribute('data-panning', 'true')
    fireEvent.pointerUp(svg(), { pointerId: 2, clientX: 250, clientY: 280 }); fireEvent.click(chevron(teamKey))
    fireEvent.keyUp(shell(), { key: ' ', code: 'Space' })
    expect(boundary(teamKey).collapsed).toBe(false)
    // No movement: an ordinary click on the button.
    pickTool('Hand')
    fireEvent.pointerDown(chevron(teamKey), { pointerId: 3, button: 0, clientX: 300, clientY: 300 })
    fireEvent.pointerUp(svg(), { pointerId: 3, clientX: 300, clientY: 300 }); fireEvent.click(chevron(teamKey))
    expect(boundary(teamKey).collapsed).toBe(true)
    expect(pressed()).toEqual(['Hand'])
  })

  it('Hand over a collapsed group\'s bottom handle: the pull pans; it neither opens the group nor shows the expand ghost', () => {
    localStorage.setItem('home-collapsed-groups', JSON.stringify(['project::Team']))
    render(<HomeActivityMap {...props} />)
    fireEvent.click(screen.getByRole('button', { name: 'Select group Team' }))
    const handle = () => [...svg().querySelectorAll('.home-container-grip')].find(g => g.getAttribute('data-container-key') === teamKey)!.querySelector('[data-handle="s"] .home-container-grip-hit')!
    expect(handle(), 'the selected collapsed group has its bottom handle').toBeTruthy()
    fireEvent.keyDown(svg(), { key: 'h' })
    const camera = svg().getAttribute('viewBox')
    fireEvent.pointerDown(handle(), { pointerId: 1, button: 0, clientX: 300, clientY: 300 })
    fireEvent.pointerMove(svg(), { pointerId: 1, clientX: 300, clientY: 400 })
    expect(svg().querySelector('[data-resize-expand]')).toBeNull()
    expect(svg()).toHaveAttribute('data-panning', 'true')
    fireEvent.pointerUp(svg(), { pointerId: 1, clientX: 300, clientY: 400 })
    expect(svg().getAttribute('viewBox')).not.toEqual(camera)
    expect(boundary(teamKey).collapsed).toBe(true)
    expect(JSON.parse(localStorage.getItem('home-collapsed-groups')!)).toContain('project::Team')
  })

  it('the Add agent ghost joins the group a dragged card would drop into, at the same points; where a drop joins no group, neither does the ghost', () => {
    render(<HomeActivityMap {...props} agents={withOps} />)
    const ops = boundary(opsKey), p = box('project'), drops: Record<string, string | null> = {}
    const points = {
      'Ops body': { x: Math.round((ops.left + ops.right) / 2), y: Math.round(ops.bottom - 12) },
      'Ops header': { x: Math.round((ops.left + ops.right) / 2), y: Math.round(ops.top + 10) },
      'bare project': { x: Math.round((p.left + p.right) / 2), y: Math.round(p.bottom - 6) },
    }
    for (const [name, at] of Object.entries(points)) {
      // A drag of Worker (Team) to the point: the drop target the map shows.
      pickTool('Select')
      const from = client(Number(worker().getAttribute('data-world-x')), Number(worker().getAttribute('data-world-y'))), to = client(at.x, at.y)
      fireEvent.pointerDown(worker(), { pointerId: 1, button: 0, ...from })
      fireEvent.pointerMove(svg(), { pointerId: 1, metaKey: true, ...to })
      const drop = drops[name] = svg().querySelector('[data-drop-target]')?.getAttribute('data-container-key') ?? null
      fireEvent.keyDown(svg(), { key: 'Escape' }); fireEvent.pointerUp(svg(), { pointerId: 1, ...from })
      // The Add agent ghost at the same point: the container it outlines (a project = no group).
      pickTool('Add agent')
      fireEvent.pointerMove(svg(), { pointerId: 2, ...to })
      const ghost = svg().querySelector('.map-add-ghost')!, into = ghost.querySelector('.map-add-target')?.getAttribute('data-container-key') ?? null
      const ghostGroup = into?.startsWith('header:["group"') ? into : null
      expect(ghostGroup, name).toBe(drop)
      fireEvent.keyDown(svg(), { key: 'Escape' })
    }
    // Not vacuous: the drag really targets Ops in its body, and nothing on its header or in bare project space.
    expect(drops).toEqual({ 'Ops body': opsKey, 'Ops header': null, 'bare project': null })
  })
})

/** PM ruling 25 Sep (the agent): starting an agent is a real process, so it is never an undo step and undo never kills it;
 *  the card's later moves are. The add says so, and ⌘Z right after it takes nothing back. */
describe('adding an agent and undo', () => {
  it('the add shows "Agent started" with no Undo button; ⌘Z after it only repeats that; the next ⌘Z undoes the earlier move and keeps the new card where it was put', async () => {
    render(<HomeActivityMap {...props} />)
    const wAt = () => [worker().getAttribute('data-world-x'), worker().getAttribute('data-world-y')]
    const start = wAt(), from = client(Number(start[0]), Number(start[1]))
    // An earlier layout write: Worker moved.
    fireEvent.pointerDown(worker(), { pointerId: 1, button: 0, ...from })
    fireEvent.pointerMove(svg(), { pointerId: 1, metaKey: true, clientX: from.clientX, clientY: from.clientY + 300 })
    fireEvent.pointerUp(svg(), { pointerId: 1, metaKey: true, clientX: from.clientX, clientY: from.clientY + 300 })
    const moved = wAt()
    expect(moved).not.toEqual(start)
    // Add an agent.
    const at = inGroup()
    pickTool('Add agent')
    fireEvent.pointerDown(svg(), { pointerId: 2, button: 0, ...client(at.x, at.y) })
    await act(async () => { fireEvent.keyDown(screen.getByLabelText('Brief'), { key: 'Enter' }) })
    expect(bridge.createTerminal).toHaveBeenCalledTimes(1)
    const notice = () => screen.queryAllByRole('status').find(el => el.classList.contains('home-undo-toast'))
    expect(notice()).toHaveTextContent("Agent started — close it from its card if you didn't mean to")
    expect(within(notice()!).queryByRole('button', { name: 'Undo' })).toBeNull()
    const anchor = () => readLayout(localStorage.getItem(HOME_LAYOUT_KEY)).positions['node:["pane","pane-new"]']
    expect(anchor()).toMatchObject({ x: at.x, y: at.y, manual: true })
    // ⌘Z right after the add: nothing is taken back, the notice comes again (dismissed first, so its return is this ⌘Z).
    fireEvent.click(within(notice()!).getByRole('button', { name: 'Dismiss' }))
    expect(notice()).toBeUndefined()
    fireEvent.keyDown(shell(), { key: 'z', metaKey: true, ctrlKey: true })
    expect(wAt()).toEqual(moved)
    expect(anchor()).toMatchObject({ x: at.x, y: at.y, manual: true })
    expect(notice()).toHaveTextContent('Agent started')
    // The next ⌘Z undoes the move made before the add; the new card keeps its place (its agent is still running).
    fireEvent.keyDown(shell(), { key: 'z', metaKey: true, ctrlKey: true })
    expect(wAt()).toEqual(start)
    expect(anchor()).toMatchObject({ x: at.x, y: at.y, manual: true })
    expect(bridge.createTerminal).toHaveBeenCalledTimes(1)
  })
})

/** Verifier F, VERDICT-204-map-tools-r2: D1 (no second agent after a post-start failure), D3 (the UI says a spawn is not
 *  undone), E1 (Escape from the map closes the popover). D2 is 'adding an agent and undo' above. */
describe('a spawn is a real process', () => {
  const openAt = () => { const at = inGroup(); fireEvent.keyDown(svg(), { key: 'a' }); fireEvent.pointerDown(svg(), { pointerId: 1, button: 0, ...client(at.x, at.y) }); return at }
  const notice = () => screen.queryAllByRole('status').find(el => el.classList.contains('home-undo-toast'))

  it('D1: a step after the terminal started fails → the popover closes, Spawn is never offered again, one agent, and the toast says "Agent started, but … failed"', async () => {
    bridge.tabs.setGroup.mockRejectedValueOnce(new Error('tabs busy'))
    render(<HomeActivityMap {...props} />)
    const at = openAt()
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Ada' } })
    await act(async () => { fireEvent.keyDown(screen.getByLabelText('Name'), { key: 'Enter' }) })
    expect(bridge.createTerminal).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByRole('button', { name: /Spawn/ })).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(notice()).toHaveTextContent('Agent started, but filing it in Team failed (tabs busy)')
    expect(within(notice()!).queryByRole('button', { name: 'Undo' })).toBeNull()
    expect(bridge.tabs.renamePane).toHaveBeenCalledWith('tab-new', 'pane-new', 'Ada')
    expect(readLayout(localStorage.getItem(HOME_LAYOUT_KEY)).positions['node:["pane","pane-new"]']).toMatchObject({ x: at.x, y: at.y, manual: true })
    expect(pressed()).toEqual(['Select'])
    // Enter again on the map starts nothing.
    await act(async () => { fireEvent.keyDown(svg(), { key: 'Enter' }) })
    expect(bridge.createTerminal).toHaveBeenCalledTimes(1)
  })

  it('D1: the tab itself not recorded is still "Agent started, but …", with nothing to retry', async () => {
    bridge.tabs.add.mockRejectedValueOnce(new Error('store locked'))
    render(<HomeActivityMap {...props} />)
    openAt()
    await act(async () => { fireEvent.keyDown(screen.getByLabelText('Name'), { key: 'Enter' }) })
    expect(bridge.createTerminal).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(notice()).toHaveTextContent('Agent started, but recording its tab failed (store locked)')
  })

  it('D3: the popover says it starts a real agent that Undo won\'t stop; after the spawn the toast offers no Undo', async () => {
    render(<HomeActivityMap {...props} />)
    openAt()
    expect(screen.getByRole('dialog')).toHaveTextContent("Starts a real agent · Undo won't stop it; stop it from its card")
    await act(async () => { fireEvent.keyDown(screen.getByLabelText('Name'), { key: 'Enter' }) })
    expect(notice()).toHaveTextContent("Agent started — close it from its card if you didn't mean to")
    expect(within(notice()!).queryByRole('button', { name: 'Undo' })).toBeNull()
  })

  it('E1: Escape from the map (focus back on it) closes the popover and returns to Select; nothing spawns', async () => {
    render(<HomeActivityMap {...props} />)
    openAt()
    expect(screen.getByRole('dialog')).toBeTruthy()
    svg().focus()
    fireEvent.keyDown(svg(), { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(pressed()).toEqual(['Select'])
    await act(async () => { fireEvent.keyDown(svg(), { key: 'Enter' }) })
    expect(bridge.createTerminal).not.toHaveBeenCalled()
  })
})
