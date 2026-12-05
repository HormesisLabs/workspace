import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { Profiler } from 'react'
import type { ThreadRecord } from '../../../shared/pulse'
import type { JudgeCard } from '../../../shared/judge'
import type { WorkPrompt, WorkRow } from '../../views/home-work-model'

const NOW = new Date(2026, 9, 7, 14, 20).getTime()
const H = 3_600_000
const fx = vi.hoisted(() => ({ rows: [] as unknown[], prompts: [] as unknown[], cards: [] as unknown[] }))

vi.mock('../../views/home-work-model', async (orig) => ({ ...(await orig<typeof import('../../views/home-work-model')>()), workRows: () => ({ rows: fx.rows, unconfirmedRequests: 0 }), workPromptsOf: () => fx.prompts }))
vi.mock('../judge/DecisionsPill', () => ({ usePendingJudgeCards: () => fx.cards }))
vi.mock('../../stores/workObligations', () => ({ useWorkObligations: () => ({ obligations: [], unavailable: undefined }) }))
vi.mock('../../stores/lanes', () => ({ useLanes: () => [] }))
vi.mock('../../stores/notificationCenter', () => ({ useNotificationState: () => ({ pending: [], history: [], latest: null, expanded: false }) }))
vi.mock('../../stores/domainStore', () => ({ useDomainStore: (sel: (s: unknown) => unknown) => sel({ domains: [{ id: 'bb', name: 'BirdBite', icon: null }] }) }))
const nav = vi.hoisted(() => ({ approve: vi.fn(async () => 'sent'), open: vi.fn(async () => {}), decks: vi.fn() }))
vi.mock('../../views/HomeWorkRail', () => ({ approveJudgeCard: nav.approve, openWorkPaneInMap: nav.open }))
vi.mock('../judge/JudgeHost', () => ({ openDecisions: nav.decks }))
// Founder builds ship Pulse (FEATURES.projectPulse); these tests are the board itself, so the flag is on in both modes.
// The public build's "nothing at all" is PulseChip.flag.test.tsx.
vi.mock('../../../shared/feature-flags', async (orig) => {
  const m = await orig<typeof import('../../../shared/feature-flags')>()
  return { ...m, FEATURES: { ...m.FEATURES, projectPulse: true } }
})

import { pulseStore } from '../../stores/pulse'
import { PulseBoard } from './PulseBoard'
import { PulseChip } from './PulseChip'

const thread = (id: string, o: Partial<ThreadRecord> = {}): ThreadRecord => ({
  id, projectId: 'bb', title: id, area: 'bug', state: 'working', next: '', blockedOn: '', note: '', eta: '', etaAt: null, links: [],
  owner: { paneId: `p-${id}`, name: `Owner ${id}` }, helpers: [], lanes: [], laneStates: {}, asks: [], expectEveryMs: null, createdAt: 0, saidAt: NOW - H, saidBy: 'x',
  stateSince: NOW - H, events: [{ at: NOW - H, source: 'agent', text: 'Opened' }], stall: null, seenAt: NOW - 60_000, ownerState: 'working', parked: 0, ...o,
})
const card = (id: string, choices: Partial<JudgeCard['choices']>): JudgeCard => ({ id, title: id, question: '', state: 'pending', choices: { approve: false, reject: false, pick: [], ...choices }, commentRequired: false } as unknown as JudgeCard)
const row = (o: Partial<WorkRow> & { id: string }): WorkRow => ({ source: 'prompt', task: o.id, group: 'Needs you', state: 'Needs you', glyph: 'needs-you', projectId: 'bb', at: NOW - H, ...o })

const api = {
  judge: { decide: vi.fn(async () => ({ ok: true })) },
  pulse: { interrupt: vi.fn(async () => ({ ok: true })), ack: vi.fn(async () => ({ ok: true })), nudge: vi.fn(async () => ({ ok: true, status: 'delivered' })), setState: vi.fn(async () => ({ ok: true })), list: vi.fn(async () => ({ projects: [] })), onChanged: vi.fn(() => () => {}) },
  openExternalUrl: vi.fn(),
  toastAction: vi.fn(async () => ({})),
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW)
  ;(window as unknown as { workspace: unknown }).workspace = api
  pulseStore.__resetForTest()
  fx.rows = []; fx.prompts = []; fx.cards = []
  for (const f of [api.judge.decide, api.pulse.interrupt, api.pulse.ack, api.pulse.nudge, nav.approve, nav.open, nav.decks]) f.mockClear()
  try { localStorage.clear() } catch { /* none */ }
})
afterEach(() => { cleanup(); vi.useRealTimers() })

describe('PulseBoard', () => {
  const threads = [
    thread('591', { title: '#591 Outlook token refresh loop', stall: { kind: 'hung-turn', tone: 'red', text: 'Hung turn 12 h · 7 parked', since: NOW - 11 * H } }),
    thread('pilot', { title: 'Accountant portal pilot', area: 'feature', next: 'Onboard firm 1', asks: [{ kind: 'judge', id: 'c-pick', at: NOW - 2 * H }] }),
    thread('mc', { title: 'Morning card', area: 'feature', state: 'blocked', blockedOn: 'Postmark DKIM' }),
    thread('seo', { title: 'SEO cluster', area: 'marketing', eta: 'fri' }),
    thread('ef', { title: 'e-Factura scans', state: 'done', stateSince: NOW - 2 * H }),
  ]
  const setup = () => {
    pulseStore.__setForTest('bb', threads)
    fx.cards = [card('c-pick', { pick: ['Free for 60 days', '€19 per firm per month'] })]
    fx.prompts = [{ id: 'n1', attentionKey: 'k-stall', title: 'Needs you', createdAt: NOW - 9 * H, pending: true, agentNotice: { kind: 'question', incidentId: 'pulse:bb:591:hung-turn' } } as unknown as WorkPrompt]
    fx.rows = [
      row({ id: 'judge:c-pick', judgeCardId: 'c-pick', task: 'Pilot pricing for 3 firms', owner: { paneId: 'p-pilot', sessionId: '', title: 'Owner pilot' } }),
      row({ id: 'prompt:k-stall', task: 'Needs you · #591: Hung turn 12 h', at: NOW - 9 * H }),
    ]
    return render(<PulseBoard projectId="bb" />)
  }

  it('groups threads by area, puts the asked thread first, shows the stall, the blocker and the said / alive clocks', () => {
    setup()
    const list = screen.getByRole('region', { name: 'Threads' })
    const groups = within(list).getAllByRole('group').map((g) => g.getAttribute('aria-label'))
    expect(groups).toEqual(['Features', 'Bugs', 'Marketing'])
    const features = within(list).getByRole('group', { name: 'Features' })
    expect(within(features).getAllByRole('button').map((b) => b.querySelector('.pulse-rtitle')?.textContent)).toEqual(['Accountant portal pilot', 'Morning card'])
    expect(within(features).getAllByText('Waiting on you').length).toBeGreaterThan(0)
    expect(screen.getByText('Hung turn 12 h · 7 parked')).toBeTruthy()
    expect(screen.getByText('Postmark DKIM', { exact: false })).toBeTruthy()
    expect(screen.getAllByText('said 1 h ago').length).toBeGreaterThan(0)
    expect(screen.getByText(/Paused and done today · 1/)).toBeTruthy()
  })

  it('Waiting on you: the red stall first; Interrupt and resume calls Pulse for that thread', async () => {
    setup()
    const asks = screen.getByRole('complementary', { name: 'Waiting on you' })
    const cards = asks.querySelectorAll('.pulse-ask')
    expect(cards).toHaveLength(2)
    expect(cards[0]!.getAttribute('data-red')).toBe('')
    await act(async () => { fireEvent.click(within(cards[0] as HTMLElement).getByText('Interrupt and resume')) })
    expect(api.pulse.interrupt).toHaveBeenCalledWith('bb', '591')
  })

  it('a pick card answers in one click: choose, Send pick → judge.decide with the pick (and the comment)', async () => {
    setup()
    const pickCard = screen.getByRole('complementary', { name: 'Waiting on you' }).querySelectorAll('.pulse-ask')[1] as HTMLElement
    const send = within(pickCard).getByText('Send pick') as HTMLButtonElement
    expect(send.disabled).toBe(true)
    fireEvent.click(within(pickCard).getByText('€19 per firm per month'))
    fireEvent.change(within(pickCard).getByLabelText('Comment'), { target: { value: 'start in Nov' } })
    await act(async () => { fireEvent.click(send) })
    expect(api.judge.decide).toHaveBeenCalledWith({ id: 'c-pick', choice: 'pick', pick: '€19 per firm per month', comment: 'start in Nov' })
  })

  it('an approve card uses the Work panel\'s approve path; a plain question opens the pane to answer', async () => {
    pulseStore.__setForTest('bb', [thread('310', { title: '#310 duplicates' })])
    fx.cards = [card('c-ok', { approve: true, reject: true })]
    fx.rows = [row({ id: 'judge:c-ok', judgeCardId: 'c-ok', task: 'Merge 214 duplicates' }), row({ id: 'prompt:q', task: 'Which branch?', owner: { paneId: 'p-x', sessionId: '', title: 'Kip' } })]
    render(<PulseBoard projectId="bb" />)
    await act(async () => { fireEvent.click(screen.getByText('Approve')) })
    expect(nav.approve).toHaveBeenCalledWith('c-ok')
    await act(async () => { fireEvent.click(screen.getByText('Open to answer')) })
    expect(nav.open).toHaveBeenCalledTimes(1)
  })

  it('a row opens its detail; Ask for an update nudges the owner through Pulse', async () => {
    setup()
    fireEvent.click(screen.getByText('SEO cluster'))
    const drawer = screen.getByRole('complementary', { name: 'Thread detail' })
    expect(within(drawer).getByText('Liveness (Workspace measures this)')).toBeTruthy()
    await act(async () => { fireEvent.click(within(drawer).getByText('Ask for an update')) })
    expect(api.pulse.nudge).toHaveBeenCalledWith('bb', 'seo')
  })

  it('the Stalled chip filters to stalled threads; a project with no threads says how they appear', () => {
    setup()
    fireEvent.click(screen.getByRole('button', { name: /Stalled/ }))
    const list = screen.getByRole('region', { name: 'Threads' })
    expect(list.querySelectorAll('.pulse-row')).toHaveLength(1)
    cleanup()
    render(<PulseBoard projectId="empty" />)
    expect(screen.getByText(/No threads yet/)).toBeTruthy()
  })
})

describe('PulseChip (map header)', () => {
  it('renders nothing for a project without threads; counts open, stuck and for-you when it has them', () => {
    const { container, rerender } = render(<PulseChip projectId="bb" title="BirdBite" forYou={3} />)
    expect(container.textContent).toBe('')
    act(() => pulseStore.__setForTest('bb', [thread('a', { stall: { kind: 'owner-gone', tone: 'red', text: 'x', since: 0 } }), thread('b'), thread('c', { state: 'done' })]))
    rerender(<PulseChip projectId="bb" title="BirdBite" forYou={3} />)
    expect(container.textContent).toBe('Pulse · 3 for you · 1 stuck')
    expect(screen.getByRole('button').getAttribute('aria-label')).toBe('Open BirdBite Pulse: 3 waiting on you, 1 stuck, 2 open threads')
  })
  it('50 thread updates that change no number re-render the chip zero times', () => {
    act(() => pulseStore.__setForTest('bb', [thread('a'), thread('b')]))
    let commits = 0
    render(<Profiler id="chip" onRender={() => { commits++ }}><PulseChip projectId="bb" title="B" /></Profiler>)
    const before = commits
    for (let i = 0; i < 50; i++) act(() => pulseStore.__setForTest('bb', [thread('a', { next: `step ${i}`, events: [{ at: NOW + i, source: 'agent', text: `e${i}` }] }), thread('b')]))
    expect(commits - before).toBe(0)
    act(() => pulseStore.__setForTest('bb', [thread('a', { stall: { kind: 'silent', tone: 'amber', text: 's', since: 0 } }), thread('b'), thread('c')]))
    expect(commits - before).toBe(1)
  })
})

// 360 r2: the Codex final review's board probes (the agent, verifier360-board.test.tsx), adopted with payload assertions.
describe('r2 · review findings', () => {
  it('F4: snoozing an ask hides the card but the thread still reads Waiting on you; nothing is decided', () => {
    pulseStore.__setForTest('bb', [thread('a', { asks: [{ kind: 'judge', id: 'card-a', at: NOW - H }] })])
    fx.cards = [card('card-a', { approve: true, reject: true })]; fx.rows = [row({ id: 'judge:card-a', judgeCardId: 'card-a', task: 'Question' })]
    render(<PulseBoard projectId="bb" />)
    const list = screen.getByRole('region', { name: 'Threads' })
    expect(within(list).getByText('Waiting on you')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Snooze 2 h' }))
    expect(within(list).getByText('Waiting on you')).toBeTruthy()
    expect(screen.getByRole('complementary', { name: 'Waiting on you' }).querySelectorAll('.pulse-ask')).toHaveLength(0)
    expect(api.judge.decide).not.toHaveBeenCalled(); expect(nav.approve).not.toHaveBeenCalled()
  })
  it('F5: a pick-only card sends a text-only answer as choice "answer" with the text', async () => {
    pulseStore.__setForTest('bb', [thread('a')]); fx.cards = [card('card-a', { pick: ['A', 'B'] })]; fx.rows = [row({ id: 'judge:card-a', judgeCardId: 'card-a', task: 'Question' })]
    render(<PulseBoard projectId="bb" />)
    fireEvent.change(screen.getByLabelText('Comment'), { target: { value: 'Use a third option' } })
    await act(async () => { fireEvent.click(screen.getByText('Send answer')) })
    expect(api.judge.decide).toHaveBeenCalledWith({ id: 'card-a', choice: 'answer', comment: 'Use a third option' })
  })
  it('F5: a comment-required card is answerable here (approve waits for the comment, then carries it)', async () => {
    pulseStore.__setForTest('bb', [thread('a')]); fx.cards = [{ ...card('card-r', { approve: true, reject: true }), commentRequired: true } as JudgeCard]
    fx.rows = [row({ id: 'judge:card-r', judgeCardId: 'card-r', task: 'Why?' })]
    render(<PulseBoard projectId="bb" />)
    expect((screen.getByText('Approve') as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('Comment'), { target: { value: 'ok, ship it' } })
    await act(async () => { fireEvent.click(screen.getByText('Approve')) })
    expect(api.judge.decide).toHaveBeenCalledWith({ id: 'card-r', choice: 'approve', comment: 'ok, ship it' })
  })
})
