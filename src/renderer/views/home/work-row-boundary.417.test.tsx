/** 417 r3 (PM ruling after the agent's second review): ONE sanitiser at ONE boundary. Every string the Work panel draws for a
 *  row passes `safeRowText` at the panel's edge, whatever the row's source. This file feeds the same poisoned text through
 *  every source (a hand-off open, delivered, reported, closed by its pane; a graph step running and ended; a legacy close
 *  through `applyWorkCloses`, delivered and not; a Needs-you question; a hand-built row with every field raw) and asserts
 *  that none of the forbidden strings is in the panel's text or in any title attribute. All values are fake. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import { WorkPanel } from '../../components/workpanel/WorkPanel'
import { applyWorkCloses, workRows, type WorkRow } from '../home-work-model'
import type { AgentInteraction } from '../../../shared/agent-interactions'
import type { GraphRunView } from '../graph-model'
import { safeRowText } from './work-row-words'

const now = new Date(2026, 9, 11, 13).getTime()
const TOKEN = 'sk-' + 'ant-FAKE-ONLY-012345678901234567890', HEX = '0123456789abcdef0123456789abcdef', PASSWORD = 'FAKE_PASSWORD_ONLY'
const POISON = `Review ${TOKEN} and prefix_${TOKEN} with bearer abcdEFGHijklMNOPqrstUVWX id ${HEX} at https://user:${PASSWORD}@example.test/a?key=QUERYSECRET1 using "/Users/example/Client A/review.txt" and docs/private-key.txt and docs/internal/customer/notes.md and C:\\Users\\Example\\plan.txt and /tmp/report.txt password: hunter2xyz`
const FORBIDDEN = ['sk-' + 'ant-', 'abcdEFGHijklMNOPqrstUVWX', HEX, PASSWORD, 'QUERYSECRET1', 'user:', '/Users/', 'Client A', 'A/review', 'docs/', 'private-key', 'internal/customer', 'C:\\', 'Users\\', '/tmp/', 'hunter2xyz']

const pane = (id: string, title: string) => ({ paneId: id, sessionId: id, title, projectId: 'p' })
const pm = pane('pm', 'Lena T. — PM'), worker = pane('worker', 'Ava W. — Reviewer')
const receipt = (id: string, text: string, more: Partial<AgentInteraction> = {}): AgentInteraction =>
  ({ id, at: now - 1000, updatedAt: now - 1000, source: pm, target: worker, kind: 'review', status: 'delivered', text, truncated: false, ...more })
const run = { root: '/w', runId: 'g', graph: 'release-audit', domainId: 'p', startedAt: now - 5000,
  nodes: {
    ended: { state: 'passed', attempts: 0, agent: 'codex', paneId: 'gone-1', brief: POISON, latestPrompt: `You are Mara B. — Reviewer.\n\n${POISON}`, latestReport: `Earlier.\nDELIVERED: ${POISON}`, promptAt: now - 4000, reportAt: now - 1000 },
    running: { state: 'running', attempts: 0, agent: 'claude', paneId: 'gone-2', brief: POISON, latestPrompt: `You are Noor C. — Agent.\n\n${POISON}`, promptAt: now - 900 },
  }, edges: {}, verifies: {} } as unknown as GraphRunView

/** Rows from every source that can reach the panel. */
function everySource(): WorkRow[] {
  const fromRecords = workRows({ now, agents: [], runs: [run], receipts: [
    receipt('open', POISON),
    receipt('thin-token', TOKEN), receipt('thin-hex', HEX),
    receipt('delivered', POISON, { closed: { at: now - 1, by: 'delivered', evidence: `turn: DONE: ${POISON}` } }),
    receipt('verdict', POISON, { closed: { at: now - 1, by: 'delivered', evidence: `turn: VERDICT: FAIL — ${POISON}` } }),
    receipt('archived', POISON, { closed: { at: now - 1, by: 'pane-closed', evidence: `assignee pane archived ${POISON}` } }),
    receipt('reported', POISON, { reported: { at: now - 1, line: POISON } } as Partial<AgentInteraction>),
  ] }).rows
  const open = (id: string) => workRows({ now, agents: [], runs: [], receipts: [receipt(id, POISON)] }).rows
  const legacy = [
    ...applyWorkCloses(open('legacy-ok'), { 'legacy-ok': { kind: 'delivered', summary: POISON, at: now } }, now),
    ...applyWorkCloses(open('legacy-failed'), { 'legacy-failed': { kind: 'not-delivered', summary: POISON, at: now } }, now),
  ]
  const raw = (id: string, group: WorkRow['group'], more: Partial<WorkRow> = {}) => ({ id, source: 'delivery', group, glyph: 'waiting', at: now - 1, task: POISON, state: POISON, reason: POISON, details: POISON, owner: { ...worker, title: `Agent ${POISON}` }, sender: pm, ...more }) as unknown as WorkRow
  return [...fromRecords, ...legacy, raw('question', 'Needs you'), raw('fallback-open', 'Waiting', { runName: POISON }), raw('fallback-done', 'Done today', { outcome: POISON, runName: POISON }), raw('fallback-what', 'Done today', { what: POISON, outcome: POISON })]
}
const mount = (rows: WorkRow[]) => render(<WorkPanel rows={rows} now={now} open closedGroups={[]} sort="newest" onToggleOpen={vi.fn()} onToggleGroup={vi.fn()} onSort={vi.fn()} onSelect={vi.fn()} onOpen={vi.fn()} onShow={vi.fn()} onNeedsYou={vi.fn()} canShow={() => true} />).container
afterEach(cleanup)

describe('417 r3 · one sanitiser at the panel\'s edge', () => {
  it('rows from every source: no forbidden string in the panel\'s text or in any title attribute', () => {
    const rows = everySource()
    // Every source is really here, and the groups are all drawn (none folded away).
    for (const group of ['Needs you', 'Done today'] as const) expect(rows.some(r => r.group === group), group).toBe(true)
    expect(rows.some(r => r.group !== 'Needs you' && r.group !== 'Done today'), 'an open row').toBe(true)
    expect(rows.filter(r => r.source === 'graph')).toHaveLength(2)
    expect(rows.filter(r => r.outcome).length).toBeGreaterThanOrEqual(6)
    const c = mount(rows)
    expect(c.querySelectorAll('[data-work-row]').length).toBe(rows.length)
    const drawn = [c.textContent ?? '', ...[...c.querySelectorAll('[title]')].map(e => e.getAttribute('title') ?? ''), ...[...c.querySelectorAll('[aria-label]')].map(e => e.getAttribute('aria-label') ?? '')]
    for (const bad of FORBIDDEN) for (const text of drawn) expect(text.includes(bad), `"${bad}" in: ${text.slice(0, 300)}`).toBe(false)
    // What may be said still is: plain file names, the URL without its credentials and query, and the mark of a hidden value.
    const all = drawn.join('\n')
    expect(all).toContain('review.txt'); expect(all).toContain('notes.md'); expect(all).toContain('report.txt'); expect(all).toContain('plan.txt')
    expect(all).toContain('https://example.test/a'); expect(all).toContain('[hidden]')
  })
  it('each legacy and fallback branch, one row at a time (the outcome line and the title each exist and are clean)', () => {
    for (const row of everySource().filter(r => /legacy|fallback|thin|question/.test(r.id))) {
      const c = mount([row]), title = c.querySelector('.work-panel-title strong, .work-panel-needs-title, [data-work-row]')!.textContent ?? ''
      for (const bad of FORBIDDEN) { expect(title.includes(bad), `${row.id}: ${bad}`).toBe(false); expect((c.querySelector('.work-panel-outcome')?.textContent ?? '').includes(bad), `${row.id} outcome: ${bad}`).toBe(false) }
      cleanup()
    }
  })
  it('the sanitiser itself: idempotent, and words with a slash stay words', () => {
    const once = safeRowText(POISON)
    expect(safeRowText(once)).toBe(once)
    for (const bad of FORBIDDEN) expect(once.includes(bad), bad).toBe(false)
    for (const kept of ['Decide PASS/FAIL and/or hold for the 3/4 column layout', 'Due 2026/10/11 at 10:30: standup', 'Compare https://example.test/a_b/c_d with the staged page', 'Rename work-row-says-what-the-work-was-417 across the panel', 'Build Status: investigate the failing gate.'])
      expect(safeRowText(kept)).toBe(kept)
    expect(safeRowText('Inspect "/Users/example/Client A/review.txt" before the release')).toBe('Inspect review.txt before the release')
    expect(safeRowText('Inspect docs/private-key.txt before the release')).toBe('Inspect before the release')
    expect(safeRowText('Read docs/internal/customer/review.md and confirmed the result')).toBe('Read review.md and confirmed the result')
    expect(safeRowText('Updated /Users/example/Client A/review.txt safely')).toBe('Updated review.txt safely')
    expect(safeRowText('Inspect C:\\Users\\Example\\private-key.txt before the release')).toBe('Inspect before the release')
    expect(safeRowText('See https://user:FAKE_PASSWORD_ONLY@example.test/a?x=1#frag now')).toBe('See https://example.test/a now')
    expect(safeRowText('Review bearer abcdEFGHijklMNOPqrstUVWX before the release')).toBe('Review [hidden] before the release')
    expect(safeRowText('Compare /api/views with /api/tasks before release')).toBe('Compare with before release') // accepted cost (Ada, PM)
  })
})
