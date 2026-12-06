import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { JudgeArtifact, JudgeCard } from '../../../shared/judge'
import { JudgeViewer, previewTarget } from './JudgeViewer'
import { fileManager } from '../../lib/platform'

/**
 * 343 (founder, 5 Oct): a judge card in large view showed a very tall board.png squeezed to the card's height — unreadable,
 * with no way to zoom, pan or open it. Every picture now opens readable (a tall one fits the width and scrolls), zooms
 * (pinch, ⌘ + −, modifier + wheel, double-click 100 % ⇄ fit), pans (drag, scroll, arrows), shows its level with a reset,
 * and opens in Workspace's Preview (button and P) or Finder without closing the card. Esc leaves zoom before the card.
 *
 * jsdom lays nothing out, so the view's size and each picture's natural size are given here (VIEW, load()).
 */

const VIEW = { w: 1200, h: 700 }
const card = (artifacts: JudgeArtifact[], over: Partial<JudgeCard> = {}): JudgeCard => ({
  id: 'c343', key: 'board', version: 2, supersedes: null, supersededBy: null,
  title: 'Gallery page', question: 'Build and ship the gallery layout page this week?',
  artifacts,
  choices: { approve: true, reject: true, pick: [] }, commentRequired: false, blocking: false, expiresAt: null, createdAt: new Date(Date.now() - 60_000).toISOString(),
  provenance: { paneId: 'p1', sessionId: 's1', tabId: 't1', agentName: 'PM Roboshop', provider: 'claude', group: 'Lead', projectId: 'rb', projectName: 'Roboshop', runId: null, nodeId: null, cwd: '/r', git: null },
  state: 'pending', decision: null, delivery: { state: 'none' }, viewedAt: null, audit: [], ...over,
})
const boardCard = () => card([{ kind: 'image', source: '/r/board.png', snapshot: '/ud/judge/c343/01-board.png', label: 'board.png' }])
const wideCard = () => card([{ kind: 'image', source: '/r/wide.png', snapshot: '/ud/judge/c343/01-wide.png', label: 'wide.png' }])
const pairCard = () => card([{ kind: 'pair', label: 'Header', before: { source: '/r/b.png', snapshot: '/ud/judge/c343/01-before.png' }, after: { source: '/r/a.png', snapshot: '/ud/judge/c343/01-after.png' } }])

/** A picture finished loading at its natural size. */
function load(img: Element, w: number, h: number) {
  Object.defineProperty(img, 'naturalWidth', { configurable: true, value: w })
  Object.defineProperty(img, 'naturalHeight', { configurable: true, value: h })
  fireEvent.load(img)
}
const views = () => [...document.querySelectorAll('.jd-zv')] as HTMLElement[]
const content = (v: HTMLElement) => v.querySelector('.jd-zv-content') as HTMLElement
const px = (s: string) => Number(s.replace('px', ''))
/** A wheel event as Chromium sends it (jsdom's WheelEvent drops the modifier keys of its init). */
function wheel(init: { deltaY: number; ctrlKey?: boolean; altKey?: boolean; metaKey?: boolean }): WheelEvent {
  const e = new WheelEvent('wheel', { deltaY: init.deltaY, bubbles: true, cancelable: true })
  for (const k of ['ctrlKey', 'altKey', 'metaKey'] as const) Object.defineProperty(e, k, { value: !!init[k] })
  return e
}
const level = () => screen.getAllByRole('button', { name: /^Zoom \d+ %/ })[0]
const dialog = () => screen.getByRole('dialog', { name: /Judge:|Decision/ })

let scrollBy: ReturnType<typeof vi.fn>
let reveal: ReturnType<typeof vi.fn>
let previews: string[]
const onPreview = (e: Event) => previews.push((e as CustomEvent<{ path: string }>).detail.path)
const restore: Array<() => void> = []
function stubLayout() {
  // The zoom view's box is VIEW; its scroll size is its content's (the sized picture), like a real overflow box.
  const proto = HTMLElement.prototype
  const isView = (el: HTMLElement) => el.classList?.contains('jd-zv')
  const sized = (el: HTMLElement, axis: 'width' | 'height') => { const c = el.querySelector(':scope > .jd-zv-content') as HTMLElement | null; return c?.style[axis] ? px(c.style[axis]) : 0 }
  const get = (name: string, fn: (el: HTMLElement) => number) => {
    const d = Object.getOwnPropertyDescriptor(proto, name) ?? Object.getOwnPropertyDescriptor(Element.prototype, name)
    Object.defineProperty(proto, name, { configurable: true, get(this: HTMLElement) { return isView(this) ? fn(this) : d?.get ? d.get.call(this) : 0 } })
    restore.push(() => { if (d) Object.defineProperty(proto, name, d); else delete (proto as unknown as Record<string, unknown>)[name] })
  }
  get('clientWidth', () => VIEW.w)
  get('clientHeight', () => VIEW.h)
  get('scrollWidth', (el) => Math.max(VIEW.w, sized(el, 'width')))
  get('scrollHeight', (el) => Math.max(VIEW.h, sized(el, 'height')))
  scrollBy = vi.fn()
  ;(proto as unknown as { scrollBy: unknown }).scrollBy = scrollBy
  restore.push(() => { delete (proto as unknown as { scrollBy?: unknown }).scrollBy })
}

beforeEach(() => {
  stubLayout()
  previews = []
  window.addEventListener('workspace-open-preview', onPreview)
  reveal = vi.fn(async () => ({ ok: true }))
  ;(window as unknown as { workspace: Record<string, unknown> }).workspace = {
    revealInFinder: reveal,
    readTextFile: vi.fn(async () => ({ ok: true, text: '# Ticket\n\nHello', size: 14 })),
    judge: { decide: vi.fn(), viewed: vi.fn(async () => ({ card: null })), get: vi.fn(), list: vi.fn(async () => ({ cards: [] })), onUpdated: vi.fn(() => () => {}), onOpen: vi.fn(() => () => {}) },
  }
})
afterEach(() => {
  cleanup()
  window.removeEventListener('workspace-open-preview', onPreview)
  while (restore.length) restore.pop()!()
})

describe('343: a picture opens readable', () => {
  it('the founder\'s tall board.png fits the WIDTH and scrolls vertically (it was drawn 1:7 inside the height)', () => {
    render(<JudgeViewer card={boardCard()} now={Date.now()} size="large" onClose={() => {}} onOpenCard={() => {}} />)
    const [v] = views()
    load(within(v).getByAltText('board.png'), 1440, 9800)
    const c = content(v)
    expect(px(c.style.width)).toBe(1200)
    expect(px(c.style.height)).toBe(Math.round(9800 * 1200 / 1440))
    expect(v.scrollHeight).toBeGreaterThan(v.clientHeight)
    expect(level()).toHaveTextContent('83 %')
  })

  it('a wide picture fits whole', () => {
    render(<JudgeViewer card={wideCard()} now={Date.now()} onClose={() => {}} onOpenCard={() => {}} />)
    const [v] = views()
    load(within(v).getByAltText('wide.png'), 4000, 500)
    expect(content(v).style.width).toBe('1200px')
    expect(content(v).style.height).toBe('150px')
  })
})

describe('343: zoom, level and reset', () => {
  it('⌘+ and ⌘− step the level; the level button and ⌘0 go back to the fit', () => {
    render(<JudgeViewer card={boardCard()} now={Date.now()} onClose={() => {}} onOpenCard={() => {}} />)
    const [v] = views()
    load(within(v).getByAltText('board.png'), 1440, 9800)
    fireEvent.keyDown(dialog(), { key: '=', metaKey: true })
    expect(level()).toHaveTextContent('100 %')
    expect(content(v).style.width).toBe('1440px')
    fireEvent.keyDown(dialog(), { key: '=', metaKey: true })
    expect(level()).toHaveTextContent('125 %')
    fireEvent.keyDown(dialog(), { key: '-', ctrlKey: true })
    expect(level()).toHaveTextContent('100 %')
    fireEvent.click(level())
    expect(level()).toHaveTextContent('83 %')
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }))
    expect(screen.getByRole('button', { name: 'Reset zoom' })).toBeInTheDocument()
    fireEvent.keyDown(dialog(), { key: '0', metaKey: true })
    expect(level()).toHaveTextContent('83 %')
    expect(screen.queryByRole('button', { name: 'Reset zoom' })).toBeNull()
  })

  it('a pinch (ctrl + wheel) and a modifier + wheel zoom; a plain wheel does not (it scrolls)', () => {
    render(<JudgeViewer card={boardCard()} now={Date.now()} onClose={() => {}} onOpenCard={() => {}} />)
    const [v] = views()
    load(within(v).getByAltText('board.png'), 1440, 9800)
    fireEvent.wheel(v, { deltaY: 40 })
    expect(level()).toHaveTextContent('83 %')
    const pinch = wheel({ deltaY: -50, ctrlKey: true })
    act(() => { v.dispatchEvent(pinch) })
    expect(pinch.defaultPrevented).toBe(true)
    expect(level()).toHaveTextContent(`${Math.round(1200 / 1440 * Math.exp(0.5) * 100)} %`)
    act(() => { v.dispatchEvent(wheel({ deltaY: 50, altKey: true })) })
    expect(level()).toHaveTextContent('83 %')
  })

  it('double-click toggles 100 % and the fit', () => {
    render(<JudgeViewer card={boardCard()} now={Date.now()} onClose={() => {}} onOpenCard={() => {}} />)
    const [v] = views()
    load(within(v).getByAltText('board.png'), 1440, 9800)
    fireEvent.doubleClick(v)
    expect(level()).toHaveTextContent('100 %')
    fireEvent.doubleClick(v)
    expect(level()).toHaveTextContent('83 %')
  })

  it('a drag pans the zoomed picture', () => {
    render(<JudgeViewer card={boardCard()} now={Date.now()} onClose={() => {}} onOpenCard={() => {}} />)
    const [v] = views()
    load(within(v).getByAltText('board.png'), 1440, 9800)
    v.scrollTop = 500
    fireEvent.pointerDown(v, { button: 0, pointerId: 1, clientX: 300, clientY: 300 })
    fireEvent.pointerMove(v, { pointerId: 1, clientX: 280, clientY: 200 })
    fireEvent.pointerUp(v, { pointerId: 1 })
    expect(v.scrollTop).toBe(600)
    expect(v.scrollLeft).toBe(20)
  })
})

describe('343: keyboard', () => {
  it('↓ pans a tall picture; ← / → still step the deck when the picture cannot move sideways', () => {
    const onNext = vi.fn(), onPrev = vi.fn()
    render(<JudgeViewer card={boardCard()} now={Date.now()} deck={{ index: 0, total: 2, onPrev, onNext }} onClose={() => {}} onOpenCard={() => {}} />)
    load(within(views()[0]).getByAltText('board.png'), 1440, 9800)
    fireEvent.keyDown(dialog(), { key: 'ArrowDown' })
    expect(scrollBy).toHaveBeenCalledWith({ left: 0, top: 80 })
    fireEvent.keyDown(dialog(), { key: 'ArrowRight' })
    expect(onNext).toHaveBeenCalledTimes(1)
    // zoomed to 100 %, the picture is wider than the view: → pans instead
    fireEvent.keyDown(dialog(), { key: '=', metaKey: true })
    fireEvent.keyDown(dialog(), { key: 'ArrowRight' })
    expect(scrollBy).toHaveBeenLastCalledWith({ left: 80, top: 0 })
    expect(onNext).toHaveBeenCalledTimes(1)
  })

  it('Esc leaves zoom first, then closes the card', () => {
    const onClose = vi.fn()
    render(<JudgeViewer card={boardCard()} now={Date.now()} onClose={onClose} onOpenCard={() => {}} />)
    load(within(views()[0]).getByAltText('board.png'), 1440, 9800)
    fireEvent.keyDown(dialog(), { key: '=', metaKey: true })
    fireEvent.keyDown(dialog(), { key: 'Escape' })
    expect(onClose).not.toHaveBeenCalled()
    expect(level()).toHaveTextContent('83 %')
    fireEvent.keyDown(dialog(), { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('Esc order in the enlarged view: its zoom, then the enlarged view, then the card', () => {
    const onClose = vi.fn()
    render(<JudgeViewer card={boardCard()} now={Date.now()} onClose={onClose} onOpenCard={() => {}} />)
    fireEvent.keyDown(dialog(), { key: 'z' })
    const zoomed = screen.getByRole('dialog', { name: 'Zoomed picture' })
    load(within(zoomed).getByAltText('board.png'), 1440, 9800)
    fireEvent.keyDown(dialog(), { key: '=', metaKey: true })
    expect(within(zoomed).getByRole('button', { name: /^Zoom 100 %/ })).toBeInTheDocument()
    fireEvent.keyDown(dialog(), { key: 'Escape' })
    expect(screen.getByRole('dialog', { name: 'Zoomed picture' })).toBeInTheDocument()
    expect(within(zoomed).getByRole('button', { name: /^Zoom 83 %/ })).toBeInTheDocument()
    fireEvent.keyDown(dialog(), { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'Zoomed picture' })).toBeNull()
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.keyDown(dialog(), { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('a reject comment still takes Esc first (the comment closes, the zoom stays)', () => {
    render(<JudgeViewer card={boardCard()} now={Date.now()} onClose={() => {}} onOpenCard={() => {}} />)
    load(within(views()[0]).getByAltText('board.png'), 1440, 9800)
    fireEvent.keyDown(dialog(), { key: '=', metaKey: true })
    fireEvent.keyDown(dialog(), { key: 'Backspace' })
    const box = screen.getByRole('textbox', { name: 'Why reject' })
    fireEvent.keyDown(box, { key: 'p' })
    expect(previews).toEqual([])
    fireEvent.keyDown(box, { key: 'Escape' })
    expect(screen.queryByRole('textbox', { name: 'Why reject' })).toBeNull()
    expect(level()).toHaveTextContent('100 %')
  })
})

describe('343: Open in Preview and Reveal in Finder', () => {
  it('P and the button open the picture in Workspace\'s Preview (the openPreview route); the card stays open', () => {
    const onClose = vi.fn()
    render(<JudgeViewer card={boardCard()} now={Date.now()} onClose={onClose} onOpenCard={() => {}} />)
    fireEvent.keyDown(dialog(), { key: 'p' })
    fireEvent.click(screen.getByRole('button', { name: 'Open in Preview' }))
    expect(previews).toEqual(['/ud/judge/c343/01-board.png', '/ud/judge/c343/01-board.png'])
    expect(onClose).not.toHaveBeenCalled()
    expect(dialog()).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: `Reveal in ${fileManager}` }))
    expect(reveal).toHaveBeenCalledWith('/ud/judge/c343/01-board.png')
  })

  it('the slider opens the side the bar shows most of', () => {
    render(<JudgeViewer card={pairCard()} now={Date.now()} onClose={() => {}} onOpenCard={() => {}} />)
    fireEvent.keyDown(dialog(), { key: 'p' })
    fireEvent.change(screen.getByRole('slider', { name: /Before \/ after position/ }), { target: { value: '20' } })
    fireEvent.click(screen.getByRole('button', { name: 'Open Before in Preview' }))
    expect(previews).toEqual(['/ud/judge/c343/01-after.png', '/ud/judge/c343/01-before.png'])
  })

  it('previewTarget: picture, slider side by bar, document side last pointed at', () => {
    expect(previewTarget({ kind: 'image', src: '/a.png' }, 100, 'after')).toEqual({ path: '/a.png' })
    const sides = {}
    expect(previewTarget({ kind: 'pair', before: '/b.png', after: '/a.png', sides }, 50, 'before')).toEqual({ path: '/a.png', side: 'After' })
    expect(previewTarget({ kind: 'pair', before: '/b.png', after: '/a.png', sides }, 49, 'after')).toEqual({ path: '/b.png', side: 'Before' })
    expect(previewTarget({ kind: 'docpair', before: '/b.md', after: '/a.md', sides }, 100, 'before')).toEqual({ path: '/b.md', side: 'Before' })
    expect(previewTarget(undefined, 0, 'after')).toBeNull()
  })

  it('document attachments get Preview and Finder too', async () => {
    render(<JudgeViewer card={card([{ kind: 'image', source: '/r/board.png', snapshot: '/ud/judge/c343/01-board.png' }, { kind: 'markdown', source: '/r/PLAN.md', snapshot: '/ud/judge/c343/02-PLAN.md' }, { kind: 'file', source: '/r/data.csv', snapshot: '/ud/judge/c343/03-data.csv' }])} now={Date.now()} onClose={() => {}} onOpenCard={() => {}} />)
    const details = document.querySelector('.jd-details-body') as HTMLElement
    const opens = within(details).getAllByRole('button', { name: /Open in Preview/ })
    opens.forEach(b => fireEvent.click(b))
    expect(previews).toEqual(['/ud/judge/c343/02-PLAN.md', '/ud/judge/c343/03-data.csv'])
    within(details).getAllByRole('button', { name: `Reveal in ${fileManager}` }).forEach(b => fireEvent.click(b))
    expect(reveal.mock.calls.map(c => c[0])).toEqual(['/ud/judge/c343/02-PLAN.md', '/ud/judge/c343/03-data.csv'])
  })
})

describe('343: pairs zoom and pan together', () => {
  it('the slider\'s Before and After are one zoom view: one scale for both, sized only once zoomed', () => {
    render(<JudgeViewer card={pairCard()} now={Date.now()} onClose={() => {}} onOpenCard={() => {}} />)
    const vs = views()
    expect(vs).toHaveLength(1)
    load(screen.getByAltText('Before'), 2400, 1400)
    load(screen.getByAltText('After'), 2400, 1400)
    expect(within(vs[0]).getByAltText('Before')).toBeInTheDocument()
    expect(within(vs[0]).getByAltText('After')).toBeInTheDocument()
    // at the fit the box is the media area (271) and both pictures are drawn contain in it: 2400 × 1400 in 1200 × 700
    expect(content(vs[0]).style.width).toBe('')
    expect(level()).toHaveTextContent('50 %')
    fireEvent.keyDown(dialog(), { key: '=', metaKey: true })
    expect(content(vs[0]).style.width).toBe('1600px')
    expect(level()).toHaveTextContent('67 %')
  })

  it('a plain drag on the slider moves the bar, never pans; Space + drag pans', () => {
    render(<JudgeViewer card={pairCard()} now={Date.now()} onClose={() => {}} onOpenCard={() => {}} />)
    const [v] = views()
    load(screen.getByAltText('Before'), 2400, 1400)
    load(screen.getByAltText('After'), 2400, 1400)
    fireEvent.keyDown(dialog(), { key: '=', metaKey: true })
    // the zoom kept the centre still: 1600 px drawn in a 1200 px view, scrolled 200 px in
    const start = v.scrollLeft
    expect(start).toBe(200)
    fireEvent.pointerDown(v, { button: 0, pointerId: 1, clientX: 300, clientY: 300 })
    fireEvent.pointerMove(v, { pointerId: 1, clientX: 200, clientY: 300 })
    fireEvent.pointerUp(v, { pointerId: 1 })
    expect(v.scrollLeft).toBe(start)
    fireEvent.keyDown(window, { key: ' ' })
    expect(v).toHaveAttribute('data-space')
    fireEvent.pointerDown(v, { button: 0, pointerId: 2, clientX: 300, clientY: 300 })
    fireEvent.pointerMove(v, { pointerId: 2, clientX: 200, clientY: 300 })
    fireEvent.pointerUp(v, { pointerId: 2 })
    fireEvent.keyUp(window, { key: ' ' })
    expect(v.scrollLeft).toBe(start + 100)
  })

  it('a document pair\'s two image sides zoom together', () => {
    render(<JudgeViewer card={card([{ kind: 'pair', format: 'document', beforeLabel: 'Release view', afterLabel: 'Hold view', before: { source: '/r/b.png', snapshot: '/ud/judge/c343/01-before.png' }, after: { source: '/r/a.png', snapshot: '/ud/judge/c343/01-after.png' } }], { choices: { approve: false, reject: false, pick: ['Release view', 'Hold view'] } })} now={Date.now()} onClose={() => {}} onOpenCard={() => {}} />)
    const vs = views()
    expect(vs).toHaveLength(2)
    load(within(vs[0]).getByRole('img'), 1200, 3000)
    load(within(vs[1]).getByRole('img'), 1200, 3000)
    fireEvent.keyDown(dialog(), { key: '=', metaKey: true })
    expect(vs[0].dataset.scale).toBe('1.250')
    expect(vs[1].dataset.scale).toBe('1.250')
  })

  it('a document side scales its text with the zoom', async () => {
    render(<JudgeViewer card={card([{ kind: 'pair', format: 'document', beforeLabel: 'Ticket', afterLabel: 'Draft', before: { source: '/r/t.md', snapshot: '/ud/judge/c343/01-before.md' }, after: { source: '/r/d.md', snapshot: '/ud/judge/c343/01-after.md' } }])} now={Date.now()} onClose={() => {}} onOpenCard={() => {}} />)
    const text = () => document.querySelector('.jd-doc[data-side="before"] .jd-zoom-text') as HTMLElement
    expect(text().style.getPropertyValue('--jd-doc-zoom')).toBe('1')
    fireEvent.keyDown(dialog(), { key: '=', metaKey: true })
    expect(text().style.getPropertyValue('--jd-doc-zoom')).toBe('1.25')
    fireEvent.click(within(document.querySelector('.jd-doc[data-side="before"]') as HTMLElement).getByRole('button', { name: 'Open Before in Preview' }))
    expect(previews).toEqual(['/ud/judge/c343/01-before.md'])
  })
})

describe('343-r2 (Codex verifier): tall pairs and document attachments', () => {
  const tallPair = () => card([{ kind: 'pair', label: 'Board', before: { source: '/r/b.png', snapshot: '/ud/judge/c343/01-before.png' }, after: { source: '/r/a.png', snapshot: '/ud/judge/c343/01-after.png' } }])

  it('F1: a TALL slider pair takes the readable width fit and scrolls (it kept the contain fit in r1)', () => {
    render(<JudgeViewer card={tallPair()} now={Date.now()} size="large" onClose={() => {}} onOpenCard={() => {}} />)
    const [v] = views()
    load(screen.getByAltText('Before'), 1200, 6000)
    load(screen.getByAltText('After'), 1200, 6000)
    expect(content(v).style.width).toBe('1200px')
    expect(content(v).style.height).toBe('6000px')
    expect(v.scrollHeight).toBeGreaterThan(v.clientHeight)
    expect(level()).toHaveTextContent('100 %')
    // both pictures are inside the one sized box
    expect(content(v).querySelectorAll('img')).toHaveLength(2)
    fireEvent.keyDown(dialog(), { key: 'ArrowDown' })
    expect(scrollBy).toHaveBeenCalledWith({ left: 0, top: 80 })
  })

  it('F1: the same in the enlarged view', () => {
    render(<JudgeViewer card={tallPair()} now={Date.now()} onClose={() => {}} onOpenCard={() => {}} />)
    fireEvent.keyDown(dialog(), { key: 'z' })
    const zoomed = screen.getByRole('dialog', { name: 'Zoomed picture' })
    load(within(zoomed).getByAltText('Before'), 1200, 6000)
    load(within(zoomed).getByAltText('After'), 1200, 6000)
    const v = zoomed.querySelector('.jd-zv') as HTMLElement
    expect(content(v).style.height).toBe('6000px')
  })

  it('a slider pair double-click toggles 100 % ⇄ fit (the brief), and does not enlarge', () => {
    render(<JudgeViewer card={pairCard()} now={Date.now()} onClose={() => {}} onOpenCard={() => {}} />)
    const [v] = views()
    load(screen.getByAltText('Before'), 2400, 1400)
    load(screen.getByAltText('After'), 2400, 1400)
    expect(level()).toHaveTextContent('50 %')
    fireEvent.doubleClick(v.querySelector('.judge-slider-drag') as HTMLElement)
    expect(level()).toHaveTextContent('100 %')
    expect(content(v).style.width).toBe('2400px')
    expect(screen.queryByRole('dialog', { name: 'Zoomed picture' })).toBeNull()
    fireEvent.doubleClick(v)
    expect(level()).toHaveTextContent('50 %')
  })

  it('F2: a markdown attachment zooms its text, and P / ⌘+ / Esc follow what was last pointed at', async () => {
    const onClose = vi.fn()
    render(<JudgeViewer card={card([{ kind: 'image', source: '/r/board.png', snapshot: '/ud/judge/c343/01-board.png', label: 'board.png' }, { kind: 'markdown', source: '/r/PLAN.md', snapshot: '/ud/judge/c343/02-PLAN.md', label: 'PLAN.md' }])} now={Date.now()} onClose={onClose} onOpenCard={() => {}} />)
    load(within(views()[0]).getByAltText('board.png'), 1440, 9800)
    const attachment = document.querySelector('.jd-details-body .jd-attachment') as HTMLElement
    const text = () => attachment.querySelector('.jd-zoom-text') as HTMLElement
    expect(await within(attachment).findByText('Hello')).toBeInTheDocument()
    fireEvent.pointerEnter(attachment)
    fireEvent.keyDown(dialog(), { key: '=', metaKey: true })
    expect(text().style.getPropertyValue('--jd-doc-zoom')).toBe('1.25')
    expect(within(attachment).getByRole('button', { name: /^Zoom 125 %/ })).toBeInTheDocument()
    // the picture did not move
    expect(within(document.querySelector('.jd-media') as HTMLElement).getByRole('button', { name: /^Zoom 83 %/ })).toBeInTheDocument()
    fireEvent.keyDown(dialog(), { key: 'p' })
    expect(previews).toEqual(['/ud/judge/c343/02-PLAN.md'])
    fireEvent.keyDown(dialog(), { key: 'Escape' })
    expect(onClose).not.toHaveBeenCalled()
    expect(text().style.getPropertyValue('--jd-doc-zoom')).toBe('1')
    // back on the picture: P opens the picture
    fireEvent.pointerEnter(document.querySelector('.jd-media') as HTMLElement)
    fireEvent.keyDown(dialog(), { key: 'p' })
    expect(previews).toEqual(['/ud/judge/c343/02-PLAN.md', '/ud/judge/c343/01-board.png'])
    fireEvent.click(within(attachment).getByRole('button', { name: 'Zoom in' }))
    expect(text().style.getPropertyValue('--jd-doc-zoom')).toBe('1.25')
    fireEvent.click(within(attachment).getByRole('button', { name: `Reveal in ${fileManager}` }))
    expect(reveal).toHaveBeenCalledWith('/ud/judge/c343/02-PLAN.md')
  })
})

describe('343-r3 (Codex verifier): document text has the picture gestures', () => {
  const docCard = () => card([{ kind: 'markdown', source: '/r/PLAN.md', snapshot: '/ud/judge/c343/02-PLAN.md', label: 'PLAN.md' }])
  const docPair = () => card([{ kind: 'pair', format: 'document', beforeLabel: 'Ticket', afterLabel: 'Draft', before: { source: '/r/t.md', snapshot: '/ud/judge/c343/01-before.md' }, after: { source: '/r/d.md', snapshot: '/ud/judge/c343/01-after.md' } }])
  const textView = (scope: ParentNode = document) => scope.querySelector('.jd-zv-text') as HTMLElement
  const zoomOf = (v: HTMLElement) => (v.querySelector('.jd-zoom-text') as HTMLElement).style.getPropertyValue('--jd-doc-zoom')
  /** A text view whose flow is taller than the view (the layout stub sizes only pictures). */
  const tall = (v: HTMLElement, h = 3000) => Object.defineProperty(v, 'scrollHeight', { configurable: true, value: h })

  it('the inline text is a zoom view: a pinch and a modifier + wheel zoom it (the page does not); a plain wheel only scrolls', async () => {
    render(<JudgeViewer card={docCard()} now={Date.now()} onClose={() => {}} onOpenCard={() => {}} />)
    await screen.findByText('Hello')
    const v = textView(document.querySelector('.jd-inline-text')!)
    const plain = wheel({ deltaY: -120 })
    act(() => { v.querySelector('.jd-zoom-text')!.dispatchEvent(plain) })
    expect(plain.defaultPrevented).toBe(false)
    expect(zoomOf(v)).toBe('1')
    const pinch = wheel({ deltaY: -120, ctrlKey: true })
    act(() => { v.querySelector('.jd-zoom-text')!.dispatchEvent(pinch) })
    expect(pinch.defaultPrevented).toBe(true)
    expect(Number(zoomOf(v))).toBeGreaterThan(1)
    act(() => { v.dispatchEvent(wheel({ deltaY: 240, altKey: true })) })
    expect(Number(zoomOf(v))).toBeLessThan(1.1)
  })

  it('a double-click on zoomed text returns it to 100 % (its fit); at the fit it changes nothing (the word select stays native)', async () => {
    render(<JudgeViewer card={docCard()} now={Date.now()} onClose={() => {}} onOpenCard={() => {}} />)
    await screen.findByText('Hello')
    const v = textView()
    fireEvent.doubleClick(v)
    expect(zoomOf(v)).toBe('1')
    fireEvent.keyDown(dialog(), { key: '=', metaKey: true })
    expect(zoomOf(v)).toBe('1.25')
    fireEvent.doubleClick(v.querySelector('.jd-zoom-text')!)
    expect(zoomOf(v)).toBe('1')
  })

  it('a drag selects text at the fit and pans once the text is zoomed; ↓ pans the text, → still steps the deck', async () => {
    const onNext = vi.fn()
    render(<JudgeViewer card={docCard()} now={Date.now()} deck={{ index: 0, total: 2, onPrev: () => {}, onNext }} onClose={() => {}} onOpenCard={() => {}} />)
    await screen.findByText('Hello')
    const v = textView()
    tall(v)
    const drag = () => {
      fireEvent.pointerDown(v, { button: 0, pointerId: 1, clientX: 300, clientY: 300 })
      fireEvent.pointerMove(v, { pointerId: 1, clientX: 300, clientY: 200 })
      fireEvent.pointerUp(v, { pointerId: 1 })
    }
    drag()
    expect(v.scrollTop).toBe(0)
    fireEvent.keyDown(dialog(), { key: '=', metaKey: true })
    drag()
    expect(v.scrollTop).toBe(100)
    expect(v.dataset.pan).toBeUndefined() // the text is never "sized": no grab cursor over prose
    scrollBy.mockClear()
    fireEvent.keyDown(dialog(), { key: 'ArrowDown' })
    expect(scrollBy).toHaveBeenCalledWith({ left: 0, top: 80 })
    expect(scrollBy.mock.contexts.at(-1)).toBe(v)
    fireEvent.keyDown(dialog(), { key: 'ArrowRight' })
    expect(onNext).toHaveBeenCalledTimes(1)
  })

  it('a document pair\'s text sides scroll together, and a pinch on either zooms both', async () => {
    render(<JudgeViewer card={docPair()} now={Date.now()} onClose={() => {}} onOpenCard={() => {}} />)
    await waitFor(() => expect(screen.getAllByText('Hello')).toHaveLength(2))
    const before = textView(document.querySelector('.jd-doc[data-side="before"]')!)
    const after = textView(document.querySelector('.jd-doc[data-side="after"]')!)
    tall(before, 3000); tall(after, 1600)
    before.scrollTop = 1150 // halfway (3000 − 700)
    fireEvent.scroll(before)
    expect(after.scrollTop).toBe(450) // halfway (1600 − 700)
    act(() => { after.dispatchEvent(wheel({ deltaY: -120, ctrlKey: true })) })
    expect(Number(zoomOf(before))).toBeGreaterThan(1)
    expect(zoomOf(before)).toBe(zoomOf(after))
  })
})

