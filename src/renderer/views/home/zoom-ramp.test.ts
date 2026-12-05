/** 273 (founder, 1 Oct 19:05; A picked on judge 59c77dae): the map's rules that meet the card's zoom ramp (card-zoom.ts).
 *  Headers grow on the card name's ramp, so project > group > name holds while the name is held at 11 px; header meta is
 *  sized from its own title (260b); an arrowhead keeps its proportion to its painted line at every zoom. */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { CARD_TYPE_PX } from './card-layout'
import { CARD_ZOOM } from './card-zoom'
import { CONTAINER_TITLE_PX, headerPresentation, PROJECT_META_OF_BAND } from './header-content'
import { arrowMarkerSize } from './icon-floor'

const sweep = (from: number, to: number, step = .01) => { const out: number[] = []; for (let z = from; z >= to - 1e-9; z -= step) out.push(+z.toFixed(4)); return out }
/** The smallest header bands in the founder's saved layout (type-ramp.test.ts): 38 − 8 and 42 − 8 world px. */
const PROJECT_BAND = 30, GROUP_BAND = 34

describe('273 A · headers grow on the name’s ramp (one ramp: project > group > name at every zoom)', () => {
  it('down to the switch the group title reads ≥ 1.1 × the 11-px name floor, the project ≥ 1.1 × the group, both inside the smallest saved bands', () => {
    for (const z of sweep(1.4, .7)) {
      const p = headerPresentation(460, PROJECT_BAND, z, true), g = headerPresentation(448, GROUP_BAND, z, false)
      const project = p.font * z, group = g.font * z, name = Math.max(CARD_TYPE_PX.name * z, 11), at = `z ${z}: ${project.toFixed(2)} · ${group.toFixed(2)} · ${name.toFixed(2)}`
      expect(group, at).toBeGreaterThanOrEqual(1.1 * 11 - 1e-9)
      expect(group / name, at).toBeGreaterThanOrEqual(1.1)
      expect(project / group, at).toBeGreaterThanOrEqual(1.1)
      expect(p.titleLine, at).toBeLessThanOrEqual(PROJECT_BAND + 1e-9); expect(g.titleLine, at).toBeLessThanOrEqual(GROUP_BAND + 1e-9)
    }
  })
  it('header meta is sized from its own title (260b): 10 / 18 of a project title, 10 / 15 of a group title at 100 % (357: one chip size on both; it was 11 / 15), never larger than the title, ≥ 10 px down to the switch', () => {
    expect(headerPresentation(460, PROJECT_BAND, 1, true).meta).toBeCloseTo(CONTAINER_TITLE_PX.project * 10 / 18, 9)
    expect(headerPresentation(448, GROUP_BAND, 1, false).meta).toBeCloseTo(CONTAINER_TITLE_PX.group * 10 / 15, 9)
    for (const project of [true, false]) for (const z of sweep(2, .2, .05)) {
      const h = headerPresentation(460, project ? PROJECT_BAND : GROUP_BAND, z, project)
      expect(h.meta, `z ${z}`).toBeLessThan(h.font)
      // N9: a project's band bounds its meta (PROJECT_META_OF_BAND), so in a short band the floor gives way to the band.
      if (z >= .7) expect(h.meta! * z, `z ${z}`).toBeGreaterThanOrEqual(Math.min(10, project ? PROJECT_BAND * PROJECT_META_OF_BAND * z : 10) - 1e-9)
    }
  })
  it('V3 (r3): below the switch a header is one picture — whether it shows its metadata row is decided at the switch, and its title and meta hold their world size', () => {
    // The verifier's sweep: group headers' tallies came and went at 0.571, 0.497 and 0.413 (the band and width read at the live zoom).
    for (const project of [true, false]) for (const width of [120, 200, 240, 300, 380, 460, 640]) for (const band of [14, 20, 22, 30, 34, 60]) {
      const at = headerPresentation(width, band, CARD_ZOOM.freezeBelow, project)
      for (const z of sweep(.69, .1)) expect(headerPresentation(width, band, z, project), `${project ? 'project' : 'group'} ${width}×${band} at z ${z}`).toEqual(at)
    }
  })
  it('V3 (r3): no header pill, tally glyph or count is a screen constant — each is sized from --header-meta, which freezes below the switch', () => {
    const css = fs.readFileSync(path.join(__dirname, 'header-row.css'), 'utf8').split('\n')
    const pill = css.filter(l => /\[data-container-header\]\[data-polish\] \.home-dep-pill \{/.test(l) && l.includes('font-size'))
    expect(pill).toHaveLength(1)
    expect(pill[0], 'the header dep pill').not.toMatch(/px \/ var\(--map-zoom/)
    expect(pill[0]).toMatch(/var\(--header-meta\)/)
    // 485 A v2: the working tally is the Home icon set's dot in the header's one icon box (`--header-chip-icon`), no longer a
    // ring with a size of its own.
    const working = css.filter(l => l.includes('--header-chip-icon: '))
    expect(working).toHaveLength(1)
    expect(working[0], 'the header icon box (the working tally glyph\'s)').not.toMatch(/var\(--map-zoom/)
    expect(working[0]).toMatch(/var\(--header-meta[,)]/)
    // r3b (VERDICT-r3 R3-1): the group header's counts (number and icon) too — they drew 11 / 10 SCREEN px below the switch
    // (× --hs, a screen scale; 10 px ÷ zoom), larger than the frozen group title below ~55 %.
    const counts = css.filter(l => /\[data-container-header\][^{]*(\.hi-num|\.hi-count > \.hi) \{/.test(l))
    expect(counts.length, 'the group-count rules').toBeGreaterThanOrEqual(2)
    for (const l of counts) {
      expect(l, 'a group count').not.toMatch(/var\(--hs\)|var\(--map-zoom/)
      expect(l).toMatch(/var\(--header-meta[,)]/)
    }
  })
})

describe('273 A · a connector keeps its proportions at every zoom (founder: "circuits aren’t getting rescaled")', () => {
  it('an arrowhead is 5 × its painted line (stroke units), or 6 screen px (user units), at every zoom', () => {
    for (const z of [.2, .4, .6, .8, 1, 1.4, 3]) {
      // markerUnits="strokeWidth": painted head = markerWidth × the painted stroke, on a scaling or a non-scaling line alike.
      expect(arrowMarkerSize(5, z), `z ${z}`).toBe(5)
      // markerUnits="userSpaceOnUse": painted head = markerWidth × zoom.
      expect(arrowMarkerSize(6, z, 'userSpaceOnUse') * z, `z ${z}`).toBeCloseTo(6, 9)
    }
  })
})
