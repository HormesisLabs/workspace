import { useOnboardingGuide } from '../../lib/onboarding-guide'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { WorkPanel, type WorkPanelProps } from './WorkPanel'
import { needsYouMeta, readWorkSort, sortWorkRows, workAge, workStateWord } from './work-panel-model'
import { JARGON_BAN } from '../../views/home/home-copy'
import { needsYouAction } from './NeedsYouRow'
import type { WorkRow } from '../../views/home-work-model'

const NOW = 10_000_000
const row = (over: Partial<WorkRow> & { id: string }): WorkRow => ({ source: 'graph', task: over.id, group: 'Working', state: 'Working', glyph: 'working', owner: { paneId: `p-${over.id}`, sessionId: `s-${over.id}`, title: 'Sam' }, ...over })
const rows: WorkRow[] = [
  row({ id: 'judge', source: 'prompt', group: 'Needs you', state: 'Needs your decision', glyph: 'needs-you', task: 'run npm test', owner: { paneId: 'p-nora', sessionId: 's-nora', title: 'Nora', group: 'Backend' } as WorkRow['owner'], judgeCardId: 'card-1', judgeApprovable: true, at: NOW - 120_000, reason: 'Judge card' }),
  row({ id: 'pick', source: 'prompt', group: 'Needs you', state: 'Needs your decision', glyph: 'needs-you', task: 'pick a layout', owner: { paneId: 'p-nora', sessionId: 's-nora', title: 'Nora' }, judgeCardId: 'card-2', judgeApprovable: false, at: NOW - 100_000 }),
  row({ id: 'ask', source: 'prompt', group: 'Needs you', state: 'Needs your answer', glyph: 'needs-you', task: 'Which branch?', owner: { paneId: 'p-kip', sessionId: 's-kip', title: 'Kip' }, at: NOW - 300_000, reason: 'AskUserQuestion', runName: 'Release contracts' }),
  row({ id: 'fix', task: 'Fix container overlap', at: NOW - 240_000, sender: { paneId: 'p-lior', sessionId: 's-lior', title: 'Lior' } }),
  row({ id: 'review', group: 'In review', state: 'In review', glyph: 'review', task: 'Review sidebar graphs', at: NOW - 720_000 }),
  row({ id: 'old', task: 'Older task', at: NOW - 3_600_000, state: 'Blocked · responder not recorded', owner: { paneId: 'p-x', sessionId: 's-x', title: 'Agent p-x' } }),
  row({ id: 'resume', group: 'Waiting', state: 'Needs resume', glyph: 'waiting', task: 'Resume me', owner: undefined }),
  row({ id: 'done', group: 'Done today', state: 'Accepted', glyph: 'accepted', task: 'Shipped', at: NOW - 60_000 }),
]
const fns = () => ({ onToggleOpen: vi.fn(), onToggleGroup: vi.fn(), onSort: vi.fn(), onSelect: vi.fn(), onOpen: vi.fn(), onShow: vi.fn(), onNeedsYou: vi.fn(), canShow: () => true })
function mount(over: Partial<WorkPanelProps> = {}) {
  const f = fns()
  const r = render(<WorkPanel rows={rows} now={NOW} open closedGroups={['Done today']} sort="newest" {...f} {...over} />)
  return { ...f, ...r }
}
afterEach(() => { cleanup(); useOnboardingGuide.setState({ needsYou: false }) })

describe('work-panel-model', () => {
  it('sorts newest / oldest inside the list and keeps arrival order for stable and for untimed rows', () => {
    const list = [row({ id: 'a', at: 1 }), row({ id: 'b' }), row({ id: 'c', at: 3 }), row({ id: 'd', at: 2 })]
    expect(sortWorkRows(list, 'newest').map(r => r.id)).toEqual(['c', 'd', 'a', 'b'])
    expect(sortWorkRows(list, 'oldest').map(r => r.id)).toEqual(['a', 'd', 'c', 'b'])
    expect(sortWorkRows(list, 'stable')).toBe(list)
    expect(readWorkSort('oldest')).toBe('oldest')
    expect(readWorkSort('bogus')).toBe('newest')
  })
  it('formats ages in the sheet style', () => {
    expect(workAge(undefined, NOW)).toBe('')
    expect(workAge(NOW - 30_000, NOW)).toBe('now')
    expect(workAge(NOW - 120_000, NOW)).toBe('2m')
    expect(workAge(NOW - 7_200_000, NOW)).toBe('2h')
    expect(workAge(NOW - 2 * 86_400_000, NOW)).toBe('2d')
  })
  it('turns a Needs-you row into the shared headline', () => {
    expect(needsYouAction(rows[0])).toMatchObject({ kind: 'decision', text: 'Nora needs a decision: run npm test', verb: 'Decide…' })
    expect(needsYouAction(rows[2])).toMatchObject({ kind: 'question', text: 'Kip asks: Which branch?' })
    expect(needsYouAction(rows[3])).toBeUndefined()
  })
})

describe('WorkPanel', () => {
  it('step 5 reveals the real empty Needs-you section without adding an item to the count', () => {
    useOnboardingGuide.setState({ needsYou: true })
    mount({ rows: [] })
    expect(screen.getByRole('region', { name: 'Needs you' })).toBeTruthy()
    expect(screen.getByRole('button', { name: /Needs you/ })).toHaveTextContent('0')
    expect(screen.getByLabelText('0 open')).toBeTruthy()
    expect(document.querySelectorAll('[data-work-row]')).toHaveLength(0)
  })

  it('renders the header strip with the open count and the sort control, groups in fixed order with counts, Done today closed', () => {
    mount()
    expect(screen.getByRole('button', { name: 'Collapse Work rail' })).toHaveTextContent('Work')
    // §15: the open count sits in the section count column, not in the label; sort is an icon control like Recent's.
    expect(screen.getByLabelText('7 open')).toHaveTextContent('7')
    expect(screen.getByRole('button', { name: /Sort: Newest/ }).querySelector('svg')).not.toBeNull()
    expect(screen.getByRole('button', { name: /Sort: Newest/ })).toBeVisible()
    const sections = [...document.querySelectorAll('.home-work-scroll section')].map(s => s.getAttribute('aria-label'))
    expect(sections).toEqual(['Needs you', 'Working', 'In review', 'Waiting', 'Done today'])
    expect(within(screen.getByRole('region', { name: 'Needs you' })).getByRole('button', { name: /Needs you/ })).toHaveTextContent('3')
    expect(screen.getByRole('button', { name: /Done today/ })).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByText('Shipped')).toBeNull()
  })

  it('orders rows inside a group by the sort and opens the sort menu', () => {
    const { onSort } = mount()
    const working = [...within(screen.getByRole('region', { name: 'Working' })).getAllByRole('button')].filter(b => b.hasAttribute('data-work-row')).map(b => b.getAttribute('data-work-row'))
    expect(working).toEqual(['fix', 'old'])
    fireEvent.click(screen.getByRole('button', { name: /Sort: Newest/ }))
    fireEvent.click(within(screen.getByRole('menu', { name: 'Sort work' })).getByRole('menuitemradio', { name: /Oldest/ }))
    expect(onSort).toHaveBeenCalledWith('oldest')
    cleanup()
    mount({ sort: 'oldest' })
    const oldest = [...within(screen.getByRole('region', { name: 'Working' })).getAllByRole('button')].filter(b => b.hasAttribute('data-work-row')).map(b => b.getAttribute('data-work-row'))
    expect(oldest).toEqual(['old', 'fix'])
  })

  it('draws a task row as glyph · title · age with a sender → owner · state meta line', () => {
    mount()
    const fix = document.querySelector('[data-work-row="fix"]')!
    // §14: Working is the live pulse, neutral — never the look of Needs you.
    expect(fix.querySelector('.work-panel-glyph svg')).toHaveAttribute('data-icon', 'working')
    expect(fix.querySelector('.work-panel-title')).toHaveTextContent('Fix container overlap')
    expect(fix.querySelector('time')).toHaveTextContent('4m')
    expect(fix.querySelector('.work-panel-meta')!.textContent).toMatch(/Lior→SamWorking/)
    expect(document.querySelector('[data-work-row="review"] .work-panel-glyph svg')).toHaveAttribute('data-icon', 'awaiting-verify')
  })

  it('§14: a decision row is titled by its card with the agent second, flagged (hand, accent) and has one Decide that opens the card in place — never Open to the pane; questions keep Open to answer; other rows get Show on map', () => {
    const { onNeedsYou, onOpen, onShow } = mount()
    const judge = document.querySelector('[data-work-row="judge"]')!
    expect(judge.querySelector('.work-panel-headline')).toHaveTextContent(/^run npm test$/)
    expect(judge.querySelector('.work-panel-meta')).toHaveTextContent('Nora · Backend')
    expect(judge.textContent).not.toContain('needs a decision')
    expect(judge.querySelector('.work-panel-glyph svg')).toHaveAttribute('data-icon', 'waits-human')
    expect(judge.closest('article')).toHaveAttribute('data-decision')
    expect(judge.closest('article')).toHaveAttribute('data-needs-you')
    const judgeActions = within(judge.closest('article')!)
    expect(judgeActions.queryByRole('button', { name: 'Approve' })).toBeNull()
    expect(judgeActions.queryByRole('button', { name: 'Open' })).toBeNull()
    expect(judgeActions.queryByRole('button', { name: 'Show on map' })).toBeNull()
    fireEvent.click(judgeActions.getByRole('button', { name: 'Decide' }))
    expect(onNeedsYou).toHaveBeenCalledWith(rows[0], 'decide')
    // A click on the row itself opens the card (onOpen → the deck), it does not select the agent.
    fireEvent.click(judge)
    expect(onOpen).toHaveBeenCalledWith(rows[0])

    const pick = within(document.querySelector('[data-work-row="pick"]')!.closest('article')!)
    fireEvent.click(pick.getByRole('button', { name: 'Decide' }))
    expect(onNeedsYou).toHaveBeenCalledWith(rows[1], 'decide')

    const askRow = document.querySelector('[data-work-row="ask"]')!
    expect(askRow.querySelector('.work-panel-meta')).toHaveTextContent('Release contracts')
    expect(askRow.textContent).not.toContain('AskUserQuestion')
    const ask = within(askRow.closest('article')!)
    fireEvent.click(ask.getByRole('button', { name: 'Open to answer' }))
    expect(onNeedsYou).toHaveBeenCalledWith(rows[2], 'answer')

    const fix = within(document.querySelector('[data-work-row="fix"]')!.closest('article')!)
    fireEvent.click(fix.getByRole('button', { name: 'Show on map' }))
    expect(onShow).toHaveBeenCalledWith(rows[3])
    fireEvent.click(fix.getByRole('button', { name: 'Open' }))
    expect(onOpen).toHaveBeenCalledWith(rows[3])
  })

  it('disables Decide while the row is busy', () => {
    const { onNeedsYou } = mount({ busyRows: new Set(['judge']) })
    const approve = within(document.querySelector('[data-work-row="judge"]')!.closest('article')!).getByRole('button', { name: 'Decide' })
    expect(approve).toBeDisabled()
    fireEvent.click(approve)
    expect(onNeedsYou).not.toHaveBeenCalled()
  })

  it('says only the §16.2 word for a state and omits missing owners: no ban-list prose reaches the panel', () => {
    mount({ closedGroups: [] })
    const old = document.querySelector('[data-work-row="old"]')!
    expect(old.querySelector('[data-state-word]')).toHaveTextContent('Working')
    expect(old.textContent).not.toMatch(/responder not recorded/i)
    const resume = document.querySelector('[data-work-row="resume"]')!
    expect(resume.querySelector('[data-state-word]')).toHaveTextContent('Stopped')
    expect(resume.textContent).not.toMatch(/not recorded|Needs resume/i)
    expect(document.querySelector('[data-work-row="done"] [data-state-word]')).toHaveTextContent('Done')
    expect(document.querySelector('[data-work-row="done"]')!.textContent).not.toMatch(/Accepted/)
    const text = document.querySelector('.work-panel')!.textContent ?? ''
    for (const re of JARGON_BAN) expect(text).not.toMatch(re)
    expect(text).not.toMatch(/\b(Accepted|Needs resume|Awaiting answer|not recorded|Not started|Time not recorded|No open work)\b/i)
    expect(document.querySelector('time[title="Time not recorded"]')).toBeNull()
  })

  it('maps every model state to one vocabulary word', () => {
    const w = (state: string, glyph: WorkRow['glyph'] = 'waiting', group: WorkRow['group'] = 'Waiting') => workStateWord(row({ id: state, state, glyph, group }))
    expect(w('Accepted', 'accepted', 'Done today')).toBe('Done')
    expect(w('Replied', 'accepted', 'Done today')).toBe('Replied')
    expect(w('Reported DELIVERED', 'accepted', 'Done today')).toBe('Finished')
    expect(w('Finished', 'accepted', 'Done today')).toBe('Finished')
    expect(w("Couldn't finish: tests red", 'failed', 'Done today')).toBe('Not delivered')
    expect(w('Reported NOT DELIVERED', 'failed', 'Done today')).toBe('Not delivered')
    expect(w('Graph node finished', 'accepted', 'Done today')).toBe('Done')
    expect(w('In repair · attempt 2', 'working', 'Working')).toBe('Retrying')
    expect(w('Waiting for review', 'review', 'In review')).toBe('In review')
    expect(w('Review assigned', 'review', 'In review')).toBe('In review')
    expect(w('Reviewing', 'review', 'In review')).toBe('Reviewing')
    expect(w('Blocked · responder not recorded', 'working', 'Working')).toBe('Working')
    expect(w('Awaiting answer · you')).toBe('Waiting')
    expect(w('Sent · recipient pane not open', 'pending')).toBe('Sent')
    expect(w('Not started', 'pending')).toBe('Sent')
    expect(w('Idle · assigned')).toBe('Idle')
    expect(w('Assigned · activity not reported')).toBe('Waiting')
    expect(w('Tracking paused')).toBe('Paused')
    expect(needsYouMeta(row({ id: 'x', runName: 'Run A' }), 'HW')).toBe('HW · Run A')
    expect(needsYouMeta(row({ id: 'y', owner: undefined }), undefined)).toBe('')
  })

  it('lets the host replace the Needs-you row body', () => {
    mount({ renderNeedsYou: r => <em data-testid="custom">{r.id}</em> })
    expect(screen.getAllByTestId('custom').map(e => e.textContent)).toEqual(['pick', 'judge', 'ask'])
  })

  it('keeps selection, keyboard travel and paging behaviour', () => {
    const { onSelect } = mount({ selectedPaneId: 'p-fix', page: 1 })
    expect(document.querySelector('[data-work-row="fix"]')).toHaveAttribute('aria-pressed', 'true')
    expect(document.querySelector('[data-work-row="old"]')).toBeNull()
    fireEvent.click(within(screen.getByRole('region', { name: 'Working' })).getByRole('button', { name: 'Show 1 more · 1 remaining' }))
    expect(document.querySelector('[data-work-row="old"]')).not.toBeNull()
    const first = document.querySelector<HTMLButtonElement>('[data-work-row="pick"]')!
    first.focus()
    fireEvent.focus(first)
    fireEvent.keyDown(first, { key: 'ArrowDown' })
    // 'ask' is paged out (page 1), so the next visible row is in Working.
    expect(document.activeElement).toHaveAttribute('data-work-row', 'fix')
    fireEvent.click(document.activeElement!)
    expect(onSelect).toHaveBeenCalledWith(rows[3])
  })

  it('collapses to the header strip only and reports empty and unavailable states', () => {
    cleanup()
    mount({ open: false })
    expect(screen.getByRole('button', { name: 'Open Work rail' })).toHaveAttribute('aria-expanded', 'false')
    expect(document.querySelector('.home-work-scroll')).toBeNull()
    cleanup()
    mount({ rows: [rows[rows.length - 1]] })
    expect(screen.getByRole('status')).toHaveTextContent('Nothing open.')
    cleanup()
    mount({ rows: [], unavailable: 'Follow-up status unavailable' })
    expect(screen.getByRole('status')).toHaveTextContent('Follow-up status unavailable')
  })
})
