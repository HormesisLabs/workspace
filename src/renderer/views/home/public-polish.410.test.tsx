/** 410 · public first-run polish from the alpha audit (tmp/next191/400-alpha-readiness/AREA-A.md, the agent): S1, S3.
 *
 *  S1: the Needs-you row read "Rig Lead — Lead asks: Rig Lead — Lead needs your answer: Which colour should the…": the agent
 *      twice, the question cut. The row is the agent once and the QUESTION, on two lines before any "…".
 *  S3: Welcome step 2 scrolled sideways on a long CLI path (rows 894 px in a 646 px box).
 *  r2 (review, Nils V.): S1 the question reaches the row and its tooltip WHOLE (the two-line clamp alone decides the "…");
 *      S3 the found path's tooltip is the complete path.
 *  r3 (PM ruling, the agent): S5 (the "Keep the map still" card under a notification) is OUT of this lane: deferred to after
 *      the alpha. intro-map-width.410.test.tsx pins that the card never takes room from the map.
 *
 *  The real components (jsdom render → markup) laid out in headless Chromium with the app's CSS; every assertion is on what
 *  is rendered. */
import { cleanup, configure, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { appCss, chromiumBinary, inChromium } from './chromium-page.testutil'
import { presentAgentNotice } from '../../../shared/agent-notice-presentation'
import { workRows, type WorkPrompt } from '../home-work-model'
import { humanActions } from './human-actions'
import { NeedsYouItem } from './NeedsYouItem'
import { OnboardingWizard } from '../../components/onboarding/OnboardingWizard'

const SHORT = 'Which colour should the bakery logo be, red or blue?'
const TWO_LINES = 'Which colour should the bakery logo be, red or blue, and should the footer of every page match it?'
/** The reviewer's: 113 characters that fit in two lines at 420 px (the Work model's 110 cut it at "and…"). */
const NARROW_LETTERS = 'Will it still fit if I fill it with little italic letters like iii, lll, ill, tilt, till, lit, fill, and little lilac lilies?'
const LONG = `${TWO_LINES} ${'Also tell me whether the opening hours go above or below the address on the contact page. '.repeat(3)}`.trim()
const LEAD = { paneId: 'p-lead', sessionId: 's-lead', tabId: 't-lead', projectId: 'ds', projectName: 'Delivery soak', title: 'Rig Lead — Lead', displayName: 'Rig Lead — Lead', state: 'awaiting', group: 'Lead' }

/** A lead's question as main presents it: the question is the notice's TITLE and it carries no detail (the audit's case). */
function prompt(question: string, withRequest = true): WorkPrompt {
  const shown = presentAgentNotice({ notice: { kind: 'question', paneId: LEAD.paneId } as never, title: question, agent: { name: 'Rig Lead — Lead' }, project: 'Delivery soak' })!
  const { request: _request, ...older } = shown.presentation
  return { id: 't1', attentionKey: 'k1', title: shown.title, detail: shown.detail, createdAt: 1000, pending: true, presentation: withRequest ? shown.presentation : older,
    intendedResponder: { kind: 'human', basis: 'native-permission', reason: 'Only you can answer this' }, agentNotice: { kind: 'question', paneId: LEAD.paneId, sourceEvent: 'claude-hook:stop' } } as unknown as WorkPrompt
}
const rowText = (p: WorkPrompt) => {
  const rows = workRows({ runs: [], agents: [LEAD as never], receipts: [], prompts: [p], now: 5000 }).rows.filter(r => r.group === 'Needs you')
  return humanActions({ rows, agents: [LEAD as never] })[0]
}
const count = (text: string, part: string) => text.split(part).length - 1

describe('410 S1 · a question\'s Needs-you row is the agent once and the question', () => {
  afterEach(() => cleanup())
  it('the fixture is the audit\'s case: main\'s headline names the agent and the notice has no detail', () => {
    const p = prompt(SHORT)
    expect(p.title).toBe(`Rig Lead — Lead needs your answer: ${SHORT}`)
    expect(p.detail).toBeUndefined()
  })
  it('the row names the agent once and carries the whole question, never the headline', () => {
    for (const q of [SHORT, TWO_LINES]) {
      const { text } = rowText(prompt(q))
      expect(text).toBe(`Rig Lead — Lead asks: ${q}`)
      expect(count(text, 'Rig Lead')).toBe(1)
      expect(text).not.toMatch(/needs your answer/)
    }
  })
  it('a record from before `request` (headline only) still names the agent once and shows what the headline kept of the question', () => {
    const { text } = rowText(prompt(SHORT, false))
    expect(text).toBe(`Rig Lead — Lead asks: ${SHORT}`)
  })
  it('r2: the question is never cut on the way (presenter → Work model → action): past 110, past 160, past 500 characters', () => {
    for (const q of [NARROW_LETTERS, LONG, `${LONG} ${LONG}`]) {
      expect(presentAgentNotice({ notice: { kind: 'question', paneId: LEAD.paneId } as never, title: q, agent: { name: 'Rig Lead — Lead' } })!.presentation.request).toBe(q)
      expect(rowText(prompt(q)).text).toBe(`Rig Lead — Lead asks: ${q}`)
    }
    expect(`${LONG} ${LONG}`.length).toBeGreaterThan(500)
  })
  it('r2: the other kinds keep their one-line limit (a request, a decision and an approval are still cut at 60)', () => {
    const task = 'Review the public release notes and the changelog and the upgrade guide before the alpha goes out today'
    const row = (over: object) => ({ id: 'r', group: 'Needs you', state: 'Needs you', glyph: 'needs-you', task, owner: { paneId: LEAD.paneId, sessionId: LEAD.sessionId, title: 'Rig Lead' }, ...over })
    const texts = [row({ source: 'obligation' }), row({ source: 'prompt', judgeCardId: 'c1' }), row({ source: 'prompt', approval: true })].map(r => humanActions({ rows: [r as never], agents: [LEAD as never] })[0].text)
    expect(texts.map(t => t.replace(/^Rig Lead (needs you|needs a decision|wants to):? /, '').length)).toEqual([60, 60, 60])
    for (const t of texts) expect(t.endsWith('…')).toBe(true)
  })
})

type RowM = { text: string; title: string; lines: number; whole: boolean; height: number; lineHeight: number; overflowX: boolean; rowWidth: number; textRight: number; ageLeft: number }
type WelcomeM = { width: number; bodyClient: number; bodyScroll: number; rowsWidth: number; detailLines: number; pathShown: boolean; title: string; text: string }
const PAGE = (css: string, body: string) => `<html data-theme="dark"><head><style>${css}</style><style>*,*::before,*::after{animation:none!important;transition:none!important}</style></head><body style="margin:0;background:rgb(var(--bg))">${body}</body></html>`

describe.skipIf(!chromiumBinary)('410 · rendered: the question wraps, Welcome step 2 does not scroll sideways', () => {
  let rows: RowM[] = [], welcome: WelcomeM[] = []
  const LONG_PATH = `/Users/somebody/Library/Application Support/${'a-deeply-nested-folder/'.repeat(5)}node_modules/.bin/claude`
  beforeAll(async () => {
    configure({ testIdAttribute: 'data-test' })
    // --- S1: the item as the badge pop-out (420 px) and the Work rail (the 240-px sidebar) draw it
    const CASES: Array<[string, number]> = [['Red or blue?', 420], [SHORT, 420], [SHORT, 240], [LONG, 240], [NARROW_LETTERS, 420]]
    const items = CASES.map(([q]) => {
      render(<NeedsYouItem item={rowText(prompt(q))} meta="Delivery soak · Lead" age="2m" onPrimary={() => {}} />)
      const html = document.body.innerHTML; cleanup(); return html
    })
    // --- S3: Welcome step 2 with a found CLI whose path is long
    Object.assign(window.workspace, {
      listAgentAdapters: vi.fn(async () => [{ name: 'claude', displayName: 'Claude', available: true, binaryPath: LONG_PATH }, { name: 'codex', displayName: 'Codex', available: false, binaryPath: null }]),
      openExternalUrl: vi.fn(async () => undefined), createDomain: vi.fn(), openDirectoryDialog: vi.fn(async () => null),
      settings: { getGlobalConfigConsent: vi.fn(async () => ({ answer: 'unasked', at: null, secondary: false, codexPresent: false, changes: [] })), allowGlobalConfig: vi.fn(), declineGlobalConfig: vi.fn(), removeGlobalConfig: vi.fn(), sampleProject: vi.fn() },
    })
    localStorage.clear()
    render(<OnboardingWizard onDone={() => {}} />)
    await userEvent.setup().click(screen.getByRole('button', { name: 'Next' }))
    await waitFor(() => expect(screen.getByText(/Found at/)).toBeTruthy())
    const wizard = screen.getByTestId('onboarding-wizard').outerHTML; cleanup()
    const css = await appCss([...items, wizard].join('\n'))
    const probe = '<style>.probe-410-rail-420{width:420px}.probe-410-rail-240{width:240px}</style>'
    // SHOTS_410=<dir> also writes a 2x picture of every case (the founder's before/after card).
    const dir = process.env.SHOTS_410, shot = (name: string) => (dir ? `${dir}/${name}.png` : undefined)
    const SHOT = `if (input.shot) (await import('node:fs')).writeFileSync(input.shot, await page.screenshot(input.clip ? { clip: input.clip } : {}))`
    rows = inChromium<RowM>(items.map((html, i) => ({ html: PAGE(css, `${probe}<div class="probe-410-rail-${CASES[i][1]}">${html}</div>`), width: 800, height: 400, shot: shot(`s1-row-${i}-${CASES[i][1]}`), clip: { x: 0, y: 0, width: CASES[i][1], height: 96 } })), `
      await page.setContent(input.html); await page.evaluate(() => document.fonts.ready); ${SHOT}
      return page.evaluate(() => { const row = document.querySelector('.needs-you-item'), t = row.querySelector('.needs-you-text'), age = row.querySelector('.needs-you-age'), s = getComputedStyle(t), r = t.getBoundingClientRect()
        const range = document.createRange(); range.selectNodeContents(t); const tops = new Set([...range.getClientRects()].filter(q => q.width > 1 && q.top < r.bottom - 1).map(q => Math.round(q.top)))
        const lh = parseFloat(s.lineHeight) || parseFloat(s.fontSize) * 1.5
        return { text: t.textContent, title: t.title, lines: tops.size, whole: t.scrollHeight <= t.clientHeight + 1 && t.scrollWidth <= t.clientWidth + 1, height: r.height, lineHeight: lh, overflowX: row.scrollWidth > row.clientWidth + 1, rowWidth: row.getBoundingClientRect().width, textRight: r.right, ageLeft: age.getBoundingClientRect().left } })`)
    welcome = inChromium<WelcomeM>([1200, 700, 390].map(width => ({ html: PAGE(css, wizard), width, height: 560, shot: shot(`s3-welcome-${width}`) })), `
      await page.setContent(input.html); await page.evaluate(() => document.fonts.ready); ${SHOT}
      return page.evaluate(w => { const body = document.querySelector('.onb-body'), rows = document.querySelector('.onb-rows'), d = document.querySelector('.onb-row[data-cli="claude"] .onb-row-detail')
        const range = document.createRange(); range.selectNodeContents(d); const tops = new Set([...range.getClientRects()].filter(q => q.width > 1).map(q => Math.round(q.top)))
        return { title: d.title, text: d.textContent, width: w, bodyClient: body.clientWidth, bodyScroll: body.scrollWidth, rowsWidth: rows.getBoundingClientRect().width, detailLines: tops.size, pathShown: d.scrollWidth <= d.clientWidth + 1 && d.scrollHeight <= d.clientHeight + 1 } }, input.width)`)
  }, 300_000)
  afterEach(() => cleanup())

  it('S1: in the pop-out a short question is one line, and the audit\'s question takes a second line and is whole', () => {
    const [tiny, audit] = rows
    expect([tiny.lines, tiny.whole]).toEqual([1, true])
    expect([audit.lines, audit.whole]).toEqual([2, true])
    expect(audit.height).toBeGreaterThan(tiny.height * 1.6)
  })
  it('S1: in the 240-px rail a question gets two lines before it is cut, never more; no row scrolls sideways or runs under its age', () => {
    const [tiny, , rail, long] = rows
    expect([rail.lines, long.lines]).toEqual([2, 2])
    // r2: the clamp cuts what is DRAWN; the element and its tooltip carry the whole question.
    expect(long.whole).toBe(false)
    expect(long.title).toBe(`Rig Lead — Lead asks: ${LONG}`)
    expect(long.text).toBe(long.title)
    expect(long.height).toBeLessThan(tiny.height * 2.4)
    for (const r of rows) { expect(r.overflowX).toBe(false); expect(r.textRight).toBeLessThanOrEqual(r.ageLeft + .5) }
  })
  it('S1 r2: a question past 110 characters that fits in two lines is drawn whole, and its tooltip is the whole row', () => {
    const fits = rows[4]
    expect([fits.lines, fits.whole]).toEqual([2, true])
    expect(fits.text).toBe(`Rig Lead — Lead asks: ${NARROW_LETTERS}`)
    expect(fits.title).toBe(fits.text)
  })
  it('S3: Welcome step 2 never scrolls sideways with a long CLI path, at 1200, 700 and 390 px, and the whole path is shown', () => {
    expect(welcome).toHaveLength(3)
    for (const w of welcome) {
      expect(w.bodyScroll, `body at ${w.width}`).toBeLessThanOrEqual(w.bodyClient)
      expect(w.rowsWidth, `rows at ${w.width}`).toBeLessThanOrEqual(w.bodyClient)
      expect(w.detailLines, `path lines at ${w.width}`).toBeGreaterThan(1)
      expect(w.pathShown, `path whole at ${w.width}`).toBe(true)
      // r2: the tooltip is the complete path as found (the text shows it with "~" for the home folder).
      expect(w.title, `tooltip at ${w.width}`).toBe(LONG_PATH)
      expect(w.text).toBe(`Found at ${LONG_PATH.replace('/Users/somebody', '~')}`)
    }
  })
})
