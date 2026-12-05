/** 235: Arrange ∘ Arrange == Arrange. The founder: "repeated clicks to auto-arrange moves a project downward". A second
 *  (and every later) Arrange click moves nothing: every project, group and card keeps its rect to the pixel, on the real
 *  layout pipeline (arrangeHomeLayout as useHomeLayout.autoArrange calls it, then the map's render: arrangeHome + containers). */
import { describe, expect, it } from 'vitest'
import { captured140 } from './home-captured-140.data'
import { arrangeHomeLayout, arrangeHomeSelection, type SelectionArrangeMode } from './home-layout-engine'
import { headerLayoutKey, readLayout } from './home-layout'
import { describe_, diff, drag, FIXTURES, frame, mount, rawModel, scene, type Frame, type Scene } from './home-layout-invariants.fixtures'

const AREA = { width: 1272, height: 845 }
const founder = (): Scene => scene({ runs: [], agents: structuredClone(captured140.agents), receipts: [], layout: readLayout(JSON.stringify(captured140.layout)), options: { collapsedGroups: [...captured140.collapsedGroups], expandedGroups: [...captured140.expandedGroups], layoutWidth: 1272 } as never })
/** One Arrange click: the hook's write, then the map's render of it (measured, then settled). */
function click(s: Scene): Frame {
  s.layout = arrangeHomeLayout(rawModel(s), s.layout, AREA, { mode: 'tree' }).layout
  frame(s)
  return frame(s)
}

/** One scoped Arrange click with `keys` selected (HomeLayoutMenu: one item → tidy it, several → arrange them), with exactly
 *  the options useHomeLayout.arrangeSelection passes (r2: mode 'tree'; a selected item's manual anchor does not hold it; an
 *  unchanged result is no write). home-arrange-hook.235.test.tsx drives the hook itself. */
function clickScoped(s: Scene, keys: string[], mode: SelectionArrangeMode): Frame {
  const selected = new Set(keys)
  const { layout, result } = arrangeHomeSelection(rawModel(s), s.layout, selected, mode, AREA, { mode: 'tree', pinned: k => selected.has(k) ? false : s.layout.positions[k]?.manual === true })
  if (result.count && result.changed) s.layout = layout
  frame(s)
  return frame(s)
}
const projectKeys = (s: Scene) => rawModel(s).groups.filter(g => g.kind === 'project').map(g => headerLayoutKey('project', g.key))

const CASES: Array<[string, () => Scene]> = [['founder layout (captured140)', founder], ...FIXTURES.map(f => [f.name, f.build] as [string, () => Scene])]

describe('235: Arrange is idempotent', () => {
  it.each(CASES)('%s: clicks 2–5 move nothing after the first', (_name, build) => {
    const s = build()
    mount(s)
    const first = click(s)
    // Drawn: identical from the first click on. Saved anchors: on the founder layout the second click still rewrites some
    // card anchors the render already draws at the same place (invisible; DELIVERY.md follow-up F1), so the saved document
    // is held from the second click on.
    let saved = ''
    for (let n = 2; n <= 5; n++) {
      const again = click(s), { changed, added } = diff(first, again)
      expect(changed, `click ${n} moved:\n${describe_(changed)}`).toEqual([])
      expect(added).toEqual([])
      if (n === 2) saved = JSON.stringify(s.layout.positions)
      else expect(JSON.stringify(s.layout.positions), `click ${n}: saved positions changed`).toBe(saved)
    }
  })
  const tidyKeys = (s: Scene) => { const m = rawModel(s); return [...m.groups.filter(g => g.kind === 'project').map(g => headerLayoutKey('project', g.key)), ...m.groups.filter(g => g.kind === 'group').map(g => headerLayoutKey('group', g.key))] }
  /** r2 (verifier F): as placed, and after a drag by fractional offsets (the sub-pixel snap and the reading order are part of it). */
  const NUDGES: Array<{ x: number; y: number } | null> = [null, { x: 0, y: 7.4 }, { x: -13.6, y: 0 }, { x: 21.25, y: -9.5 }, { x: 0.3, y: 0.2 }]
  it.each(CASES)('%s: Arrange with one project or group selected (tidy it), as placed and nudged: clicks 2–5 move nothing', (_name, build) => {
    const probe = build(); mount(probe)
    for (const key of tidyKeys(probe)) for (const nudge of NUDGES) {
      let s = build(); const m = mount(s)
      if (nudge) { s = drag(s, m.model, key, nudge); mount(s) }
      // Before 235 each tidy put the header one padding lower (project 12 px, group 8 px) until it met a neighbour and jumped.
      // Click 1 may still re-pack the container into a new shape (and relocate it if that no longer fits); it must then hold.
      const first = clickScoped(s, [key], 'tidy'), saved = JSON.stringify(s.layout.positions)
      for (let n = 2; n <= 5; n++) {
        const again = clickScoped(s, [key], 'tidy'), { changed } = diff(first, again)
        expect(changed, `${key} nudge ${JSON.stringify(nudge)}: tidy click ${n} moved:\n${describe_(changed)}`).toEqual([])
        expect(JSON.stringify(s.layout.positions), `${key} nudge ${JSON.stringify(nudge)}: tidy click ${n}: saved positions changed`).toBe(saved)
      }
    }
  }, 60_000) // every container × 5 nudges × 5 clicks: ~1.5 s alone, more under a loaded gate
  // 235b: packing several selected root projects is written as the render's fixed point (it took ~4 clicks to settle).
  it.each(CASES)('%s: Arrange with two projects selected (pack them), clicks 2–5 move nothing', (_name, build) => {
    const probe = build(); mount(probe)
    const keys = projectKeys(probe).slice(0, 2)
    if (keys.length < 2) return
    const s = build(); mount(s)
    const first = clickScoped(s, keys, 'arrange'), saved = JSON.stringify(s.layout.positions)
    for (let n = 2; n <= 5; n++) {
      const again = clickScoped(s, keys, 'arrange'), { changed } = diff(first, again)
      expect(changed, `arrange click ${n} moved:\n${describe_(changed)}`).toEqual([])
      expect(JSON.stringify(s.layout.positions), `arrange click ${n}: saved positions changed`).toBe(saved)
    }
  })
})
