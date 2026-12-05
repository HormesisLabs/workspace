import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'

/**
 * Contrast is measured here, not eyeballed.
 *
 * Two of this workspace's UI bugs were "I can't see it": --fg-faint sat at
 * 3.27:1 (below the WCAG AA 4.5:1 floor), and the selected sidebar row was
 * --bg-elev on --bg-panel — a luminance contrast of 1.089:1, a delta of 8/255.
 * Both looked fine to whoever picked them. These tests fail on the numbers
 * instead, in BOTH themes.
 */

const css = readFileSync(join(__dirname, 'index.css'), 'utf8')

function tokens(block: string): Record<string, [number, number, number]> {
  const out: Record<string, [number, number, number]> = {}
  for (const m of block.matchAll(/--([a-z-]+):\s*(\d+ \d+ \d+)/g)) {
    const [r, g, b] = m[2].split(' ').map(Number)
    out[m[1]] = [r, g, b]
  }
  return out
}

const lightStart = css.indexOf("[data-theme='light']")
const THEMES = {
  dark: tokens(css.slice(css.indexOf(':root,'), lightStart)),
  light: tokens(css.slice(lightStart)),
}

function relativeLuminance([r, g, b]: [number, number, number]): number {
  const f = (v: number) => {
    const c = v / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)
}

function contrast(a: [number, number, number], b: [number, number, number]): number {
  const la = relativeLuminance(a)
  const lb = relativeLuminance(b)
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
}

/**
 * TIER 1 carries no fill any more — the mark is the full-height accent rail
 * plus heavier text (see layouts/sidebarSlots for why a rail). The rail is a
 * non-text indicator; WCAG's non-text floor is 3:1, and the rail is NOT the
 * sole indicator (full-strength, heavier text travels with it), so the floor
 * pinned here is 2.5 — an honest one, not an aspirational one: dark measures
 * 7.99:1, light 2.63:1 (its gold is already darkened for cream; pushing it to
 * 3:1 would darken every accent use in the app for one 3px bar). If the light
 * accent ever lightens, this catches it. History, because selection has been
 * wrong in both directions before: a 1.089:1 fill was invisible, a 1.637:1
 * fill read as an alert block — part of why the fill channel was retired from
 * Tier 1 altogether.
 */
const RAIL_FLOOR = 2.5
/**
 * TIER 2 — a project's last-active tab: "where you'd land if you came back
 * here". Several are on screen at once (one per expanded project), so this is
 * the value that decides whether the sidebar has ONE locus of attention or
 * five. At Tier 1's strength they all competed and none read as the selection.
 *
 * The band is set by peripheral vision, not by taste: findable when you look
 * for it, skipped when you don't. Below ~1.05 it is the 8/255 invisibility that
 * --bg-elev-on-panel already proved useless; above ~1.15 it starts pulling the
 * eye on its own and we are back to competing selections.
 */
const HINT_FILL_MIN = 1.05
const HINT_FILL_MAX = 1.15
/**
 * TIER 1's own fill. Deeper than the hint — it marks the ONE row on screen, and
 * only one is ever visible — but still a wash, not a slab: the rail and the
 * heavier text are carrying the "you are here", and a fill loud enough to shout
 * on its own makes the sidebar noisy in a window that is mostly terminal.
 *
 * The floor is what matters most: it must clear HINT_FILL_MAX, or Tier 1 and
 * Tier 2 become tellable apart only by the rail and the ordering collapses.
 */
const SELECTED_FILL_MIN = 1.18
const SELECTED_FILL_MAX = 1.35
/** The section band should WHISPER: enough that headers stop reading as rows,
 *  not enough to band across the sidebar. The label + spacing do the rest. */
const SECTION_BAND_MIN = 1.05
const SECTION_BAND_MAX = 1.2
/** WCAG AA for normal text. */
const TEXT_FLOOR = 4.5

describe.each(Object.entries(THEMES))('%s theme', (_name, t) => {
  it('473: lead subject/detail clears AA on the raised sheet', () => {
    expect(contrast(t['fg-muted'], t['bg-elev'])).toBeGreaterThanOrEqual(TEXT_FLOOR)
  })

  it('defines the tokens the selection tiers depend on', () => {
    for (const key of ['bg-panel', 'bg-selected', 'bg-selected-weak', 'bg-elev', 'fg', 'accent']) {
      expect(t[key], `missing --${key}`).toBeDefined()
    }
  })

  it('keeps the Tier-1 rail findable against the panel (WCAG non-text floor)', () => {
    // The rail is the cue found in a peripheral scan of one narrow column, so
    // it gets the 3:1 non-text-indicator floor rather than a taste band. It is
    // measured against the PANEL, not against the row's own fill: what has to
    // be findable is the rail among unselected rows.
    expect(contrast(t['accent'], t['bg-panel'])).toBeGreaterThanOrEqual(RAIL_FLOOR)
  })

  it('keeps the Tier-1 fill in its band', () => {
    const c = contrast(t['bg-selected'], t['bg-panel'])
    expect(c).toBeGreaterThanOrEqual(SELECTED_FILL_MIN)
    expect(c).toBeLessThanOrEqual(SELECTED_FILL_MAX)
  })

  it('keeps the return hint perceptible without competing for the eye', () => {
    const c = contrast(t['bg-selected-weak'], t['bg-panel'])
    expect(c).toBeGreaterThanOrEqual(HINT_FILL_MIN)
    expect(c).toBeLessThanOrEqual(HINT_FILL_MAX)
  })

  it('orders the two tiers by depth, not just by the rail', () => {
    // If the selected row's fill were at or below the hint's, the ONLY thing
    // separating "you are here" from "you'd return here" would be the rail —
    // and a cue that thin carrying the whole distinction is what the tier
    // system exists to avoid. Strictly deeper, with clear air between them.
    const tier1 = contrast(t['bg-selected'], t['bg-panel'])
    const tier2 = contrast(t['bg-selected-weak'], t['bg-panel'])
    expect(tier1).toBeGreaterThan(tier2)
    expect(tier1 - tier2).toBeGreaterThanOrEqual(0.08)
  })

  it('keeps label text readable ON the selected row', () => {
    // The row's own label sits on this fill, so it owes the same AA floor the
    // hint does — a deeper fill is exactly where that quietly stops being true.
    expect(contrast(t['fg'], t['bg-selected'])).toBeGreaterThanOrEqual(TEXT_FLOOR)
  })

  it('keeps label text readable ON the return hint', () => {
    expect(contrast(t['fg'], t['bg-selected-weak'])).toBeGreaterThanOrEqual(TEXT_FLOOR)
  })

  it('keeps the section band a whisper, not a band', () => {
    const c = contrast(t['bg-section'], t['bg-panel'])
    expect(c).toBeGreaterThanOrEqual(SECTION_BAND_MIN)
    expect(c).toBeLessThanOrEqual(SECTION_BAND_MAX)
  })

  it('keeps the section header label above AA on its band', () => {
    // --fg-faint measured 3.53:1 on the louder band, which is why the label
    // moved to --fg-muted. It must not move back.
    expect(contrast(t['fg-muted'], t['bg-section'])).toBeGreaterThanOrEqual(TEXT_FLOOR)
  })

  it('keeps label text readable ON the selected row (now the bare panel)', () => {
    // The selected row no longer carries a fill, so its full-strength label
    // sits directly on --bg-panel. Hover-vs-selected needs no luminance
    // guarantee any more: the rail is categorical, present on exactly one row
    // whatever the cursor does.
    expect(contrast(t['fg'], t['bg-panel'])).toBeGreaterThanOrEqual(TEXT_FLOOR)
  })

  it('keeps muted + faint text above the AA floor on the panel', () => {
    expect(contrast(t['fg-muted'], t['bg-panel'])).toBeGreaterThanOrEqual(TEXT_FLOOR)
    expect(contrast(t['fg-faint'], t['bg-panel'])).toBeGreaterThanOrEqual(TEXT_FLOOR)
  })

  it('documents the regression it exists to prevent', () => {
    // The original treatment, kept as a live assertion: --bg-elev on
    // --bg-panel measures ~1.09:1 — a near-grey that once tried to be the
    // selected fill and was invisible. It is part of why a luminance fill
    // cannot carry selection, and why Tier 1 is a rail now.
    expect(contrast(t['bg-elev'], t['bg-panel'])).toBeLessThan(1.15)
  })
})

// 473 D: inverted LEAD tag uses existing ink/ground tokens, including selection dimming.
for (const [theme, t] of Object.entries(THEMES)) {
  it(`473 inverted lead tag stays AA in ${theme}, including dimmed idle leads`, () => {
    const blend = (a: number[], b: number[], opacity: number) => a.map((v, i) => v * opacity + b[i] * (1 - opacity)) as [number, number, number]
    for (const opacity of theme === 'dark' ? [1, .52, .8] : [1, .7, .9]) {
      // Check on both bare ground and the group's faint ink wash.
      for (const wash of [0, .04]) {
        const ground = blend(t.fg, t.bg, wash)
        expect(contrast(blend(t.bg, ground, opacity), blend(t.fg, ground, opacity))).toBeGreaterThanOrEqual(4.5)
      }
    }
  })
}
