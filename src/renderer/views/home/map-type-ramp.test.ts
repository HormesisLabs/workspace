import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { collapsedTitleScale, titleScaleFor, TITLE_BOX_REST, TITLE_LINE } from '../../lib/home-lod'

/**
 * The map's type ramp must RANK, at every zoom the founder can be at.
 *
 * It did not. On his saved layout a project title and a group title both measured
 * 11.0 screen px, and the group's was --fg-muted, so the only thing saying one
 * contained the other was a colour that working.css flips back when a group is
 * surfaced (MAP-DRIFT item 1).
 *
 * The trap this file exists for: the two rungs are governed by DIFFERENT
 * mechanisms. A group title is pinned to a constant SCREEN size — `--hs` is
 * `groupTitleScale(z)`, which counter-scales the zoom away. A project title is
 * NOT: `titleScaleFor` lets it grow as you zoom out, but caps it by the free gap
 * above the project box, which on a packed layout is nothing. So raising the two
 * CSS bases to the mocks' 15 and 12.5 makes the GROUP title LARGER than the
 * PROJECT title (measured 12.54 vs 11.77 screen px on his fixture). Values alone
 * cannot fix the ramp, and a change that looks right in the stylesheet can invert
 * it on screen. These tests combine the CSS bases with the real scale functions
 * so the ordering is checked where it actually happens.
 */

const RENDERER = join(__dirname, '..', '..')
const index = readFileSync(join(RENDERER, 'index.css'), 'utf8')
const headerRow = readFileSync(join(RENDERER, 'views', 'home', 'header-row.css'), 'utf8')
const type = readFileSync(join(RENDERER, 'views', 'home', 'type.css'), 'utf8')

/** The hs = 1 base each rung is authored at, read from the stylesheet that scales it. */
const base = (css: string, re: RegExp): number => {
  const m = css.match(re)
  expect(m, `base not found for ${re}`).toBeTruthy()
  return +m![1]
}
const PROJECT_PX = base(headerRow, /\.home-map-project-header\[data-container-header\] \{ font-size: calc\(([\d.]+)px \* var\(--hs\)\)/)
const GROUP_PX = base(headerRow, /\.home-map-group-name \{ font-size: calc\(([\d.]+)px \* var\(--hs\)\)/)

/** A project packed under another, which is the founder's layout: no room above, so no growth. */
const PACKED = { gapAbove: 0, projectW: 288, titleChars: 8, counts: true }
/** A representative group header: "Backend" with two count items, in a 240-wide box. */
const groupHs = (z: number) => collapsedTitleScale(z, 'Backend', 240, 2)

/** The zooms where the ramp CAN hold: the project's growth law is clamped to 1 by the gap
 *  above a packed project, so the two rungs only rank while the group's counter-scale is
 *  also near 1 — i.e. at and above the Near band. */
const NEAR_ZOOMS = [0.8, 0.9, 1, 1.25, 1.5]
/** Where it provably does not, on the founder's own layout. See KNOWN INVERSION below. */
const FAR_ZOOMS = [0.2, 0.3, 0.45, 0.6]

const projectPx = (z: number) => PROJECT_PX * titleScaleFor(z, PACKED) * z
const groupPx = (z: number) => GROUP_PX * groupHs(z) * z

describe('the ramp ranks where it can', () => {
  it.each(NEAR_ZOOMS)('project title reads larger than group title at zoom %s', (z) => {
    expect(projectPx(z), `project ${projectPx(z).toFixed(2)} px vs group ${groupPx(z).toFixed(2)} px`).toBeGreaterThan(groupPx(z))
  })

  it('ranks on weight as well as size, so it survives a zoom where the two converge', () => {
    // Size is the thin part of this step on a packed layout (0.8 px at the founder's
    // zoom), so weight carries it too: 700 against 650 against 400 for the counts.
    expect(index).toMatch(/\.home-map-project-header \{[^}]*font-weight: 700/)
    expect(index).toMatch(/\.home-map-group-name \{ font-weight: 650/)
  })

  it('keeps the project title inside its header box at rest', () => {
    expect(PROJECT_PX * 1.15).toBeLessThan(TITLE_BOX_REST)
    expect(TITLE_LINE).toBeLessThan(TITLE_BOX_REST)
  })
})

/**
 * KNOWN INVERSION — pinned deliberately, not accepted.
 *
 * Below the Near band a PACKED project's title is drawn SMALLER than the titles of the
 * groups inside it. Cause, in the shipped functions: `groupTitleScale` counter-scales the
 * zoom away (1/z), so a group title is a constant screen size at every stop; but
 * `titleScaleFor` caps a project's growth law by `byGap = (22 + gapAbove) / TITLE_LINE`,
 * which is exactly 1 when a project has no free room above it — and on the founder's saved
 * layout none of them does. So the group counter-scales and the project does not.
 *
 * This is pre-existing, not introduced by the type-ramp patch: at zoom 0.6 the 179 bases
 * (14 / 11) gave 8.4 px against 11.0 px. Raising the project base to 15 narrows the gap at
 * every stop but cannot close it, because the cap is geometric, not typographic — letting
 * the title grow moves the header rect upward into the project above, which is what
 * `byGap` exists to prevent and what the layout-stability invariant owns.
 *
 * These assertions fail the moment someone fixes it. That is the point: delete them then.
 */
describe('KNOWN INVERSION below the Near band (GUIDELINES §11.3, §18.0 promise the opposite)', () => {
  it.each(FAR_ZOOMS)('a packed project still cannot take the growth law at zoom %s', (z) => {
    expect(titleScaleFor(z, PACKED), 'if this is > 1 the cap has been lifted — delete this block').toBe(1)
    expect(projectPx(z)).toBeLessThan(groupPx(z))
  })

  it('is narrower than it was on 179, so the type-ramp patch moved it the right way', () => {
    const BASE_179 = 14
    for (const z of FAR_ZOOMS) {
      const before = groupPx(z) / (BASE_179 * titleScaleFor(z, PACKED) * z)
      const after = groupPx(z) / projectPx(z)
      expect(after, `zoom ${z}`).toBeLessThan(before)
    }
  })
})

describe('colour ranks the title against its own row, not against the other rung', () => {
  it('gives a group NAME --fg while the row stays --fg-muted', () => {
    // The mock's split: .strip is --fg, .strip .stat is --fg-muted. The row's
    // default carries the chevron, the glyph and the counts; the name is a title.
    expect(type).toMatch(/\.home-map-group-header\[data-container-header\] \.home-map-group-name \{ color: rgb\(var\(--fg\)\)/)
    expect(index).toMatch(/\.home-map-group-header \{[^}]*color: rgb\(var\(--fg-muted\)\)/)
  })
})

describe('the label tier exists, once', () => {
  it('defines .home-map-label at the mock values', () => {
    // Uppercase is a LABEL and never a title: <= 11 px, 650, .05-.1em, --fg-faint.
    const rule = type.match(/\.home-arrange \.home-map-label \{([^}]*)\}/)?.[1]
    expect(rule, '.home-map-label not defined').toBeTruthy()
    expect(rule!).toMatch(/text-transform: uppercase/)
    expect(rule!).toMatch(/color: rgb\(var\(--fg-faint\)\)/)
    const size = +rule!.match(/font-size: calc\(([\d.]+)px/)![1]
    expect(size).toBeLessThanOrEqual(11)
    const ls = +rule!.match(/letter-spacing: \.(\d+)em/)![1] / 100
    expect(ls).toBeGreaterThanOrEqual(0.05)
    expect(ls).toBeLessThanOrEqual(0.1)
    expect(+rule!.match(/font-weight: (\d+)/)![1]).toBe(650)
  })

  it('does not fork the tier: the only uppercase rules left are three known legacy ones', () => {
    // These three predate the tier and none of them is on the CANVAS: .home-group-title is
    // in HomeGroupCounts (a path the founder's fixture never renders), .home-overview-heading
    // is the no-map overview list, .home-inspector-lab is the inspector overlay. They use
    // three different value sets (11/600/.04em, 11/600/.04em, 10/700/.06em) and none matches
    // the mocks' 650 / .05-.1em — which is why the tier is now declared once, in type.css.
    // A FOURTH uppercase rule anywhere in the map fails this: use .home-map-label.
    const KNOWN = ['.home-group-title', '.home-overview-heading', '.home-inspector-lab']
    const views = join(RENDERER, 'views')
    const files = [...readdirSync(views).filter(f => f.startsWith('home') && f.endsWith('.css')).map(f => ['views/' + f, join(views, f)] as const),
                   ...readdirSync(join(views, 'home')).filter(f => f.endsWith('.css')).map(f => ['views/home/' + f, join(views, 'home', f)] as const)]
    const found: string[] = []
    for (const [name, path] of files) {
      if (name === 'views/home/type.css') continue
      for (const m of readFileSync(path, 'utf8').matchAll(/([^{}\n]*)\{[^}]*text-transform: uppercase/g)) {
        const sel = m[1].trim()
        if (!KNOWN.some(k => sel.includes(k))) found.push(`${name}: ${sel}`)
      }
    }
    expect(found, 'a new uppercase rule — use .home-map-label from type.css').toEqual([])
  })
})
