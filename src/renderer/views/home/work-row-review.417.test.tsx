/** 417 r2: the agent's review probes (REVIEW-codex.md, 11 Oct), kept as regressions. What a title must NOT do: show a path or
 *  a token-shaped string the old folder title never showed, take an ordinary label for a sender, drop the instruction
 *  after a file pointer, mangle a URL, or lose its end from the tooltip; and its visible cut is at a word, marked.
 *  The rows go through the real `workRows` into the real `WorkPanel`; layout is headless Chromium with the app's CSS. */
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import { WorkPanel } from '../../components/workpanel/WorkPanel'
import { workRows, type WorkRow } from '../home-work-model'
import type { AgentInteraction } from '../../../shared/agent-interactions'
import type { GraphRunView } from '../graph-model'
import { appCss, chromiumBinary, inChromium } from './chromium-page.testutil'
import { fitWords } from './work-row-words'

const now = new Date(2026, 9, 11, 12).getTime()
const agent = (id: string, title: string) => ({ paneId: id, sessionId: id, title, projectId: 'p' })
const pm = agent('pm', 'Lena T. — PM'), worker = agent('worker', 'Ava W. — Reviewer')
const archived: AgentInteraction['closed'] = { by: 'pane-closed', at: now - 1, evidence: 'assignee pane archived' }
function rows(text: string, closed: AgentInteraction['closed'] = archived): WorkRow[] {
  return workRows({ now, runs: [], agents: [], receipts: [{ id: 'r', at: now - 1000, updatedAt: now - 1000, source: pm, target: worker, kind: 'review', status: 'delivered', text, truncated: false, closed }] }).rows
}
function panel(rs: WorkRow[]): HTMLElement {
  return render(<WorkPanel rows={rs} now={now} open closedGroups={[]} sort="newest" onToggleOpen={vi.fn()} onToggleGroup={vi.fn()} onSort={vi.fn()} onSelect={vi.fn()} onOpen={vi.fn()} onShow={vi.fn()} onNeedsYou={vi.fn()} canShow={() => true} />).container
}
const title = (text: string) => panel(rows(text)).querySelector('.work-panel-title strong')!.textContent!
const tooltip = (c: HTMLElement) => c.querySelector('[data-work-row]')!.getAttribute('title')!
afterEach(cleanup)

for (const [input, expected] of [
  ['PM Roboshop: review the deployment rollback', 'Review the deployment rollback'],
  ['From Lena T.: re-review the parser changes', 'Re-review the parser changes'],
  ['Lena T.: re-review the parser changes', 'Re-review the parser changes'],
  ['Note: rerun the gate under a slot', 'Note: rerun the gate under a slot'],
  ['Fix: the parser', 'Fix: the parser'],
  ['10:30: standup with the team', '10:30: standup with the team'],
  ['foo: bar needs a regression test', 'Foo: bar needs a regression test'],
  ['Release Notes: describe the parser repair', 'Release Notes: describe the parser repair'],
  ['Build Status: investigate the failing gate', 'Build Status: investigate the failing gate'],
  ['API Response: check the error field', 'API Response: check the error field'],
  ['Error Handling: preserve the retry limit', 'Error Handling: preserve the retry limit'],
  ['Test Plan: cover the public route', 'Test Plan: cover the public route'],
  ['Fix Parser: retain the round number', 'Fix Parser: retain the round number'],
  // r6: an old title that fails the allow test itself (a slash, a 20+ character word) is not drawn either.
  ['https://example.test/a/b describes the failure', 'Hand-off'],
  ['Compare https://example.test/a/b/c.html with the staged page', 'Compare https://example.test/a/b/c.html with the staged page'],
  // r5: a sentence carrying a path has no 417 title; the old (pre-417) title shows, which never carried the path.
  ['397b r2: re-review the closing record changes; see tmp/next191/397b-closing/r2/BRIEF.md', '397b · closing'],
  ['Please read docs/briefs/REVIEW.md and rerun the failing gate', 'Please read and rerun the failing gate'],
  ['Inspect /tmp/report.txt before rerunning the gate', 'Inspect before rerunning the gate'],
  ['Rotate /Users/example/.config/sk-' + 'ant-FAKE-ONLY-012345678901234567890 before deploying', 'Rotate before deploying'],
  ['Copy ~/.ssh/id_rsa.pub into the rig and rerun', 'Copy into the rig and rerun'],
  ['Decide PASS/FAIL and/or hold for the 3/4 column layout', 'Decide PASS/FAIL and/or hold for the 3/4 column layout'],
  ['Fix the session restore bug today', 'Fix the session restore bug today'],
]) it(`rendered title: ${input}`, () => expect(title(input)).toBe(expected))

it('a token-shaped string is never shown: not in the title, not in the tooltip, in a lane brief or a plain one', () => {
  for (const text of [
    'From Lena T.: review token sk-' + 'ant-FAKE-ONLY-012345678901234567890 in lane 417; see tmp/next191/417-work-title/BRIEF.md',
    'Rotate /Users/example/.config/sk-' + 'ant-FAKE-ONLY-012345678901234567890 before deploying',
    'Check that gh' + 'p_FAKEONLY0123456789abcdefABCDEF is revoked before the release',
    'Compare the digest 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08 with the staged one',
    'Use the session a8Kd93LmQ27xPz41Bv60Tn58Rw before it expires',
  ]) {
    const c = panel(rows(text))
    expect(c.querySelector('.work-panel-title')!.textContent, text).not.toMatch(/sk-an[t]-|gh[p]_|9f86d081|a8Kd93/)
    expect(tooltip(c), text).not.toMatch(/sk-an[t]-|gh[p]_|9f86d081|a8Kd93/)
    // r4 (fail closed): the brief's words are refused here; what shows is the pre-417 title, cleaned.
    cleanup()
  }
  expect(title('From Lena T.: review token sk-' + 'ant-FAKE-ONLY-012345678901234567890 in lane 417; see tmp/next191/417-work-title/BRIEF.md')).toBe('417 · work title')
  // r6 cost: a 20+ character unbroken word cannot be told from a token, so its title is the fixed one.
  expect(title('Rename work-row-says-what-the-work-was-417 across the panel')).toBe('Hand-off')
  expect(title('Rename the work row module across the panel')).toBe('Rename the work row module across the panel')
})
it('no path reaches the title or the tooltip\'s first lines, whatever its depth', () => {
  for (const text of ['Inspect /tmp/report.txt before rerunning the gate', 'Read /etc/hosts and report what it maps', 'Open ~/notes/plan.md and summarise the open points']) {
    const c = panel(rows(text))
    expect(c.querySelector('.work-panel-title')!.textContent, text).not.toMatch(/\/tmp\/|\/etc\/|~\//)
    expect(tooltip(c).split('\n')[0], text).not.toMatch(/\/tmp\/|\/etc\/|~\//)
    cleanup()
  }
})
const long = `Review the result and preserve every requested assertion ${Array(24).fill('without changing existing behaviour').join(' ')} END_OF_FULL_TITLE`
it('the tooltip keeps the whole title; the outcome is only its fixed word (r5)', () => {
  expect(tooltip(panel(rows(long)))).toContain('END_OF_FULL_TITLE')
  cleanup()
  const outcome = `DONE: ${Array(25).fill('verified the regression and the release').join(' ')} END_OF_FULL_OUTCOME`
  const c = panel(rows('Review the parser changes', { by: 'delivered', at: now - 1, evidence: `turn: ${outcome}` }))
  expect(tooltip(c)).not.toContain('END_OF_FULL_OUTCOME')
  expect(c.querySelector('.work-panel-outcome')!.textContent).toBe('Done')
})
it('archival is not presented as completion', () => {
  const c = panel(rows('Review the parser changes'))
  expect(c.textContent).toContain('Pane closed, no result recorded')
  expect(c.querySelector('.work-panel-meta')?.textContent).not.toMatch(/Done/)
})
it('graph title, assigned name and latest outcome reach the rendered row', () => {
  const run = { runId: 'g', graph: 'release-audit', domainId: 'p', startedAt: now - 1000, finished: { ok: true, at: now - 1 }, nodes: { verify_output: { state: 'passed', attempts: 0, paneId: 'deadbeef', agent: 'codex', brief: 'Check the output', latestPrompt: 'You are Mara B. — Reviewer.\n\nCheck the output', latestReport: 'Earlier summary.\nVERDICT: PASS — checked all receipts', reportAt: now - 1 } }, edges: {}, verifies: {} } as unknown as GraphRunView
  const c = panel(workRows({ now, agents: [], receipts: [], runs: [run] }).rows)
  expect(c.querySelector('.work-panel-title')?.textContent).toBe('Release audit · verify output')
  expect(c.querySelector('.work-panel-meta')?.textContent).toContain('Mara B. — Reviewer')
  expect(c.querySelector('.work-panel-outcome')?.textContent).toBe('Passed')
})

type Fit = { full: string; shown: string; overflow: boolean; lines: number; clipped: boolean }
it.skipIf(!chromiumBinary)('260 px rail, light and dark: two lines at most, no sideways overflow, and the cut is a marked one at a word', async () => {
  const samples = [long, 'Review internationalization compatibility accessibility resilience and synchronization correctness', 'Inspect /tmp/report.txt before rerunning the gate', 'Build Status: investigate the failing gate', 'Check the misunderstanding of the implementation']
  const html = panel(samples.flatMap((s, i) => rows(s).map(r => ({ ...r, id: r.id + i })))).innerHTML, css = await appCss(html)
  // The page is static markup, so the panel's own fit (TwoLineTitle → fitWords on a measured twin) is run here, with the
  // real `fitWords` against the real layout.
  const result = inChromium<Fit[]>(['light', 'dark'].map(theme => ({ fit: fitWords.toString(), width: 360, height: 850, html: `<html data-theme="${theme}"><head><style>${css}</style></head><body style="margin:0"><div style="width:260px">${html}</div></body></html>` })), `
    await page.setContent(input.html); await page.evaluate(() => document.fonts.ready)
    return page.evaluate(src => { const fit = (0, eval)('(' + src + ')')
      return [...document.querySelectorAll('[data-work-row]')].map(b => { const t = b.querySelector('.work-panel-title strong'), full = t.textContent, two = parseFloat(getComputedStyle(t).lineHeight) * 2 + 1
        const clipped = t.scrollHeight > two
        const shown = fit(full, s => { t.textContent = s; return t.scrollHeight <= two }); t.textContent = shown
        return { full, shown, clipped, overflow: b.scrollWidth > b.clientWidth + 1, lines: t.getBoundingClientRect().height / parseFloat(getComputedStyle(t).lineHeight) } }) }, input.fit)`)
  for (const theme of result) {
    expect(theme.map(r => r.full)).toEqual(expect.arrayContaining(['Check the misunderstanding of the implementation']))
    for (const row of theme) {
      expect(row.overflow, row.full).toBe(false)
      expect(row.lines, row.full).toBeLessThanOrEqual(2.1)
      if (!row.clipped) { expect(row.shown, row.full).toBe(row.full); continue }
      // Cut: marked, and what is shown is whole words of the title.
      expect(row.shown.endsWith('…'), row.shown).toBe(true)
      const kept = row.shown.slice(0, -1)
      expect(row.full.startsWith(kept) && /^[\s,;:·—–(-]/.test(row.full.slice(kept.length)), row.shown).toBe(true)
    }
    expect(theme.find(r => r.full === long)!.clipped).toBe(true)
    // r6: a title with a 20+ character word (the agent's "antidisestablishmentariani…" picture) no longer reaches the row: it reads "Hand-off".
  }
}, 120_000)
