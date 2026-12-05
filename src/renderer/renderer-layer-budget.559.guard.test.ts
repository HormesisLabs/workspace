/**
 * 559 guard: what may promote a compositor layer, or loop for ever, in renderer CSS is a named list.
 *
 * The founder's Health snapshot (1 Nov 08:40): 1,703 compositor layers against 25 on a rig with the same fleet shape;
 * Layerize 10.8 ms a frame at ~43 frames/s. A layer comes from a promoting style (`will-change`, a 3D transform,
 * `backdrop-filter`, a running opacity/transform animation) and then from everything that overlaps it later in paint
 * order (Overlap). An endless animation keeps the frame pipeline running. So:
 *   - every `will-change`, `translateZ`/`translate3d`/`perspective` and `backdrop-filter` in renderer CSS is named here,
 *     with why one element may carry it (never a per-row or per-tile selector);
 *   - every `infinite` animation in renderer CSS is named here with its gate (a per-tile loop needs a `data-map-motion`
 *     or Reduce-motion gate, 553). Tailwind `animate-pulse` / `animate-ping` in TSX have their own guard (553,
 *     endless-pulse.553.guard.test.ts on the 553 branch).
 * A new one takes a line and a reason; a copy of an existing class onto rows fails here before it fails on his machine.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

const renderer = join(__dirname)
const walk = (d: string): string[] => readdirSync(d).flatMap((n) => {
  const p = join(d, n)
  return statSync(p).isDirectory() ? walk(p) : p.endsWith('.css') ? [p] : []
})
const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '')
/** Each rule as [selector, declarations], top-level and nested in @media / @supports. */
function rules(css: string): Array<[string, string]> {
  const out: Array<[string, string]> = []
  const text = strip(css)
  const stack: string[] = []
  let start = 0
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '{') { stack.push(text.slice(start, i).trim()); start = i + 1 }
    else if (text[i] === '}') {
      const sel = stack.pop() ?? ''
      const body = text.slice(start, i)
      if (sel && !sel.startsWith('@') && !body.includes('{')) out.push([sel.replace(/\s+/g, ' '), body])
      start = i + 1
    }
    else if (text[i] === ';' && stack.length === 0) start = i + 1
  }
  return out
}

/** file → selector → why one element may promote a layer. */
const PROMOTERS: Record<string, Record<string, string>> = {
  'components/shared/secret-prompt.css': { '.secret-prompt-backdrop': 'one modal backdrop blur while a secret is asked' },
  'components/judge/judge.css': {
    '.judge-backdrop': 'one judge-deck backdrop blur while a card is open',
    '.jd-confirm': 'one confirm overlay inside the open card',
    ".jd-confirm[data-over='pill']": 'the same confirm overlay, over the pill',
  },
  'components/onboarding/onboarding.css': {
    '.onb-backdrop': 'one onboarding backdrop blur',
    ".onb-backdrop[data-stage='start']": 'turns the setup backdrop blur OFF so Needs you stays visible',
  },
  'components/surfaces/surfaces.css': { ".hw-pop-backdrop[data-anchored='true']": 'turns a backdrop blur OFF (backdrop-filter: none)' },
  // 650: packets.css has no promoter any more. Its four lines said an SVG child is never composited; on Chrome 148 every
  // packet trace, glow and dot with `will-change` was its own layer (release334 snapshot, 18 Nov: 66 for 22 parked packets).
  'views/home/rts.css': { '.rts-feed li': 'a feed item\'s 250 ms entrance, one at a time' },
}
/** file → selector → the gate that keeps the loop finite in practice. */
const INFINITE: Record<string, Record<string, string>> = {
  'index.css': {
    ".graph-activity-card[data-activity='working']::after": 'graph view: a card\'s work fill, only while the graph view is open; paused by data-animate=false',
    '.graph-edge-flow': 'graph view: an edge carrying work, only while the graph view is open',
    '.graph-node-working::after': 'graph view: the working ring, only while the graph view is open',
    '.home-worker[data-state=\'working\'] .home-state-dot': 'Home worker dot, Reduce-motion gated (prefers-reduced-motion: no-preference)',
    '.home-map-agent[data-state=\'working\'] .home-map-orbit': 'Home orbit, inside the Full motion block (data-map-motion)',
    '.home-map-agent[data-work=\'working\'] .home-map-orbit': 'Home orbit, inside the Full motion block (data-map-motion)',
    '.pane-restoring-glyph': 'one spinner on a pane being restored, paused while hidden (487)',
  },
  'components/icons/home-icons.css': { '[data-map-motion=\'full\'] .hi-count[data-icon=\'working\'] .hi circle': 'the working count\'s breath, Full motion only (553 cut 2 gates the start)' },
  'components/shared/InterruptedChip.css': { '.interrupted-chip-spin': 'one spinner in the status-bar interrupted chip' },
  'views/home-layout.css': { ".home-arrange [data-motion-visible='true'][data-work='working'] .home-map-halo, .home-arrange [data-motion-visible='true'] > .home-run-card[data-state='working']::before": 'a working halo and a run card\'s wash, only while on screen (motion-visibility)' },
  'views/home/working.css': { '.home-arrange [data-map-motion=\'full\'] .home-agent-tile[data-work=\'working\'] .home-map-halo': 'the working halo, Full motion only (553 cut 2 gates the start)' },
  'views/home/lod.css': { "[data-map-motion='full'] .home-lod-glow rect, [data-map-motion='full'] .home-lod-glow circle": 'LOD glow, Full motion only' },
  'views/home/map-tools.css': { '.map-add-ghost[data-pinned] .map-add-card': 'one pinned add-agent ghost' },
}

const promoting = /will-change\s*:|translateZ\(|translate3d\(|perspective\(|backdrop-filter\s*:/
const infinite = /animation\s*:[^;]*\binfinite\b|animation-iteration-count\s*:\s*infinite/

describe('559: layer promoters and endless animations in renderer CSS are named single elements', () => {
  const files = walk(renderer).filter((f) => !/\.test\./.test(f))
  it('every will-change / 3D transform / backdrop-filter is on the list', () => {
    const unlisted: string[] = []
    for (const f of files) {
      const rel = relative(renderer, f)
      for (const [sel, body] of rules(readFileSync(f, 'utf8'))) if (promoting.test(body) && !PROMOTERS[rel]?.[sel]) unlisted.push(`${rel} → ${sel}`)
    }
    expect(unlisted, 'a new layer promoter needs a line and a reason (never per row or per tile)').toEqual([])
  })
  it('every infinite animation is on the list with its gate', () => {
    const unlisted: string[] = []
    for (const f of files) {
      const rel = relative(renderer, f)
      for (const [sel, body] of rules(readFileSync(f, 'utf8'))) if (infinite.test(body) && !INFINITE[rel]?.[sel]) unlisted.push(`${rel} → ${sel}`)
    }
    expect(unlisted, 'a new endless animation needs a line and a gate').toEqual([])
  })
  it('the lists name nothing that is gone', () => {
    const seen = new Set<string>()
    for (const f of files) {
      const rel = relative(renderer, f)
      for (const [sel, body] of rules(readFileSync(f, 'utf8'))) { if (promoting.test(body)) seen.add(`P ${rel} → ${sel}`); if (infinite.test(body)) seen.add(`I ${rel} → ${sel}`) }
    }
    const stale = [
      ...Object.entries(PROMOTERS).flatMap(([f, m]) => Object.keys(m).map((sel) => `P ${f} → ${sel}`)),
      ...Object.entries(INFINITE).flatMap(([f, m]) => Object.keys(m).map((sel) => `I ${f} → ${sel}`)),
    ].filter((k) => !seen.has(k))
    expect(stale, 'remove the line when the rule goes').toEqual([])
  })
})
