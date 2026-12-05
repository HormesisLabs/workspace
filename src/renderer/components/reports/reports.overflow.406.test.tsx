import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { writeFileSync } from 'node:fs'
import type { Report, ReportArrival, ReportRevision } from '../../../shared/reports'
import { appCss, chromiumBinary, inChromium } from '../../views/home/chromium-page.testutil'

/**
 * 406 (founder, 10 Oct, release288: "REPORTS go outtta bounds inside overflowing and I can't see"): the Chief of
 * Staff's card cut its headline and every row's value at the card's right edge. Cause, measured here on the base: a
 * report card is a grid with an implicit `auto` column, and its table's cells are `white-space: nowrap`, so the
 * table's min-content width becomes the column's width; every child (headline included) is laid out that wide and the
 * card's `overflow: hidden` cuts it.
 *
 * Measured in headless Chromium on the REAL components with the app's CSS (happy-dom does no layout), at the three
 * widths the view has (a narrow pane, half a window, full width), with the public flags and with the founder build's:
 *   - no text box extends past the content box of its card / detail pane / digest tile / popover, on either axis,
 *     and none is cut by a clipping ancestor (a box that scrolls DOWN, like the detail pane, may run below its fold;
 *     nothing may run sideways) (a one-line label that ends in "…" is the only allowed truncation, and
 *     that label's own box stays inside);
 *   - no text is squeezed into a one-letter-wide column;
 *   - nothing inside a card scrolls sideways, and the feed and the detail pane do not either;
 *   - in a card's rows every label stays on one line on a shared left edge and the values wrap;
 *   - a card fills the column it is given, and that column follows the PANE's width, not the window's.
 */

const now = new Date()
const iso = now.toISOString()
const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
const rev = (over: Partial<ReportRevision>): ReportRevision => ({
  rev: 1, at: iso, runId: null, title: 'Report', severity: 'info', headline: { text: 'ok' },
  publisher: { paneId: 'p1', agentName: 'Chief of Staff' }, arrival: 'card', ...over,
})
const report = (id: string, projectId: string, projectName: string, revs: ReportRevision[]): Report => ({
  id, projectId, projectName, name: id, period: 'day', owner: 'pane:p1',
  buckets: [{ key: `day:${day}`, period: 'day', arrived: false, revisions: revs }],
  incidents: {}, seenRev: 0, lastRev: revs[revs.length - 1].rev, createdAt: iso, updatedAt: iso,
})

/** The founder's report (founder-288-report-card.png): a long text headline and 8 label/value rows with long values. */
const FOUNDER_ROWS: Array<[string, string]> = [
  ['1. Orbit', 'Leak closed; who resets 9 overdue passwords is still open'],
  ['2. BirdBite', 'Bing: €0.54 of €70, 0 signups in 3 days; go or stop'],
  ['3. Machine', 'Load 24 on 12 cores, 14 GB swap; three projects share it'],
  ['4. LogRaven', 'Lead waiting 8 days on your pricing answer'],
  ['5. HormesisLabs', 'Landing page waits on your copy pick (two options)'],
  ['6. Questions', 'Norah Q. (BirdBite) 46 min, Ben L. (Workspace) 12 min'],
  ['Roboshop', 'On track. 0 lei today, 44 lei this week, 3 reels queued'],
  ['Workspace', 'On track. Alpha ships 11 Oct; RC1 builds tonight 21:00'],
]
const founderRev = (n: number) => rev({
  rev: n, title: 'Chief of Staff: all projects', severity: 'warn',
  headline: { text: '6 things need you: Orbit leak follow-up first, then BirdBite Bing go/stop, then the overloaded machine' },
  table: FOUNDER_ROWS,
})
const LONG = 'https://birdbite.example.com/admin/campaigns/2026-10-10/' + 'a'.repeat(84)
const REPORTS: Report[] = [
  report('cos.daily', 'hw', 'Hormesis', [founderRev(1), founderRev(2), founderRev(3)]),
  // Long unbroken strings everywhere a string can go (the publish limits: title 120, text 140, line 280).
  report('links', 'bb', 'BirdBiteWithAVeryLongProjectNameIndeed', [rev({ title: 'T'.repeat(120), severity: 'bad', headline: { text: LONG }, table: [['label_without_any_space_' + 'b'.repeat(40), 'v'.repeat(90)], ['short', LONG]], decisionPending: true, publisher: { paneId: 'p2', agentName: 'AgentWithAVeryLongNameThatNeverEnds_' + 'c'.repeat(60) } })]),
  // No table: the line is the body.
  report('deploy', 'bb', 'BirdBiteWithAVeryLongProjectNameIndeed', [rev({ title: 'Production deploy', severity: 'bad', headline: { text: 'Failed · rolled back' }, line: 'migration 0042 timed out after 600 s on the orders table while the nightly export held its lock; the release was rolled back and the export rescheduled. ' + LONG })]),
  // A number headline with a long unit and a long secondary.
  report('sales', 'robo', 'Roboshop', [rev({ title: 'Sales today', severity: 'good', headline: { value: 123456789012, unit: 'lei incl. VAT and fees' }, secondary: { value: 987654321, unit: 'lei this month so far', prefix: 'running total of' } })]),
]

// The last one is r2 (Nils V.'s review): a 360 px Reports PANE inside a 1512 px window. The view used to stack on the
// WINDOW's width (a media query), so there the fixed 360 px detail column left the feed a 0 px column and 30 px cards.
const WIDTHS: Array<{ name: string; width: number; pane?: number }> = [{ name: 'narrow pane', width: 420 }, { name: 'half window', width: 756 }, { name: 'full width', width: 1512 }, { name: '360 px pane in a full-width window', width: 1512, pane: 360 }]

type Bad = { at: string; text: string; why: string }
type Measured = {
  bad: Bad[]; scrolls: string[]; texts: number
  cards: { id: string; w: number; col: number; labels: { x: number; lines: number }[]; valueLines: number[] }[]
  strip: { firstVisible: boolean } | null
}

/** Runs in the page: every text box against its container's content box and every clipping ancestor in between. */
const MEASURE = `
  await page.setContent(input.html)
  await page.evaluate(() => { const p = document.querySelector('.rp-pop'); if (p) { p.style.bottom = '40px'; p.style.left = '10px' } })
  const out = await page.evaluate(() => {
    const E = 0.75
    const content = (el) => { const r = el.getBoundingClientRect(), s = getComputedStyle(el); return { l: r.left + parseFloat(s.borderLeftWidth) + parseFloat(s.paddingLeft), r: r.right - parseFloat(s.borderRightWidth) - parseFloat(s.paddingRight), t: r.top + parseFloat(s.borderTopWidth) + parseFloat(s.paddingTop), b: r.bottom - parseFloat(s.borderBottomWidth) - parseFloat(s.paddingBottom), scrollsY: /auto|scroll/.test(s.overflowY) } }
    const padding = (el) => { const r = el.getBoundingClientRect(), s = getComputedStyle(el); return { l: r.left + parseFloat(s.borderLeftWidth), r: r.right - parseFloat(s.borderRightWidth), t: r.top + parseFloat(s.borderTopWidth), b: r.bottom - parseFloat(s.borderBottomWidth), scrollsY: /auto|scroll/.test(s.overflowY) } }
    const clips = (el) => { const s = getComputedStyle(el); return s.overflowX !== 'visible' || s.overflowY !== 'visible' }
    const ellipsis = (el) => { const s = getComputedStyle(el); return s.textOverflow === 'ellipsis' && s.overflowX !== 'visible' && s.whiteSpace === 'nowrap' }
    const name = (el) => el.tagName.toLowerCase() + (el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\\s+/).join('.') : '')
    const bad = [], scrolls = []; let texts = 0
    const check = (box, lim, at, text, why, vertical) => {
      if (box.l < lim.l - E || box.r > lim.r + E) bad.push({ at, text, why: why + ' x ' + box.l.toFixed(1) + '..' + box.r.toFixed(1) + ' outside ' + lim.l.toFixed(1) + '..' + lim.r.toFixed(1) })
      else if (vertical && !lim.scrollsY && (box.t < lim.t - E - 2 || box.b > lim.b + E + 2)) bad.push({ at, text, why: why + ' y ' + box.t.toFixed(1) + '..' + box.b.toFixed(1) + ' outside ' + lim.t.toFixed(1) + '..' + lim.b.toFixed(1) })
    }
    const containers = [...document.querySelectorAll('.rp-card, .rp-detail, .rp-dg, .rp-pop, .rp-strip, .rp-top, .rp-rows')]
    for (const c of containers) {
      const strip = c.classList.contains('rp-strip'), lim = content(c), at = name(c).slice(0, 40)
      const walker = document.createTreeWalker(c, NodeFilter.SHOW_TEXT)
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if (!n.textContent.trim()) continue
        const own = n.parentElement.closest('.rp-card, .rp-detail, .rp-dg, .rp-pop, .rp-strip, .rp-top, .rp-rows')
        if (own !== c) continue
        const s = getComputedStyle(n.parentElement); if (s.display === 'none' || s.visibility === 'hidden') continue
        const text = n.textContent.trim().slice(0, 28)
        const rg = document.createRange(); rg.selectNodeContents(n)
        const rects = [...rg.getClientRects()].filter(r => r.width > 0 && r.height > 0)
        if (!rects.length) continue
        // The status-bar strip wraps WHOLE items out of sight by design; an item on a hidden line is not text cut in half.
        if (strip && rects.every(r => r.top >= c.getBoundingClientRect().bottom - 1)) continue
        texts++
        // Text squeezed into a sliver (one letter per line) is inside its card and just as unreadable.
        if (n.textContent.trim().length > 6 && rects.length > 3 && rects.every(r => r.width < 16)) bad.push({ at, text, why: 'one letter per line: ' + rects.length + ' lines, none wider than 16 px' })
        const chain = []; for (let e = n.parentElement; e && e !== c; e = e.parentElement) chain.push(e)
        const dots = chain.find(ellipsis)
        if (dots) {
          // A one-line label that ends in "…": the label's own box must be inside, and nothing above it may cut it.
          const r = dots.getBoundingClientRect(), box = { l: r.left, r: r.right, t: r.top, b: r.bottom }
          check(box, lim, at, text, 'ellipsis box ' + name(dots), !strip)
          for (const a of chain.slice(chain.indexOf(dots) + 1)) if (clips(a)) check(box, padding(a), at, text, 'ellipsis box cut by ' + name(a), false)
          continue
        }
        for (const r of rects) {
          const box = { l: r.left, r: r.right, t: r.top, b: r.bottom }
          check(box, lim, at, text, 'text', !strip)
          for (const a of chain) if (clips(a)) check(box, padding(a), at, text, 'cut by ' + name(a), !strip)
        }
      }
    }
    for (const el of document.querySelectorAll('.rp-main, .rp-detail, .rp-card, .rp-card *, .rp-pop, .rp-dg')) if (el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).textOverflow !== 'ellipsis') scrolls.push(name(el) + ' ' + el.scrollWidth + '>' + el.clientWidth)
    const lines = (el) => { const rg = document.createRange(); rg.selectNodeContents(el); return new Set([...rg.getClientRects()].filter(r => r.width > 0).map(r => Math.round(r.top))).size }
    const cards = [...document.querySelectorAll('.rp-feed .rp-card')].map(card => {
      const feed = card.closest('.rp-feed'), cols = getComputedStyle(feed).gridTemplateColumns.split(' ').map(parseFloat)
      const rows = [...card.querySelectorAll('.rp-table tr')]
      return { id: card.getAttribute('aria-label').slice(0, 24), w: +card.getBoundingClientRect().width.toFixed(1), col: cols[0],
        labels: rows.map(tr => ({ x: +tr.children[0].getBoundingClientRect().left.toFixed(1), lines: lines(tr.children[0]) })), valueLines: rows.map(tr => lines(tr.children[1])) }
    })
    const st = document.querySelector('.rp-strip'), first = st && st.querySelector('.rp-strip-item')
    return { bad, scrolls, texts, cards, strip: st ? { firstVisible: !!first && first.getBoundingClientRect().top < st.getBoundingClientRect().bottom - 1 && first.getBoundingClientRect().right <= st.getBoundingClientRect().right + 1 } : null }
  })
  if (input.shot) await page.screenshot({ path: input.shot, fullPage: false })
  return out`

afterEach(() => { cleanup() })

describe.skipIf(!chromiumBinary).each([
  { mode: 'public', flags: {} },
  { mode: 'founder', flags: { founderTools: true, agentGraphs: true, officialProviderMarks: true } },
])('406 a report never runs out of its card ($mode flags, Chromium)', ({ mode, flags }) => {
  const measured: Record<string, Record<string, Measured>> = {}

  beforeAll(async () => {
    vi.resetModules()
    vi.doMock('../../../shared/feature-flags', async (orig) => { const m = await orig<typeof import('../../../shared/feature-flags')>(); return { ...m, FEATURES: { ...m.FEATURES, ...flags } } })
    let arrive: ((e: ReportArrival) => void) | null = null
    ;(window as unknown as { workspace: Record<string, unknown> }).workspace = {
      reports: {
        list: vi.fn(async () => ({ reports: REPORTS, rules: {} })), get: vi.fn(async () => ({ report: null })), seen: vi.fn(async () => ({ ok: true })),
        setRule: vi.fn(async () => ({ ok: true, rules: {} })), release: vi.fn(async () => ({ ok: true })),
        onUpdated: vi.fn(() => () => {}), onRules: vi.fn(() => () => {}), onArrival: vi.fn((cb: (e: ReportArrival) => void) => { arrive = cb; return () => {} }),
      },
    }
    const { reportsStore } = await import('../../stores/reports')
    const { getView } = await import('../../views/registry')
    await import('../../views/Reports')
    const { ArrivalLane } = await import('./ArrivalLane')
    const { ReportStrip } = await import('./ReportStrip')
    reportsStore.reset(); reportsStore.merge(REPORTS)
    const settle = () => act(async () => { await new Promise(r => setTimeout(r, 20)) })

    const html: Record<string, string> = {}
    const View = getView('reports')!.component
    // Each report selected once, so the opened report (the detail pane) is measured for every shape.
    for (const [i, r] of REPORTS.entries()) {
      const v = render(<View state={{ projectId: null }} visible tabId="t" paneId="p" {...({} as object)} />)
      await settle()
      if (i > 0) { fireEvent.click(v.container.querySelector(`.rp-feed .rp-card[aria-label*="${r.buckets[0].revisions[0].title.slice(0, 12)}"]`)!); await settle() }
      html[`view, ${r.id} open`] = `<div style="height:100vh">${v.container.innerHTML}</div>`
      v.unmount()
    }
    for (const r of REPORTS) {
      const a = render(<ArrivalLane />)
      const revision = r.buckets[0].revisions[r.buckets[0].revisions.length - 1]
      act(() => arrive!({ reportId: r.id, projectId: r.projectId, projectName: r.projectName, name: r.name, revision, delta: { vsPrev: null, vsMean7: null, prevValue: null, mean7: null } }))
      html[`arrival, ${r.id}`] = a.container.innerHTML
      a.unmount()
    }
    {
      const a = render(<ArrivalLane />)
      act(() => { for (const r of REPORTS) arrive!({ reportId: r.id, projectId: r.projectId, projectName: r.projectName, name: r.name, revision: r.buckets[0].revisions[0], delta: { vsPrev: null, vsMean7: null, prevValue: null, mean7: null } }) })
      html['arrival, burst of 4'] = a.container.innerHTML
      a.unmount()
    }
    {
      const s = render(<ReportStrip />)
      await settle()
      fireEvent.click(s.container.querySelector('.rp-strip')!)
      await settle()
      html['status-bar strip and its popover'] = `<footer style="position:fixed;left:0;right:0;bottom:0;height:28px;display:flex;align-items:center;padding:0 8px;min-width:0">${s.container.innerHTML}</footer>`
      s.unmount()
    }
    vi.doUnmock('../../../shared/feature-flags')

    const css = await appCss(Object.values(html).join(''))
    const theme = process.env.HW406_THEME ?? 'dark'
    const doc = (body: string) => `<!doctype html><html data-theme="${theme}"><head><style>${css}</style></head><body style="margin:0;background:rgb(var(--bg));color:rgb(var(--fg));font-family:system-ui">${body}</body></html>`
    const shots = process.env.HW406_SHOTS
    const inputs = WIDTHS.flatMap(w => Object.entries(html).map(([surface, body]) => ({ width: w.width, height: 900, at: w.name, surface, html: doc(w.pane ? body.replace('<div style="height:100vh">', `<div style="height:100vh;width:${w.pane}px">`) : body), shot: shots ? `${shots}/${mode}-${theme}-${w.pane ? `${w.width}-pane${w.pane}` : w.width}-${surface.replace(/[^a-z0-9]+/gi, '-')}.png` : null })))
    const results = inChromium<Measured>(inputs, MEASURE)
    inputs.forEach((inp, i) => { (measured[inp.at] ??= {})[inp.surface] = results[i] })
    if (process.env.HW406_OUTPUT) writeFileSync(`${process.env.HW406_OUTPUT}.${mode}.json`, JSON.stringify(measured, null, 1))
  }, 170000)

  const each = (f: (m: Measured, at: string) => void) => {
    expect(Object.keys(measured)).toEqual(WIDTHS.map(w => w.name))
    for (const [w, surfaces] of Object.entries(measured)) { expect(Object.keys(surfaces).length).toBe(10); for (const [s, m] of Object.entries(surfaces)) f(m, `${w} · ${s}`) }
  }

  it('no text box extends past its card, detail pane, digest tile, popover or strip, and no ancestor cuts it', () => each((m, at) => {
    expect(m.texts, `${at}: text was measured`).toBeGreaterThan(2)
    expect(m.bad.map(b => `${b.at} "${b.text}" ${b.why}`), at).toEqual([])
  }))

  it('nothing in a card, the feed or the detail pane scrolls sideways', () => each((m, at) => {
    expect(m.scrolls, at).toEqual([])
  }))

  it('a card fills its column; in its rows the labels stay on one line on one edge and long values wrap', () => each((m, at) => {
    if (!at.includes('view,')) return
    expect(m.cards.length, at).toBe(REPORTS.length)
    for (const c of m.cards) {
      expect(Math.abs(c.w - c.col), `${at}: card ${c.id} is ${c.w} in a ${c.col} column`).toBeLessThanOrEqual(1)
      expect(c.w, `${at}: card ${c.id} keeps a readable width`).toBeGreaterThanOrEqual(300)
    }
    const founder = m.cards.find(c => c.id.startsWith('Hormesis'))!
    expect(founder.labels).toHaveLength(8)
    expect(new Set(founder.labels.map(l => l.x)).size, `${at}: one label edge`).toBe(1)
    for (const l of founder.labels) expect(l.lines, `${at}: a short label stays on one line`).toBe(1)
    if (founder.w < 420) expect(Math.max(...founder.valueLines), `${at}: long values wrap in a ${founder.w} px card`).toBeGreaterThan(1)
  }))

  it('the status-bar strip keeps its first highlight on screen, inside the bar', () => each((m, at) => {
    if (!at.includes('strip')) return
    expect(m.strip?.firstVisible, at).toBe(true)
  }))
})
