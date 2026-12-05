import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DependencyBadges, SvgDependencyBadges, badgeSlots } from './Badges'
import type { AgentWait, HumanAction } from './human-actions'

afterEach(() => { cleanup(); vi.useRealTimers() })
const human = (id: string, over: Partial<HumanAction> = {}): HumanAction => ({ id, kind: 'approval', paneId: 'lior', owner: 'Lior', text: `Lior needs approval ${id}`, verb: 'Approve in pane', projectKey: 'p', at: 1, ...over })
const wait = (id: string, over: Partial<AgentWait> = {}): AgentWait => ({ id, kind: 'review', paneId: 'lior', otherPaneId: 'amira', otherName: 'Amira', text: 'Waiting for Amira: review of A4', projectKey: 'p', at: 1, ...over })

describe('slots (§18.3)', () => {
  it('fills the corner from the right: A then B, B moves into A when A is empty', () => {
    const both = badgeSlots(2, 3)
    expect(both.map(s => [s.which, s.right])).toEqual([['human', 0], ['agent', both[0].width + 4]])
    expect(badgeSlots(0, 3).map(s => [s.which, s.right])).toEqual([['agent', 0]])
    expect(badgeSlots(0, 0)).toEqual([])
  })
})

describe('map badges', () => {
  const draw = (props: Partial<Parameters<typeof SvgDependencyBadges>[0]> = {}) => render(<svg><SvgDependencyBadges x={100} y={20} scope="Lior" now={120_000} human={[human('1'), human('2', { kind: 'question', text: 'Lior asks: which base?', verb: 'Answer in pane' })]} waits={[wait('w')]} {...props} /></svg>)

  it('draws nothing with no items (never a 0)', () => {
    const { container } = render(<svg><SvgDependencyBadges x={0} y={0} scope="Kip" now={0} human={[]} waits={[]} /></svg>)
    expect(container.querySelector('.home-dep-badges')).toBeNull()
  })
  it('keeps the pills screen-constant, riding the top-right corner outside the header row (152 §1)', () => {
    draw({ screen: 0.5 })
    // Corner first, then the screen scale, then a screen-px inset (4 from the right edge, centred on the top edge).
    expect(document.querySelector('.home-dep-badges')).toHaveAttribute('transform', 'translate(100 20) scale(0.5) translate(-4 0)')
    expect(document.querySelector('.home-dep-badge > rect')).toHaveAttribute('height', '14')
    // A press on a badge never selects or drags its owner on the map.
    expect(document.querySelector('.home-dep-badges')).toHaveAttribute('data-home-toggle')
  })
  it('announces both counts and opens the list with Enter, focusing the first action', () => {
    const onHumanAction = vi.fn()
    draw({ onHumanAction })
    const a = screen.getByRole('button', { name: 'Lior, 2 things need you: 1 approval, 1 question. Press Enter to list them.' })
    expect(screen.getByRole('button', { name: 'Lior, Waiting for Amira (2 min). Press Enter to list them.' })).toBeInTheDocument()
    a.focus()
    fireEvent.keyDown(a, { key: 'Enter' })
    const list = screen.getByRole('dialog', { name: '2 things need you in Lior' })
    const actions = within(list).getAllByRole('button')
    expect(actions.map(b => b.textContent)).toEqual(['Approve in pane', 'Answer in pane'])
    expect(document.activeElement).toBe(actions[0])
    fireEvent.keyDown(list, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(actions[1])
    expect(within(list).getAllByText('2 min')).toHaveLength(2)
    expect(within(list).getAllByText('Lior asks: which base?')).toHaveLength(1)
    fireEvent.click(actions[1])
    expect(onHumanAction).toHaveBeenCalledWith(expect.objectContaining({ id: '2' }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })
  it('opens on a 300 ms hover and lists waits with Go to the other agent; Escape closes', () => {
    vi.useFakeTimers()
    const onAgentWait = vi.fn(), onHighlightWait = vi.fn()
    draw({ onAgentWait, onHighlightWait })
    const b = document.querySelector('.home-dep-badge[data-which="agent"]')!
    fireEvent.pointerEnter(b)
    act(() => { vi.advanceTimersByTime(299) })
    expect(screen.queryByRole('dialog')).toBeNull()
    act(() => { vi.advanceTimersByTime(1) })
    const list = screen.getByRole('dialog', { name: 'Lior is waiting on 1 agent' })
    fireEvent.pointerEnter(within(list).getByRole('listitem'))
    expect(onHighlightWait).toHaveBeenCalledWith(expect.objectContaining({ id: 'w' }))
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(onHighlightWait).toHaveBeenLastCalledWith(undefined)
  })
})

describe('343: the Needs-you reply box owns its keys', () => {
  const draw = (props: Partial<Parameters<typeof SvgDependencyBadges>[0]> = {}) => render(<svg><SvgDependencyBadges x={100} y={20} scope="Lior" now={120_000} human={[human('1'), human('2', { kind: 'question', text: 'Lior asks: which base?', verb: 'Answer in pane' })]} waits={[wait('w')]} {...props} /></svg>)
  it('Esc in a reply box closes the box, not the pop-out; ↑/↓ move the caret there; the next Esc closes the pop-out', () => {
    vi.useFakeTimers()
    const decide = vi.fn(async () => ({ ok: true as const }))
    draw({ human: [human('1', { kind: 'decision', judgeCardId: 'c1', text: 'Lior needs a decision: ship it?' })], judgeOf: () => ({ thumbnails: [], canApprove: true, canReject: true, decide }) })
    fireEvent.pointerEnter(document.querySelector('.home-dep-badge[data-which="human"]')!)
    act(() => { vi.advanceTimersByTime(300) })
    const list = screen.getByRole('dialog', { name: /needs you in Lior/ })
    fireEvent.click(within(list).getByRole('button', { name: 'Reply' }))
    const box = within(list).getByRole('textbox', { name: 'Answer Lior' })
    box.focus()
    fireEvent.keyDown(box, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(box) // the caret's key, not the action stepper's
    fireEvent.keyDown(box, { key: 'Escape' })
    expect(screen.getByRole('dialog', { name: /needs you in Lior/ })).toBeInTheDocument()
    expect(within(list).queryByRole('textbox')).toBeNull()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(decide).not.toHaveBeenCalled()
  })
})

describe('inline badges', () => {
  it('reads B then A and opens Work from the footer', () => {
    const onOpenAll = vi.fn()
    render(<DependencyBadges scope="Backend" now={0} human={[human('1')]} waits={[wait('w'), wait('v', { otherName: 'Sam' })]} onOpenAll={onOpenAll} />)
    const pills = screen.getAllByRole('button')
    expect(pills.map(p => p.getAttribute('data-which'))).toEqual(['agent', 'human'])
    expect(pills[0]).toHaveTextContent('2')
    expect(pills[0]).toHaveAttribute('title', 'Waiting for Amira (0 min), Sam (0 min)')
    fireEvent.click(pills[1])
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Open all in Work' }))
    expect(onOpenAll).toHaveBeenCalled()
  })
})

describe('152 §1: 14 px screen-constant pills on the corner', () => {
  it('badgeSlotWidth reserves the slot (pills + inset) so the title stops short of it', async () => {
    const { badgeSlotWidth, BADGE_INSET, badgeSlots } = await import('./Badges')
    expect(badgeSlotWidth(0, 0)).toBe(0)
    const one = badgeSlots(1, 0)[0]
    expect(badgeSlotWidth(1, 0)).toBe(one.width + BADGE_INSET)
    expect(badgeSlotWidth(1, 1)).toBeGreaterThan(badgeSlotWidth(1, 0))
  })
  it('headerPillScale counters the camera up to the header row cap, and the far header\'s own growth', async () => {
    const { headerPillScale } = await import('./Badges')
    expect(headerPillScale(1)).toBe(1)
    expect(headerPillScale(0.75)).toBeCloseTo(1 / 0.75)
    expect(headerPillScale(3)).toBeCloseTo(1 / 3) // zoomed in: still 14 px, never 42
    expect(headerPillScale(0.3)).toBeCloseTo(28 / 14)
    // A far project header's font scale is not a transform: the map passes only the camera zoom (152 §1).
    expect(headerPillScale(0.3, 1)).toBeCloseTo(28 / 14)
    expect(headerPillScale(0.1)).toBeCloseTo(28 / 14) // capped: never taller than its row
  })
})
