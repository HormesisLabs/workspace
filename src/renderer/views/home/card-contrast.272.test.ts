import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * 272 r2 · Every word on a map card clears WCAG AA (4.5:1) against the sheet it is painted on, in both themes.
 *
 * 272 v1 made card sheets opaque and moved subjects to --fg-faint. the agent's verdict measured that faint passes on the
 * PLAIN sheet only: on the working, needs-you and selected mixes it fell to 3.35–4.24:1 (P2-1), and an asleep card's text
 * was dimmed to .55 on top of the weaker colours, down to 2.11:1 (P2-2).
 *
 * These are computed colour pairs, not a screenshot. The tokens come from index.css; every tint and its percentage
 * come from the card-sheet rules themselves (`color-mix(in srgb, rgb(var(--x)) N%, rgb(var(--bg-panel)))`). So a new
 * state tint, a stronger mix or a darker token is measured here without anyone remembering to add it. The rendered
 * proof (the agent's probe over 312 texts and the selected / related / wait-depth variants) is in
 * tmp/next191/272-mock-parity/r2-aa/.
 */

const VIEWS = join(__dirname, '..')
const index = readFileSync(join(VIEWS, '..', 'index.css'), 'utf8')
const read = (f: string) => readFileSync(join(VIEWS, f), 'utf8')
const SHEET_FILES = ['home-layout.css', 'home-compress.css', 'home/working.css', 'home/packets.css']

type RGB = [number, number, number]
const lightAt = index.indexOf(":root[data-theme='light']")
const BLOCKS = { dark: index.slice(0, lightAt), light: index.slice(lightAt, index.indexOf('@layer base')) }
const token = (theme: keyof typeof BLOCKS, name: string): RGB => {
  const m = BLOCKS[theme].match(new RegExp(`--${name}:\\s*(\\d+) (\\d+) (\\d+)`))
  if (!m) throw new Error(`--${name} missing in ${theme}`)
  return [+m[1], +m[2], +m[3]]
}
/** --home-working / --home-accepted / --home-failed / --home-needs are aliases (`--home-x: var(--y)`, index.css): resolve them. */
const alias = (name: string): string => index.match(new RegExp(`--${name}:\\s*var\\(--([\\w-]+)\\)`))?.[1] ?? name
const tok = (theme: keyof typeof BLOCKS, name: string): RGB => token(theme, alias(name))
/** color-mix(in srgb, a p%, b): component-wise in gamma-encoded sRGB, which is what `in srgb` means. */
const mix = (a: RGB, pct: number, b: RGB): RGB => a.map((v, i) => v * pct / 100 + b[i] * (1 - pct / 100)) as RGB
const over = (a: RGB, alpha: number, b: RGB): RGB => mix(a, alpha * 100, b)
const lum = (c: RGB) => c.map(v => { const s = v / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4 })
  .reduce((acc, v, i) => acc + v * [0.2126, 0.7152, 0.0722][i], 0)
const ratio = (a: RGB, b: RGB) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05) }

const TINTED_SUBJECT_RULE = ':is(.home-tile-subject, .home-tile-content .home-tile-state .home-tile-what) { color: rgb(var(--fg-muted)); }'
/** Every tint the sheet rules mix into --bg-panel: [selector, token, percent]. */
const tints = () => SHEET_FILES.flatMap(f => [...read(f).matchAll(/([^{}]+)\{[^{}]*?fill:\s*color-mix\(in srgb, rgb\(var\(--([\w-]+)\)\) ([\d.]+)%, rgb\(var\(--bg-panel\)\)\)/g)]
  .map(m => ({ file: f, sel: m[1].trim().split('\n').pop()!, token: m[2], pct: +m[3] })))

describe.each(['light', 'dark'] as const)('272 r2 · %s · text on the card sheet clears AA (4.5:1)', theme => {
  const panel = token(theme, 'bg-panel'), fg = token(theme, 'fg'), muted = token(theme, 'fg-muted'), faint = token(theme, 'fg-faint')

  it('finds the sheet tints it measures (the test is connected to the CSS, not to a copied list)', () => {
    const t = tints()
    expect(t.length).toBeGreaterThanOrEqual(8)
    // 317: review and waiting are the plain sheet with an edge (281 mock), so they carry no tint; the plain-sheet case covers them.
    for (const s of ['working', 'needs-you', 'failed', 'accepted']) expect(t.some(x => x.sel.includes(`[data-work='${s}']`)), s).toBe(true)
  })

  it('plain sheet: name --fg, status --fg-muted, subject --fg-faint', () => {
    for (const [what, c] of [['name', fg], ['status', muted], ['subject', faint]] as const)
      expect(ratio(c, panel), `${what} on --bg-panel`).toBeGreaterThanOrEqual(4.5)
  })

  it('every tinted sheet: name, status and subject, in the colours the CSS actually paints there', () => {
    // The subject on a tint is --fg-muted only if the tinted-sheet rule exists; otherwise it inherits the plain --fg-faint.
    const subjectOnTint = read('home/working.css').includes(TINTED_SUBJECT_RULE) ? muted : faint
    for (const t of tints()) {
      const bg = mix(tok(theme, t.token), t.pct, panel)
      for (const [what, c] of [['name', fg], ['status', muted], ['subject', subjectOnTint]] as const)
        expect(ratio(c, bg), `${what} on ${t.file}: ${t.sel.slice(0, 70)} (${t.token} ${t.pct}%)`).toBeGreaterThanOrEqual(4.5)
    }
  })

  it('faint text would FAIL on the worst tint, so the step-up is load-bearing (guards against reverting it)', () => {
    const worst = Math.min(...tints().map(t => ratio(faint, mix(tok(theme, t.token), t.pct, panel))))
    expect(worst).toBeLessThan(4.5)
  })

  it('asleep / no-agent: muted text at full opacity over the dimmed (.55) sheet, on the darkest/lightest ground', () => {
    const canvas = token(theme, 'bg')
    const project = over(fg, 0.018, canvas), group = over(fg, 0.024, project)
    // What the CSS paints: is asleep TEXT dimmed (an opacity rule naming .home-map-name), and in which colour? Without a
    // --fg-muted rule the weakest asleep text is the faint subject/what (272 v1).
    const layout = read('home-layout.css')
    const asleep = [...layout.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(m => m[1].includes('[data-asleep]'))
    const textOpacity = asleep.some(m => /\.home-map-name/.test(m[1]) && /opacity:\s*\.(\d+)/.test(m[2])) ? 0.55 : 1
    const textColour = asleep.some(m => /\.home-map-name/.test(m[1]) && /color: rgb\(var\(--fg-muted\)\)/.test(m[2])) ? muted : faint
    for (const ground of [canvas, project, group]) {
      const sheet = over(panel, 0.55, ground)
      expect(ratio(over(textColour, textOpacity, sheet), sheet), 'asleep text on its dimmed sheet').toBeGreaterThanOrEqual(4.5)
    }
  })
})

describe('272 r2 · the rules that make those pairs true', () => {
  const working = read('home/working.css'), layout = read('home-layout.css')

  it('steps the subject up to --fg-muted on EVERY sheet that carries a tint', () => {
    const rule = working.split('\n').find(l => l.includes(TINTED_SUBJECT_RULE))
    expect(rule, 'the tinted-sheet subject rule').toBeDefined()
    // every state / selection attribute that mixes a tint into the sheet is in the rule's :is() list
    const attrs = new Set(tints().flatMap(t => [...t.sel.matchAll(/\[data-(work='[\w-]+'|selected='true'|multiselected='true'|related='true'|wait-depth)\]/g)].map(m => `[data-${m[1]}]`)))
    expect(attrs.size).toBeGreaterThan(5)
    for (const a of attrs) expect(rule!, `${a} tints the sheet but keeps faint text`).toContain(a)
  })

  it('dims an asleep or agentless card OR weakens its text, never both', () => {
    for (const s of ['data-asleep', 'data-no-agent']) {
      const rules = [...layout.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(m => m[1].includes(`[${s}]`))
      const dimmed = rules.filter(m => /opacity:\s*\.\d/.test(m[2]))
      expect(dimmed.length, `${s}: one dimming rule`).toBe(1)
      expect(dimmed[0][1].trim(), `${s}: only the sheet is dimmed`).toMatch(/\.home-worker-surface$/)
      expect(rules.some(m => /\.home-map-name/.test(m[1]) && /color: rgb\(var\(--fg-muted\)\)/.test(m[2])), `${s}: text takes --fg-muted`).toBe(true)
    }
  })

  // 317 (281 mock, founder card 317-mockup-fidelity): the status word is 600, the same in every state (map-state-channels).
  // No width model reads the word's advance (it is flex: none and never cut; the detail ellipsises), so this pins the value.
  it('keeps one status weight at every state (332: the --card-weight-state token, 550, one step under the name\'s 600; every pair above is ≥ 4.5:1 at any weight)', () => {
    expect(working).toMatch(/\.home-tile-state \.home-tile-word \{[^}]*font-weight: var\(--card-weight-state\);/)
  })
})
