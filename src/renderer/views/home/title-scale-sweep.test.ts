/** GAPS 18 (founder 18 Sep, 163 "Ho…"): one title system. Sweep z 0.2 → 2: the project title is 1.4–1.6× the group
 *  title on screen at every zoom; group titles are ≥ 11 px on screen at Mid and above; a project name shrinks to 1.0
 *  before it is ever cut, and a cut leaves at least 12 characters. */
import { describe, expect, it } from 'vitest'
import { HOME_LOD, STOP_MID, TITLE_MIN_CHARS, TITLE_RATIO, collapsedTitleScale, groupTitlePx, groupTitleScale, titleFit, titlePx, titleScale, stopFor } from '../../lib/home-lod'

const ZOOMS = Array.from({ length: 120 }, (_, i) => 0.2 * Math.pow(10, i / 119))

describe('title sizes across the zoom sweep', () => {
  it('project : group = 1.4–1.6 at every zoom; group ≥ 11 px at Mid and Near; the group strip never overflows', () => {
    for (const z of ZOOMS) {
      const g = groupTitlePx(z), p = titlePx(z)
      expect(p / g, `ratio at z ${z.toFixed(3)}`).toBeGreaterThanOrEqual(1.4); expect(p / g).toBeLessThanOrEqual(1.6)
      if (stopFor(z) <= STOP_MID) expect(g, `group px at z ${z.toFixed(3)}`).toBeGreaterThanOrEqual(11 - 1e-9)
      // The group header row (11 × hs, line 1.15) fits its 34-world strip.
      expect(HOME_LOD.title.group * groupTitleScale(z) * 1.15).toBeLessThanOrEqual(34)
      // The project's world scale reads titlePx on screen.
      expect(14 * titleScale(z) * z).toBeCloseTo(p, 6)
    }
    expect(TITLE_RATIO).toBe(1.5)
  })
  it('sizes are continuous and never jump (≤ 12 % per step)', () => {
    for (let i = 1; i < ZOOMS.length; i++) for (const f of [groupTitlePx, titlePx]) expect(Math.abs(f(ZOOMS[i]) - f(ZOOMS[i - 1]))).toBeLessThanOrEqual(f(ZOOMS[i - 1]) * 0.12 + 1e-9)
  })
})

describe('fit before truncate', () => {
  const long = 'HormesisWorkspace Marketing Automation Suite'
  it('a name that fits at the law size keeps the law; one that does not shrinks (down to 1.0) and stays whole', () => {
    for (const z of ZOOMS) {
      const wide = titleFit(z, { gapAbove: 400, headerW: 2000, title: 'BirdBite', counts: true })
      expect(wide.text).toBe('BirdBite'); expect(wide.scale).toBeCloseTo(Math.max(1, titleScale(z)), 6)
      const tight = titleFit(z, { gapAbove: 400, headerW: 520, title: long, counts: true })
      expect(tight.text, `whole at z ${z.toFixed(3)}`).toBe(long); expect(tight.scale).toBeGreaterThanOrEqual(1); expect(tight.scale).toBeLessThanOrEqual(Math.max(1, titleScale(z)))
    }
  })
  it('only when the whole name does not fit at 1.0 is the end cut — never below 12 characters, never initials', () => {
    for (const w of [120, 160, 200, 240, 280]) {
      const r = titleFit(0.6, { gapAbove: 400, headerW: w, title: long, counts: true })
      expect(r.scale).toBe(1)
      expect(r.text.endsWith('…')).toBe(true)
      expect(r.text.replace(/…$/, '').length).toBeGreaterThanOrEqual(TITLE_MIN_CHARS)
      expect(r.text.startsWith('HormesisWork')).toBe(true)
    }
    expect(titleFit(0.6, { gapAbove: 400, headerW: 240, title: 'Ho', counts: true }).text).toBe('Ho')
  })
})

describe('collapsed strips (r2): a short name is never cut', () => {
  const inner = 296 - 32
  it('the strip takes the largest scale at which its whole row fits, never more than an open group, never below 1', () => {
    for (const z of ZOOMS) for (const [title, items] of [['Backend', 2], ['Ops', 1], ['Research', 3], ['Testing', 2], ['Other agents', 2]] as const) {
      const hs = collapsedTitleScale(z, title, inner, items)
      expect(hs).toBeGreaterThanOrEqual(1); expect(hs).toBeLessThanOrEqual(groupTitleScale(z) + 1e-9)
      const need = (64 + title.length * 7 + items * 16) * hs
      expect(need, `${title} at z ${z.toFixed(3)}`).toBeLessThanOrEqual(inner + 1e-6)
    }
    // At Mid a 7-letter chip with two counts still reads ≈ 9 px; at Near it is the plain 11 px row.
    expect(11 * collapsedTitleScale(0.6, 'Backend', inner, 2) * 0.6).toBeGreaterThan(8)
    expect(collapsedTitleScale(1, 'Backend', inner, 2)).toBe(1)
  })
})
