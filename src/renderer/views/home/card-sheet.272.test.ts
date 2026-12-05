import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * 272 · A map card is an opaque sheet (founder, 1 Oct: "mockup looked better, especially for light mode").
 *
 * Both mocks paint a card as --bg-panel with a --border edge, and the lead with the raised elevation. release254 painted
 * every card as a --fg ALPHA (fg/.024 over the group and project tints): on cream that composited to a grey
 * (234,228,218) instead of the mock's warm (240,232,216), and the canvas grid showed through every card. The working pulse
 * and the heartbeat animated fill-opacity, hover set the fill transparent, and --elev-raised had no consumer on the map.
 *
 * The rendered proof is tmp/next191/272-mock-parity/probe-272.mjs (computed paint on the real map, both themes, motion
 * on). These source checks keep the connection from being cut again: every card-sheet fill is opaque (a token or a
 * color-mix INTO --bg-panel), no card animation varies fill-opacity, and the lead spends the raised elevation.
 */

const VIEWS = join(__dirname, '..')
const read = (f: string) => readFileSync(join(VIEWS, f), 'utf8')
const index = readFileSync(join(VIEWS, '..', 'index.css'), 'utf8')
const FILES = ['home-layout.css', 'home-compress.css', 'home/working.css', 'home/selection.css', 'home/packets.css']

/** Each `selector { body }` rule whose selector paints the card sheet (the halo / worker surface). */
const sheetRules = () => FILES.flatMap(f => [...read(f).matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  .filter(m => /\.home-map-halo|\.home-worker-surface/.test(m[1]) && !/\.home-lod-slot\s*\{/.test(m[0]) && !/@keyframes/.test(m[1]))
  .map(m => ({ file: f, sel: m[1].trim().split('\n').pop()!, body: m[2] })))

describe('272: the card is an opaque sheet', () => {
  it('fills every card sheet with an opaque colour (never a --token / alpha, never transparent)', () => {
    const bad = sheetRules().filter(r => {
      const fill = r.body.match(/(?:^|;|\s)fill:\s*([^;]+)/)?.[1].trim()
      if (!fill) return false
      return /\/\s*[\d.]+\s*\)\s*$/.test(fill) || /^transparent$/.test(fill)
    }).map(r => `${r.file}: ${r.sel.slice(0, 90)}`)
    expect(bad, 'mix the tint into the sheet: color-mix(in srgb, rgb(var(--x)) N%, rgb(var(--bg-panel)))').toEqual([])
  })

  it('paints idle workers, coordinators and the worker surface with --bg-panel', () => {
    const layout = read('home-layout.css')
    expect(layout).toMatch(/\.home-arrange \.home-worker-surface \{ fill: rgb\(var\(--bg-panel\)\);/)
    expect(layout).toMatch(/\[data-role='worker'\] \.home-map-halo:not\(\.home-lod-slot\)[^{]*\{ fill: rgb\(var\(--bg-panel\)\); \}/)
  })

  it('never pulses the sheet through fill-opacity (that made the card see-through mid-beat)', () => {
    for (const f of ['home/working.css', 'home/packets.css']) {
      for (const k of ['home-working-ring', 'home-heartbeat']) {
        const kf = read(f).match(new RegExp(`@keyframes ${k}\\s*\\{([\\s\\S]*?\\})\\s*\\}`))?.[1]
        if (kf) expect(kf, `${f} @keyframes ${k}`).not.toMatch(/fill-opacity/)
      }
    }
  })
})

describe('272: the lead is the one raised card', () => {
  it('defines a drop-shadow form of --elev-raised in both themes, spent through --shadow', () => {
    const lightAt = index.indexOf(":root[data-theme='light']")
    for (const block of [index.slice(0, lightAt), index.slice(lightAt, index.indexOf('@layer base'))]) {
      const v = block.match(/--elev-raised-drop:\s*([^;]+);/)?.[1]
      expect(v, '--elev-raised-drop').toBeDefined()
      expect(v!).toContain('var(--shadow)')
      expect(v!).not.toMatch(/rgb\(\s*\d/)
    }
  })

  it('gives the lead the raised drop, and a --border-strong edge on the plain sheet only where no state paints', () => {
    const lead = read('home-layout.css').split('\n').find(l => l.startsWith(".home-arrange [data-role='lead'] .home-map-halo {"))
    expect(lead).toBeDefined()
    expect(lead!).toContain('filter: var(--elev-raised-drop)')
    expect(lead!, 'fill/stroke here would out-rank wait-depth by source order').not.toMatch(/fill:|stroke:/)
    const sheet = read('home/working.css').split('\n').find(l => /\[data-role='lead'\]:not\(/.test(l) && /\.home-map-halo(?:\.home-worker-surface)? \{/.test(l))
    expect(sheet).toBeDefined()
    expect(sheet!).toContain('fill: rgb(var(--bg-elev)); stroke: rgb(var(--border-strong)); stroke-width: 1.5;')
    expect(read('home/working.css'), 'the accent wash is gone').not.toMatch(/\[data-role='lead'\][^{]*\.home-map-halo(?:\.home-worker-surface)? \{ fill: rgb\(var\(--accent\) \/ \.1\)/)
  })
})

describe('272: one loud thing per card', () => {
  it('steps the text down: status --fg-muted, its subject --fg-faint, the subject row --fg-faint', () => {
    const w = read('home/working.css')
    expect(w).toMatch(/\.home-tile-state > span \{ color: rgb\(var\(--fg-muted\)\); \}/)
    expect(w).toMatch(/\.home-tile-state \.home-tile-what \{ color: rgb\(var\(--fg-faint\)\); \}/)
    expect(read('home/tasks.css')).toMatch(/\.home-tile-subject \{[^}]*color: rgb\(var\(--fg-faint\)\);/)
  })

  it('never fades an idle card\'s text', () => {
    expect(read('home/working.css')).not.toMatch(/\[data-work='idle'\] \.home-tile-content[^{]*\{ opacity: \.85; \}/)
  })
})
