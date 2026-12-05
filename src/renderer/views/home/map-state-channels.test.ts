import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * A state rides the card's SURFACE PAIR and its GLYPH. Nothing else.
 *
 * That is the mocks' rule (MAP-GRAMMAR §5): the card tints and takes a border in
 * the same hue, the glyph carries the shape, and the type never moves — no state
 * changes a font size, a font weight or a text colour. The one exception is
 * `done`, which mutes its text and does nothing else.
 *
 * The app already obeys it. What hid that was SIX rules across two files —
 * `.home-map-state[data-work='working' | 'needs-you' | 'failed' | 'accepted' |
 * 'review' | 'waiting']` — that set a `fill` and, in one case, `font-weight: 600`,
 * and matched NOTHING: `data-work` has never been on `.home-map-state`. The single
 * producer puts it on the tile's <g>, so the attribute selector never fired. They
 * were written for an SVG <text class="home-map-state" data-work> that no longer
 * exists. Read as source they say the state model spends four channels; measured
 * in the browser it spends three, and two of those are one surface.
 *
 * This is the same shape of bug as `HomeMapLink.waiting` (Kip G.) and the dead
 * `manages` render branch (the agent): a mechanism whose producer went away.
 */

const RENDERER = join(__dirname, '..', '..')
const mapCss = () => {
  const views = join(RENDERER, 'views')
  // index.css is included on purpose: five of the six dead rules lived there, and the map's
  // base rules still do. Selectors are filtered to `home-` below so the sidebar is untouched.
  return [
    ['index.css', join(RENDERER, 'index.css')] as const,
    ...readdirSync(views).filter(f => f.startsWith('home') && f.endsWith('.css')).map(f => [`views/${f}`, join(views, f)] as const),
    ...readdirSync(join(views, 'home')).filter(f => f.endsWith('.css')).map(f => [`views/home/${f}`, join(views, 'home', f)] as const),
  ].map(([name, path]) => [name, readFileSync(path, 'utf8')] as const)
}
/** Strip comments, so a rule that was deleted and explained does not read as live. */
const live = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '')

describe('no rule targets an attribute its element never carries', () => {
  it('has no `.home-map-state[data-work=…]` rule, because nothing produces it there', () => {
    const tsx = readFileSync(join(RENDERER, 'views', 'HomeActivityMap.tsx'), 'utf8')
    // The producer: one status div, class home-map-state, and data-work is NOT on it.
    const producer = tsx.match(/className="home-map-state[^"]*"[^>]*/)?.[0] ?? ''
    expect(producer, 'the status div moved — recheck before trusting this test').toContain('home-tile-state')
    expect(producer, 'if data-work is now on .home-map-state, these rules can come back').not.toContain('data-work=')

    const offenders = mapCss().flatMap(([name, css]) =>
      live(css).split('\n').flatMap((l, i) => /\.home-map-state\[data-work/.test(l) ? [`${name}:${i + 1}`] : []))
    expect(offenders, 'dead selector: put state on the tile ancestor, e.g. .home-map-agent[data-work=…] .home-map-state').toEqual([])
  })
})

describe("state never moves a CARD's type", () => {
  it('no [data-work] rule changes the weight or size of a card\'s name or status line', () => {
    // Scope matters, and getting it wrong is easy: this is about the CARD. A needs-you
    // COUNT is allowed colour and weight — the 137 mock's own `.needs-chip` is
    // `--warn` at 600, and the app's project-header tally is the same idea at 700 (a
    // value gap, not a channel one; MAP-GRAMMAR §4). What the mocks never do is let a
    // state touch the type on a card: the surface pair and the glyph carry it, and the
    // name and the status line are the same at every state but `done`, which mutes.
    const CARD_TYPE = /\.home-map-state|\.home-tile-state|\.home-map-name|\.home-tile-what|\.home-tile-since|\.home-lead-compact/
    const offenders: string[] = []
    for (const [name, css] of mapCss())
      for (const m of live(css).matchAll(/([^{}\n]*\[data-work[^{}\n]*)\{([^}]*)\}/g)) {
        const [, sel, body] = m
        if (!CARD_TYPE.test(sel)) continue
        if (/(^|;)\s*(font-weight|font-size)\s*:/.test(body)) offenders.push(`${name}: ${sel.trim()} — ${body.trim().slice(0, 60)}`)
      }
    expect(offenders, "a card's type is the same at every state; put it on the surface or the glyph").toEqual([])
  })
})
