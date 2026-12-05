/** 417 r4 (PM ruling after the agent's third review: FAIL CLOSED). Text taken from a brief or a report becomes a row's title
 *  or outcome only when `rowTextAllowed` passes it; otherwise the row says what it said before 417 (its `task`, the state
 *  word, no outcome line). Every Needs-you label is cleaned too. the agent's r3 cases are kept here as regressions, asserting
 *  the safe text or the old fallback. All values are fake. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import { WorkPanel } from '../../components/workpanel/WorkPanel'
import { workRows, workTaskTitle, type WorkRow } from '../home-work-model'
import type { AgentInteraction } from '../../../shared/agent-interactions'
import { useDomainStore } from '../../stores/domainStore'
import { rowTextAllowed } from './work-row-words'

const now = new Date(2026, 9, 11, 13).getTime()
const TOKEN = 'sk-' + 'ant-FAKE-ONLY-012345678901234567890'
const pane = (id: string, title: string) => ({ paneId: id, sessionId: id, title, projectId: 'p' })
const pm = pane('pm', 'Lena T. — PM'), worker = pane('worker', 'Ava W. — Reviewer')
const rows = (text: string, closed?: AgentInteraction['closed']): WorkRow[] =>
  workRows({ now, runs: [], agents: [], receipts: [{ id: 'r', at: now - 1000, updatedAt: now - 1000, source: pm, target: worker, kind: 'review', status: 'delivered', text, truncated: false, ...(closed ? { closed } : {}) }] }).rows
const mount = (rs: WorkRow[]) => render(<WorkPanel rows={rs} now={now} open closedGroups={[]} sort="newest" onToggleOpen={vi.fn()} onToggleGroup={vi.fn()} onSort={vi.fn()} onSelect={vi.fn()} onOpen={vi.fn()} onShow={vi.fn()} onNeedsYou={vi.fn()} canShow={() => true} />).container
const drawn = (c: HTMLElement) => [c.textContent ?? '', ...[...c.querySelectorAll('[title],[aria-label]')].map(e => `${e.getAttribute('title') ?? ''}${e.getAttribute('aria-label') ?? ''}`)].join('\n')
const titleOf = (c: HTMLElement) => c.querySelector('.work-panel-title strong')!.textContent!
afterEach(() => { cleanup(); useDomainStore.setState({ domains: [] }) })

describe('417 r4 · the allow test', () => {
  it('passes plain words, file names and plain URLs', () => {
    for (const ok of ['Final independent review, local only, nothing is pushed', '399 r2 · A review for RC2 (Tasks drawer scoped to what was opened)',
      'Please read REVIEW.md and rerun the failing gate', 'Compare https://example.test/release and rerun the gate',
      'Queue watch complete; required report verified, deduplication preserved, production SELECT-only.', 'Prod queue watch · check'])
      expect(rowTextAllowed(ok), ok).toBe(true)
  })
  it('refuses anything that could be a path, a credential or a key', () => {
    for (const bad of ['Inspect password: sunshine before release', 'Inspect password sunshine before release', 'Inspect password="correct horse battery staple" before release',
      'Set api_key=syntheticvalue', 'Use token abc123', 'Inspect "C:\\Users\\Example\\Client A\\review.txt" before release', 'Inspect file:///Users/example/private/notes.txt',
      'Read /tmp/report.txt', 'Read docs/review.md', 'Open ~/notes', 'Read tmp/next191/397b-closing/r2', 'Open ./notes', 'See src/main/index', 'a=b', 'See https://user:pw@example.test/a', 'See https://example.test/a?x=1',
      'See ftp://example.test/a', `Review ${TOKEN}`, `Review prefix_${TOKEN}`, 'Check ghp_abcdefgh', 'Use the session a8Kd93LmQ27xPz41Bv60Tn58Rw', 'Bearer abcdEFGHij',
      'See https://example.test/a8Kd93LmQ27xPz41Bv60Tn58Rw now', 'VERDICT: PASS hunter2', 'Inspect "pass" "sunshine" before release',
      'Inspect passphrase sunshine before release', 'Use the key: abc', 'Set the session aBcDeFgHiJkLmN now', 'Rotate the secret sauce'])
      expect(rowTextAllowed(bad), bad).toBe(false)
    // r7: a word that only MAY name a credential passes before plain words; one slash between two plain words is not a path.
    for (const ok of ['Fix the session restore bug', 'Review the token refresh', 'Check the key bindings', 'Review the cookie jar', 'Pass the review to Uma',
      'Verdict: PASS — the probes are green', 'Keep the private build notes short', 'Decide PASS/FAIL and/or hold for the 3/4 column layout'])
      expect(rowTextAllowed(ok), ok).toBe(true)
    for (const bad of ['Decide /PASS', 'a/b/c', 'Read notes/today.md'])
      expect(rowTextAllowed(bad), bad).toBe(false)
  })
})

describe('417 r4 · Ada\'s r3 cases, rendered: the safe text or the old fallback, never the value', () => {
  for (const [input, bad] of [
    ['password: sunshine', 'sunshine'], ['password="correct horse battery staple"', 'correct horse'], ['token=abc123', 'abc123'], ['api_key=syntheticvalue', 'syntheticvalue'],
    ['"C:\\Users\\Example\\Client A\\review.txt"', 'A\\review.txt'], ['file:///Users/example/private/notes.txt', '/Users/'], ['path=/Users/example/private/notes.txt', '/Users/'],
  ]) it(`Inspect ${input} before release`, () => {
    const text = `Inspect ${input} before release`, rs = rows(text), c = mount(rs), all = drawn(c)
    expect(all).not.toContain(bad)
    expect(all).not.toContain('Client A')
    // Either the 417 title, which then passed the allow test (a file NAME at most), or — refused — the pre-417 one, cleaned.
    const title = titleOf(c)
    // r6: the old title only if it passes the allow test itself; else the fixed one.
    expect(title === 'Hand-off' || rowTextAllowed(title), title).toBe(true)
    expect(title === 'Hand-off' || title === rs[0].what || title === rs[0].task, title).toBe(true)
    expect(rs[0].task).toBe(workTaskTitle(text) || 'Review request')
  })
  it('r5: a closed hand-off whose closing line names a credential shows only its fixed word, never the value', () => {
    const c = mount(rows('Review the parser changes', { by: 'delivered', at: now - 1, evidence: 'turn: DONE: rotated, password: sunshine' }))
    expect(drawn(c)).not.toContain('sunshine')
    expect(c.querySelector('.work-panel-outcome')?.textContent).toBe('Done')
    expect(c.querySelector('[data-state-word]')?.textContent).toMatch(/^(Done|Finished)/)
  })
  it('r5: a safe closing line shows as its fixed word too; nothing after the keyword is drawn', () => {
    const c = mount(rows('Review the parser changes', { by: 'delivered', at: now - 1, evidence: 'turn: VERDICT: PASS — all six probes green' }))
    expect(c.querySelector('.work-panel-outcome')?.textContent).toBe('Passed')
    expect(drawn(c)).not.toContain('six probes')
  })
  it('safe useful text and a plain URL survive', () => {
    expect(drawn(mount(rows('Compare https://example.test/release and rerun the gate')))).toContain('https://example.test/release')
  })
})

describe('417 r4 · every Needs-you label is clean (Reviewer r3 finding 3)', () => {
  const ask = (more: Record<string, unknown>) => rows('Review the gate').map(r => ({ ...r, group: 'Needs you' as const, ...more }) as WorkRow)
  it('answer recipient, in the meta line and the Mark answered tooltip', () => {
    expect(drawn(mount(ask({ askerGone: true, markAnswered: true, answerTo: { paneId: 'lead', name: TOKEN } })))).not.toContain(TOKEN)
  })
  it('the project name', () => {
    useDomainStore.setState({ domains: [{ id: 'p', name: `Review ${TOKEN}` } as never] })
    expect(drawn(mount(ask({})))).not.toContain(TOKEN)
  })
  it('the owner\'s group', () => {
    expect(drawn(mount(rows('Review the gate').map(r => ({ ...r, group: 'Needs you' as const, owner: { ...r.owner!, group: TOKEN } }) as WorkRow)))).not.toContain(TOKEN)
  })
  it('the action still gets the original row (ids intact)', () => {
    const onNeedsYou = vi.fn(), rs = ask({ markAnswered: true, answerTo: { paneId: 'lead', name: 'Lena T.' } })
    const c = render(<WorkPanel rows={rs} now={now} open closedGroups={[]} sort="newest" onToggleOpen={vi.fn()} onToggleGroup={vi.fn()} onSort={vi.fn()} onSelect={vi.fn()} onOpen={vi.fn()} onShow={vi.fn()} onNeedsYou={onNeedsYou} canShow={() => true} />).container
    ;(c.querySelector('.work-panel-mark-answered') as HTMLButtonElement).click()
    expect(onNeedsYou).toHaveBeenCalledWith(rs[0], 'mark-answered')
  })
})
