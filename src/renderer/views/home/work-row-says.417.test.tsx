/** 417 (founder, 11 Oct, founder-11oct-done-today.png: "work sometimes doesn't provide real info about what the work was").
 *  His Done-today list, as recorded: (1) a title that is the sender's name ("PM Roboshop"); (2) titles that are a lane
 *  folder ("397b · resurrected closing records", "399 · work only"); (3) graph steps titled by the node id and the first
 *  words of a long brief; (4) "Agent 220b2340" for a finished step; (5) "Done" on every row, with no outcome.
 *
 *  Fixtures are shaped like the recorded hand-offs and graph runs behind that picture (texts shortened, names kept). The
 *  rows go through the real `workRows`; the real `WorkPanel` is laid out in headless Chromium with the app's CSS. */
import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { appCss, chromiumBinary, inChromium } from './chromium-page.testutil'
import { workRows, type WorkRow } from '../home-work-model'
import type { AgentInteraction } from '../../../shared/agent-interactions'
import type { GraphRunView } from '../graph-model'
import { workStateWord } from '../../components/workpanel/work-panel-model'

/** The words of the PM's ruling (work-panel-model.ts `PANE_CLOSED_NO_RESULT`), spelled out: this file imports nothing the
 *  base lacks, so on the base it fails on what the rows SAY. The helpers' own cases are in work-row-words.417.test.ts. */
const PANE_CLOSED_NO_RESULT = 'Pane closed, no result recorded'
import { WorkPanel } from '../../components/workpanel/WorkPanel'

const NOW = new Date(2026, 9, 11, 8, 10).getTime(), MIN = 60_000
const BRIEF = {
  roboshop: 'PM Roboshop: final independent review, local only, nothing is pushed. Worktree /private/tmp/roboshop-release-2026-10-09, branch release/2026-10-09.\nReview two things since your last PASS:\n1. Commit 450549e',
  r397b: 'From Lena T.: 397 r4 is staged for RC2, thank you. 397b r2 is ready: tmp/next191/397b-resurrected-closing-records/r2/397b-r2.patch, a 2-file delta on the staged RC2 tree /private/tmp/hw-290-release (= 289 + 407 + 397 r4), sha256 2f961cb6e26aef8f03e63048e17f85e021972d4b4d931dbaa5bf2d434eacfe5e; r2/delta-on-r1.patch; r2/DELIVERY.md. Your two points: (1) unknown ask times are skipped',
  r399: 'From Lena T.: 401 r2 shipped in RC1 (release289), thank you. A review for RC2, lane 399 r2 (Tasks drawer scoped to what was opened): read and follow /Users/somebody/Work/HormesisWorkspace/tmp/next191/399-work-only/r2/REVIEW-codex-brief.txt',
  r399r3: 'From Lena T.: 399 r3 is ready: tmp/next191/399-work-only/r3/399-r3.patch, sha256 13c23af77d2b78bbfee0ba614ccfb065a8d19896d3b30e003b99c0116cb7c731, the same 6 files (base 288); r3/DELIVERY.md.',
  study: 'From Lena T.: 399 r3 is staged for RC2, thank you. A different kind of request, from the founder himself: he wants an independent view on launching Workspace as open source. Read and follow /Users/somebody/Work/HormesisWorkspace/tmp/release-10oct/open-source/CODEX-BRIEF.txt',
}
const pane = (id: string, title: string) => ({ paneId: id, sessionId: `${id}-s`, title, projectId: 'hw' })
const handoff = (id: string, from: ReturnType<typeof pane>, to: ReturnType<typeof pane>, text: string, closed: AgentInteraction['closed'], kind: AgentInteraction['kind'] = 'review'): AgentInteraction =>
  ({ id, at: NOW - 90 * MIN, updatedAt: NOW - 90 * MIN, source: from, target: to, kind, status: 'delivered', text, truncated: false, closed })
const PM = pane('pm', 'Hormesis Workspace PM'), ROBO = pane('robo', 'PM Roboshop Claude')
const archived = { at: NOW - MIN, by: 'pane-closed' as const, evidence: 'assignee pane archived' }
const RECEIPTS = [
  handoff('h1', ROBO, pane('elena', 'Elina V. — Agent'), BRIEF.roboshop, archived),
  handoff('h2', PM, pane('priya', 'Priya R. — Reviewer'), BRIEF.r397b, archived),
  handoff('h3', PM, pane('ada', 'Ava W. — Reviewer'), BRIEF.r399, { at: NOW - 2 * MIN, by: 'delivered', evidence: 'turn: VERDICT: PASS — 399 r2 accepted, six probes green' }),
]
const WATCH_BRIEF = 'BirdBite NEW-SIGNUP QUEUE WATCH (scheduled graph prod-queue-watch, owner BIG LEAD; replaces the session-only cron). Run the birdbite-queue-monitor skill exactly as written: its maturity gate, do-no-harm contract'
const CHECK_BRIEF = "Verify tmp/queue-watch/latest.md belongs to THIS run: line 1 is 'RUN <time> fired-by prod-queue-watch' with a time within the last 2 hours"
const RUN = { root: '/w', runId: 'r1', graph: 'prod-queue-watch', domainId: 'hw', startedAt: NOW - 30 * MIN, finished: { ok: true, at: NOW - 18 * MIN, reason: 'completed' },
  nodes: {
    watch: { state: 'passed', attempts: 0, agent: 'codex', paneId: 'f80de58b-21c2-4eaa-ad32-b5391e7d0f69', brief: WATCH_BRIEF, promptAt: NOW - 30 * MIN, reportAt: NOW - 21 * MIN,
      latestPrompt: `You are Alex M. — Agent.\n\n${WATCH_BRIEF}`, latestReport: '[Report saved](/Users/somebody/Work/BirdBite/tmp/queue-watch/latest.md). No qualifying founder notification.\n\nDELIVERED: Queue watch complete; required report verified, deduplication preserved, production SELECT-only.' },
    check: { state: 'passed', attempts: 0, agent: 'codex', paneId: '220b2340-479c-4679-aa3e-fca0a7877c61', brief: CHECK_BRIEF, promptAt: NOW - 20 * MIN, reportAt: NOW - 18 * MIN,
      latestPrompt: `You are Amira M. — Agent.\n\n${CHECK_BRIEF}`, latestReport: 'VERDICT: PASS', lastVerdict: 'approved' },
  }, edges: { check: ['watch'] }, verifies: { check: 'watch' } } as unknown as GraphRunView
// As in his picture: the leads and the (asleep) reviewers have cards; the two finished graph steps' panes are gone.
const AGENTS = [{ ...PM, displayName: PM.title, state: 'working' }, { ...ROBO, displayName: ROBO.title, state: 'idle' }, ...RECEIPTS.map(r => ({ ...r.target, displayName: r.target.title, state: 'idle' }))]
const rowsNow = () => workRows({ runs: [RUN], agents: AGENTS as never, receipts: RECEIPTS, now: NOW }).rows.filter(r => r.group === 'Done today')
const by = (rows: WorkRow[], id: string) => rows.find(r => r.id === id)!

describe('417 · what a Work row says (model, through workRows)', () => {
  const what = (text: string) => workRows({ runs: [], agents: AGENTS as never, receipts: [handoff('x', PM, pane('ada', 'Ava W. — Reviewer'), text, archived)], now: NOW }).rows[0].what
  it('1: a brief that starts with its sender ("PM Roboshop: …", "From Lena T.: …") is titled by what it asks, never by the sender', () => {
    expect(what(BRIEF.roboshop)).toBe('Final independent review, local only, nothing is pushed')
    expect(what(BRIEF.study)).toBe('A different kind of request, from the founder himself: he wants an independent view on launching Workspace as open source')
  })
  it('2 (r5): a lane brief whose sentence about the lane carries a path or a hash has no 417 title; the row keeps its old one', () => {
    for (const b of [BRIEF.r399, BRIEF.r397b, BRIEF.r399r3]) expect(what(b)).toBeUndefined()
    expect(what('From Lena T.: 401 r2 shipped, thank you. Lane 399 r2 is a review of the Tasks drawer for RC2.\nThe brief: tmp/next191/399-work-only/r2/BRIEF.txt')).toBe('399 r2 · A review of the Tasks drawer for RC2')
  })
  it('3: a graph step is its graph and its step in plain words (a node has no label), not the brief\'s first words', () => {
    const rows = rowsNow()
    expect(by(rows, 'node:["r1","watch"]').what).toBe('Prod queue watch · watch')
    expect(by(rows, 'node:["r1","check"]').what).toBe('Prod queue watch · check')
  })
  it('4: a finished step whose pane is closed is named by its identity line, never "Agent <id>"', () => {
    const rows = rowsNow()
    expect(by(rows, 'node:["r1","watch"]').owner?.title).toBe('Alex M. — Agent')
    expect(by(rows, 'node:["r1","check"]').owner?.title).toBe('Amira M. — Agent')
    for (const r of rows) expect(r.owner?.title).not.toMatch(/^Agent [0-9a-f]{8}$/)
  })
  it('5 (r5): the outcome is one fixed word from the worker\'s closing keyword; a pane that only closed recorded none and does not read "Done"', () => {
    const rows = rowsNow()
    expect(by(rows, 'node:["r1","watch"]').outcome).toBe('Delivered')
    expect(by(rows, 'node:["r1","check"]').outcome).toBe('Passed')
    expect(by(rows, 'delivery:h3').outcome).toBe('Passed')
    for (const id of ['delivery:h1', 'delivery:h2']) {
      expect(by(rows, id).outcome).toBeUndefined()
      expect(workStateWord(by(rows, id))).toBe(PANE_CLOSED_NO_RESULT)
    }
  })
  it('the map\'s own name for a task (`task`, workTaskTitle) is unchanged', () => {
    const rows = rowsNow()
    expect(by(rows, 'delivery:h2').task).toBe('397b · resurrected closing records')
    expect(by(rows, 'node:["r1","check"]').task.startsWith('check · Verify')).toBe(true)
  })
})

type RowM = { id: string; title: string; titleLines: number; titleWhole: boolean; meta: string; outcome?: { text: string; width: number; cut: boolean; noResult: boolean }; word?: string; tooltip: string; overflowX: boolean }
describe.skipIf(!chromiumBinary)('417 · rendered: his Done-today list in the Work panel (300 px wide)', () => {
  let rows: RowM[] = []
  beforeAll(async () => {
    const f = { onToggleOpen: vi.fn(), onToggleGroup: vi.fn(), onSort: vi.fn(), onSelect: vi.fn(), onOpen: vi.fn(), onShow: vi.fn(), onNeedsYou: vi.fn(), canShow: () => true }
    render(<WorkPanel rows={rowsNow()} now={NOW} open closedGroups={[]} sort="newest" {...f} />)
    const html = document.body.innerHTML; cleanup()
    const css = await appCss(html)
    const shot = process.env.SHOTS_417 ? `${process.env.SHOTS_417}/work-done-today.png` : undefined
    rows = inChromium<RowM[]>([{ html: `<html data-theme="dark"><head><style>${css}</style><style>*,*::before,*::after{animation:none!important;transition:none!important}.probe-417{width:300px;background:rgb(var(--bg-panel))}</style></head><body style="margin:0;background:rgb(var(--bg))"><div class="probe-417">${html}</div></body></html>`, width: 600, height: 700, shot }], `
      await page.setContent(input.html); await page.evaluate(() => document.fonts.ready)
      if (input.shot) {
        // The picture only: the page is static markup, so the panel's word cut (TwoLineTitle) is done here by hand, then undone.
        await page.evaluate(() => { for (const t of document.querySelectorAll('.work-panel-title[data-what] strong')) { const full = t.textContent, words = full.split(' '); let n = words.length; t.dataset.full = full
          while (t.scrollHeight > t.clientHeight + 1 && n > 1) t.textContent = words.slice(0, --n).join(' ').replace(/[\\s,;:(]+$/, '') + '…' } })
        ;(await import('node:fs')).writeFileSync(input.shot, await page.screenshot({ clip: { x: 0, y: 0, width: 300, height: 520 } }))
        await page.evaluate(() => { for (const t of document.querySelectorAll('strong[data-full]')) t.textContent = t.dataset.full })
      }
      return page.evaluate(() => [...document.querySelectorAll('[data-work-row]')].map(b => { const t = b.querySelector('.work-panel-title strong'), r = t.getBoundingClientRect(), o = b.querySelector('.work-panel-outcome'), w = b.querySelector('[data-state-word]')
        const range = document.createRange(); range.selectNodeContents(t); const tops = new Set([...range.getClientRects()].filter(q => q.width > 1 && q.top < r.bottom - 1).map(q => Math.round(q.top)))
        return { id: b.getAttribute('data-work-row'), title: t.textContent, titleLines: tops.size, titleWhole: t.scrollHeight <= t.clientHeight + 1, meta: b.querySelector('.work-panel-meta').textContent, tooltip: b.title,
          outcome: o ? { text: o.textContent, width: o.getBoundingClientRect().width, cut: o.scrollWidth > o.clientWidth + 1, noResult: o.hasAttribute('data-no-result') } : undefined, word: w ? w.textContent : undefined, overflowX: b.scrollWidth > b.clientWidth + 1 } }))`)[0]
  }, 300_000)
  afterEach(() => cleanup())
  const at = (id: string) => rows.find(r => r.id === id)!

  it('every row is titled by what the work was, on at most two lines, and none scrolls sideways', () => {
    // r5: the two lane briefs point at a path in the sentence about the lane, so they keep the old (folder) title.
    expect(rows.map(r => r.title).sort()).toEqual(['397b · resurrected closing records', '399 · work only', 'Final independent review, local only, nothing is pushed', 'Prod queue watch · check', 'Prod queue watch · watch'])
    for (const r of rows) { expect(r.titleLines, r.title).toBeLessThanOrEqual(2); expect(r.overflowX, r.title).toBe(false); expect(r.tooltip.split('\n')[0], 'the tooltip has the whole title').toBe(r.title) }
    expect(rows.filter(r => !r.titleWhole).map(r => r.id)).toEqual([])
  })
  it('the detail line names the worker and shows how it ended; the whole outcome is in the tooltip', () => {
    expect(at('node:["r1","check"]').meta).toMatch(/Amira M\. — Agent/)
    expect(at('node:["r1","check"]').outcome).toMatchObject({ text: 'Passed', cut: false })
    expect(at('node:["r1","watch"]').meta).toMatch(/Alex M\. — Agent/)
    expect(at('node:["r1","watch"]').outcome).toMatchObject({ text: 'Delivered', cut: false })
    expect(at('delivery:h3').outcome).toMatchObject({ text: 'Passed', cut: false })
    for (const id of ['node:["r1","watch"]', 'delivery:h3']) expect(at(id).tooltip).toContain(at(id).outcome!.text)
    // r5: nothing after the keyword is drawn, not even in the tooltip.
    for (const r of rows) expect(r.tooltip, r.id).not.toMatch(/Queue watch complete|six probes green|SELECT-only/)
    for (const r of rows) expect(r.meta, r.title).not.toMatch(/Agent [0-9a-f]{8}/)
    // "Done" stays beside a real completion line, and only there.
    expect(rows.filter(r => /Done|Finished/.test(r.meta)).map(r => r.id).sort()).toEqual(['delivery:h3', 'node:["r1","check"]', 'node:["r1","watch"]'].sort())
  })
  it('a hand-off whose pane was only archived says so, not "Done"', () => {
    for (const id of ['delivery:h1', 'delivery:h2']) { expect(at(id).word).toBeUndefined(); expect(at(id).outcome).toMatchObject({ text: PANE_CLOSED_NO_RESULT, noResult: true, cut: false }); expect(at(id).meta).not.toMatch(/Done/) }
  })
})
