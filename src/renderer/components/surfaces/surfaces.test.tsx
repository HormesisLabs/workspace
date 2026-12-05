import { act, fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Surface, ViewerDef } from '../../../shared/surfaces'
import { BUILTIN_VIEWERS, isUnread, SURFACE_READ_AFTER_MS, unseenByPane } from '../../../shared/surfaces'
import { anchoredStyle, PopOut } from './PopOut'
import { SurfaceContent } from './SurfaceContent'
import { SurfacesPopOut } from './SurfacesPopOut'
import { __setSurfaceCountsForTest, OPEN_SURFACES_EVENT, openSurfaces, SurfacesHost } from './SurfacesHost'
import { liveTiles, planSurfaceRender, sortRows, surfaceVersions, tableRows } from './surfaces-model'
import { useTerminalStore, type TerminalTab } from '../../stores/terminalStore'

const surface = (over: Partial<Surface> = {}): Surface => ({
  id: 's1', viewer: 'release-notes', kind: 'document', title: 'founder.147', key: 'release-notes', version: 1, supersedes: null, supersededBy: null,
  primary: false, live: false, content: { file: { source: '/w/docs/releases/founder.147.md', snapshot: '/ud/surfaces/s1/v1/01-founder.147.md', format: 'md' } }, history: [],
  provenance: { paneId: 'p1', sessionId: 's', tabId: 't1', agentName: 'Nora D.', provider: 'claude', group: 'Release', projectId: 'hw', projectName: 'HW', runId: null, nodeId: null, cwd: '/w', git: null },
  createdAt: '2026-09-15T18:34:00.000Z', updatedAt: '2026-09-15T18:34:00.000Z', seenAt: null, ...over,
})
const viewers: ViewerDef[] = BUILTIN_VIEWERS
const NOW = Date.parse('2026-09-15T19:00:00.000Z')

beforeEach(() => {
  ;(window as unknown as { workspace: Record<string, unknown> }).workspace = {
    readTextFile: vi.fn(async (p: string) => ({ ok: true, text: p.endsWith('.html') ? '<h1>Hi {{who}}</h1>' : '# founder.147\n\n- typing-latency-3', size: 10 })),
    surfaces: {
      list: vi.fn(async () => ({ surfaces: [surface(), surface({ id: 's2', viewer: 'queue', kind: 'live', title: 'Queue', key: 'queue', live: true, content: { data: { depth: 3, nested: { a: 1 } } }, seenAt: 't' })] })),
      get: vi.fn(async () => ({ surface: surface() })),
      viewers: vi.fn(async () => ({ viewers })),
      seen: vi.fn(async () => ({ surface: surface({ seenAt: 't' }) })),
      pin: vi.fn(async () => ({ surface: surface({ primary: true }) })),
      counts: vi.fn(async () => ({ unseen: {}, total: {} })),
      onUpdated: vi.fn(() => () => {}),
      onOpen: vi.fn(() => () => {}),
    },
    tabs: { createViewPane: vi.fn(async () => ({ id: 't9', title: 'x' })) },
  }
})

describe('PopOut (centred) — §7 addendum r4', () => {
  it('a west drag on the centred deck is pointer-exact: the box is held fixed from the first move, the west edge moves −60, the east edge 0; double-click on the grip lets it centre again', () => {
    localStorage.clear()
    render(<PopOut label="Judge: deck" onClose={() => {}} pinKey="judge:c1"><p>body</p></PopOut>)
    const dialog = screen.getByRole('dialog')
    vi.spyOn(dialog, 'getBoundingClientRect').mockReturnValue({ left: 300, top: 200, width: 720, height: 500, x: 300, y: 200, right: 1020, bottom: 700, toJSON() {} } as DOMRect)
    const w = dialog.querySelector('.card-popover-resize[data-edge="w"]')!
    fireEvent.pointerDown(w, { pointerId: 7, button: 0, clientX: 300, clientY: 400 })
    fireEvent.pointerMove(w, { pointerId: 7, clientX: 240, clientY: 400 })
    expect(dialog).toHaveAttribute('data-held')
    expect(dialog.style.position).toBe('fixed'); expect(dialog.style.left).toBe('240px'); expect(dialog.style.top).toBe('200px'); expect(dialog.style.width).toBe('780px')
    expect(parseFloat(dialog.style.left) + parseFloat(dialog.style.width)).toBe(1020)
    fireEvent.pointerUp(w, { pointerId: 7, clientX: 240, clientY: 400 })
    fireEvent.doubleClick(dialog.querySelector('.card-popover-grip')!)
    expect(dialog).not.toHaveAttribute('data-held'); expect(dialog).not.toHaveAttribute('data-resized'); expect(dialog.style.position).toBe('')
  })
})

describe('surfaces-model', () => {
  it('plans rendering by viewer and content', () => {
    expect(planSurfaceRender(surface(), viewers[5]).mode).toBe('markdown-file')
    expect(planSurfaceRender(surface({ content: { file: { source: '/a.png', snapshot: '/s.png', format: 'image' } } }), undefined).mode).toBe('image')
    expect(planSurfaceRender(surface({ content: { pair: { before: { source: 'b', snapshot: '/b.png', format: 'image' }, after: { source: 'a', snapshot: '/a.png', format: 'image' } } } }), undefined).mode).toBe('pair')
    expect(planSurfaceRender(surface({ kind: 'table', content: { data: { columns: ['a'], rows: [{ a: 1 }] } } }), undefined)).toEqual({ mode: 'table', columns: ['a'], rows: [[1]] })
    expect(planSurfaceRender(surface({ content: { data: { markdown: '# x' } } }), undefined).mode).toBe('markdown-text')
    expect(planSurfaceRender(surface({ kind: 'live', content: { data: { depth: 1 } } }), undefined).mode).toBe('live')
    expect(planSurfaceRender(surface({ viewer: 'judge', judgeCardId: 'c1' }), undefined)).toEqual({ mode: 'judge', cardId: 'c1' })
    const plugin: ViewerDef = { id: 'v', title: 'v', kind: 'document', scope: 'project', accepts: ['data'], template: { format: 'html', path: '/p/template.html' } }
    // Every HTML kind is a frame served by main from hw-surface://, versioned.
    expect(planSurfaceRender(surface({ viewer: 'v', content: { data: { who: 'x' } } }), plugin)).toEqual({ mode: 'frame', url: 'hw-surface://surface/s1/1' })
    expect(planSurfaceRender(surface({ content: { file: { source: '/a.html', snapshot: '/s/a.html', format: 'html' } } }), undefined)).toEqual({ mode: 'frame', url: 'hw-surface://surface/s1/1' })
    expect(planSurfaceRender(surface({ content: { data: { html: '<b>x</b>' } } }), undefined, undefined, 3)).toEqual({ mode: 'frame', url: 'hw-surface://surface/s1/3' })
    expect(planSurfaceRender(surface({ viewer: 'm', content: { data: { who: 'x' } } }), { ...plugin, id: 'm', template: { format: 'md', path: '/p/template.md' } }).mode).toBe('md-template')
    expect(planSurfaceRender(surface({ content: {} }), undefined).mode).toBe('empty')
  })
  it('table rows, sort, live tiles, versions', () => {
    expect(tableRows(['a', 'b'], [{ b: 2, a: 1 }, [3, 4]])).toEqual([[1, 2], [3, 4]])
    expect(sortRows([[2], [10], [1]], 0, 'asc')).toEqual([[1], [2], [10]])
    expect(sortRows([['b'], ['a']], 0, 'desc')).toEqual([['b'], ['a']])
    expect(liveTiles({ depth: 3, ok: true, nested: { a: 1 } })).toEqual({ tiles: [{ key: 'depth', value: '3' }, { key: 'ok', value: 'true' }], rest: JSON.stringify({ nested: { a: 1 } }, null, 2) })
    const s = surface({ version: 3, history: [{ version: 1, at: 't1', content: { data: 1 } }, { version: 2, at: 't2', content: { data: 2 } }] })
    expect(surfaceVersions(s).map(v => [v.version, v.current])).toEqual([[3, true], [2, false], [1, false]])
  })
  it('anchoredStyle keeps the panel inside the viewport, below the card when there is room', () => {
    const vp = { w: 1200, h: 800 }
    expect(anchoredStyle({ x: 100, y: 100, width: 200, height: 80 }, 960, vp)).toMatchObject({ position: 'fixed', left: 100, top: 184, width: 960 })
    expect(anchoredStyle({ x: 1100, y: 700, width: 200, height: 80 }, 960, vp).left).toBe(1200 - 960 - 12)
    const above = anchoredStyle({ x: 100, y: 700, width: 200, height: 80 }, 720, vp)
    expect(above.top).toBeLessThan(700)
  })
})

describe('SurfaceContent', () => {
  it('renders markdown files inline; html goes to a sandboxed frame with a hw-surface:// src, never srcdoc', async () => {
    const { rerender } = render(<SurfaceContent surface={surface()} viewer={viewers[5]} />)
    expect(await screen.findByText('typing-latency-3')).toBeInTheDocument()
    rerender(<SurfaceContent surface={surface({ content: { file: { source: '/a.html', snapshot: '/s/a.html', format: 'html' } } })} />)
    const frame = await screen.findByTitle('Surface') as HTMLIFrameElement
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts')
    expect(frame.getAttribute('src')).toBe('hw-surface://surface/s1/1')
    expect(frame.hasAttribute('srcdoc')).toBe(false)
    expect(window.workspace.readTextFile).not.toHaveBeenCalledWith('/s/a.html')
  })
  it('renders a table with sortable headers and a live view as tiles', () => {
    render(<SurfaceContent surface={surface({ kind: 'table', content: { data: { columns: ['name', 'n'], rows: [['b', 2], ['a', 1]] } } })} />)
    fireEvent.click(screen.getByRole('button', { name: 'name' }))
    const cells = screen.getAllByRole('cell').map((c) => c.textContent)
    expect(cells.slice(0, 2)).toEqual(['a', '1'])
    render(<SurfaceContent surface={surface({ kind: 'live', content: { data: { depth: 5 } } })} />)
    expect(screen.getByText('depth')).toBeInTheDocument()
    expect(screen.getByText('5')).toBeInTheDocument()
  })
  it('a plugin md template is filled inline; a plugin html template is a versioned frame', async () => {
    const md: ViewerDef = { id: 'm', title: 'm', kind: 'document', scope: 'project', accepts: ['data'], template: { format: 'md', path: '/p/template.md' } }
    ;(window.workspace.readTextFile as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ ok: true, text: '# Hi {{who}}', size: 1 })
    render(<SurfaceContent surface={surface({ viewer: 'm', content: { data: { who: 'you' } } })} viewer={md} />)
    expect(await screen.findByText('Hi you')).toBeInTheDocument()
    const html: ViewerDef = { ...md, id: 'v', template: { format: 'html', path: '/p/template.html' } }
    render(<SurfaceContent surface={surface({ id: 'z', viewer: 'v', version: 4, content: { data: { who: 'you' } } })} viewer={html} version={4} />)
    expect((screen.getByTitle('Surface') as HTMLIFrameElement).getAttribute('src')).toBe('hw-surface://surface/z/4')
  })
})

describe('SurfacesPopOut', () => {
  it('lists surfaces by kind with the primary first, opens the selected one, marks it seen, pins and opens in a pane', async () => {
    const onClose = vi.fn()
    const list = [surface({ id: 'a', title: 'Notes', seenAt: null }), surface({ id: 'b', title: 'Queue', viewer: 'queue', kind: 'live', primary: true, content: { data: { depth: 2 } }, seenAt: 't' })]
    render(<SurfacesPopOut surfaces={list} viewers={viewers} agentName="Nora D." now={NOW} onClose={onClose} />)
    expect(screen.getByRole('dialog', { name: 'Surfaces · Nora D.' })).toBeInTheDocument()
    const rows = screen.getAllByRole('button', { name: /Notes|Queue/ }).filter((b) => b.className === 'surfaces-row')
    expect(rows[0]).toHaveTextContent('Queue') // primary first
    expect(screen.getByText('pinned')).toBeInTheDocument()
    fireEvent.click(rows[1])
    expect(await screen.findByText('typing-latency-3')).toBeInTheDocument()
    // §7 addendum 2: read only after it has been open for a second — not on the click.
    expect(window.workspace.surfaces.seen).not.toHaveBeenCalled()
    await act(async () => { await new Promise(r => setTimeout(r, SURFACE_READ_AFTER_MS + 50)) })
    expect(window.workspace.surfaces.seen).toHaveBeenCalledWith('a')
    fireEvent.click(screen.getByRole('button', { name: 'Make primary' }))
    expect(window.workspace.surfaces.pin).toHaveBeenCalledWith('a', true)
    // 374: the dock tab is owned by the agent's tab as it is NOW (found by its pane), never ownerless.
    useTerminalStore.setState({ tabs: { t1: { id: 't1', domainId: 'hw', cwd: '/w', title: 'Nora', tree: { id: 'p1', kind: 'leaf', sessionId: 'p1', paneKind: 'claude' }, activePaneId: 'p1' } as unknown as TerminalTab } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Open in pane' })) })
    expect(window.workspace.tabs.createViewPane).toHaveBeenCalledWith(expect.objectContaining({ viewKind: 'surface', initialState: { surfaceId: 'a' }, region: 'right', ownerTabId: 't1' }))
    expect(onClose).toHaveBeenCalled()
  })
  it('§7 addendum 2: publish → unread; open ≥ 1 s → read; a new version → unread again (the glyph count follows)', async () => {
    const published = surface({ id: 'p', seenAt: null, updatedAt: '2026-09-15T18:34:00.000Z' })
    expect(isUnread(published)).toBe(true)
    const read = { ...published, seenAt: '2026-09-15T18:35:00.000Z' }
    expect(isUnread(read)).toBe(false)
    const updated = { ...read, version: 2, updatedAt: '2026-09-15T18:40:00.000Z' }
    expect(isUnread(updated)).toBe(true)
    expect(unseenByPane([published, read, updated])).toEqual({ [published.provenance.paneId!]: 2 })
    // The pop-out re-arms its read timer when the open surface gets a new version.
    vi.useFakeTimers()
    const { rerender } = render(<SurfacesPopOut surfaces={[read]} viewers={viewers} agentName="Nora D." now={NOW} onClose={() => {}} />)
    await act(async () => { vi.advanceTimersByTime(SURFACE_READ_AFTER_MS + 10) })
    expect(window.workspace.surfaces.seen).not.toHaveBeenCalled()
    rerender(<SurfacesPopOut surfaces={[updated]} viewers={viewers} agentName="Nora D." now={NOW} onClose={() => {}} />)
    await act(async () => { vi.advanceTimersByTime(SURFACE_READ_AFTER_MS - 100) })
    expect(window.workspace.surfaces.seen).not.toHaveBeenCalled()
    await act(async () => { vi.advanceTimersByTime(200) })
    expect(window.workspace.surfaces.seen).toHaveBeenCalledWith('p')
    vi.useRealTimers()
  })
  it('history ‹ › walks older versions of a live surface', () => {
    const s = surface({ id: 'q', viewer: 'queue', kind: 'live', version: 2, content: { data: { depth: 5 } }, history: [{ version: 1, at: '2026-09-15T18:00:00.000Z', content: { data: { depth: 3 } } }] })
    render(<SurfacesPopOut surfaces={[s]} viewers={viewers} agentName="Mon" now={NOW} onClose={() => {}} />)
    expect(screen.getByText('5')).toBeInTheDocument()
    fireEvent.click(screen.getByTitle('Older'))
    expect(screen.getByText('3')).toBeInTheDocument()
    expect(screen.getByText(/v1 \(older\)/)).toBeInTheDocument()
  })
})

describe('SurfacesHost', () => {
  it('opens the pop-out for a pane from the card event, anchored', async () => {
    render(<SurfacesHost />)
    act(() => openSurfaces({ paneId: 'p1', anchor: { x: 10, y: 10, width: 100, height: 40 } }))
    expect(await screen.findByRole('dialog', { name: 'Surfaces · Nora D.' })).toBeInTheDocument()
    expect(window.workspace.surfaces.list).toHaveBeenCalledWith({ paneId: 'p1', all: true })
    const dialog = screen.getByRole('dialog')
    expect(dialog.style.position).toBe('fixed')
    expect(OPEN_SURFACES_EVENT).toBe('workspace-open-surfaces')
    __setSurfaceCountsForTest(null)
  })
})
