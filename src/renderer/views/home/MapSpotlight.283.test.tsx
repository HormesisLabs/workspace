/**
 * 283 · no heavy dimming (founder, 1 Oct: "all the other agents are too dark/opaque"). The spotlight veil is drawn in
 * the map's own background colour (light AND dark: `rgb(var(--bg))`), so what is left of every other card is
 * 1 − (the veil's effective opacity) of its contrast, in either theme. The effective opacity is what a browser would
 * paint: the rect's own `opacity` attribute, unless spotlight.css overrides it with a declared opacity (a CSS
 * declaration beats an SVG presentation attribute). Both are read; neither is assumed.
 */
import { describe, expect, it } from 'vitest'
import { render } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { MapSpotlight, SPOTLIGHT_VEIL_MAX } from './MapSpotlight'

const css = readFileSync(join(__dirname, 'spotlight.css'), 'utf8')
/** The opacity spotlight.css declares on `.home-spotlight-veil` itself (keyframes excluded), or null. */
function cssVeilOpacity(): number | null {
  const rules = [...css.replace(/@keyframes[^{]*\{(?:[^{}]*\{[^}]*\})*[^}]*\}/g, '').matchAll(/([^{}]+)\{([^}]*)\}/g)]
  for (const [, sel, body] of rules) {
    if (!sel.includes('.home-spotlight-veil')) continue
    const m = body.match(/(?:^|;)\s*opacity\s*:\s*([\d.]+)/)
    if (m) return Number(m[1])
  }
  return null
}

describe('283 · the focus spotlight is a subtle de-emphasis', () => {
  it(`the veil's effective opacity is ≤ ${SPOTLIGHT_VEIL_MAX} (every other card keeps ≥ ${Math.round((1 - SPOTLIGHT_VEIL_MAX) * 100)} % of its contrast, light and dark)`, () => {
    const { container } = render(<svg><MapSpotlight viewport={{ left: 0, top: 0, right: 800, bottom: 600 }} subject={{ left: 100, top: 100, right: 200, bottom: 160 }} traces={[]} zoom={1} /></svg>)
    const rect = container.querySelector('.home-spotlight-veil')!
    expect(rect).not.toBeNull()
    const attr = rect.getAttribute('opacity')
    const effective = cssVeilOpacity() ?? (attr === null ? 1 : Number(attr)) // SVG default opacity is 1
    expect(effective).toBeGreaterThan(0) // still a cue, not removed by accident
    expect(effective).toBeLessThanOrEqual(SPOTLIGHT_VEIL_MAX)
  })
  it('the veil is drawn in the theme background, so the bound holds in light and dark alike', () => {
    expect(css).toMatch(/\.home-spotlight-veil\s*\{[^}]*fill:\s*rgb\(var\(--bg\)\)/)
  })
})
