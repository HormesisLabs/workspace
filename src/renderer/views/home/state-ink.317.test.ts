import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { splitCardTitle } from './CardName'

/**
 * 317 · The status word is written in its state's ink (281 mock: working gold, needs warn, failed alert, done ok), and every
 * ink clears the founder's 4.5:1 floor on the sheet it is painted on, in both themes, also under a selection tint.
 *
 * Copying the mock's colours would have failed: on cream the raw accent measured 2.41:1 on the working tint and warn 2.45:1
 * on the needs tint. The tokens and the tint percentages are read from the CSS (as card-contrast.272 does), so a stronger
 * tint or a lighter ink is measured here without anyone remembering to add it.
 */
const VIEWS = join(__dirname, '..')
const index = readFileSync(join(VIEWS, '..', 'index.css'), 'utf8')
const read = (f: string) => readFileSync(join(VIEWS, f), 'utf8')
type RGB = [number, number, number]
const lightAt = index.indexOf(":root[data-theme='light']")
const BLOCKS = { dark: index.slice(0, lightAt), light: index.slice(lightAt, index.indexOf('@layer base')) }
const token = (theme: keyof typeof BLOCKS, name: string): RGB => {
  const m = BLOCKS[theme].match(new RegExp(`--${name}:\\s*(\\d+) (\\d+) (\\d+)`))
  if (!m) throw new Error(`--${name} missing in ${theme}`)
  return [+m[1], +m[2], +m[3]]
}
const alias = (name: string): string => index.match(new RegExp(`--${name}:\\s*var\\(--([\\w-]+)\\)`))?.[1] ?? name
const mix = (a: RGB, pct: number, b: RGB): RGB => a.map((v, i) => v * pct / 100 + b[i] * (1 - pct / 100)) as RGB
const lum = (c: RGB) => c.map(v => { const s = v / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4 })
  .reduce((acc, v, i) => acc + v * [0.2126, 0.7152, 0.0722][i], 0)
const ratio = (a: RGB, b: RGB) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05) }

/** The sheet each state paints (home-layout.css), as [token, percent], or null for the plain panel. */
const sheetOf = (work: string): [string, number] | null => {
  const m = read('home-layout.css').match(new RegExp(`\\.home-map-agent\\[data-work='${work}'\\] \\.home-map-halo \\{[^}]*fill: color-mix\\(in srgb, rgb\\(var\\(--([\\w-]+)\\)\\) ([\\d.]+)%, rgb\\(var\\(--bg-panel\\)\\)\\)`))
  return m ? [alias(m[1]), +m[2]] : null
}
const INKS = [['working', 'ink-working'], ['needs-you', 'ink-needs'], ['failed', 'ink-failed'], ['accepted', 'ink-done']] as const

describe('317 · state ink', () => {
  it('each state colours its word with its own ink token (the rule and the token are connected)', () => {
    const css = read('home/working.css')
    for (const [work, ink] of INKS)
      expect(css, work).toContain(`.home-agent-tile[data-work='${work}'] .home-tile-content .home-tile-state > .home-tile-word { color: rgb(var(--${ink})); }`)
  })

  describe.each(['light', 'dark'] as const)('%s', theme => {
    const panel = token(theme, 'bg-panel'), accent = token(theme, 'accent')
    it.each(INKS)('%s: the ink clears 4.5:1 on its sheet and under a selection tint (accent 12 % on top)', (work, ink) => {
      const sheet = sheetOf(work)
      const bg = sheet ? mix(token(theme, sheet[0]), sheet[1], panel) : panel
      expect(ratio(token(theme, ink), bg), `${ink} on the ${work} sheet`).toBeGreaterThanOrEqual(4.5)
      expect(ratio(token(theme, ink), mix(accent, 12, bg)), `${ink} on the selected ${work} sheet`).toBeGreaterThanOrEqual(4.5)
    })
  })

  it('the raw mock colours would fail in light, so the mixed inks are load-bearing', () => {
    const panel = token('light', 'bg-panel'), [tok, pct] = sheetOf('working')!
    expect(ratio(token('light', 'accent'), mix(token('light', tok), pct, panel))).toBeLessThan(4.5)
  })
})

describe('317 · CardName', () => {
  it('splits "Person — Role" at the separator and keeps the text whole', () => {
    expect(splitCardTitle('Grace J. — Agent')).toEqual({ name: 'Grace J.', role: ' — Agent' })
    const { name, role } = splitCardTitle('Elena X. — Codex pair')
    expect(name + role).toBe('Elena X. — Codex pair')
  })
  it('draws a title without a role as is', () => {
    expect(splitCardTitle('BirdBite BigLead')).toEqual({ name: 'BirdBite BigLead', role: null })
    expect(splitCardTitle(' — leading')).toEqual({ name: ' — leading', role: null })
  })
})
