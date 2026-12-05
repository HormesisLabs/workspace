/** 266 A4 (FINDINGS §5.1–2, "can't rearrange"): Tidy keeps hand-placed cards and Arrange keeps hand-placed containers, so on
 *  the founder's layout both did nothing and said nothing. A selection Arrange / Tidy that changes nothing because things
 *  inside are placed by hand now says so (a notice: no write, no undo entry, `lastAction` untouched, so 235's "later clicks
 *  commit nothing" holds); one with nothing held says nothing (235). Arrange whole map names the containers it kept. */
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { __resetSessionPlacements, placedThisSession } from './home/project-position'
import { HOME_LAYOUT_KEY, headerLayoutKey } from './home-layout'
import { birdBite, mount, rawModel, type Scene } from './home-layout-invariants.fixtures'
import { useHomeLayout } from './useHomeLayout'
import { arrangeHandSuffix, handPlaced, nothingToArrangeNotice } from './home/hand-placed'

afterEach(() => { cleanup(); localStorage.clear(); __resetSessionPlacements() })
const AREA = { width: 1272, height: 845 }
const MKT = headerLayoutKey('group', 'birdbite::Marketing')
const card = (id: string) => `node:${JSON.stringify(['pane', id])}`

function hook(s: Scene) {
  localStorage.setItem(HOME_LAYOUT_KEY, JSON.stringify(s.layout))
  return renderHook(() => useHomeLayout(rawModel(s), true)).result
}

it('counts hand-placed things inside a selection, never the selected item itself', () => {
  const layout = { positions: {
    [MKT]: { x: 0, y: 0, parents: ['header:["project","birdbite"]'], manual: true },
    [card('a')]: { x: 0, y: 0, parents: ['header:["project","birdbite"]', MKT], manual: true },
    [card('b')]: { x: 0, y: 0, parents: ['header:["project","birdbite"]', MKT] },
    ['header:["group","birdbite::Ops"]']: { x: 0, y: 0, parents: ['header:["project","birdbite"]'], manual: true },
  } } as never
  expect(handPlaced(layout, new Set([MKT]))).toEqual({ cards: 1, containers: 0 })
  expect(handPlaced(layout, new Set(['header:["project","birdbite"]']))).toEqual({ cards: 1, containers: 2 })
  expect(handPlaced(layout)).toEqual({ cards: 1, containers: 2 })
  expect(nothingToArrangeNotice('tidy', { cards: 3, containers: 0 })).toBe('Nothing to tidy: 3 cards inside are placed by hand and kept. Reset re-lays them.')
  expect(nothingToArrangeNotice('arrange', { cards: 1, containers: 1 })).toBe('Nothing to arrange: 1 card and 1 container inside are placed by hand and kept. Reset re-lays them.')
  expect(nothingToArrangeNotice('tidy', { cards: 0, containers: 0 })).toBeUndefined()
  // 266c r3 (PM ruling, VERDICT-266c-r2 note 1): Arrange re-packs hand-placed cards in their group, keeps hand-placed groups in
  // their columns and hand-placed projects in place, and says exactly that: never "kept" of what it moved.
  const P = 'header:["project","birdbite"]', OPS = 'header:["group","birdbite::Ops"]'
  const before = { positions: { [P]: { x: 0, y: 0, parents: [], manual: true }, [MKT]: { x: 10, y: 50, parents: [P], manual: true }, [OPS]: { x: 400, y: 50, parents: [P], manual: true },
    [card('a')]: { x: 20, y: 90, parents: [P, MKT], manual: true }, [card('b')]: { x: 20, y: 190, parents: [P, MKT], manual: true }, [card('c')]: { x: 20, y: 290, parents: [P, MKT], manual: true }, [card('d')]: { x: 20, y: 390, parents: [P, MKT] } } } as never
  const after = { positions: { [P]: { x: 0, y: 0, parents: [], manual: true }, [MKT]: { x: 10, y: 40, parents: [P], manual: true }, [OPS]: { x: 520, y: 50, parents: [P], manual: true },
    [card('a')]: { x: 20, y: 80, parents: [P, MKT], manual: true }, [card('b')]: { x: 260, y: 80, parents: [P, MKT], manual: true }, [card('c')]: { x: 20, y: 290, parents: [P, MKT], manual: true }, [card('d')]: { x: 0, y: 0, parents: [P, MKT] } } } as never
  expect(arrangeHandSuffix(before, after)).toBe(' · 2 hand-placed cards re-packed in their groups · 1 hand-placed group kept in its column · 1 hand-placed group moved aside to make room · 1 hand-placed project kept in place (Re-arrange all re-flows them)')
  expect(arrangeHandSuffix(before, before)).toBe(' · 2 hand-placed groups kept in their columns · 1 hand-placed project kept in place (Re-arrange all re-flows them)')
  expect(arrangeHandSuffix({ positions: { [card('d')]: { x: 0, y: 0, parents: [] } } } as never, { positions: {} } as never)).toBe('')
  expect(arrangeHandSuffix(before, after)).not.toMatch(/cards? kept/)
})

it('Tidy of a group whose cards are all placed by hand says why nothing moved, without a write or an undo entry', () => {
  const s = birdBite(); mount(s)
  for (const [key, e] of Object.entries(s.layout.positions)) if (key.includes('bb-mkt-')) s.layout.positions[key] = { ...e, manual: true }
  const result = hook(s)
  act(() => result.current.toggleSelected(MKT))
  const before = result.current.lastAction?.id, saved = localStorage.getItem(HOME_LAYOUT_KEY), undo = result.current.canUndo
  act(() => result.current.arrangeSelection('tidy', AREA))
  // Nothing changed: no commit (235), and a notice naming why.
  expect(result.current.lastAction?.id).toBe(before)
  expect(localStorage.getItem(HOME_LAYOUT_KEY)).toBe(saved)
  expect(result.current.canUndo).toBe(undo)
  expect(result.current.arrangeNotice?.message).toBe('Nothing to tidy: 32 cards inside are placed by hand and kept. Reset re-lays them.')
  act(() => result.current.dismissArrangeNotice())
  expect(result.current.arrangeNotice).toBeUndefined()
})

it('a Tidy with nothing held and nothing to do says it is already tidy, without a write (430; before, nothing was said: 235)', () => {
  const s = birdBite(); mount(s)
  const result = hook(s)
  act(() => result.current.toggleSelected(MKT))
  act(() => result.current.arrangeSelection('tidy', AREA))
  const before = result.current.lastAction?.id, saved = localStorage.getItem(HOME_LAYOUT_KEY), undo = result.current.canUndo
  act(() => result.current.arrangeSelection('tidy', AREA))
  expect(result.current.arrangeNotice?.message).toBe('Nothing to tidy: Marketing is already tidy.')
  expect(result.current.lastAction?.id).toBe(before)
  expect(localStorage.getItem(HOME_LAYOUT_KEY)).toBe(saved)
  expect(result.current.canUndo).toBe(undo)
})

it('Arrange whole map says what it did with what was placed by hand (266c r3: never "kept" for what it moved)', () => {
  const s = birdBite(); mount(s)
  s.layout.positions[MKT] = { ...s.layout.positions[MKT], manual: true }
  // 458 s2: Arrange keeps a hand placement made in this session (an older `manual` flag alone is released).
  placedThisSession([MKT])
  const result = hook(s)
  act(() => result.current.autoArrange(AREA))
  expect(result.current.lastAction?.message).toMatch(/ · 1 hand-placed group kept in its column \(Re-arrange all re-flows them\)$/)
})
