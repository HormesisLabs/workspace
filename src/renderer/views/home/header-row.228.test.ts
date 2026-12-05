/** 228 map-perf: the camera zoom (`--map-zoom`, `--home-pill-scale`, set on the map <svg>) must not inherit into every card —
 *  a changed inherited custom property restyles the whole map (17 ms a zoom frame on the founder layout). It is registered
 *  non-inherited and handed down explicitly to what reads it. Guards: the registration, the chain, and that every rule that
 *  reads it is inside the chain (a rule outside it would silently read the fallback). */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const renderer = resolve(__dirname, '../..')
const css = readFileSync(resolve(__dirname, 'header-row.css'), 'utf8')
const cssFiles = (dir: string): string[] => readdirSync(dir).flatMap(f => { const p = join(dir, f); return statSync(p).isDirectory() ? cssFiles(p) : p.endsWith('.css') ? [p] : [] })
/** A selector list split at its top-level commas (not those inside `:is(…)`). */
const selectors = (list: string) => { const out: string[] = []; let depth = 0, cur = ''; for (const ch of list) { if (ch === '(') depth++; if (ch === ')') depth--; if (ch === ',' && !depth) { out.push(cur.trim()); cur = '' } else cur += ch } return [...out, cur.trim()].filter(Boolean) }
/** [selector list, declarations] of every plain rule in a stylesheet (comments dropped, @-blocks flattened). */
const rules = (text: string) => [...text.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}@;]+)\{([^{}]*)\}/g)].map(m => [m[1].trim(), m[2]] as const)

describe('228: the map zoom does not inherit into the cards', () => {
  it('registers --map-zoom and --home-pill-scale as non-inherited, universal syntax (the exact string stays readable on the svg)', () => {
    for (const p of ['--map-zoom', '--home-pill-scale']) expect(css).toMatch(new RegExp(`@property ${p} \\{ syntax: '\\*'; inherits: false; \\}`))
  })
  it('hands it down explicitly: header foreignObjects, the header subtree, the chevron layer', () => {
    const chain = rules(css).find(([, body]) => /--map-zoom:\s*inherit/.test(body) && /--home-pill-scale:\s*inherit/.test(body))
    expect(chain).toBeTruthy()
    const sel = selectors(chain![0])
    for (const want of ['.home-arrange svg > foreignObject[data-layout-group]', '.home-arrange [data-container-header]', '.home-arrange [data-container-header] *', '.home-arrange .home-group-chevrons', '.home-arrange .home-group-chevrons *']) expect(sel).toContain(want)
  })
  it('every rule that reads the zoom is inside that chain (or outside the map, where it reads its fallback as before)', () => {
    const outside: string[] = []
    for (const f of cssFiles(renderer)) for (const [sel, body] of rules(readFileSync(f, 'utf8'))) {
      if (!/var\(--(map-zoom|home-pill-scale)/.test(body)) continue
      // 477: Find's layers take the zoom on their own explicit chain (find.css, the next test): the map's svg while finding,
      // the rest/found card groups and the found cards' lift, the glow and chip layers.
      for (const s of selectors(sel)) if (!/\[data-container-header\]|\.home-group-chevron|^\.home-dep-badges-inline$|svg\[data-finding\]|\.home-find-(glow|chip|follow|lift)\b/.test(s)) outside.push(`${f.slice(renderer.length + 1)}: ${s}`)
    }
    expect(outside).toEqual([])
  })
  it('477: Find hands it down on its own chain, only while a query stands (svg[data-finding]): its card groups, the found cards and their lift, the glow and chip layers', () => {
    const find = readFileSync(resolve(__dirname, 'find.css'), 'utf8')
    const chain = rules(find).find(([, body]) => /--map-zoom:\s*inherit/.test(body))
    expect(chain).toBeTruthy()
    const sel = selectors(chain![0])
    for (const want of ['.home-arrange svg[data-finding] > :is(.home-cards-rest, .home-cards-found, .home-find-glows, .home-find-marks)', '.home-arrange svg[data-finding] > .home-cards-found > .home-agent-tile',
      '.home-arrange svg[data-finding] > .home-cards-found > .home-agent-tile > .home-find-lift', '.home-arrange svg[data-finding] > :is(.home-find-glows, .home-find-marks) *']) expect(sel, want).toContain(want)
  })
})
