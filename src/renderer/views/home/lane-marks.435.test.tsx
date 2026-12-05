/** 435 S6 (the founder's pick "Build as shown" on the agent's card beb8f5ad; her ruling B): the map for isolated workers.
 *  - the chip sits in the card's spare band under its rows, as in the approved stills, and adds no height: "isolated ·
 *    <branch>" (a long branch takes a middle ellipsis first), "shared · not a git project", "reviewing <worker>", and
 *    "merged → <base> · <sha7>" on the lead; with no band left it is not drawn;
 *  - PASS or FAIL · r<n> on the worker ↔ reviewer line only, mid-route.
 *  The model is pure (lane-marks.ts); the cards and the line are the real map in jsdom, measured in headless Chromium with
 *  the app's CSS at the founder's width and at phone width. The gate runs this file with public and founder flags. */
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HomeActivityMap } from '../HomeActivityMap'
import { HOME_LAYOUT_KEY } from '../home-layout'
import { lanesStore } from '../../stores/lanes'
import { appCss, chromiumBinary, inChromium } from './chromium-page.testutil'
import { laneChipPx } from './card-row-fit'
import { MERGED_CHIP_MS, isolationChip, laneChipText, laneChipFor, laneVerdictFor, mergedChip, middleEllipsis, reviewingChip } from './lane-marks'
import type { LaneRecord, LaneState } from '../../../shared/lanes'
import type { PaneIsolationRecord } from '../../../shared/pane-isolation'

const NOW = 1_800_000_000_000
const TREE: PaneIsolationRecord = { mode: 'tree', tree: '/t/w1', branch: 'hw/settings-writer', baseBranch: 'main', baseSha: 'a'.repeat(40), main: '/repo', at: NOW - 3_600_000 }
const NOT_GIT: PaneIsolationRecord = { mode: 'shared', reason: 'not-a-repo', why: 'shared: the project is not a git repository', at: NOW - 3_600_000 }
const party = (paneId: string, name: string) => ({ paneId, sessionId: paneId, name })
function lane(state: LaneState, extra: Partial<LaneRecord> = {}): LaneRecord {
  return { id: 'p/settings-writer', project: 'p', release: null, title: 'Settings writer', owner: party('w1', 'Leo K.'), reviewer: party('rv', 'Quill Z.'), integrator: null, lead: party('lead', 'Lena T.'),
    base: '/repo', baseSha: null, brief: '/b.md', state, round: 1, maxRounds: 3, gate: '', gateResult: null, stalled: null, required: [], tokens: { owner: 0, reviewer: 0 },
    artifacts: { patch: null, sha: 'b'.repeat(40), report: null, review: null, branch: { name: 'hw/settings-writer', head: 'b'.repeat(40), main: '/repo', baseBranch: 'main' } },
    events: [], createdAt: NOW - 7_200_000, updatedAt: NOW - 60_000, stateSince: NOW - 60_000, ...extra }
}
// S6 r4: a verdict is only what the reviewer recorded (`artifacts.review` + `reviewVerdict`), as the machine's review step writes it.
const reviewed = (state: LaneState, verdict: 'PASS' | 'FAIL' = state === 'failed' ? 'FAIL' : 'PASS') => ({ ...lane(state).artifacts, review: '/review-r1.md', reviewVerdict: { verdict, round: 1, at: NOW - 120_000 } })
const MERGED = lane('staged', { events: [{ at: NOW - 120_000, kind: 'passed', round: 1, detail: '/review-r1.md' }, { at: NOW - 60_000, kind: 'merged', round: 1 }], artifacts: { ...reviewed('staged'), merged: { commit: '4f2a9c1' + 'd'.repeat(33), into: 'main', at: NOW - 60_000, by: 'lead' } } })
const FAILED = lane('failed', { events: [{ at: NOW - 60_000, kind: 'failed', round: 1, detail: 'round 1: /review-r1.md' }], round: 2, artifacts: reviewed('failed') })

describe('435 S6: the model (lane-marks.ts)', () => {
  it('isolation: the branch for a tree; the reason for a fallback; nothing for a lead, a side role or a pane never asked', () => {
    expect(isolationChip(TREE)).toMatchObject({ tone: 'isolated', text: 'isolated · hw/settings-writer' })
    expect(isolationChip(NOT_GIT)).toMatchObject({ tone: 'shared', text: 'shared · not a git project', full: 'Shared: the project is not a git repository' })
    for (const reason of ['lead', 'side-role', 'not-an-agent', 'not-requested'] as const) expect(isolationChip({ mode: 'shared', reason, why: 'x', at: 1 })).toBeNull()
    expect(isolationChip(undefined)).toBeNull()
  })
  it('reviewing: the worker whose delivery waits on this reviewer, or whose FAIL is being fixed, "+N" for more; none once passed', () => {
    expect(reviewingChip('rv', [lane('delivered')])?.text).toBe('reviewing Leo K.')
    expect(reviewingChip('rv', [lane('reviewing'), lane('delivered', { id: 'p/b', owner: party('w2', 'Ana C.'), stateSince: NOW })])?.text).toBe('reviewing Leo K. +1')
    expect(reviewingChip('rv', [lane('failed')])?.text, 'the approved FAIL still').toBe('reviewing Leo K.')
    expect(reviewingChip('rv', [lane('passed'), lane('staged')])).toBeNull()
    expect(reviewingChip('w1', [lane('delivered')])).toBeNull()
  })
  it('merged: on the lead\'s card, with the base and the short sha, for MERGED_CHIP_MS', () => {
    expect(mergedChip('lead', [MERGED], NOW)?.text).toBe('merged → main · 4f2a9c1')
    expect(mergedChip('lead', [MERGED], NOW + MERGED_CHIP_MS)).toBeNull()
    expect(mergedChip('w1', [MERGED], NOW)).toBeNull()
  })
  it('one chip per card: merged, then reviewing, then the pane\'s own isolation', () => {
    expect(laneChipFor({ paneId: 'lead', isolation: null }, [MERGED], NOW)?.tone).toBe('merged')
    expect(laneChipFor({ paneId: 'rv', isolation: TREE }, [lane('delivered')], NOW)?.tone).toBe('reviewing')
    expect(laneChipFor({ paneId: 'rv', isolation: TREE }, [], NOW)?.tone).toBe('isolated')
  })
  it('the verdict on the owner ↔ reviewer line (either direction): FAIL with its round while fixing, PASS once passed and merged; nothing in review or for another pair', () => {
    expect(laneVerdictFor('w1', 'rv', [FAILED])).toMatchObject({ kind: 'fail', round: 1, text: 'FAIL · r1' })
    expect(laneVerdictFor('rv', 'w1', [lane('passed', { events: [{ at: NOW, kind: 'passed', round: 1 }], artifacts: reviewed('passed') })])).toMatchObject({ kind: 'pass', text: 'PASS' })
    expect(laneVerdictFor('w1', 'rv', [MERGED])?.kind).toBe('pass')
    expect(laneVerdictFor('w1', 'rv', [lane('delivered', { round: 2 })])).toBeNull()
    expect(laneVerdictFor('w1', 'lead', [FAILED])).toBeNull()
  })
  it('S6 r3: no reviewer verdict without a recorded review: a merge-check (rebase) failure, a PASS failed by a red gate, a passed lane with no review', () => {
    const rebase = lane('failed', { events: [{ at: NOW, kind: 'failed', round: 1, detail: 'patch does not apply (round 1, no review round spent)' }] })
    expect(laneVerdictFor('w1', 'rv', [rebase])).toBeNull()
    const redGate = lane('failed', { events: [{ at: NOW, kind: 'failed', round: 1, detail: 'PASS verdict on a red gate → failed (gate)' }], artifacts: reviewed('failed', 'PASS') })
    expect(laneVerdictFor('w1', 'rv', [redGate])).toBeNull()
    expect(laneVerdictFor('w1', 'rv', [lane('passed', { events: [{ at: NOW, kind: 'passed', round: 1 }] })])).toBeNull()
  })
  it('S6 r4: the mark is the reviewer\'s own record: a PASS then a merge conflict or a founder rejection clears it (never FAIL); a FAIL stands until the next delivery', () => {
    const after = lane('failed', { rebase: { count: 1, base: '/repo', round: 1 }, events: [{ at: NOW, kind: 'failed', round: 1, detail: 'round 1: /review-r1.md' }], artifacts: reviewed('failed', 'PASS') })
    expect(laneVerdictFor('w1', 'rv', [after]), 'a failed state and a generic failed event do not make a FAIL').toBeNull()
    expect(laneVerdictFor('w1', 'rv', [lane('working', { artifacts: reviewed('working', 'FAIL') })])).toMatchObject({ kind: 'fail', text: 'FAIL · r1' })
    expect(laneVerdictFor('w1', 'rv', [lane('failed', { artifacts: { ...lane('failed').artifacts, review: '/review-r1.md' } })]), 'a record from before r4 has no verdict: no mark').toBeNull()
  })
  it('the budgeted row fits a branch whole or shortens its middle; too little width drops it', () => {
    const chip = isolationChip(TREE)!
    expect(laneChipText(chip, 300)).toBe('isolated · hw/settings-writer')
    const short = laneChipText(chip, 150)!
    expect(short).toContain('…')
    expect(laneChipPx(short)).toBeLessThanOrEqual(150)
    expect(middleEllipsis('hw/settings-writer', 14)).toBe('hw/settings-w…r')
    expect(laneChipText(chip, 60)).toBeNull()
    expect(laneChipText(isolationChip(NOT_GIT)!, 120)).toBeNull()
  })
})

// ── the real map ──────────────────────────────────────────────────────────────────────────────────────────────────

const a = (paneId: string, title: string, group: string, state: string, extra: Record<string, unknown> = {}) =>
  ({ paneId, sessionId: paneId, tabId: `t-${paneId}`, title, group, projectId: 'p', projectName: 'HormesisWorkspace', state, lastOutputAt: NOW - 300_000, ...extra })
const AGENTS = (branch = TREE) => [
  a('lead', 'Lena T. · lead', 'Lead', 'idle'),
  a('w1', 'Leo K. · settings writer', 'Backend', 'idle', { isolation: branch }),
  a('w2', 'Ana C. · docs pass', 'Backend', 'working', { isolation: NOT_GIT }),
  a('rv', 'Quill Z. · reviewer', 'Testing', 'idle'),
]
const who = (x: ReturnType<typeof a>) => ({ sessionId: x.sessionId, paneId: x.paneId, tabId: x.tabId, projectId: 'p', title: x.title, cwd: '/w' })
const RECEIPTS = (agents: ReturnType<typeof a>[]) => {
  const r = (id: string, s: number, t: number, kind: string) => ({ id, kind, status: 'delivered', source: who(agents[s]), target: who(agents[t]), text: id, at: NOW - 600_000, updatedAt: NOW - 300_000, truncated: false })
  return [r('brief-w1', 0, 1, 'delegation'), r('brief-w2', 0, 2, 'delegation'), r('review-w1', 1, 3, 'review'), r('note-1', 3, 1, 'message'), r('note-2', 1, 3, 'message')]
}
const STATES: Record<string, LaneRecord[]> = { none: [], review: [lane('delivered')], pass: [MERGED], fail: [FAILED] }

type Seen = { chips: Record<string, string>; heights: Record<string, string>; verdicts: Array<{ kind: string; text: string }>; html: string }
function mapAt(state: keyof typeof STATES, agents = AGENTS(), vx = 0, vy = 0, zoom = 1): Seen {
  localStorage.clear()
  localStorage.setItem(HOME_LAYOUT_KEY, JSON.stringify({ version: 1, positions: {}, viewport: { x: vx, y: vy, zoom } }))
  lanesStore.__set(STATES[state])
  render(<HomeActivityMap runs={[]} agents={agents as never} receipts={RECEIPTS(agents) as never} recent={{}} now={NOW} query="" onAgent={vi.fn()} onRun={vi.fn()} onInspect={vi.fn()} />)
  const tiles = [...document.querySelectorAll('g.home-agent-tile[data-home-agent]')]
  const nameOf = (t: Element) => (t.getAttribute('aria-label') ?? '').split(' · ')[0]
  const out: Seen = {
    chips: Object.fromEntries(tiles.flatMap(t => { const c = t.querySelector('.home-lane-chip-row .home-lane-chip'); return c ? [[nameOf(t), c.textContent ?? '']] : [] })),
    heights: Object.fromEntries(tiles.map(t => [nameOf(t), t.getAttribute('data-world-h') ?? ''])),
    verdicts: [...document.querySelectorAll('.home-lane-verdict')].map(v => ({ kind: v.getAttribute('data-verdict') ?? '', text: v.querySelector('text')?.textContent ?? '' })),
    html: screen.getByLabelText('Workspace activity map').closest('.home-arrange')?.outerHTML ?? document.body.innerHTML,
  }
  cleanup(); lanesStore.__set([])
  return out
}

describe('435 S6: on the real map', () => {
  beforeEach(() => { vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} }); vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null) })
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

  it('review pending: the worker is isolated, the fallback says why, the reviewer says whom it reviews; no verdict yet', () => {
    const s = mapAt('review')
    expect(s.chips).toEqual({ 'Leo K.': 'isolated · hw/settings-writer', 'Ana C.': 'shared · not a git project', 'Quill Z.': 'reviewing Leo K.' })
    expect(s.verdicts).toEqual([])
  })
  it('PASS, then merged: a green PASS on the worker ↔ reviewer line, "merged → main · 4f2a9c1" on the lead\'s card', () => {
    const s = mapAt('pass')
    expect(s.verdicts).toEqual([{ kind: 'pass', text: 'PASS' }])
    expect(s.chips).toEqual({ 'Lena T.': 'merged → main · 4f2a9c1', 'Leo K.': 'isolated · hw/settings-writer', 'Ana C.': 'shared · not a git project' })
  })
  it('FAIL, round 1: a red FAIL · r1 on that line only', () => {
    const s = mapAt('fail')
    expect(s.verdicts).toEqual([{ kind: 'fail', text: 'FAIL · r1' }])
    expect(s.chips).toEqual({ 'Leo K.': 'isolated · hw/settings-writer', 'Ana C.': 'shared · not a git project', 'Quill Z.': 'reviewing Leo K.' })
  })
  it('471: the chip owns a budgeted row and the painted height grows to contain it', () => {
    const bare = mapAt('none', AGENTS().map(x => ({ ...x, isolation: undefined })))
    const chips = mapAt('review')
    expect(bare.heights['Leo K.']).toBe('64')
    expect(chips.heights['Leo K.']).toBe('96')
    expect(chips.heights['Ana C.']).toBe('96')
    expect(chips.heights['Quill Z.']).toBe('96')
  })
  it('a branch too long for the band is shortened in the middle, and the full name is the tooltip', () => {
    const long: PaneIsolationRecord = { ...TREE, branch: `hw/${'very-long-branch-name-'.repeat(4)}x` }
    const s = mapAt('none', AGENTS(long))
    expect(s.chips['Leo K.']).toMatch(/^isolated · hw\/very.*….{0,3}x$/)
    expect(s.html).toContain(`title="Isolated: works in its own tree on ${long.branch}, branched from main"`)
  })
})

type Geo = { width: number; name: string; chip: { left: number; right: number; top: number; bottom: number } | null; card: { left: number; right: number; top: number; bottom: number }; row: { top: number; bottom: number }; hits: string[]; verdict: { x: number; y: number } | null; verdictOnPath: number | null }
describe.skipIf(!chromiumBinary)('435 S6: geometry with the app\'s CSS, at the founder\'s width and at phone width', () => {
  let geo: Geo[] = []
  beforeEach(async () => {
    if (geo.length) return
    vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
    const jobs = [{ state: 'review', width: 1280 }, { state: 'pass', width: 1280 }, { state: 'fail', width: 1280 }, { state: 'review', width: 390 }, { state: 'fail', width: 390 }]
      .map(j => ({ ...j, html: mapAt(j.state as keyof typeof STATES).html }))
    vi.restoreAllMocks(); vi.unstubAllGlobals()
    const css = await appCss(jobs.map(j => j.html).join('\n'))
    geo = inChromium<Geo>(jobs.map(j => ({ ...j, css, height: 760 })), `
      const { html, css, width } = input
      await page.setContent('<html data-theme="dark"><head><style>'+css+'</style><style>*,*::before,*::after{animation:none!important;transition:none!important}.home-map-shell{height:760px}</style></head><body style="margin:0;background:rgb(var(--bg))"><div style="width:'+width+'px;height:760px;position:relative">'+html+'</div></body></html>')
      await page.evaluate(() => document.fonts.ready)
      return await page.evaluate((width) => {
        const box = r => ({ left: r.left, right: r.right, top: r.top, bottom: r.bottom })
        const out = []
        const verdict = document.querySelector('.home-lane-verdict circle')
        const vr = verdict ? verdict.getBoundingClientRect() : null
        const vc = vr ? { x: vr.left + vr.width / 2, y: vr.top + vr.height / 2 } : null
        let onPath = null
        if (vc) for (const p of document.querySelectorAll('path.home-map-link')) {
          const len = p.getTotalLength?.(), M = p.getScreenCTM(); if (!len || !M) continue
          for (let t = 0; t <= len; t += len / 200) { const q = p.getPointAtLength(t); const d = Math.hypot(q.x * M.a + q.y * M.c + M.e - vc.x, q.x * M.b + q.y * M.d + M.f - vc.y); onPath = onPath === null ? d : Math.min(onPath, d) }
        }
        for (const t of document.querySelectorAll('g.home-agent-tile[data-home-agent]')) {
          const name = (t.getAttribute('aria-label') || '').split(' · ')[0]
          const row = t.querySelector('.home-tile-state'), chip = t.querySelector('.home-lane-chip-row .home-lane-chip')
          const card = t.querySelector('.home-worker-surface').getBoundingClientRect()
          const hits = []
          if (chip) for (const c of [...t.querySelectorAll('.home-tile-content *, .home-dep-badge, .home-surfaces-badge, .home-card-more')]) {
            if (c === chip || c.contains(chip) || chip.contains(c)) continue
            const a = chip.getBoundingClientRect(), b = c.getBoundingClientRect(); if (b.width < .5 || b.height < .5) continue
            if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > .5 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > .5) hits.push((c.textContent || c.getAttribute('class') || '').trim().slice(0, 24))
          }
          out.push({ width, name, chip: chip ? box(chip.getBoundingClientRect()) : null, card: box(card), row: box(row.getBoundingClientRect()), hits, verdict: vc, verdictOnPath: onPath })
        }
        return out
      }, width)`).flat() as unknown as Geo[]
  }, 240_000)

  it('at both widths every chip sits inside its card, under its status row, touching nothing', () => {
    expect(geo.filter(g => g.chip).length).toBeGreaterThan(0)
    for (const g of geo.filter(x => x.chip)) {
      const c = g.chip!
      expect(c.left, `${g.name} @${g.width}`).toBeGreaterThanOrEqual(g.card.left - .5)
      expect(c.right, `${g.name} @${g.width}`).toBeLessThanOrEqual(g.card.right + .5)
      expect(c.top, `${g.name} @${g.width}: under the row`).toBeGreaterThanOrEqual(g.row.bottom - .5)
      expect(c.bottom, `${g.name} @${g.width}: inside the card`).toBeLessThanOrEqual(g.card.bottom + .5)
      expect(g.hits, `${g.name} @${g.width}`).toEqual([])
    }
  })
  it('the verdict sits on a drawn line, at both widths', () => {
    const marks = geo.filter(g => g.verdict)
    expect(marks.length).toBeGreaterThan(0)
    for (const g of marks) expect(g.verdictOnPath!, `@${g.width}`).toBeLessThan(2)
  })
})
