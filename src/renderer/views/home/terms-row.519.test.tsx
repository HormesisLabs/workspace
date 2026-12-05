// 519 (28 Oct): four panes sat on Claude's terms screen; the founder had to visit each. The terms row now answers it in
// one click, and the clicker chooses the training (the founder, card v3: "one should be able to choose training on or
// off"): "Accept, training on" and "Accept, training off" side by side, neither styled as the default, "All N" with the
// same pair once several panes wait, and "Open pane"; on the Work panel and the badge pop-out alike. A refusal (main
// read a screen it did not know) stays on the row in main's own words.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { workRows, type WorkPrompt } from '../home-work-model'
import { humanActions } from './human-actions'
import { needsYouButtons } from '../../components/workpanel/work-panel-model'
import { WorkPanel } from '../../components/workpanel/WorkPanel'
import { NeedsYouItem } from './NeedsYouItem'
import { termsAcceptAction, termsAcceptAllAction } from '../../../shared/terms-accept'

const NOW = 10_000_000
const ON = 'Accept, training on'
const OFF = 'Accept, training off'
const terms = (n: number): WorkPrompt => ({
  id: `toast-${n}`, attentionKey: `key-${n}`, title: 'Claude asks you to accept or decline its new terms', createdAt: NOW - 60_000 * n, pending: true,
  intendedResponder: { kind: 'human', basis: 'explicit-escalation', reason: 'x' },
  actions: [{ label: ON, action: termsAcceptAction(`s-${n}`, 'ON') }, { label: OFF, action: termsAcceptAction(`s-${n}`, 'OFF') }],
  agentNotice: { kind: 'question', sessionId: `s-${n}`, paneId: `p-${n}`, incidentId: `dialog:s-${n}:terms`, sourceEvent: 'agent-dialog' },
} as WorkPrompt)
const agents = [1, 2, 3].map((n) => ({ paneId: `p-${n}`, sessionId: `s-${n}`, displayName: `Agent ${n}` }) as never)
const rowsOf = (prompts: WorkPrompt[]) => workRows({ runs: [], agents, receipts: [], prompts, now: NOW }).rows.filter((r) => r.group === 'Needs you')

afterEach(cleanup)

describe('519 · the terms row', () => {
  it('one pane: Accept, training on and Accept, training off (neither the default), and Open pane; no All', () => {
    const [row] = rowsOf([terms(1)])
    expect(row.termsAccept).toEqual({ toastId: 'toast-1', on: termsAcceptAction('s-1', 'ON'), off: termsAcceptAction('s-1', 'OFF') })
    expect(needsYouButtons(row).map((b) => [b.label, !!b.primary])).toEqual([[ON, false], [OFF, false], ['Open pane', false]])
    expect(needsYouButtons(row).slice(0, 2).map((b) => b.title)).toEqual([
      'Workspace picks "Help improve our AI models: ON", checks the screen shows ON, then accepts. A screen it does not recognise gets nothing.',
      'Workspace picks "Help improve our AI models: OFF", checks the screen shows OFF, then accepts. A screen it does not recognise gets nothing.'])
  })

  it('three panes: every terms row also offers All 3 with the same pair, which send the all-panes action with that choice', () => {
    const rows = rowsOf([terms(1), terms(2), terms(3)])
    expect(rows).toHaveLength(3)
    for (const row of rows) expect(needsYouButtons(row).map((b) => b.label)).toEqual([ON, OFF, 'All 3, training on', 'All 3, training off', 'Open pane'])
    expect(humanActions({ rows, agents })[0].clears?.map((c) => c.action)).toEqual([termsAcceptAction('s-3', 'ON'), termsAcceptAction('s-3', 'OFF'), termsAcceptAllAction('ON'), termsAcceptAllAction('OFF')])
  })

  it('a notice whose actions do not name both choices gets no terms buttons (it is answered in the pane)', () => {
    const old = { ...terms(1), actions: [{ label: 'Accept with training on', action: 'terms:accept:s-1' }] } as WorkPrompt
    expect(rowsOf([old])[0].termsAccept).toBeUndefined()
  })

  it('the Work panel draws the buttons and dispatches each one', () => {
    const [row] = rowsOf([terms(1), terms(2)]).filter((r) => r.termsAccept?.on === termsAcceptAction('s-1', 'ON'))
    const onNeedsYou = vi.fn()
    render(<WorkPanel rows={[row]} now={NOW} open closedGroups={[]} sort="newest" onToggleOpen={vi.fn()} onToggleGroup={vi.fn()} onSort={vi.fn()}
      onSelect={vi.fn()} onOpen={vi.fn()} onShow={vi.fn()} canShow={() => true} onNeedsYou={onNeedsYou} />)
    const article = screen.getByText(/new terms/).closest('article')!
    expect(within(article).getAllByRole('button').map((b) => b.textContent)).toEqual(expect.arrayContaining([ON, OFF, 'All 2, training on', 'All 2, training off', 'Open pane']))
    for (const b of [ON, OFF, 'All 2, training on', 'All 2, training off']) expect(within(article).getByRole('button', { name: b }).classList.contains('primary')).toBe(false)
    ;[ON, OFF, 'All 2, training on', 'All 2, training off'].forEach((name, i) => {
      fireEvent.click(within(article).getByRole('button', { name }))
      expect(onNeedsYou).toHaveBeenLastCalledWith(row, `terms-accept:${i}`)
    })
    fireEvent.click(within(article).getByRole('button', { name: 'Open pane' }))
    expect(onNeedsYou).toHaveBeenLastCalledWith(row, 'answer')
  })

  it('the badge pop-out: both choices, neither primary; Open pane opens; main\'s refusal stays on the item in its own words', async () => {
    const reason = 'Terms screen changed: open the pane. Nothing was sent.'
    const toastAction = vi.fn(async () => ({ ok: false, reason }))
    ;(window as unknown as { workspace: unknown }).workspace = { toastAction }
    const onOpen = vi.fn()
    const [item] = humanActions({ rows: rowsOf([terms(1)]), agents })
    render(<NeedsYouItem item={item} onPrimary={vi.fn()} onOpen={onOpen} />)
    expect(screen.queryByRole('button', { name: 'Answer in pane' })).toBeNull()
    expect(screen.getByRole('button', { name: ON }).className).toBe('')
    expect(screen.getByRole('button', { name: OFF }).className).toBe('')
    fireEvent.click(screen.getByRole('button', { name: 'Open pane' }))
    expect(onOpen).toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: OFF }))
    expect(toastAction).toHaveBeenCalledWith({ toastId: 'toast-1', action: termsAcceptAction('s-1', 'OFF') })
    await new Promise((r) => setTimeout(r, 0))
    expect(screen.getByRole('alert').textContent).toBe(`Couldn't accept the terms: ${reason}`)
    expect((screen.getByRole('button', { name: OFF }) as HTMLButtonElement).disabled).toBe(false)
  })
})
