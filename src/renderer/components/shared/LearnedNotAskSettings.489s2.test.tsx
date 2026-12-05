import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { LearnedRuleRow } from '../../../shared/needs-you-class'
import { LearnedNotAskSettings, learnedRuleStatus } from './LearnedNotAskSettings'

/** 489 s2 (c): Settings → Notifications lists the learned "Not a question" rules; Undo removes one. */
const row = (agent: string, over: Partial<LearnedRuleRow> = {}): LearnedRuleRow => ({ agent, kind: 'question:claude-hook:stop', kindLabel: 'Questions it ends a turn on', name: agent, learnedAt: Date.parse('2026-10-24T17:03:27Z'), active: true, inert: false, activeDaysLeft: 12, hidden: 0, ...over })

function mock(initial: LearnedRuleRow[]) {
  let rows = initial
  const forget = vi.fn(async (agent: string, kind: string) => { rows = rows.filter(r => !(r.agent === agent && r.kind === kind)); return { ok: true } })
  ;(window as unknown as { workspace: unknown }).workspace = { settings: { learnedNotAsk: vi.fn(async () => rows), forgetLearnedNotAsk: forget } }
  return forget
}
afterEach(() => { cleanup(); delete (window as unknown as { workspace?: unknown }).workspace })

describe('Learned: not a question', () => {
  it('lists the rules that act, folds the ones with no effect, and says what each hid', async () => {
    mock([
      row('pane:p-isaac', { name: 'Isaac Y. (2)', hidden: 2, lastHiddenAt: Date.parse('2026-10-25T01:47:00Z') }),
      row('pane:p-bb', { name: 'BirdBite BigLead', kind: 'escalation:tasks-escalate', kindLabel: 'Escalations', active: false, inert: true, activeDaysLeft: 0 }),
      row('pane:p-old', { name: 'Old reviewer', active: false, activeDaysLeft: 0 }),
    ])
    render(<LearnedNotAskSettings />)
    const acting = await screen.findByRole('list', { name: 'Rules in effect' })
    expect(within(acting).getAllByRole('listitem')).toHaveLength(1)
    expect(within(acting).getByText('Isaac Y. (2)')).toBeTruthy()
    expect(within(acting).getByText(/12 days of use left · hid 2, last/)).toBeTruthy()
    const idle = screen.getByRole('list', { name: 'Rules with no effect' })
    expect(within(idle).getByText(/no effect: these always reach you/)).toBeTruthy()
    expect(within(idle).getByText(/lapsed/)).toBeTruthy()
    expect(screen.getByText('2 rules with no effect')).toBeTruthy()
  })

  it('Undo removes that rule and the list re-reads; clicking its text does nothing', async () => {
    const forget = mock([row('pane:p-isaac', { name: 'Isaac Y. (2)' }), row('pane:p-nora', { name: 'Nora' })])
    render(<LearnedNotAskSettings />)
    fireEvent.click(await screen.findByText('Isaac Y. (2)'))
    expect(forget).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Undo: Isaac Y. (2), Questions it ends a turn on' }))
    await waitFor(() => expect(screen.queryByText('Isaac Y. (2)')).toBeNull())
    expect(forget).toHaveBeenCalledWith('pane:p-isaac', 'question:claude-hook:stop')
    expect(screen.getByText('Nora')).toBeTruthy()
  })

  it('with nothing learned it says so', async () => {
    mock([])
    render(<LearnedNotAskSettings />)
    expect(await screen.findByText('No rule is hiding anything.')).toBeTruthy()
  })

  it('status words', () => {
    expect(learnedRuleStatus(row('a', { activeDaysLeft: 1 }))).toBe('1 day of use left')
    expect(learnedRuleStatus(row('a', { active: false, inert: true }))).toBe('no effect: these always reach you')
    expect(learnedRuleStatus(row('a', { active: false }))).toBe('lapsed')
  })
})
