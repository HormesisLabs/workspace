/** 631 (release332: renderer long tasks while agents message each other): every Work rail render redrew every row, and
 *  the rail renders with the map on every agent poll, inbox poll and message (his 11 Nov trace: WorkPanel 9.6 % of the
 *  renderer's long-task time, the largest after the map). A row now redraws only when what it draws changed: its data,
 *  its age (minute steps), its selection, its marks, its busy or error state. Counted, not timed: a row builds its title
 *  once per draw. The DOM after an update equals a fresh render of the same props. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render } from '@testing-library/react'
const spies = vi.hoisted(() => ({ title: 0 }))
vi.mock('../../views/home/work-row-words', async (orig) => {
  const m = await orig<typeof import('../../views/home/work-row-words')>()
  return { ...m, rowTitle: (...a: Parameters<typeof m.rowTitle>) => { spies.title++; return m.rowTitle(...a) } }
})
import { WorkPanel, type WorkPanelProps } from './WorkPanel'
import type { WorkRow } from '../../views/home-work-model'

const NOW = 10_000_000
const GROUPS = ['Working', 'Waiting', 'In review'] as const
/** A busy rail: 90 work rows over three groups and 12 Needs-you items (questions and decisions). */
function railRows(): WorkRow[] {
  const out: WorkRow[] = []
  for (let i = 0; i < 90; i++) out.push({ id: `w${i}`, source: i % 3 ? 'delivery' : 'graph', group: GROUPS[i % 3], state: GROUPS[i % 3], glyph: i % 3 === 1 ? 'waiting' : i % 3 === 2 ? 'review' : 'working',
    task: `Task ${i}: check the gate`, what: `Check the gate for ${i}`, at: NOW - i * 45_000, receiptId: `r${i}`,
    sender: { paneId: `p-lead${i % 4}`, sessionId: `s-lead${i % 4}`, title: `Lead ${i % 4}` }, owner: { paneId: `p-${i}`, sessionId: `s-${i}`, title: `Worker ${i}`, projectId: `d${i % 2}` } } as WorkRow)
  for (let i = 0; i < 12; i++) out.push({ id: `n${i}`, source: 'prompt', group: 'Needs you', state: 'Needs your answer', glyph: 'needs-you', task: `Which branch ${i}?`,
    at: NOW - i * 30_000, owner: { paneId: `p-q${i}`, sessionId: `s-q${i}`, title: `Asker ${i}` }, ...(i % 3 === 0 ? { judgeCardId: `card-${i}`, judgeApprovable: true } : {}) } as WorkRow)
  return out
}
const fresh = (rows: WorkRow[]) => JSON.parse(JSON.stringify(rows)) as WorkRow[]
const base = (over: Partial<WorkPanelProps> = {}): WorkPanelProps => ({ rows: railRows(), now: NOW, open: true, closedGroups: [], sort: 'newest',
  onToggleOpen: vi.fn(), onToggleGroup: vi.fn(), onSort: vi.fn(), onSelect: vi.fn(), onOpen: vi.fn(), onShow: vi.fn(), onNeedsYou: vi.fn(), canShow: () => true, ...over })
/** Rows drawn since the last call: every row, Needs-you ones too, builds its title once per draw. */
const drawn = () => { const n = spies.title; spies.title = 0; return n }
/** The DOM as markup with each element's attributes sorted: an attribute an update sets serialises after the others,
 *  which is the same DOM. */
const canon = (root: Element) => { const copy = root.cloneNode(true) as Element
  for (const el of [copy, ...copy.querySelectorAll('*')]) { const attrs = [...el.attributes].map(a => [a.name, a.value] as const).sort(([a], [b]) => a.localeCompare(b)); for (const [n] of attrs) el.removeAttribute(n); for (const [n, v] of attrs) el.setAttribute(n, v) }
  return copy.innerHTML }
/** What a fresh mount of these props draws (the reference: no state carried over). */
const reference = (p: WorkPanelProps) => { const c = document.createElement('div'); document.body.appendChild(c); const r = render(<WorkPanel {...p} />, { container: c }); const html = canon(c); r.unmount(); c.remove(); return html }
afterEach(() => { cleanup(); spies.title = 0 })

describe('631 · Work rail rows redraw only when what they draw changed', () => {
  it('a poll with the same data in new objects, 2 s later, redraws no row; one changed row redraws that row only', () => {
    const p = base()
    const view = render(<WorkPanel {...p} />)
    expect(drawn()).toBe(102)
    view.rerender(<WorkPanel {...p} rows={fresh(p.rows)} now={NOW + 2_000} />)
    expect(drawn(), 'rows redrawn by an unchanged poll').toBe(0)
    const next = fresh(p.rows); next[4] = { ...next[4], state: 'Waiting on review' }
    view.rerender(<WorkPanel {...p} rows={next} now={NOW + 4_000} />)
    expect(drawn(), 'rows redrawn when one row changed').toBe(1)
    expect(canon(view.container)).toBe(reference({ ...p, rows: next, now: NOW + 4_000 }))
  })

  it('a minute later the rows whose age changed redraw, and the rail equals a fresh render', () => {
    const p = base()
    const view = render(<WorkPanel {...p} />)
    drawn()
    view.rerender(<WorkPanel {...p} rows={fresh(p.rows)} now={NOW + 61_000} />)
    const n = drawn()
    expect(n).toBeGreaterThan(0)
    expect(n).toBeLessThan(102)
    expect(canon(view.container)).toBe(reference({ ...p, now: NOW + 61_000 }))
  })

  it('selection, busy and error states redraw only the rows they touch', () => {
    const p = base()
    const view = render(<WorkPanel {...p} />)
    drawn()
    view.rerender(<WorkPanel {...p} rows={fresh(p.rows)} selectedPaneId="p-7" busyRows={new Set(['n3'])} rowErrors={new Map([['n6', 'Could not pause: gone']])} />)
    expect(drawn()).toBe(3)
    expect(canon(view.container)).toBe(reference({ ...p, selectedPaneId: 'p-7', busyRows: new Set(['n3']), rowErrors: new Map([['n6', 'Could not pause: gone']]) }))
  })

  it('a row that was not redrawn calls the panel\'s latest handlers, with its row', () => {
    const p = base()
    const view = render(<WorkPanel {...p} />)
    expect(drawn()).toBe(102)
    const onSelect = vi.fn(), onOpen = vi.fn(), onShow = vi.fn(), onNeedsYou = vi.fn()
    view.rerender(<WorkPanel {...p} rows={fresh(p.rows)} onSelect={onSelect} onOpen={onOpen} onShow={onShow} onNeedsYou={onNeedsYou} />)
    expect(drawn(), 'new handlers alone redraw no row').toBe(0)
    const row = view.container.querySelector<HTMLButtonElement>('[data-work-row="w5"]')!
    fireEvent.click(row)
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ id: 'w5', task: 'Task 5: check the gate' }))
    expect(p.onSelect).not.toHaveBeenCalled()
    fireEvent.click(row.closest('article')!.querySelector<HTMLButtonElement>('.home-work-show')!)
    expect(onShow).toHaveBeenCalledWith(expect.objectContaining({ id: 'w5' }))
    const ask = view.container.querySelector('[data-work-row="n1"]')!.closest('article')!
    fireEvent.click(ask.querySelector<HTMLButtonElement>('[data-needs-you-act]')!)
    expect(onNeedsYou).toHaveBeenCalledWith(expect.objectContaining({ id: 'n1' }), expect.any(String))
    expect(p.onNeedsYou).not.toHaveBeenCalled()
  })

  it('a new details renderer (a host that passes an inline one) redraws every row, as before', () => {
    const p = base({ renderDetails: (r) => <span data-details={r.id} /> })
    const view = render(<WorkPanel {...p} />)
    drawn()
    view.rerender(<WorkPanel {...p} rows={fresh(p.rows)} renderDetails={(r) => <span data-details={r.id} data-v="2" />} />)
    expect(drawn()).toBe(102)
    expect(view.container.querySelector('[data-details="w1"]')?.getAttribute('data-v')).toBe('2')
  })
})
