/**
 * 357 Part 2 (founder, 4 Dec, founder-map-crop-0520Z.png and founder-project-header-0525Z.png, a "Ferrous" project on the map:
 * "we still have look and alignment issues in the icons in different parts and generally sizing seems off as well a bit";
 * "we need to fix such alignment issues before recording the demo").
 * What the crop showed, measured on the base at 100 %: a red "!" 1 beside the hand chip's 1 in the group header (one ask, two
 * marks); a third hand, four strokes on a disc, as the card's state glyph; hand chips 16 / 17.6 / 18 px tall in the project
 * header, the group header and the card; every header chip 2.2 px under its title's middle (the row shared a text baseline).
 * Now: ONE hand (home-icons HAND_PATHS) wherever Needs you is drawn, ONE chip height, ONE centre line per header row.
 * The real map (jsdom render → markup) in headless Chromium with the app's CSS, dark and light.
 * `HW_357_SHOTS=<dir> [HW_357_TAG=after]` also writes the project at 1× and 2× for a judge card.
 */
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { appCss, chromiumBinary, inChromium } from './chromium-page.testutil'
import { GLOW_ROOM } from '../../glow-room.testutil'
import { HomeActivityMap } from '../HomeActivityMap'
import { HOME_LAYOUT_KEY, readLayout } from '../home-layout'
import { useDomainStore } from '../../stores/domainStore'
import { notificationCenter } from '../../stores/notificationCenter'
import { HAND_PATHS } from '../../components/icons/home-icons'

vi.mock('../../stores/gitStatus', async orig => ({ ...(await orig<object>()),
  useGitStatus: (p: string | null | undefined) => (p === '/w/ferrous' ? { root: '/w/ferrous', state: 'clean', branch: 'main', dirtyCount: 0, ahead: 0, behind: 0, worktree: false } : null) }))

const NOW = Date.now()
const P = { projectId: 'fe', projectName: 'Ferrous' }
const tool = (toolName = 'Bash', ago = 2_000) => ({ availability: 'available', active: [], latest: { provider: 'claude', sessionId: 's', toolId: 't', toolName, summary: toolName, status: 'running', evidenceSource: 'hook', timestamp: null, observedAt: NOW - ago } })
const agent = (id: string, title: string, state: string, extra: Record<string, unknown> = {}) => ({ ...P, paneId: id, sessionId: `s-${id}`, tabId: `t-${id}`, title, state, group: 'Agents', ...extra })
const NORA = agent('n1', 'Nora C.', 'blocked', { activity: tool('Bash', 13_000) })
/** His crop (one agent that needs him), and the four states a card is judged in: needs you, working, asleep, an error. */
const FLEETS = { crop: [NORA], states: [NORA, agent('w1', 'Ibrahim K.', 'working', { activity: tool() }), agent('z1', 'Jules D.', 'asleep', { asleep: true }), agent('e1', 'Timo Y.', 'idle', { activity: tool('Bash', 120_000), interrupted: { reason: 'API error 529 · overloaded', cutAt: NOW - 120_000 } })] }

afterEach(() => { cleanup(); notificationCenter.reset(); localStorage.clear() })

async function snapshot(agents: unknown[]): Promise<string> {
  localStorage.clear()
  const layout = readLayout(JSON.stringify({ version: 1, positions: {} })); layout.viewport = { x: 0, y: 0, zoom: 1 }
  localStorage.setItem(HOME_LAYOUT_KEY, JSON.stringify(layout))
  useDomainStore.setState({ domains: [{ id: 'fe', name: 'Ferrous', projectPath: '/w/ferrous', isActive: true }] } as never)
  // the agent's open ask, through the real Needs-you producer (hand-set.ts).
  notificationCenter.record({ id: 'ask-n1', pending: true, title: 'Claude needs you', detail: 'trust folder /w/ferrous', attentionKey: 'ask-n1', createdAt: NOW - 13_000, source: { domainId: 'fe', tabId: 't-n1', paneId: 'n1' }, agentNotice: { kind: 'question', paneId: 'n1', sessionId: 's-n1' }, intendedResponder: { kind: 'human', basis: 'question', reason: 'r' } } as never)
  render(<HomeActivityMap runs={[] as never} agents={agents as never} receipts={[] as never} recent={{}} now={NOW} query="" onAgent={vi.fn()} onRun={vi.fn()} onInspect={vi.fn()} />)
  await act(async () => { await new Promise(r => setTimeout(r, 100)) })
  const html = screen.getByLabelText('Workspace activity map').closest('.home-arrange')?.outerHTML ?? document.body.innerHTML
  cleanup(); notificationCenter.reset()
  return html
}

type Box = { h: number; cy: number } | null
type M = { fleet: string; theme: string; hands: string[][]; cardGlyph: string[]; dupes: number; project: Record<string, Box>; group: Record<string, Box>; card: Record<string, Box>; disc: number; glyph: number; x: unknown; glow?: { left: number; right: number; top: number; bottom: number }; room?: { cuts: string[]; seen: string[] } }

describe.skipIf(!chromiumBinary)('357 · Needs you on the map: one hand, one chip height, one centre line per header row', () => {
  it('his crop and the four card states, dark and light', async () => {
    const pages: Array<{ fleet: string; html: string; css: string }> = []
    for (const [fleet, agents] of Object.entries(FLEETS)) { const html = await snapshot(agents); pages.push({ fleet, html, css: await appCss(html) }) }
    const shots = process.env.HW_357_SHOTS ?? null, tag = process.env.HW_357_TAG ?? 'after'
    const results = inChromium<M>(pages.flatMap(p => (['dark', 'light'] as const).map(theme => ({ ...p, theme, shots, tag, room: GLOW_ROOM }))), `
      await page.setViewportSize({ width: 1400, height: 900 })
      await page.setContent('<html data-theme="'+input.theme+'"><head><style>'+input.css+'</style><style>*,*::before,*::after{animation:none!important;transition:none!important} .home-map-shell,.home-work-layout,.home-map-surface{height:auto!important;overflow:visible!important} .home-map-surface>svg{width:900px!important;height:550px!important;overflow:visible!important} .home-minimap,.home-viewport-marker{display:none!important} .home-enter-scale{opacity:1!important}</style></head><body style="margin:0;background:rgb(var(--bg))"><div class="hormesis-home" style="width:1400px;height:900px;position:relative">'+input.html+'</div></body></html>')
      await page.evaluate(() => document.fonts.ready)
      const m = await page.evaluate(({ fleet, theme }) => {
        const B = e => { if (!e) return null; const r = e.getBoundingClientRect(); return { h: +r.height.toFixed(2), cy: +((r.top + r.bottom) / 2).toFixed(2) } }
        // A text's x-height middle (Part 5: the row's line): half its x-height above its baseline (the baseline from a zero-size probe in it, the cap
        // height from the face itself).
        const g = document.createElement('canvas').getContext('2d')
        const T = (sel, ch = 'x') => { const e = document.querySelector(sel); if (!e) return null; const cs = getComputedStyle(e), px = parseFloat(cs.fontSize), k = e.getBoundingClientRect().height / (e.offsetHeight || 1); g.font = cs.fontStyle + ' ' + cs.fontWeight + ' ' + cs.fontSize + ' ' + cs.fontFamily
          const p = document.createElement('span'); p.style.cssText = 'display:inline-block;width:0;height:0;vertical-align:baseline'; e.appendChild(p); const base = p.getBoundingClientRect().top; p.remove()
          return { h: +e.getBoundingClientRect().height.toFixed(2), cy: +(base - g.measureText(ch).actualBoundingBoxAscent * (k || 1) / 2).toFixed(2) } }
        const q = s => B(document.querySelector(s)), ds = e => [...e.querySelectorAll('path')].map(p => p.getAttribute('d'))
        const chev = document.querySelector('.home-group-chevron')
        return { fleet, theme,
          hands: [...document.querySelectorAll('.home-arrange [data-icon="waits-human"], .home-arrange [data-icon="needs-you"]')].map(ds),
          cardGlyph: ds(document.querySelector('g.home-agent-tile[data-work="needs-you"] .home-tile-state .home-glyph')),
          dupes: [...document.querySelectorAll('.home-map-group-header')].filter(h => h.querySelector('.home-dep-pill[data-which="human"]') && h.querySelector('.home-map-group-counts [data-icon="needs-you"]')).length,
          project: { title: T('.home-map-project-header .project-identity-name'), badge: q('.home-map-project-header .project-identity-icon'), chip: q('.home-map-project-header .home-dep-pill'), hand: q('.home-map-project-header .home-dep-pill .hi'), gitIcon: q('.git-chip-icon'), branch: T('.git-chip-branch'), add: T('.home-project-add-agent > :last-child', 'H') },
          group: { title: T('.home-map-group-name'), chevron: q('.home-group-chevron svg'), layers: q('.home-map-group-glyph'), chip: q('.home-map-group-header .home-dep-pill'), hand: q('.home-map-group-header .home-dep-pill .hi') },
          card: { chip: q('g.home-agent-tile[data-work="needs-you"] .home-dep-badge'), glyph: q('g.home-agent-tile[data-work="needs-you"] .home-tile-state svg'), word: q('g.home-agent-tile[data-work="needs-you"] .home-tile-state') },
          x: (() => { const X = e => { if (!e) return null; const r = e.getBoundingClientRect(); return { l: +r.left.toFixed(2), r: +r.right.toFixed(2), w: +r.width.toFixed(2) } }, ph = document.querySelector('.home-map-project-header'), gh = document.querySelector('.home-map-group-header')
            const firstShown = (root, sel) => [...root.querySelectorAll(sel)].find(e => e.getBoundingClientRect().width > 0)
            const kids = root => root ? [...root.children].map(e => (e.getAttribute('class') || e.tagName).split(' ')[0] + ':' + e.getBoundingClientRect().left.toFixed(1) + '+' + e.getBoundingClientRect().width.toFixed(1)) : null
            return { pKids: kids(ph.querySelector('.home-header-meta')), gKids: kids(gh.querySelector('.home-container-grab')), gKids2: kids(gh), pHeader: X(ph), pLine: X(ph.querySelector('.home-header-title-line')), pTitle: X(ph.querySelector('.project-identity-name')), pMeta: X(ph.querySelector('.home-header-meta')), pFirst: X(firstShown(ph, '.home-header-meta > *')), add: X(ph.querySelector('.home-project-add-agent')), grip: X(ph.querySelector('.home-header-grip')), addParent: ph.querySelector('.home-project-add-agent')?.parentElement.className ?? null,
              gHeader: X(gh), gTitle: X(gh.querySelector('.home-map-group-name')), gFirst: X(firstShown(gh, '.home-map-group-counts > *, .home-dep-badges-inline > *')), gGrab: X(gh.querySelector('.home-container-grab')), box: X(document.querySelector('g.home-map-project > rect, .home-map-project rect')) } })(),
          disc: parseFloat((getComputedStyle(chev).backgroundImage.match(/([\\d.]+)px/) || [])[1] || 'NaN'), glyph: chev.querySelector('svg').getBoundingClientRect().width }
      }, { fleet: input.fleet, theme: input.theme })
      // Part 5: the Working dot's glow, glow-on minus glow-off, 2 px outside the dot on each side. A glow cut by a box edge
      // measures 0 on that side (it did on the left: the card's text box clipped it).
      const SEL = 'g.home-agent-tile[data-work="working"] .home-tile-state .home-glyph'
      if (await page.evaluate(sel => !!document.querySelector(sel), SEL)) {
        const b = await page.evaluate(sel => { const r = document.querySelector(sel).getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom } }, SEL)
        const clip = { x: Math.floor(b.l) - 12, y: Math.floor(b.t) - 12, width: Math.ceil(b.r - b.l) + 24, height: Math.ceil(b.b - b.t) + 24 }
        const on = (await page.screenshot({ clip })).toString('base64')
        const off = await page.addStyleTag({ content: SEL + '{filter:none!important}' }).then(async t => { const p = (await page.screenshot({ clip })).toString('base64'); await t.evaluate(e => e.remove()); return p })
        m.glow = await page.evaluate(async ([a, c, b, clip]) => {
          const read = async s => { const bm = await createImageBitmap(await (await fetch('data:image/png;base64,' + s)).blob()), cv = new OffscreenCanvas(bm.width, bm.height), g = cv.getContext('2d'); g.drawImage(bm, 0, 0); return g.getImageData(0, 0, bm.width, bm.height) }
          const A = await read(a), C = await read(c), k = A.width / clip.width
          const d = (x, y) => { const i = (Math.round(y * k) * A.width + Math.round(x * k)) * 4; return Math.max(Math.abs(A.data[i] - C.data[i]), Math.abs(A.data[i + 1] - C.data[i + 1]), Math.abs(A.data[i + 2] - C.data[i + 2])) }
          const col = x => { let v = 0; for (let y = b.t + 2; y <= b.b - 2; y += .5) v = Math.max(v, d(x - clip.x, y - clip.y)); return v }
          const row = y => { let v = 0; for (let x = b.l + 2; x <= b.r - 2; x += .5) v = Math.max(v, d(x - clip.x, y - clip.y)); return v }
          return { left: col(b.l - 2), right: col(b.r + 2), top: row(b.t - 2), bottom: row(b.b + 2) }
        }, [on, off, b, clip])
      }
      m.room = await page.evaluate('(' + input.room + ')(".home-map-surface > svg")')
      if (input.shots) {
        const r = await page.evaluate(() => { const rs = [...document.querySelectorAll('.home-map-surface > svg [data-layout-key], .home-map-surface > svg rect')].map(e => e.getBoundingClientRect()).filter(r => r.width > 0 && r.width < 880); return { x: Math.min(...rs.map(r => r.left)) - 8, y: Math.min(...rs.map(r => r.top)) - 8, r: Math.max(...rs.map(r => r.right)) + 8, b: Math.max(...rs.map(r => r.bottom)) + 8 } })
        await page.screenshot({ path: input.shots + '/map-' + input.fleet + '-' + input.tag + '-' + input.theme + '-1x.png', clip: { x: r.x, y: r.y, width: r.r - r.x, height: r.b - r.y } })
        await page.evaluate(() => { document.body.style.zoom = '2' })
        await page.setViewportSize({ width: 2800, height: 1800 })
        await page.screenshot({ path: input.shots + '/map-' + input.fleet + '-' + input.tag + '-' + input.theme + '-2x.png', clip: { x: r.x * 2, y: r.y * 2, width: (r.r - r.x) * 2, height: (r.b - r.y) * 2 } })
        // A copy with a 1 px guide at each title's ink midline (card v2).
        await page.evaluate(ys => { for (const y of ys) { const d = document.createElement('div'); d.style.cssText = 'position:absolute;left:0;width:1400px;height:0.5px;background:#ff2bd6;z-index:99999;top:' + (y - .25) + 'px'; document.body.append(d) } }, [m.project.title.cy, m.group.title.cy])
        await page.screenshot({ path: input.shots + '/map-' + input.fleet + '-' + input.tag + '-' + input.theme + '-2x-guide.png', clip: { x: r.x * 2, y: r.y * 2, width: (r.r - r.x) * 2, height: (r.b - r.y) * 2 } })
        // Part 5: the Working dot and its word, close up (4× zoom, 2× device): the founder's crop.
        if (m.glow) { await page.evaluate(() => { document.querySelectorAll('div[style*="ff2bd6"]').forEach(e => e.remove()); document.body.style.zoom = '4' }); await page.setViewportSize({ width: 2800, height: 1400 })
          const w = await page.evaluate(sel => { const g = document.querySelector(sel).getBoundingClientRect(), t = document.querySelector('g.home-agent-tile[data-work="working"] .home-tile-word').getBoundingClientRect(); return { x: g.left - 40, y: g.top - 40, width: t.right - g.left + 80, height: g.height + 80 } }, SEL)
          await page.screenshot({ path: input.shots + '/working-glow-zoom-' + input.tag + '-' + input.theme + '.png', clip: w }) }
      }
      return m`)
    expect(results).toHaveLength(4)
    if (shots) (await import('node:fs')).writeFileSync(`${shots}/map-x-${tag}.json`, JSON.stringify(results.map(m => ({ at: `${m.fleet} ${m.theme}`, x: m.x, glow: m.glow })), null, 1))
    for (const m of results) {
      const at = `${m.fleet} ${m.theme}`
      // ONE hand: the project chip, the group chip, the card's chip, and the card's own state glyph draw the same paths.
      expect(m.hands.length, `${at}: hands on the map`).toBeGreaterThanOrEqual(3)
      for (const h of m.hands) expect(h, `${at}: a Needs-you mark is THE hand`).toEqual([...HAND_PATHS])
      expect(m.cardGlyph, `${at}: the card's state glyph is THE hand`).toEqual([...HAND_PATHS])
      expect(m.dupes, `${at}: no group header says Needs you twice`).toBe(0)
      // ONE chip height, in the project header, the group header and the card.
      expect([m.project.chip?.h, m.group.chip?.h, m.card.chip?.h], `${at}: hand chips' heights`).toEqual([18, 18, 18])
      expect(Math.abs(m.project.hand!.h - m.group.hand!.h), `${at}: the chips' hands, one size`).toBeLessThanOrEqual(.1)
      // ONE centre line per header row: the title's x-height middle (Part 5; r2 had the capitals' middle). What stands left of the title (the badge, the chevron,
      // the layers icon) is a box centred on the band, and a line box's middle is up to 0.7 px from its capitals' (pixel-rounded
      // ascent and descent): those are held to 1 px, everything in the baseline group to 0.5.
      const LEFT = new Set(['badge', 'chevron', 'layers'])
      for (const [row, r] of [['project', m.project], ['group', m.group]] as const)
        for (const [k, b] of Object.entries(r)) if (b) expect(Math.abs(b.cy - r.title!.cy), `${at}: ${row} header "${k}" on the title's x-height middle (${b.cy} vs ${r.title!.cy})`).toBeLessThanOrEqual(LEFT.has(k) ? 1 : .5)
      // The sweep (glow-room.testutil): no glow or soft shadow on the map is cut by a box. The card's Working dot must be in it.
      expect(m.room!.cuts, `${at}: glows cut by a box`).toEqual([])
      if (m.fleet === 'states') expect(m.room!.seen.some(n => n.startsWith('circle.home-glyph')), `${at}: the sweep saw the Working dot (${m.room!.seen.join(', ')})`).toBe(true)
      if (m.fleet === 'states') {
        const g = m.glow!
        expect(Math.max(g.left, g.right, g.top, g.bottom), `${at}: the Working dot glows`).toBeGreaterThan(10)
        expect([+(Math.min(g.left, g.right) / Math.max(g.left, g.right)).toFixed(2) >= .6, +(Math.min(g.top, g.bottom) / Math.max(g.top, g.bottom)).toFixed(2) >= .6], `${at}: the glow is not cut on any side (${JSON.stringify(g)})`).toEqual([true, true])
      }
      // Meta hugs its title: ONE gap, the same in both rows; an action is pinned to the row's right edge (before the grip).
      const x = m.x as Record<string, { l: number; r: number; w: number } | null>
      expect([+(x.pFirst!.l - x.pTitle!.r).toFixed(1), +(x.gFirst!.l - x.gTitle!.r).toFixed(1)], `${at}: the gap after the title, project and group`).toEqual([6, 6])
      // ("+ Agent" exists on the public base only.) An action ends the row; the move grip's reserved slot (shown on hover) is
      // one gap before it. Without the button the grip ends the row.
      if (x.add) expect([+(x.pLine!.r - x.add.r).toFixed(1), +(x.add.l - x.grip!.r).toFixed(1)], `${at}: "+ Agent" at the row's right edge, the grip one gap before it`).toEqual([0, 6])
      else expect(x.pLine!.r - x.grip!.r, `${at}: the grip ends the row`).toBeLessThanOrEqual(.5)
    }
  }, 300_000)
})
