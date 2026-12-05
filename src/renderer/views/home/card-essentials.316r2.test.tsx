/** 316 r2 (founder, 4 Oct). Two screenshots:
 *  - release265: his card row read glyph · Needs you · 1h · ▣ 2 · [! 1 task] · ⧗ 1 · ✋ 1, and the ⧗ pill ran over the tasks chip.
 *  - release267, 12:10: below the 70 % switch the HW PM card was "only a dot and the name".
 *  "Zooming out it shouldn't lose the icons and the info." He picked "A · scaled card" on judge 316-compact-essentials:
 *  the card is one picture at every zoom. Below 70 % its layout is frozen and scaled, with no compact row swapped in. No
 *  element is dropped to make room for text that grew: the status text steps down instead (HomeActivityMap `kState`).
 *
 *  Geometry: that exact row on a lead, the PM lead and a worker, rendered by the real map in jsdom and measured in headless
 *  Chromium with the app's CSS at 100 / 85 / 70 / 60 / 50 %. Every row element is in the no-overlap check: the "!" tasks chip
 *  (`.home-tasks-chip` / `.home-compact-tasks`), the work badge, and both SVG pills.
 *  On release267 this fails: the tasks chip, the work badge and "1h" drop above 70 %, and below it the card is a bare row. */
import { cleanup, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { HomeActivityMap } from '../HomeActivityMap'
import { HOME_LAYOUT_KEY } from '../home-layout'
import { notificationCenter } from '../../stores/notificationCenter'
import { __setSurfaceCountsForTest } from '../../components/surfaces/SurfacesHost'
import { appCss, chromiumBinary, inChromium } from './chromium-page.testutil'
import { NAME_MIN_CHARS } from './card-row-fit'
import { cardTextK, statusMinScale } from './card-zoom'
import { TASK_STATE_WORD } from '../home-task-rows'

const NOW = 1_800_000_000_000, H = 3_600_000
const agent = (projectId: string, projectName: string, paneId: string, title: string, group: string, state: string) =>
  ({ projectId, projectName, paneId, sessionId: `s-${paneId}`, tabId: `t-${paneId}`, title, group, state, lastOutputAt: NOW - H })
const TARGETS = [
  agent('bb', 'BirdBite', 'lead', 'BirdBite BigLead', 'Lead', 'blocked'),
  agent('hw', 'HormesisWorkspace', 'pm', 'Hormesis Workspace PM', 'Lead', 'blocked'),
  agent('hw', 'HormesisWorkspace', 'worker', 'Grace J. — Agent', 'Lanes', 'blocked'),
]
// Each target X is blocked at an approval (✋ 1, "Needs you"). It has two hand-offs TO it (▣ 2 open in Work) and one FROM it to a
// helper who asks the human a question: that is X's hosted task in Needs you (the "!" chip), and X's ⧗ 1.
const helpers = TARGETS.flatMap(x => ['a', 'b', 'y'].map(k => agent(x.projectId, x.projectName, `${x.paneId}-${k}`, `${x.title.split(' ')[0]} helper ${k}`, 'Helpers', k === 'y' ? 'awaiting' : 'working')))
// 316 r3 (Timo Y., VERDICT-r2 Fix 1): "Needs you · approve" with only its ✋ — a short detail and room to spare, in a project
// of its own. On release268 the search demanded the detail too, so this row never got past the floor.
const ROOMY = { ...agent('rm', 'Roomy', 'roomy', 'Ida C. — Agent', 'Lanes', 'blocked'), lastOutputAt: NOW - 5_000 }
const agents = [...TARGETS, ...helpers, ROOMY]
const who = (a: typeof agents[number]) => ({ sessionId: a.sessionId, paneId: a.paneId, tabId: a.tabId, projectId: a.projectId, title: a.title, cwd: '/w' })
const byId = (id: string) => agents.find(a => a.paneId === id)!
const rc = (id: string, s: string, t: string) => ({ id, kind: 'delegation', status: 'delivered', source: who(byId(s)), target: who(byId(t)), text: `Wire the export menu ${id.slice(-1)}`, at: NOW - H, updatedAt: NOW - H, truncated: false })
const receipts = TARGETS.flatMap(x => [rc(`${x.paneId}-in-a`, `${x.paneId}-a`, x.paneId), rc(`${x.paneId}-in-b`, `${x.paneId}-b`, x.paneId), rc(`${x.paneId}-out`, x.paneId, `${x.paneId}-y`)])

const worlds: Record<string, { x: number; y: number }> = {}
function markupAt(zoom: number, vx = 0, vy = 0): string {
  localStorage.clear()
  localStorage.setItem(HOME_LAYOUT_KEY, JSON.stringify({ version: 1, positions: {}, viewport: { x: vx, y: vy, zoom } }))
  __setSurfaceCountsForTest({ total: {}, unseen: {} })
  notificationCenter.reset()
  for (const x of TARGETS) notificationCenter.record({ id: `ask-${x.paneId}`, attentionKey: `ask-${x.paneId}`, severity: 'warn', title: 'Question', detail: 'Which branch?', createdAt: NOW - H, pending: true,
    intendedResponder: { kind: 'human' }, agentNotice: { paneId: `${x.paneId}-y` } } as never)
  // 416: X's ✋ is its own approval, a real permission notice as main records it (a pane's blocked state alone is no hand).
  for (const x of [...TARGETS, ROOMY]) notificationCenter.record({ id: `perm-${x.paneId}`, attentionKey: `perm-${x.paneId}`, severity: 'warn', title: 'Approve: npm test', detail: 'npm test', createdAt: NOW - H, pending: true,
    source: { paneId: x.paneId, tabId: x.tabId, domainId: x.projectId }, intendedResponder: { kind: 'human', basis: 'permission', reason: 'tool approval' },
    agentNotice: { kind: 'permission', paneId: x.paneId, sessionId: x.sessionId } } as never)
  render(<HomeActivityMap runs={[]} agents={agents as never} receipts={receipts as never} recent={{}} now={NOW} query="" onAgent={vi.fn()} onRun={vi.fn()} onInspect={vi.fn()} />)
  const html = screen.getByLabelText('Workspace activity map').closest('.home-arrange')?.outerHTML ?? document.body.innerHTML
  for (const t of document.querySelectorAll('g.home-agent-tile')) { const n = (t.getAttribute('aria-label') ?? '').split(' · ')[0]; worlds[n] = { x: +t.getAttribute('data-world-x')!, y: +t.getAttribute('data-world-y')! } }
  cleanup(); __setSurfaceCountsForTest(null); notificationCenter.reset()
  return html
}

type Card = { name: string; z: number; kState: number; detail: boolean; tier: string | null; compact: number; work: string | null; since: string | null; stateTitle: string; wordPx: number; items: string[]; hits: Array<{ a: string; b: string; gap: number }>; outside: string[]
  essentials: { glyph: boolean; word: string | null; wordClipped: boolean; tasks: string | null; taskGlyph: string | null; human: boolean; agent: boolean }; name_: string; nameClipped: boolean; nameChars: number }

describe.skipIf(!chromiumBinary)('316 r2: the founder row keeps its essentials and nothing touches, 100 % down to 50 %', () => {
  const ZOOMS = [1, .85, .7, .6, .5]
  let cards: Card[] = [], roomy: Card[] = []
  // Rendered once, in the first beforeEach: the setup file installs `window.workspace` per test (beforeEach), not per file.
  beforeEach(async () => {
    if (cards.length) return
    vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
    markupAt(1)
    const jobs = [...TARGETS, ROOMY].flatMap(t => ZOOMS.map(z => ({ z, name: t.title, html: markupAt(z, worlds[t.title].x - 600 / z, worlds[t.title].y - 400 / z) })))
    vi.restoreAllMocks(); vi.unstubAllGlobals()
    const css = await appCss(jobs.map(j => j.html).join('\n'))
    const all = inChromium<Card>(jobs.map(j => ({ ...j, css, width: 1200, height: 800 })), `
      const { z, name, html, css } = input
      await page.setContent('<html data-theme="dark"><head><style>'+css+'</style><style>*,*::before,*::after{animation:none!important;transition:none!important}.home-map-shell{height:800px}</style></head><body style="margin:0;background:rgb(var(--bg))"><div style="width:1200px;height:800px;position:relative">'+html+'</div></body></html>')
      await page.evaluate(() => document.fonts.ready)
      return await page.evaluate(({ z, name }) => {
        const tile = [...document.querySelectorAll('g.home-agent-tile')].find(t => (t.getAttribute('aria-label') || '').startsWith(name + ' ·'))
        const vis = e => { if (!e) return false; const s = getComputedStyle(e), q = e.getBoundingClientRect(); return s.display !== 'none' && s.visibility !== 'hidden' && !e.closest('.sr-only') && q.width > .5 && q.height > .5 }
        const clipped = e => !!e && e.scrollWidth > e.clientWidth + 1
        const cr = tile.querySelector('.home-worker-surface').getBoundingClientRect()
        const items = []
        for (const row of tile.querySelectorAll('.home-card-metadata, .home-tile-content > .home-map-name, .home-tile-subject, .home-tile-state, .home-compact-row'))
          for (const c of row.children) if (vis(c)) items.push({ el: c, t: (c.textContent || c.getAttribute('class') || '').trim().slice(0, 30) })
        for (const g of tile.querySelectorAll('.home-dep-badge, .home-surfaces-badge')) if (vis(g)) items.push({ el: g, t: (g.getAttribute('data-which') || 'surfaces') + ' pill ' + (g.textContent || '').trim().slice(-3) })
        const R = items.map(i => i.el.getBoundingClientRect()), hits = []
        for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) {
          const a = R[i], b = R[j]
          if (Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) <= 1) continue
          if (a.left <= b.left + .5 && a.right >= b.right - .5 && a.top <= b.top && a.bottom >= b.bottom) continue
          if (b.left <= a.left + .5 && b.right >= a.right - .5 && b.top <= a.top && b.bottom >= a.bottom) continue
          const gap = Math.max(b.left - a.right, a.left - b.right)
          if (gap < 1) hits.push({ a: items[i].t, b: items[j].t, gap: +gap.toFixed(1) })
        }
        const outside = items.filter((it, i) => R[i].left < cr.left - .5 || R[i].right > cr.right + .5).map(it => it.t)
        const word = [...tile.querySelectorAll('.home-tile-word')].find(vis)
        const tasks = [...tile.querySelectorAll('.home-tasks-chip')].find(vis)
        const nameEl = [...tile.querySelectorAll('.home-card-name-text')].find(vis)
        const work = [...tile.querySelectorAll('.home-work-badge')].find(vis), since = [...tile.querySelectorAll('.home-tile-since')].find(vis)
        const stateRow = tile.querySelector('.home-tile-state')
        const content = tile.querySelector('.home-tile-content')
        return { name, z, kState: content ? Number(content.style.getPropertyValue('--k-state')) : 0, detail: [...tile.querySelectorAll('.home-tile-what')].some(vis), tier: tile.getAttribute('data-zoom-tier'), compact: tile.querySelectorAll('.home-compact-frame').length, work: work ? work.textContent : null, since: since ? since.textContent : null,
          stateTitle: stateRow ? stateRow.getAttribute('title') || '' : '', wordPx: word ? +(parseFloat(getComputedStyle(word).fontSize) * z).toFixed(2) : 0,
          items: items.map(i => i.el.className && typeof i.el.className === 'string' ? i.el.className.split(' ')[0] : (i.el.getAttribute('class') || '').split(' ')[0]), hits, outside,
          essentials: { glyph: [...tile.querySelectorAll('.home-glyph-inline')].some(vis), word: word ? word.textContent : null, wordClipped: clipped(word),
            tasks: tasks ? tasks.textContent : null, taskGlyph: tasks?.querySelector('.home-task-glyph')?.getAttribute('aria-label') ?? null,
            human: vis(tile.querySelector('.home-dep-badge[data-which="human"]')), agent: vis(tile.querySelector('.home-dep-badge[data-which="agent"]')) },
          name_: nameEl ? nameEl.textContent : '', nameClipped: clipped(nameEl), nameChars: nameEl ? Math.round(nameEl.clientWidth / nameEl.scrollWidth * nameEl.textContent.length) : 0 }
      }, { z, name })`)
    roomy = all.filter(c => c.name === ROOMY.title); cards = all.filter(c => c.name !== ROOMY.title)
  }, 240_000)

  it('the fixture is the founder\'s row, drawn as the full card at every zoom (no compact row swaps in)', () => {
    expect(cards).toHaveLength(TARGETS.length * ZOOMS.length)
    for (const c of cards) expect([c.tier, c.compact], `${c.name} at ${c.z}`).toEqual([null, 0])
    const lead100 = cards.find(c => c.name === 'BirdBite BigLead' && c.z === 1)!
    expect(lead100.essentials.taskGlyph, 'the hosted task is in Needs you (the "!" glyph)').toBe(TASK_STATE_WORD['Needs you'])
  })
  // Order on a full row (PM rulings, 4 Oct; r3 Fix 2): the tasks chip's word and the gaps first, then the text steps down to
  // 9 px, then the age goes (it stays in the status row's tooltip); if a count would still drop, the text steps on down toward
  // its design size. No icon or count is ever dropped (the founder's rule beats the 9 px floor).
  for (const z of ZOOMS) it(`at ${Math.round(z * 100)} %: nothing is dropped but the age; ▣, the tasks chip, ⧗ and ✋ always`, () => {
    for (const c of cards.filter(v => v.z === z)) {
      if (c.since !== '1h') expect(c.stateTitle, `${c.name}: "1h" in the tooltip`).toMatch(/· 1h$/)
      expect(c.work, `${c.name}: ▣ 2 open in Work`).toBe('2')
    }
  })
  it('PM ruling: the state word reads ≥ 9 px down to 70 % on every row that keeps its counts at 9 px; never under its design size; below 70 % it is the 70 % word scaled', () => {
    // The 224-wide worker carrying all seven can't hold its counts at 9 px (VERDICT-r2 Fix 2): it is the one row allowed under the floor.
    for (const c of cards.filter(v => v.z >= .7)) {
      expect(c.wordPx, `${c.name} at ${c.z}: never under design size`).toBeGreaterThanOrEqual(10.4 * c.z - .05)
      if (c.name !== 'Grace J. — Agent') expect(c.wordPx, `${c.name} at ${c.z}`).toBeGreaterThanOrEqual(9 - .05)
    }
    for (const t of TARGETS) {
      const at70 = cards.find(c => c.name === t.title && c.z === .7)!.wordPx
      for (const z of [.6, .5]) expect(cards.find(c => c.name === t.title && c.z === z)!.wordPx, `${t.title} at ${z}`).toBeCloseTo(at70 * z / .7, 1)
    }
  })
  it('below 70 % the row is the 70 % row: the same elements, frozen and scaled (F4)', () => {
    for (const t of TARGETS) {
      const at70 = cards.find(c => c.name === t.title && c.z === .7)!.items
      for (const z of [.6, .5]) expect(cards.find(c => c.name === t.title && c.z === z)!.items, `${t.title} at ${z}`).toEqual(at70)
    }
  })
  for (const z of ZOOMS) it(`at ${Math.round(z * 100)} %: glyph, state word, tasks count and both pills are drawn, whole`, () => {
    for (const c of cards.filter(v => v.z === z)) {
      const e = c.essentials, at = `${c.name} at ${z}`
      expect(e.glyph, `${at}: status glyph`).toBe(true)
      expect(e.word, `${at}: state word`).toBe('Needs you')
      expect(e.wordClipped, `${at}: the state word is cut`).toBe(false)
      expect(e.tasks ?? "(no tasks chip)", `${at}: tasks count`).toMatch(/^1/)
      expect(e.human && e.agent, `${at}: ✋ and ⧗ pills`).toBe(true)
      if (c.nameClipped) expect(c.nameChars, `${at}: the name keeps ${NAME_MIN_CHARS} characters`).toBeGreaterThanOrEqual(NAME_MIN_CHARS)
    }
  })
  for (const z of ZOOMS) it(`at ${Math.round(z * 100)} %: no two row elements (the "!" chip and both pills included) overlap or touch, none leaves its card`, () => {
    for (const c of cards.filter(v => v.z === z)) {
      expect(c.hits, `${c.name}: ${JSON.stringify(c.hits)}`).toEqual([])
      expect(c.outside, `${c.name}: outside its card`).toEqual([])
    }
  })
  // 332 (one card multiplier, `cardTextK`): at 100 % the name already reads ≥ 11 px, so k is 1 there and nothing grows; a row
  // with room takes the card's whole multiplier at every zoom down to 70 %, and the founder-row leads never sit under the floor.
  it('r3 Fix 1 (332): a row with a detail and room takes the card\'s whole text multiplier down to 70 % (--k-state = cardTextK); the founder-row leads hold the floor or more', () => {
    for (const c of roomy.filter(v => v.z >= .7)) expect(c.kState, `${c.name} at ${c.z}`).toBe(cardTextK(c.z))
    for (const c of roomy.filter(v => v.z > .7 && v.z < 1)) expect(c.kState, `${c.name} at ${c.z}: grows above the floor`).toBeGreaterThan(statusMinScale(c.z))
    for (const c of cards.filter(v => v.name !== 'Grace J. — Agent' && v.z >= .7)) expect(c.kState, `${c.name} at ${c.z}`).toBeGreaterThanOrEqual(statusMinScale(c.z))
    expect(roomy.find(c => c.z === .5)!.kState, 'frozen below 70 %').toBe(roomy.find(c => c.z === .7)!.kState)
  })
})
