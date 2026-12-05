/** K12 RULED (founder, 24 Sep: "Everything scales down") — a card's glyphs scale with the card, like its text. Before 1c
 *  every icon and state glyph inside a card held a 10 screen px floor (`home-compress.css`, `screenPx(…, tileScreen)`),
 *  so at far zoom the glyphs outgrew their card: at z .2 a 17.2 px inline glyph crossed a lead card by 3 px (I1/I2,
 *  VERDICT-196-cardsB). The Near card (zoom 1) is the reference; at every other zoom it is the same picture, smaller. */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { ICON_MAX_OF_CARD } from './card-interior'
import { inlineGlyphBoxPx } from './icon-floor'

const WORKER_H = 88

describe('K12 · a card\'s glyphs scale with the card (1c)', () => {
  it('the card body sizes its icons in card units: no `screenPx(…, tileScreen)` floor in the map\'s card', () => {
    // A render cannot reach this at far zoom under jsdom (no layout, so the lead is not a mounted card below Near); the
    // rendered proof at z .2 is the harness (I1/I2). This pins the source the way `card-layout.test.ts` pins the CSS.
    const map = fs.readFileSync(path.resolve(process.cwd(), 'src/renderer/views/HomeActivityMap.tsx'), 'utf8')
    expect(map).not.toMatch(/screenPx\(icons\.(primary|secondary),\s*tileScreen\)/)
    expect(map).not.toMatch(/Math\.max\(16,\s*14\s*\/\s*tileScreen\)/) // the work badge's screen floor
  })

  it('--tile-screen is a constant, so every `x / --tile-screen` glyph floor is a card-unit size that fits the card', () => {
    const css = fs.readFileSync(path.resolve(process.cwd(), 'src/renderer/views/home-layout.css'), 'utf8')
    const defs = [...css.matchAll(/\.home-tile-content\s*\{[^}]*--tile-screen:\s*([^;]+);/g)].map(m => m[1].trim())
    expect(defs.length).toBeGreaterThan(0)
    for (const d of defs) expect(d, `--tile-screen: ${d}`).not.toMatch(/map-zoom|owner-scale/)
    const tileScreen = Number(defs.at(-1))
    // the largest floor a card glyph takes (home-compress.css): 10 px icons, and the per-state inline glyph box
    const floors = [10, ...['idle', 'working', 'unknown', 'needs-you', 'waiting', 'done'].map(inlineGlyphBoxPx)]
    for (const f of floors) expect(f / tileScreen).toBeLessThanOrEqual(WORKER_H * ICON_MAX_OF_CARD)
  })
})
