// N1 (founder, 3 Dec: "this remains and I can't close it … I've already done it, it should be some sort of generic
// discard"): every ask (an escalation or a question) whose asker has a pane offers the founder's Discard, on the Work
// rail and on Home's item, whatever its agent is doing. It sends main that one item's discard action and never opens
// or types into a pane. Items that have their own way out keep it and get no Discard.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { paneRoster, workRows, type WorkPrompt, type WorkRow } from '../home-work-model'
import { humanActions } from './human-actions'
import { needsYouButtons } from '../../components/workpanel/work-panel-model'
import { NeedsYouItem } from './NeedsYouItem'
import { needsYouDiscardAction, NEEDS_YOU_DISCARD_ACTION, NOT_A_QUESTION_ACTION } from '../../../shared/needs-you-class'
import { termsAcceptLabel, termsAcceptAction } from '../../../shared/terms-accept'
import { SECRET_ENTER_ACTION } from '../../../shared/secrets'
import { HomeWorkRail, readWorkRail } from '../HomeWorkRail'
import type { HomeAgent } from '../home-map-model'
import { notificationCenter } from '../../stores/notificationCenter'

const NOW = 10_000_000
const KEY = '["pane:p-builder","credits-1"]'
const human = { kind: 'human', basis: 'explicit-escalation', reason: 'it is yours: payment' } as const
const prompt = (over: Partial<WorkPrompt> = {}): WorkPrompt => ({ id: 'toast-1', attentionKey: KEY, title: 'Needs you · Rig', detail: 'The shared credits ran out: top up?', createdAt: NOW - 60_000, pending: true, intendedResponder: human,
  agentNotice: { kind: 'question', paneId: 'p-builder', sessionId: 's-builder', sourceEvent: 'tasks-escalate', incidentId: 'credits-1', humanRequest: { basis: 'explicit-escalation', reason: 'The shared credits ran out: top up?' }, needsYou: { ask: 'escalation', need: 'payment' } }, ...over } as WorkPrompt)
const builder = (asleep = false) => ({ paneId: 'p-builder', sessionId: 's-builder', displayName: 'Rig Builder', state: asleep ? 'asleep' : 'working', ...(asleep ? { asleep: true } : {}) }) as unknown as HomeAgent
const rosterOf = (agents: HomeAgent[]) => paneRoster(agents.map((a) => ({ tree: { kind: 'leaf', id: a.paneId, sessionId: a.sessionId, paneKind: 'claude', ...(a.asleep ? { archived: { at: 1, reason: 'idle' } } : {}) } })) as never)
const rowOf = (p: WorkPrompt, agents: HomeAgent[] = [builder()]): WorkRow => {
  const rows = workRows({ runs: [], agents, panes: rosterOf(agents), receipts: [], prompts: [p], now: NOW }).rows.filter(r => r.group === 'Needs you')
  expect(rows).toHaveLength(1)
  return rows[0]
}
const labels = (row: WorkRow) => needsYouButtons(row).map(b => b.label)
const flush = () => new Promise(r => setTimeout(r, 0))
const setWorkspace = (w: unknown) => { (window as unknown as { workspace: unknown }).workspace = w }
const rail = (row: WorkRow, onOpen = vi.fn()) => {
  render(<HomeWorkRail rows={[row]} now={NOW} preferences={{ ...readWorkRail(null), closedGroups: [] }} update={vi.fn()} narrow={false} onSelect={vi.fn()} onOpen={onOpen} onShow={vi.fn()} canShow={() => true} onHistory={vi.fn()} onMessages={vi.fn()} onActivity={vi.fn()} />)
  return { article: screen.getByRole('region', { name: 'Needs you' }).querySelector('article')!, onOpen }
}
afterEach(cleanup)

describe('N1 · every ask with a pane offers Discard', () => {
  it('a LIVE asker\'s escalation (the founder\'s case): Open to answer, then Discard; the action is that item\'s discard', () => {
    const row = rowOf(prompt())
    expect(row.agentGone).toBeUndefined()
    expect(row.dismiss).toEqual({ toastId: 'toast-1', action: needsYouDiscardAction(KEY), discard: true })
    expect(needsYouButtons(row).map(b => [b.label, b.act, !!b.primary, b.clears])).toEqual([['Open to answer', 'answer', true, true], ['Discard', 'dismiss', false, true]])
    expect(needsYouButtons(row)[1].title).toBe('Close this item. Nothing is sent to the agent, and its later asks still reach you.')
    expect(humanActions({ rows: [row], agents: [builder()] })[0].clears).toEqual([{ label: 'Discard', toastId: 'toast-1', action: needsYouDiscardAction(KEY), doing: 'discard' }])
  })

  it('a question the turn ended on, and an inferred ask with "Not a question": Discard comes last, beside it', () => {
    expect(labels(rowOf(prompt({ agentNotice: { kind: 'question', paneId: 'p-builder', sessionId: 's-builder', sourceEvent: 'claude-hook:stop' } as never })))).toEqual(['Open to answer', 'Discard'])
    expect(labels(rowOf(prompt({ actions: [{ label: 'Not a question', action: `${NOT_A_QUESTION_ACTION}x` }] })))).toEqual(['Open to answer', 'Not a question', 'Discard'])
  })

  it('an asleep or closed asker: the wake link, then Discard (the same act, the same word)', () => {
    expect(labels(rowOf(prompt(), [builder(true)]))).toEqual(['Wake agent', 'Discard'])
    const closed = rowOf(prompt(), [{ paneId: 'p-other', sessionId: 's-other', displayName: 'Other' } as unknown as HomeAgent])
    expect(labels(closed)).toEqual(['Reopen agent', 'Discard'])
    expect(closed.dismiss?.action.startsWith(NEEDS_YOU_DISCARD_ACTION)).toBe(true)
  })

  it('items with their own way out get none: a secret, a permission prompt, a dialog, a terms screen, a component', () => {
    const none: Array<[string, WorkPrompt]> = [
      ['secret', prompt({ title: 'Secret for STRIPE_KEY · Rig', actions: [{ label: 'Enter secret…', action: `${SECRET_ENTER_ACTION}req-1` }], agentNotice: { kind: 'question', paneId: 'p-builder', sessionId: 's-builder', incidentId: 'secret:req-1', sourceEvent: 'secret-request', needsYou: { ask: 'escalation', need: 'secret' } } as never })],
      // A secret card this build cannot read as one (no Enter action) is still a secret: main would refuse its Discard.
      ['secret without its action', prompt({ agentNotice: { kind: 'question', paneId: 'p-builder', sessionId: 's-builder', incidentId: 'secret:req-2', sourceEvent: 'secret-request', needsYou: { ask: 'escalation', need: 'secret' } } as never })],
      ['permission', prompt({ presentation: { kind: 'approval', action: 'npm test' } as never, agentNotice: { kind: 'permission', paneId: 'p-builder', sessionId: 's-builder' } as never })],
      ['dialog', prompt({ agentNotice: { kind: 'question', paneId: 'p-builder', sessionId: 's-builder', incidentId: 'dialog:s-builder:trust', sourceEvent: 'agent-dialog' } as never })],
      ['terms', prompt({ title: 'Claude asks you to accept or decline its new terms', actions: [{ label: termsAcceptLabel('ON'), action: termsAcceptAction('s-builder', 'ON') }, { label: termsAcceptLabel('OFF'), action: termsAcceptAction('s-builder', 'OFF') }], agentNotice: { kind: 'question', sessionId: 's-builder', paneId: 'p-builder', incidentId: 'dialog:s-builder:terms', sourceEvent: 'agent-dialog' } as never })],
      ['component', prompt({ source: { paneId: 'comp-1' } as never, agentNotice: { kind: 'question', paneId: 'p-builder', sessionId: 's-builder', sourceEvent: 'component-for-human' } as never })],
    ]
    for (const [name, p] of none) {
      const row = rowOf(p)
      expect(labels(row), name).not.toContain('Discard')
      expect(row.dismiss?.discard, name).toBeUndefined()
    }
  })

  it('r2: an ask whose asker could not be resumed keeps Mark answered (he answered it) and offers Discard (he did not): its lead took it, or nobody can', () => {
    for (const askerRecovery of [{ state: 'lead', paneId: 'p-lead', name: 'Big Lead' }, { state: 'none' }]) {
      const row = rowOf(prompt({ agentNotice: { kind: 'question', paneId: 'p-builder', sessionId: 's-builder', sourceEvent: 'tasks-escalate', incidentId: 'credits-1', humanRequest: { basis: 'explicit-escalation', reason: 'Top up?' }, askerRecovery } as never }))
      expect(labels(row)).toEqual(['Open to answer', 'Mark answered', 'Discard'])
      expect(row.markAnswered).toBeDefined()
      expect(row.dismiss).toEqual({ toastId: 'toast-1', action: needsYouDiscardAction(KEY), discard: true })
    }
  })

  it('an item with no pane to answer in keeps 438\'s Dismiss (not an ask of an agent\'s)', () => {
    const row = rowOf(prompt({ agentNotice: { kind: 'question', sourceEvent: 'some-source' } as never }), [])
    expect(labels(row)).toEqual(['Dismiss'])
    expect(row.dismiss?.discard).toBeUndefined()
  })
})

describe('N1 r3 (review probe 1) · the row names the question it shows', () => {
  it('a second question refreshes the row in place (same pane, same key): the row keeps its id, shows the second text, and Discard sends the SECOND id', () => {
    notificationCenter.reset()
    const noIncident = (idOf: string, detail: string) => ({ ...prompt({ id: idOf, detail }), agentNotice: { kind: 'question', paneId: 'p-builder', sessionId: 's-builder', sourceEvent: 'claude-hook:stop' } }) as never
    notificationCenter.record(noIncident('toast-first', 'Which of the two layouts?'))
    // What ToastContainer does for a same-title sticky notice from the same source (its in-place refresh).
    notificationCenter.updateAttention(KEY, noIncident('toast-second', 'Different: may I delete the old export?'))
    const pending = notificationCenter.getState().pending
    expect(pending.map(n => [n.id, n.detail, n.askId])).toEqual([['toast-first', 'Different: may I delete the old export?', 'toast-second']])
    const row = rowOf(pending[0] as unknown as WorkPrompt)
    expect(row.task).toContain('Different: may I delete the old export?')
    expect(row.dismiss).toEqual({ toastId: 'toast-second', action: needsYouDiscardAction(KEY), discard: true })
    expect(row.promptId).toBe('toast-first')
    notificationCenter.reset()
  })

  it('a notice that is not a question sharing the pane\'s key never becomes the id Discard names', () => {
    notificationCenter.reset()
    notificationCenter.record(prompt({ id: 'toast-ask' }) as never)
    notificationCenter.updateAttention(KEY, { id: 'toast-routine', title: 'Done', agentNotice: { kind: 'routine', paneId: 'p-builder' } } as never)
    expect(notificationCenter.getState().pending[0].askId).toBeUndefined()
    notificationCenter.reset()
  })
})

describe('N1 · Discard on the row sends main that item\'s action and touches no pane', () => {
  it('the Work rail: one click, one call; the pane is not opened; the buttons wait', async () => {
    const toastAction = vi.fn(async () => ({ ok: true }))
    const openAsker = vi.fn()
    setWorkspace({ toastAction, needsYou: { openAsker } })
    const { article, onOpen } = rail(rowOf(prompt()))
    expect(within(article).getByRole('button', { name: 'Open to answer' })).toBeTruthy()
    const b = within(article).getByRole('button', { name: 'Discard' })
    fireEvent.click(b); fireEvent.click(b)
    await flush()
    expect(toastAction).toHaveBeenCalledTimes(1)
    expect(toastAction).toHaveBeenCalledWith({ toastId: 'toast-1', action: needsYouDiscardAction(KEY) })
    expect(onOpen).not.toHaveBeenCalled()
    expect(openAsker).not.toHaveBeenCalled()
  })

  it('the Work rail: main refuses it: the buttons come back and the row says why', async () => {
    setWorkspace({ toastAction: vi.fn(async () => ({ ok: false, reason: 'the item could not be read' })) })
    const { article } = rail(rowOf(prompt()))
    fireEvent.click(within(article).getByRole('button', { name: 'Discard' }))
    await flush()
    expect((within(article).getByRole('button', { name: 'Discard' }) as HTMLButtonElement).disabled).toBe(false)
    expect(within(article).getByRole('alert').textContent).toBe("Couldn't discard: the item could not be read")
  })

  it('Home\'s item: "Answer in pane" stays the primary; Discard sends the action and calls neither Open nor the primary', async () => {
    const toastAction = vi.fn(async () => ({ ok: true }))
    setWorkspace({ toastAction })
    const [item] = humanActions({ rows: [rowOf(prompt())], agents: [builder()] })
    const onPrimary = vi.fn(), onOpen = vi.fn()
    render(<NeedsYouItem item={item} onPrimary={onPrimary} onOpen={onOpen} />)
    const buttons = screen.getAllByRole('button')
    expect(buttons.map(b => b.textContent)).toEqual(['Answer in pane', 'Discard'])
    expect(buttons[0].className).toContain('primary')
    expect(buttons[1].className).not.toContain('primary')
    fireEvent.click(buttons[1])
    await flush()
    expect(toastAction).toHaveBeenCalledWith({ toastId: 'toast-1', action: needsYouDiscardAction(KEY) })
    expect(onPrimary).not.toHaveBeenCalled()
    expect(onOpen).not.toHaveBeenCalled()
  })
})
