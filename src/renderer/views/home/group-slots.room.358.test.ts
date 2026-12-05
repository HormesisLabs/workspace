/** A2 (358, A1 finding 1; brief fix 1): a slot is sized by the room the map has, never by a fixed count. Was 2 columns and
 *  at most 3 rows (6 cards; 12 in Leads): 30 agents under one lead drew 6 and a "+24 more" chip on an empty screen. */
import { expect, it } from 'vitest'
import { fitSlotsToRoom, slotFor, slotSize, type SlotWithCell } from './group-slots'

const cells = (s: SlotWithCell) => s.cols * s.rows

it('a slot holds every card of its peak, however many (no 6- or 12-card cap)', () => {
  for (const n of [1, 6, 7, 12, 13, 30, 61]) expect(cells(slotFor(n, false, 258)), `${n} cards`).toBeGreaterThanOrEqual(n)
  expect(cells(slotFor(30, true, 258))).toBeGreaterThanOrEqual(30)
})

it('a slot takes the shape it is asked for (a project alone takes the view\'s), with no empty column', () => {
  const wide = slotFor(30, false, 224, 2), tall = slotFor(30, false, 224, .6)
  const aspect = (s: SlotWithCell) => { const z = slotSize(s.cols, s.rows, s.cellW); return z.width / z.height }
  expect(aspect(wide)).toBeGreaterThan(aspect(tall))
  expect(Math.abs(Math.log(aspect(wide) / 2))).toBeLessThan(Math.log(1.6))
  for (const s of [wide, tall, slotFor(30, false, 224)]) expect((s.cols - 1) * s.rows, 'one column fewer would not hold them').toBeLessThan(30)
})

it('where the map has no room at the floor, the tallest slots give up rows first; a kept slot keeps its size', () => {
  const slots: Record<string, SlotWithCell> = { 'header:["group","p::A"]': slotFor(30, false, 224), 'header:["group","p::B"]': slotFor(4, false, 224), 'header:["group","q::C"]': slotFor(12, false, 224) }
  const kept = 'header:["group","q::C"]', before = { ...slots[kept] }
  const roomy = fitSlotsToRoom(slots, { width: 20_000, height: 20_000 }, k => k.split('"')[3].split('::')[0], k => k === kept)
  expect(roomy).toEqual(slots)
  const tight = fitSlotsToRoom(slots, { width: 1400, height: 900 }, k => k.split('"')[3].split('::')[0], k => k === kept)
  expect(tight['header:["group","p::A"]'].rows).toBeLessThan(slots['header:["group","p::A"]'].rows)
  expect(tight[kept]).toEqual(before)
  for (const s of Object.values(tight)) expect(s.rows).toBeGreaterThanOrEqual(1)
})

it('A2 r3 (Codex r2 FAIL 1): no slot is wider than the room; it gives up columns before rows, a fixed one keeps its size', () => {
  const crowd = 'header:["group","p::A"]', lead = 'header:["group","p::@leadership"]'
  const slots: Record<string, SlotWithCell> = { [crowd]: slotFor(90, false, 258, .82), [lead]: slotFor(9, true, 258, 4) }
  const room = { width: 1430, height: 1750 }, before = { ...slots[lead] }
  expect(slotSize(slots[crowd].cols, slots[crowd].rows, slots[crowd].cellW).width, 'wider than the room before').toBeGreaterThan(room.width)
  const fit = fitSlotsToRoom(slots, room, () => 'p', k => k === lead)
  expect(slotSize(fit[crowd].cols, fit[crowd].rows, fit[crowd].cellW).width + 24).toBeLessThanOrEqual(room.width)
  expect(fit[lead]).toEqual(before)
})
