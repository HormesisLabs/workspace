import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { paneRoster, workRows, type WorkPrompt } from '../home-work-model'
import { humanActions } from './human-actions'
import { NeedsYouItem } from './NeedsYouItem'
import { judgeItemData } from './needs-you-data'
import { needsYouButtons, needsYouMeta } from '../../components/workpanel/work-panel-model'
import type { HomeAgent } from '../home-map-model'

/** 713: an ask of his whose agent is asleep or closed stays in Needs you, marked "Agent gone", with a link back. */
const agent = (paneId: string, asleep = false) => ({ paneId, sessionId: `${paneId}-s`, title: paneId, state: asleep ? 'asleep' : 'idle', ...(asleep ? { asleep: true } : {}) }) as unknown as HomeAgent
const prompt = (paneId: string): WorkPrompt => ({ id: `t-${paneId}`, attentionKey: `k-${paneId}`, createdAt: 1000, pending: true, title: 'Needs you', detail: 'Refund the March invoices?', severity: 'warn', intendedResponder: { kind: 'human' },
  agentNotice: { kind: 'question', paneId, sessionId: `${paneId}-s`, sourceEvent: 'tasks-escalate', incidentId: `i-${paneId}`, humanRequest: { basis: 'explicit-escalation', reason: 'Refund the March invoices?' }, needsYou: { ask: 'escalation', need: 'payment' } } }) as unknown as WorkPrompt
/** Every pane of every tab, as the app's tab store holds it: an archived leaf is asleep. */
const rosterOf = (all: HomeAgent[]) => paneRoster(all.map((a) => ({ tree: { kind: 'leaf', id: a.paneId, sessionId: `${a.paneId}-s`, paneKind: 'claude', ...(a.asleep ? { archived: { at: 1, reason: 'idle' } } : {}) } })) as any)
const rowsFor = (agents: HomeAgent[], paneId: string, panes = rosterOf(agents)) => workRows({ runs: [], agents, panes, receipts: [], prompts: [prompt(paneId)], now: 5000 }).rows.filter((r) => r.group === 'Needs you')
const item = (agents: HomeAgent[], paneId: string) => humanActions({ rows: rowsFor(agents, paneId), agents })[0]
afterEach(cleanup)

describe('713 · agent gone', () => {
  it.each([['asleep', [agent('felix', true), agent('ada')], 'Wake agent'], ['closed', [agent('ada')], 'Reopen agent']] as const)('%s: marked, linked, and clearable by his Discard (N1: an ask\'s clearing act is Discard, asker live or gone)', (how, agents, label) => {
    const it_ = item([...agents], 'felix')
    expect(it_.gone?.how).toBe(how)
    const onWake = vi.fn(), onPrimary = vi.fn()
    render(<NeedsYouItem item={it_} onWake={onWake} onPrimary={onPrimary} onOpen={vi.fn()} onGoToAgent={vi.fn()} />)
    expect(screen.getByText('Agent gone')).toBeTruthy()
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual([label, 'Discard'])
    fireEvent.click(screen.getByRole('button', { name: label }))
    expect(onWake).toHaveBeenCalledTimes(1)
    expect(onPrimary).not.toHaveBeenCalled()
  })

  it('a live agent, or an unknown agent list: no mark; its one clearing act is the ask\'s own Discard (N1), never an added Dismiss', () => {
    for (const agents of [[agent('felix')], []]) {
      const live = item(agents, 'felix')
      expect(live.gone).toBeUndefined()
      expect(live.clears?.map((c) => c.label)).toEqual(['Discard'])
    }
  })

  it('no roster (tabs not read yet): an agent missing from the displayed list is not called gone', () => {
    const [row] = rowsFor([agent('ada')], 'felix', new Map())
    expect(row.agentGone).toBeUndefined()
  })

  it('a judge card whose agent closed keeps its decision buttons and gains the link', () => {
    const rows = workRows({ runs: [], agents: [agent('ada')], panes: rosterOf([agent('ada')]), receipts: [], now: 5000, judgeCards: [{ id: 'j1', state: 'pending', title: 'Export menu', question: 'Approve?', choices: { approve: true, reject: true }, artifacts: [], createdAt: '2026-11-26T00:00:00Z', provenance: { paneId: 'felix', sessionId: 'felix-s', agentName: 'Felix D.', projectId: 'birdbite' }, audit: [], delivery: { state: 'none' } } as any] }).rows
    const it_ = humanActions({ rows, agents: [] })[0]
    expect(it_.gone?.how).toBe('closed')
    render(<NeedsYouItem item={it_} onWake={vi.fn()} onOpen={vi.fn()} judge={{ thumbnails: [], canApprove: true, canReject: true, decide: vi.fn() }} />)
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Reopen agent', 'Approve', 'Reject', 'Reply', 'Open'])
  })

  it.each([['asleep', [agent('felix', true), agent('ada')], 'Wake agent'], ['closed', [agent('ada')], 'Reopen agent']] as const)('the Work rail (%s): the meta line leads with Agent gone; its buttons are the link and Discard', (_how, agents, label) => {
    const [row] = rowsFor([...agents], 'felix')
    expect(needsYouMeta(row, 'BirdBite')).toMatch(/^Agent gone · BirdBite/)
    expect(needsYouButtons(row).map((b) => [b.label, b.act, b.clears])).toEqual([[label, 'go-to-agent', false], ['Discard', 'dismiss', true]])
  })
})

it.each([false,true])('713 independent: folded pane, asleep=%s, gets its actual state', async asleep => {
  const now=1800000000000
  const {foldAsleep}=await import('./fold-rule')
  const f={...agent('felix',asleep),tabId:'f',projectId:'bb',group:'Ops',lastOutputAt:now-5*3600000,archivedAt:asleep?now-5*3600000:undefined}
  const ada={...agent('ada'),tabId:'a',projectId:'bb',group:'Lead',lastOutputAt:now}
  const projection=foldAsleep([ada,f],{now,windowMs:2*3600000,open:new Set()})
  expect(projection.foldedAgents.map(a=>a.paneId)).toContain('felix')
  expect(projection.shown.map(a=>a.paneId)).toContain('ada')
  const row=rowsFor(projection.shown,'felix',rosterOf([ada,f]))[0]
  expect(row.agentGone).toBe(asleep?'asleep':undefined)
  expect(row.askerGone).toBeUndefined()
  expect(needsYouButtons(row).map(b=>b.label)).toEqual(asleep?['Wake agent','Discard']:['Open to answer','Discard'])
})

it('713: an orphaned permission card offers its link and Dismiss, never a decision', () => {
  const rows = workRows({ runs: [], agents: [agent('ada')], panes: rosterOf([agent('ada')]), receipts: [], now: 5000, judgeCards: [{ id: 'j9', state: 'pending', orphaned: { at: 'x', reason: 'pane closed' }, title: 'Maya wants to publish', question: 'Allow git push?', choices: { approve: false, reject: false, pick: [] }, artifacts: [], createdAt: '2026-11-26T00:00:00Z', answerChannel: 'permission-hook', provenance: { paneId: 'maya', sessionId: 's', agentName: 'Maya', projectId: 'p' }, audit: [], delivery: { state: 'none' } } as any] }).rows
  expect(needsYouMeta(rows[0], 'BirdBite')).toContain('Agent gone')
  expect(needsYouButtons(rows[0]).map((b) => b.label)).toEqual(['View card', 'Reopen agent', 'Dismiss'])
  const it_ = humanActions({ rows, agents: [] })[0]
  expect(judgeItemData(it_, [], vi.fn())).toBeUndefined()
  expect(it_.clears).toEqual([{ label: 'Dismiss', toastId: 'judge:j9', action: 'judge-dismiss-gone:j9', doing: 'dismiss' }])
})
