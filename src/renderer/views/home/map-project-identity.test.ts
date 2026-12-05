import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { swatchForColorId, swatchTripleForColorId } from '../../../shared/tabColors'

/**
 * A project has an identity on the map: its own colour on its boundary, and its own
 * icon in slot 1 (GUIDELINES §3.1, MAP-GRAMMAR §1–§2).
 *
 * Three things were wrong and each had a different cause:
 *  - the boundary was neutral `--fg/.2` for every project;
 *  - the boundary had NO FILL, because `.home-map-region { fill: --fg/.018 }` in index.css
 *    is out-specified by `.home-arrange .home-container-boundary { fill: none }` in
 *    home-layout.css — a cascade accident, not a decision;
 *  - slot 1 drew `.8em` of an 11 px title = 8.8 screen px, under the 10 px floor every
 *    other glyph on the map respects, so the project's icon read as a smudge.
 *
 * The trap this file guards is the FALLBACK. `swatchForColorId` returns amber for a
 * project with no colour of its own. On the founder's captured layout **none of his 31
 * projects has one**, so a naive implementation paints all 31 boundaries the same hue and
 * calls it identity. The boundary must stay neutral unless the project really has a colour.
 */

const RENDERER = join(__dirname, '..', '..')
const container = readFileSync(join(RENDERER, 'views', 'home', 'container.css'), 'utf8')
const headerRow = readFileSync(join(RENDERER, 'views', 'home', 'header-row.css'), 'utf8')
const tsx = readFileSync(join(RENDERER, 'views', 'HomeActivityMap.tsx'), 'utf8')

describe('swatchTripleForColorId', () => {
  it('returns an `R G B` triple for a real colour', () => {
    expect(swatchTripleForColorId('amber')).toBe('212 165 116')  // #D4A574, and --accent
    expect(swatchTripleForColorId('brick')).toBe('214 120 120')  // #D67878
  })

  it('returns UNDEFINED with no colour, where swatchForColorId returns amber', () => {
    // This is the whole point of the second function: a caller painting "the project's
    // colour" must be able to tell "no colour" from "amber".
    expect(swatchTripleForColorId(undefined)).toBeUndefined()
    expect(swatchTripleForColorId('not-a-colour')).toBeUndefined()
    expect(swatchForColorId(undefined)).toBe('#D4A574')
  })
})

describe('the boundary carries the project colour, and only when there is one', () => {
  it('strokes a coloured project at .45 and leaves the rest neutral', () => {
    // 272 (mock .pbox): the neutral frame is a 1 px hairline at .14.
    expect(container).toMatch(/\[data-level='project'\] \{ stroke: rgb\(var\(--fg\) \/ \.14\); stroke-width: 1; \}/)
    expect(container).toMatch(/\[data-level='project'\]\[data-project-colour\] \{ stroke: rgb\(var\(--project-rgb\) \/ \.45\)/)
  })

  it('never marks a project coloured when it has no colour', () => {
    // The rect gets data-project-colour and --project-rgb from the same lookup, and that
    // lookup drops projects with no colour rather than defaulting them.
    expect(tsx).toMatch(/data-project-colour=\{projectRgb\.get\(c\.key\) \? '' : undefined\}/)
    expect(tsx).toMatch(/swatchTripleForColorId\(domainOf\(g\.key\)\?\.colorId/)
    expect(tsx, 'swatchForColorId would hand every uncoloured project amber').not.toMatch(/swatchForColorId\(/)
  })
})

describe('the project surface exists again', () => {
  it('restores fill --fg/.018 at a specificity that beats `fill: none`', () => {
    const rule = container.match(/(\.home-arrange [^{]*\[data-level='project'\]) \{ fill: rgb\(var\(--fg\) \/ \.018\); \}/)
    expect(rule, 'project fill rule missing').toBeTruthy()
    const sel = rule![1]
    // home-layout.css's `.home-arrange .home-container-boundary { fill: none }` is two
    // classes; this must be more, and it must sit on a class the project rect carries.
    expect(sel).toContain('.home-map-region')
    expect((sel.match(/\./g) ?? []).length).toBeGreaterThan(2)
  })
})

describe('slot 1 is the project icon, not a smudge', () => {
  it('floors the icon at 10 screen px like every other map glyph', () => {
    const rule = headerRow.match(/\.project-identity-icon[^{]*\{([^}]*)\}/)?.[1] ?? ''
    expect(rule).toContain('max(.8em, calc(10px / var(--map-zoom, 1)))')
  })
})
