import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { ComponentStage, stageComponent, useComponentStage } from './ComponentStage'
import { getView } from '../../views/registry'
import '../../views/Dynamic'
import '../../views/Gallery'
import { useHome } from '../../lib/open-home'
import { useTerminalStore, type TerminalTab } from '../../stores/terminalStore'
import { COMPONENT_ITEM_EVENT, COMPONENT_SELECT_EVENT, emitPaneLink, GALLERY_IMAGE_EVENT, GALLERY_OPEN_EVENT } from '../../lib/pane-link-events'

/**
 * 222c · the founder on judge 101e7d51: "we should be able to click the image maybe to select". On the map's stage,
 * the gallery and the component beside it select each other: an image outlines its item (and scrolls to it), an
 * item shows its image. The REAL Dynamic and Gallery views; the pairing is by file name (shared/ui-spec-items).
 */

const FILES = ['/w/rows/01-thread-list.png', '/w/rows/02-phone-deck.png', '/w/rows/03-search-on-top.png']
const verdict = (row: string, file: string) => ({ type: 'row', children: [
  { type: 'button', label: `Approve ${row}`, action: 'verdict', params: { row, choice: 'approve', file } },
  { type: 'button', label: `Change ${row}`, action: 'verdict', params: { row, choice: 'change', file } },
] })
const spec = { name: 'v41 UI approval', root: { type: 'stack', children: [
  { type: 'heading', text: 'Approve row by row' }, { type: 'divider' },
  { type: 'heading', text: '01 · Thread list' }, verdict('01', '01-thread-list.png'), { type: 'divider' },
  { type: 'heading', text: '02 · Phone deck' }, verdict('02', '02-phone-deck.png'), { type: 'divider' },
  { type: 'heading', text: '03 · Search on top' }, verdict('03', '03-search-on-top.png'),
] } }
const COMPONENT = 'cmp', GALLERY = 'gal'
const tabs = (galleryIndex = 0): Record<string, TerminalTab> => ({
  c: { id: 'c', domainId: 'p', cwd: '/w', title: 'v41 UI approval', activePaneId: COMPONENT, tree: { kind: 'leaf', id: COMPONENT, sessionId: '', paneKind: 'view', viewKind: 'dynamic', viewState: { spec, name: 'v41 UI approval' } } } as TerminalTab,
  g: { id: 'g', domainId: null, cwd: '/', title: 'v41 UI rows (prod | release)', activePaneId: GALLERY, tree: { kind: 'leaf', id: GALLERY, sessionId: '', paneKind: 'view', viewKind: 'gallery', viewState: { dir: '/w/rows', index: galleryIndex } } } as TerminalTab,
})

let updateViewState: ReturnType<typeof vi.fn>
let scrolled: Element[]
beforeEach(() => {
  scrolled = []
  Element.prototype.scrollIntoView = function (this: Element) { scrolled.push(this) } as typeof Element.prototype.scrollIntoView
  updateViewState = vi.fn(async (_tab: string, _pane: string, state: { index: number }) => {
    act(() => { useTerminalStore.setState({ tabs: tabs(state.index) }) })
  })
  ;(window as unknown as { workspace: unknown }).workspace = {
    listGalleryImages: vi.fn(async () => ({ ok: true, files: FILES })),
    tabs: { updateViewState },
  }
  useHome.setState({ open: true, bootDefault: false, terminal: undefined, inspectionRequest: 0 })
  useTerminalStore.setState({ tabs: tabs() })
  useComponentStage.setState({ staged: null })
})
afterEach(() => { cleanup(); delete (window as unknown as { workspace?: unknown }).workspace })
const item = (i: number) => document.querySelector(`[data-spec-item="${i}"]`)!

async function stage() {
  render(<ComponentStage />)
  act(() => { stageComponent({ paneId: COMPONENT }) })
  await screen.findByAltText('01-thread-list.png')
}

describe('Dynamic: items', () => {
  const Dyn = () => getView('dynamic')!.component
  it('a component that names images gets items; the rest renders as before', () => {
    const View = Dyn()
    render(<View paneId="x" tabId="t" state={{ spec }} visible />)
    expect(document.querySelectorAll('[data-spec-item]')).toHaveLength(3)
    expect(item(1)).toHaveTextContent('02 · Phone deck')
    cleanup()
    render(<View paneId="y" tabId="t" state={{ spec: { root: { type: 'stack', children: [{ type: 'text', text: 'plain' }, { type: 'divider' }, { type: 'text', text: 'too' }] } } }} visible />)
    expect(document.querySelectorAll('.dyn-spec-item')).toHaveLength(2) // order-linked runs, still clickable
    cleanup()
    render(<View paneId="z" tabId="t" state={{ spec: { root: { type: 'stack', children: [{ type: 'metric', label: 'MRR', value: '1' }] } } }} visible />)
    expect(document.querySelectorAll('[data-spec-item]')).toHaveLength(0)
  })
  it('select outlines the item and scrolls it into view; a click reports it, buttons included', () => {
    const View = Dyn(); const seen: unknown[] = []
    const on = (e: Event) => seen.push((e as CustomEvent).detail); window.addEventListener(COMPONENT_ITEM_EVENT, on)
    render(<View paneId="x" tabId="t" state={{ spec }} visible />)
    act(() => emitPaneLink(COMPONENT_SELECT_EVENT, { paneId: 'x', index: 2 }))
    expect(item(2)).toHaveAttribute('data-selected')
    expect(item(2)).toHaveAttribute('aria-current', 'true')
    return waitFor(() => expect(scrolled).toContain(item(2))).then(() => {
      act(() => emitPaneLink(COMPONENT_SELECT_EVENT, { paneId: 'other', index: 0 }))
      expect(item(0)).not.toHaveAttribute('data-selected') // addressed by pane
      fireEvent.click(screen.getByRole('button', { name: 'Change 01' }))
      expect(seen).toEqual([{ paneId: 'x', index: 0 }])
      expect(item(0)).toHaveAttribute('data-selected')
      window.removeEventListener(COMPONENT_ITEM_EVENT, on)
    })
  })
})

describe('Gallery: picks and opens', () => {
  it('a click on the image and ← → report the image; an open request moves it silently', async () => {
    const View = getView('gallery')!.component; const seen: Array<{ index: number; files: string[] }> = []
    const on = (e: Event) => seen.push((e as CustomEvent).detail); window.addEventListener(GALLERY_IMAGE_EVENT, on)
    render(<View paneId={GALLERY} tabId="g" state={{ dir: '/w/rows', index: 0 }} visible />)
    fireEvent.click(await screen.findByAltText('01-thread-list.png'))
    expect(seen.at(-1)).toMatchObject({ index: 0, files: FILES })
    fireEvent.keyDown(screen.getByAltText('01-thread-list.png').closest('[tabindex="-1"]')!, { key: 'ArrowRight' })
    expect(seen.at(-1)).toMatchObject({ index: 1 })
    expect(updateViewState).toHaveBeenLastCalledWith('g', GALLERY, { dir: '/w/rows', index: 1 })
    const before = seen.length
    act(() => emitPaneLink(GALLERY_OPEN_EVENT, { paneId: GALLERY, items: [{ key: '03-search-on-top', refs: ['03-search-on-top'], explicit: false }], item: 0 }))
    expect(updateViewState).toHaveBeenLastCalledWith('g', GALLERY, { dir: '/w/rows', index: 2 })
    expect(seen).toHaveLength(before) // not reported back
    window.removeEventListener(GALLERY_IMAGE_EVENT, on)
  })
})

describe('on the stage: they select each other', () => {
  it('clicking the image outlines its row in the component, scrolled into view', async () => {
    await stage()
    fireEvent.click(screen.getByAltText('01-thread-list.png'))
    expect(item(0)).toHaveAttribute('data-selected')
    fireEvent.click(screen.getByRole('button', { name: '›' }))
    await screen.findByAltText('02-phone-deck.png')
    expect(item(1)).toHaveAttribute('data-selected')
    expect(item(0)).not.toHaveAttribute('data-selected')
    await waitFor(() => expect(scrolled).toContain(item(1)))
  })
  it('clicking a row (or its button) shows that row\'s image', async () => {
    await stage()
    fireEvent.click(screen.getByRole('button', { name: 'Approve 03' }))
    expect(updateViewState).toHaveBeenLastCalledWith('g', GALLERY, { dir: '/w/rows', index: 2 })
    expect(await screen.findByAltText('03-search-on-top.png')).toBeInTheDocument()
    expect(item(2)).toHaveAttribute('data-selected')
  })
  it('Beside: nothing → no link, nothing moves', async () => {
    await stage()
    fireEvent.change(screen.getByRole('combobox'), { target: { value: '' } })
    fireEvent.click(item(2))
    expect(updateViewState).not.toHaveBeenCalled()
  })
})
