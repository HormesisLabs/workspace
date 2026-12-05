import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Elevation is a token, and there are exactly three of them.
 *
 * Before this, the map had TEN hard-coded `box-shadow: … rgb(0 0 0 / .n)` across
 * seven files, using seven different alphas for one idea, none of which changed
 * in light — so every overlay cast a neutral grey shadow on cream, which reads as
 * dirt rather than as lift. And no card or container carried a shadow at all,
 * because there was no token to reach for: `box-shadow` count across the whole
 * rendered map subtree measured 0.
 *
 * The mocks (tmp/next137, tmp/next139; MAP-GRAMMAR §7) spend depth on exactly
 * three things — a card's contact edge, the one raised object, and anything that
 * leaves the plane — and never on a row, a container or the canvas. These tests
 * pin the tokens, their light/dark pairing, and the absence of one-off values.
 */

const RENDERER = join(__dirname, '..', '..')
const css = readFileSync(join(RENDERER, 'index.css'), 'utf8')

const lightStart = css.indexOf("[data-theme='light']")
const BLOCKS = { dark: css.slice(css.indexOf(':root,'), lightStart), light: css.slice(lightStart, css.indexOf('@layer base')) }

const triple = (block: string, name: string): [number, number, number] | undefined => {
  const m = block.match(new RegExp(`--${name}:\\s*(\\d+) (\\d+) (\\d+)`))
  return m ? [+m[1], +m[2], +m[3]] : undefined
}
const decl = (block: string, name: string): string | undefined =>
  block.match(new RegExp(`--${name}:\\s*([^;]+);`))?.[1].trim()
/** Every alpha a shadow value spends, in source order. */
const alphas = (value: string): number[] => [...value.matchAll(/\/\s*([\d.]+)\s*\)/g)].map(m => +m[1])

/** Every stylesheet the Home map loads. */
const mapCss = (): { file: string; text: string }[] => {
  const out: { file: string; text: string }[] = []
  for (const f of readdirSync(join(RENDERER, 'views')).filter(f => f.startsWith('home') && f.endsWith('.css')))
    out.push({ file: `views/${f}`, text: readFileSync(join(RENDERER, 'views', f), 'utf8') })
  for (const f of readdirSync(join(RENDERER, 'views', 'home')).filter(f => f.endsWith('.css')))
    out.push({ file: `views/home/${f}`, text: readFileSync(join(RENDERER, 'views', 'home', f), 'utf8') })
  return out
}

describe.each(Object.entries(BLOCKS))('%s theme', (name, block) => {
  it('defines the elevation tokens', () => {
    for (const t of ['elev-contact', 'elev-raised', 'elev-overlay']) expect(decl(block, t), `missing --${t}`).toBeDefined()
    expect(triple(block, 'shadow'), 'missing --shadow').toBeDefined()
    expect(triple(block, 'bg-raise'), 'missing --bg-raise').toBeDefined()
  })

  it('spends every elevation through --shadow, never a literal colour', () => {
    for (const t of ['elev-contact', 'elev-raised', 'elev-overlay']) {
      const v = decl(block, t)!
      expect(v, `--${t} must use var(--shadow)`).toContain('var(--shadow)')
      expect(v, `--${t} must not hard-code a colour`).not.toMatch(/rgb\(\s*\d/)
    }
  })

  it('orders the three elevations: contact < overlay < raised', () => {
    // Not a taste ranking — a blur ranking. Contact has no blur at all (it is an
    // edge, not a shadow); raised is the deepest because it is the one object the
    // map lifts off the plane on its own.
    const blur = (t: string) => Math.max(...[...decl(block, t)!.matchAll(/(\d+)px/g)].map(m => +m[1]))
    expect(decl(block, 'elev-contact')).toMatch(/0 1px 0 /)
    expect(blur('elev-overlay')).toBeGreaterThan(1)
    expect(blur('elev-raised')).toBeGreaterThanOrEqual(blur('elev-overlay'))
  })

  it('keeps --bg-raise LIGHTER than --bg, which is why it cannot alias --bg-elev', () => {
    // A raised surface reads as lifted only if it is lighter than the ground, in
    // BOTH themes. --bg-elev is the hover step and goes the other way on cream
    // (232 223 200 against --bg 248 242 232), so aliasing it would have made every
    // dependency badge sink instead of lift.
    const sum = (c: [number, number, number]) => c[0] + c[1] + c[2]
    expect(sum(triple(block, 'bg-raise')!)).toBeGreaterThan(sum(triple(block, 'bg')!))
    if (name === 'light') expect(sum(triple(block, 'bg-elev')!)).toBeLessThan(sum(triple(block, 'bg')!))
  })
})

describe('light is a first-class pair, not the dark values re-used', () => {
  it('casts a warm shadow on cream, never a neutral one', () => {
    // A neutral black over cream reads as dirt. The mock re-picks the hue.
    expect(triple(BLOCKS.dark, 'shadow')).toEqual([0, 0, 0])
    const [r, g, b] = triple(BLOCKS.light, 'shadow')!
    expect(r, 'the light cast must be warm (r > b)').toBeGreaterThan(b)
    expect(g).toBeGreaterThan(b)
  })

  it('spends less alpha on cream than on near-black', () => {
    // A dark cast carries much further on a light ground; reusing dark's alpha is
    // the single commonest way a light theme ends up looking grubby.
    for (const t of ['elev-contact', 'elev-raised', 'elev-overlay']) {
      const d = alphas(decl(BLOCKS.dark, t)!), l = alphas(decl(BLOCKS.light, t)!)
      expect(l.length, `--${t} must spend the same number of layers in both themes`).toBe(d.length)
      for (let i = 0; i < d.length; i++) expect(l[i], `--${t} layer ${i} must be lighter on cream`).toBeLessThan(d[i])
    }
  })
})

describe('the map spends no one-off depth', () => {
  it('has no hard-coded black box-shadow left', () => {
    const bad = mapCss().flatMap(({ file, text }) =>
      text.split('\n').flatMap((line, i) => /box-shadow:[^;]*rgb\(\s*0\s+0\s+0/.test(line) ? [`${file}:${i + 1}`] : []))
    expect(bad, 'use var(--elev-*) or rgb(var(--shadow) / a)').toEqual([])
  })

  it('never puts a shadow on a row, a container or the canvas', () => {
    // MAP-GRAMMAR §7: the tile has one, the row has none.
    const forbidden = /(\.home-map-surface|\.home-container-boundary|\.home-map-region|\.home-work-group)\b[^{]*\{[^}]*box-shadow:\s*(?!none)/
    for (const { file, text } of mapCss()) expect(forbidden.test(text), `${file} puts depth on a flat surface`).toBe(false)
  })
})

describe('the canvas grid', () => {
  it('draws a 1 px dot, as both mocks do', () => {
    // At the founder's saved zoom a .7 px dot rendered .55 device px and
    // antialiased away, so light mode had no grid at all.
    const m = css.match(/\.home-map-surface\s*\{[^}]*radial-gradient\(rgb\(var\(--fg\) \/ \.07\) (\d*\.?\d+)px/)
    expect(m, 'canvas dot rule not found').toBeTruthy()
    expect(+m![1]).toBeGreaterThanOrEqual(1)
  })
})

describe('the LOD slot stays unpainted', () => {
  it('excludes .home-lod-slot from the worker halo fill', () => {
    // lod.css declares `.home-lod-slot { fill: none; stroke: none }` because
    // LodAgent paints the visible rep itself. The worker-role selector is more
    // specific, so without the :not() it painted a ghost rectangle behind every
    // compressed member on the founder's layout.
    const text = readFileSync(join(RENDERER, 'views', 'home-layout.css'), 'utf8')
    const rule = text.split('\n').find(l => l.includes("[data-role='worker'] .home-map-halo") && l.includes('fill:'))
    expect(rule, 'worker halo fill rule not found').toBeTruthy()
    expect(rule!).toContain(':not(.home-lod-slot)')
  })
})
