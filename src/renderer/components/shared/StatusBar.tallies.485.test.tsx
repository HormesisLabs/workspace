/** 485 A6 + A7 (the agent (2), AUDIT.md "One chip, one counter"; stills 06 and 15):
 *  A6 a tally at zero carries no dot ("0 blocked ● 1 asked ● 0 working 0 idle" had dots in two gaps of three); the dot is the
 *     state glyph of a non-zero tally only;
 *  A7 when the counters are short of room, a tally at zero goes before any word. At 1512 the bar read "● 1 ● 31 ● 4 ● 10":
 *     dots and numbers with no words, while "0 blocked" still took its room. A dot without its word is never the first step.
 *  The real status bar (453's fixture, his fleet from still 15: 0 blocked, 1 asked, 31 working, 4 monitoring, 10 idle), the
 *  app's CSS, the real fit, headless Chromium, 1024 → 2560 px, dark and light, no notice and his state. */
import { describe, expect, it, vi } from 'vitest'
import { fitStatusBar } from './statusbar-fit'
import { barMarkup, pane, type Lead } from './statusbar-453.testutil'
import { appCss, chromiumBinary, inChromium } from '../../views/home/chromium-page.testutil'

const build = vi.hoisted(() => ({ founder: false }))
vi.mock('../../../shared/feature-flags', async (orig) => {
  const m = await orig<typeof import('../../../shared/feature-flags')>()
  const FEATURES = { ...m.FEATURES }
  for (const k of ['founderTools', 'officialProviderMarks', 'agentGraphs'] as const) Object.defineProperty(FEATURES, k, { get: () => build.founder || m.FEATURES[k], enumerable: true })
  return { ...m, FEATURES }
})

const FLEET = [pane(1, 'awaiting', 'claude', 'acct_b88'), ...Array.from({ length: 31 }, (_, i) => pane(10 + i, 'working', 'claude', 'acct_b88')),
  ...Array.from({ length: 4 }, (_, i) => pane(50 + i, 'monitoring', 'claude', 'acct_b88')), ...Array.from({ length: 10 }, (_, i) => pane(60 + i, 'idle', 'claude', 'acct_max2'))]
const WIDTHS = [1024, 1200, 1366, 1512, 1680, 1920, 2240, 2560]
type Tally = { label: string; n: number; shown: boolean; word: boolean; dot: boolean }
type Result = { width: number; mode: string; lead: Lead; level: string; tallies: Tally[] }

describe.skipIf(!chromiumBinary)('485 A6/A7 · status-bar tallies: no dot at zero; a zero goes before any word', () => {
  it('his fleet at 1024 → 2560, dark and light, no notice and his state', async () => {
    const pages: Array<{ lead: Lead; markup: string; css: string }> = []
    for (const lead of ['none', 'his state'] as Lead[]) { const markup = await barMarkup(lead, build, false, false, FLEET); pages.push({ lead, markup, css: await appCss(markup) }) }
    const cases = pages.flatMap(p => WIDTHS.flatMap(width => (['dark', 'light'] as const).map(mode => ({
      width, height: 120, mode, lead: p.lead, markup: p.markup, css: p.css, fit: fitStatusBar.toString(),
    }))))
    // Account labels change the measured width. Also sample the last pixel before all the counters unfold.
    const transition = { ...cases[0], searchRange: [WIDTHS[0], WIDTHS[WIDTHS.length - 1]] }
    const results = inChromium<Result>([...cases, transition], `
      await page.setContent('<!doctype html><html data-theme="' + input.mode + '"><head><style>' + input.css + '</style></head><body style="margin:0;background:rgb(var(--bg));color:rgb(var(--fg));font-family:-apple-system,system-ui,sans-serif"><div id="s">' + input.markup + '</div></body></html>')
      await page.addScriptTag({ content: 'var __name = (f) => f; window.fitStatusBar = ' + input.fit })
      if (input.searchRange) {
        let [narrow, wide] = input.searchRange
        while (wide - narrow > 1) {
          const width = Math.floor((narrow + wide) / 2)
          await page.setViewportSize({ width, height: input.height })
          const level = await page.evaluate(() => window.fitStatusBar(document.querySelector('footer')))
          if (level === 0) wide = width
          else narrow = width
        }
        input.width = narrow
        await page.setViewportSize({ width: narrow, height: input.height })
      }
      return page.evaluate(({ width, mode, lead }) => {
        const f = document.querySelector('footer'); window.fitStatusBar(f)
        const shown = e => !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden'
        const tallies = [...f.querySelectorAll('.throughput-status-tallies button')].map(b => ({ label: b.getAttribute('aria-label'), n: parseInt(b.getAttribute('aria-label')), shown: shown(b),
          word: shown([...b.children].find(c => c.tagName === 'SPAN' && !c.hasAttribute('aria-hidden'))), dot: !!b.querySelector('span[aria-hidden]') }))
        return { width, mode, lead, level: f.getAttribute('data-squeeze') ?? '', tallies }
      }, { width: input.width, mode: input.mode, lead: input.lead })`)
    const at = (r: Result) => `${r.lead} ${r.width}px ${r.mode} (squeeze '${r.level}')`
    for (const r of results) {
      expect.soft(r.tallies.find(t => t.n === 0), `${at(r)}: the fleet has a tally at zero`).toBeDefined()
      for (const t of r.tallies.filter(t => t.n === 0)) expect.soft(t.dot, `${at(r)}: A6 "${t.label}" carries no dot`).toBe(false)
      const wordless = r.tallies.filter(t => t.shown && t.n > 0 && !t.word), zeros = r.tallies.filter(t => t.shown && t.n === 0)
      if (wordless.length) expect.soft(zeros.map(t => t.label), `${at(r)}: A7 words went (${wordless.map(t => t.label).join(', ')}) while a zero stayed`).toEqual([])
    }
    // The step is real: somewhere on this ladder the zeros are out and every word is still there.
    expect(results.some(r => r.tallies.every(t => t.n === 0 ? !t.shown : t.shown && t.word)), 'A7: a width where only the zeros gave way').toBe(true)
  }, 300_000)
})
