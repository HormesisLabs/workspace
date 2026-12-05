import { describe, expect, it } from 'vitest'
import { CARD_BASE_W, NAME_ROW_CHROME, PROVIDER_SLOT, RUN_GLYPH_SLOT, cardWidth, nameWidthPx } from './card-width'
import { CARD_TYPE_PX } from './card-layout'
import { contentBox } from '../home-traffic'
import type { HomeMapNode } from '../home-map-model'

/** Rendered widths measured in the harness page (tools/font-widths.mjs, 24 Sep): canvas `measureText` with the card
 *  name's own computed font, which equalled `getBoundingClientRect().width` on the drawn name. Measured at 13 px; text
 *  width is linear in the font size, so they are scaled to the current item size (201c: 12 px; re-measured in the browser,
 *  tmp/next191/201c-type-ramp). */
/* Public-tree note: the lead-name row was measured on the original (private) project name. "BirdBite" was
 * chosen because its per-glyph ADVANCE sum is identical (52.20 table units), so the table reading is unchanged;
 * kerning may differ by well under 1 px. Re-measure with a font-widths harness to restore an exact reading. */
const AT13 = [
  { name: 'BirdBite BigLead', px: 107.05, weight: 'bold' },
  { name: 'App Store niche + competitor research', px: 242.04, weight: '550' },
]
const MEASURED = AT13.map(m => ({ ...m, px: m.px * CARD_TYPE_PX.name / 13 }))

describe('R-NAME: a card is as wide as its full name (world units, independent of zoom and activity)', () => {
  it('the advance table matches the rendered name, and never under-reserves', () => {
    for (const m of MEASURED) {
      expect(nameWidthPx(m.name), m.name).toBeGreaterThanOrEqual(m.px - 0.01)
      // summed advances ignore kerning, so the table over-reserves slightly (0.73 px here) — the safe direction
      if (m.weight === 'bold') expect(nameWidthPx(m.name) - m.px, m.name).toBeLessThan(1.5)
    }
  })

  it('short names keep the class width; a long name widens the card until the whole name fits', () => {
    expect(cardWidth('BirdBite BigLead', true)).toBe(CARD_BASE_W.lead)
    const long = '✳ Set up AudioPolis iOS audio enhancement app'
    expect(cardWidth(long, false)).toBeGreaterThan(CARD_BASE_W.worker)
    expect(cardWidth(long, false)).toBeGreaterThanOrEqual(nameWidthPx(long) + NAME_ROW_CHROME + PROVIDER_SLOT)
  })

  it('contentBox — what the layout engine, containers and hit model read — carries the widened card, whatever its state', () => {
    const agent = (title: string, work: string) => ({ kind: 'agent', id: title, x: 500, y: 300, title, work, agent: { paneId: title, title } }) as unknown as HomeMapNode
    const long = 'alexmorgan@Morgans-MBP:/Work/AudioPolis/and/a/longer/path'
    const w = (n: HomeMapNode) => { const b = contentBox(n); return b.right - b.left }
    expect(w(agent('short', 'idle'))).toBe(CARD_BASE_W.worker)
    expect(w(agent(long, 'idle'))).toBe(cardWidth(long, false))
    expect(w(agent(long, 'working'))).toBe(w(agent(long, 'idle')))
  })

  it('C3 (RED-208): a run step ending changes no width — the run glyph slot is reserved whether or not the glyph is drawn', () => {
    const name = 'domains · Pipeline completion'
    const node = (runGlyph?: object) => ({ kind: 'agent', id: name, x: 500, y: 300, title: name, work: 'working', agent: { paneId: name, title: name }, ...(runGlyph ? { runGlyph } : {}) }) as unknown as HomeMapNode
    const w = (n: HomeMapNode) => { const b = contentBox(n); return b.right - b.left }
    expect(w(node({ runId: 'r', nodeId: 'domains', graph: 'Pipeline completion' }))).toBe(w(node()))
    expect(w(node())).toBeGreaterThanOrEqual(Math.ceil(nameWidthPx(name) + NAME_ROW_CHROME + PROVIDER_SLOT + RUN_GLYPH_SLOT))
  })
})
