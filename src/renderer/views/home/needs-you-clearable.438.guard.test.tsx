// 438 (founder, 17 Oct: "it's impossible to get rid of these"; PM ruling 5): EVERY kind of Needs-you row has at least one
// enabled way to clear it. A failing monitor's row offered only "Open to answer" (to a pane that does not exist) and a
// disabled Open. This guard enumerates the kinds (a new HumanActionKind does not compile until it is listed here) and
// holds each row to the buttons the Work panel and the badge pop-out really draw.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { workRows, type WorkPrompt, type WorkRow } from '../home-work-model'
import { humanActions, type HumanActionKind } from './human-actions'
import { needsYouButtons } from '../../components/workpanel/work-panel-model'
import { WorkPanel } from '../../components/workpanel/WorkPanel'
import { NeedsYouItem } from './NeedsYouItem'
import { parseMonitorIncidentAction, type MonitorIncidentNotice } from '../../../shared/monitor-incident'
import { NEEDS_YOU_DISMISS_ACTION } from '../../../shared/needs-you-class'
import { termsAcceptLabel, termsAcceptAction } from '../../../shared/terms-accept'
import { HomeWorkRail, readWorkRail } from '../HomeWorkRail'

const NOW = 10_000_000
const human = { kind: 'human', basis: 'explicit-escalation', reason: 'x' } as const
const prompt = (over: Partial<WorkPrompt>): WorkPrompt => ({ id: 'toast-1', attentionKey: 'key-1', title: 'T', createdAt: NOW - 60_000, pending: true, intendedResponder: human, ...over } as WorkPrompt)
const monitor: MonitorIncidentNotice = { monitorKey: 'p:errors', projectName: 'Roboshop', name: 'errors', incidentId: 'p:errors|run', episode: 1, kind: 'run', failures: 3, lastFailAt: NOW - 120_000 }
const ERROR = "Eroare în script: TimeoutExpired: Command '['docker', 'exec', ...]' timed out after 120 seconds (line 1253)"
/** The founder's item, exactly as main sends it now (monitors/delivery.ts `monitorToast`, through toast.ts). */
const monitorPrompt = prompt({ id: 'toast-m', attentionKey: '["p","p:errors|run#1"]', title: "Roboshop monitor 'errors' failing", detail: ERROR, source: { domainId: 'p' },
  agentNotice: { kind: 'question', incidentId: 'p:errors|run#1', sourceEvent: 'monitor-fail', monitor } as never })
const rowsOf = (prompts: WorkPrompt[], extra: Partial<Parameters<typeof workRows>[0]> = {}) => workRows({ runs: [], agents: [{ paneId: 'p-ada', sessionId: 's-ada', displayName: 'Ada' } as never], receipts: [], prompts, now: NOW, ...extra }).rows.filter(r => r.group === 'Needs you')
const one = (prompts: WorkPrompt[], extra?: Partial<Parameters<typeof workRows>[0]>) => { const rows = rowsOf(prompts, extra); expect(rows).toHaveLength(1); return rows[0] }

/** One representative row per kind (and per way a kind can lack a pane). */
const KINDS: Record<HumanActionKind, () => WorkRow[]> = {
  question: () => [
    one([prompt({ detail: 'Ship tonight?', agentNotice: { kind: 'question', paneId: 'p-ada' } as never })]),
    // A source with no agent: no pane, no session, no name.
    one([prompt({ detail: 'Is the nightly export OK?', agentNotice: { kind: 'question', sourceEvent: 'some-source' } as never })]),
    // 519: Claude's terms screen: Accept, training on / Accept, training off (main reads the screen first), and Open pane.
    one([prompt({ title: 'Claude asks you to accept or decline its new terms', actions: [{ label: termsAcceptLabel('ON'), action: termsAcceptAction('s-ada', 'ON') }, { label: termsAcceptLabel('OFF'), action: termsAcceptAction('s-ada', 'OFF') }],
      agentNotice: { kind: 'question', sessionId: 's-ada', paneId: 'p-ada', incidentId: 'dialog:s-ada:terms', sourceEvent: 'agent-dialog' } as never })]),
    // K1: Workspace's notice about an agent (no agent notice; its pane in `source`): answered in that pane, or dismissed.
    one([prompt({ title: 'Ada moved to Work account and is waiting: say carry on', detail: 'Ada moved to Work account and is waiting: say carry on.', source: { tabId: 't', paneId: 'p-ada' },
      actions: [{ label: 'Dismiss', action: `${NEEDS_YOU_DISMISS_ACTION}login-moved:p-ada` }] })]),
    // A Look-at item opens its component.
    one([prompt({ detail: 'Look at this chart', source: { paneId: 'comp-1' }, agentNotice: { kind: 'question', paneId: 'p-ada', sourceEvent: 'component-for-human' } as never })]),
  ],
  approval: () => [
    one([prompt({ presentation: { kind: 'approval', action: 'npm test' }, agentNotice: { kind: 'permission', paneId: 'p-ada' } as never })]),
    one([prompt({ presentation: { kind: 'approval', action: 'npm test' }, agentNotice: { kind: 'permission', sessionId: 'gone-session' } as never })]),
  ],
  decision: () => [{ id: 'judge:c1', source: 'prompt', task: 'Pick a layout', group: 'Needs you', state: 'Needs you', glyph: 'needs-you', judgeCardId: 'c1', owner: { paneId: 'p-ada', sessionId: 's', title: 'Ada' } as never }],
  escalation: () => rowsOf([], { obligations: [{ assignmentId: 'a', obligationId: 'o', state: 'active', owner: { paneId: 'p-ada' }, nextActor: { paneId: 'p-ada' }, label: 'Approve the spend', kind: 'task',
    attempt: '1', awaited: 'report', deliveryState: 'delivered', blocker: { reason: 'needs a human', resolver: 'human', recovery: 'ask' } }] }),
  hold: () => [{ id: 'node:x', source: 'graph', task: 'sign off', group: 'Needs you', state: 'Needs you', glyph: 'needs-you', runId: 'r1', nodeId: 'ship' }],
  message: () => rowsOf([], { inbox: { 's-ada': { count: 1, oldestAt: NOW - 10 * 60_000, reason: 'busy' } } }),
  monitor: () => [one([monitorPrompt])],
}

afterEach(cleanup)

describe('438 · every Needs-you row kind has an enabled way to clear it', () => {
  for (const [kind, make] of Object.entries(KINDS) as Array<[HumanActionKind, () => WorkRow[]]>) {
    it(`${kind === 'message' ? 'default:parked (Waiting only)' : kind}: the Work panel offers a clearing button, and "answer" only where there is something to answer in`, () => {
      const rows = make()
      if (kind === 'message') { expect(rows).toEqual([]); return }
      expect(rows.length).toBeGreaterThan(0)
      for (const row of rows) {
        expect(humanActions({ rows: [row], agents: [] })[0]?.kind).toBe(kind)
        const buttons = needsYouButtons(row)
        expect(buttons.some(b => b.clears), `${kind} row ${row.id} has no clearing action`).toBe(true)
        // "Open to answer" / "Go to agent" must lead somewhere: a pane, a component, or a run.
        if (buttons.some(b => b.act === 'answer')) expect(!!row.owner?.paneId || !!row.component || !!row.runId, `${kind} row ${row.id}: "answer" leads nowhere`).toBe(true)
      }
    })
  }

  it('a row with no pane to answer in (a source with no agent) gets Dismiss and no "Open to answer"', () => {
    const row = KINDS.question()[1]
    expect(row.owner?.paneId).toBeUndefined()
    expect(row.dismiss?.action.startsWith(NEEDS_YOU_DISMISS_ACTION)).toBe(true)
    expect(needsYouButtons(row).map(b => b.act)).toEqual(['dismiss'])
    // ruling 6: never "Unnamed agent asks: …"
    expect(humanActions({ rows: [row], agents: [] })[0].text).toBe('Is the nightly export OK?')
  })

  it('K1: Workspace\'s notice about an agent opens that agent first, and keeps its Dismiss (which sends it nothing)', () => {
    const row = KINDS.question()[3]
    expect(row).toMatchObject({ owner: { paneId: 'p-ada' }, aboutAgent: true })
    expect(needsYouButtons(row).map(b => [b.act, !!b.primary])).toEqual([['answer', true], ['dismiss', false]])
    expect(needsYouButtons(row).map(b => b.label)).toEqual(['Open', 'Dismiss'])
    // One Open, never two that do the same (PM, card v1): the panel's extra Open is not drawn for it.
    render(<WorkPanel rows={[row]} now={NOW} open closedGroups={[]} sort="newest" onToggleOpen={vi.fn()} onToggleGroup={vi.fn()} onSort={vi.fn()}
      onSelect={vi.fn()} onOpen={vi.fn()} onShow={vi.fn()} canShow={() => true} onNeedsYou={vi.fn()} />)
    const article = screen.getByText(/moved to Work account/).closest('article')!
    expect(within(article).getAllByRole('button').map(b => b.textContent).filter(l => /^Open/.test(l ?? ''))).toEqual(['Open'])
    expect(needsYouButtons(row)[1].title).toBe('Close this item. Nothing is sent to the agent.')
    // Its own words name the agent: never "Ada asks: Ada moved …".
    expect(humanActions({ rows: [row], agents: [] })[0].text).toBe('Ada moved to Work account and is waiting: say carry on.')
  })
})

describe('438 · the monitor row, as the founder sees it', () => {
  it('is titled by the monitor, says how often and when, and its buttons are Pause monitor · Snooze 2 h · Dismiss', () => {
    const row = KINDS.monitor()[0]
    expect(row.task).toBe("Roboshop monitor 'errors' failing")
    expect(row.reason).toMatch(/^Failed 3 times · last \d\d:\d\d$/)
    expect(row.details).toBe(ERROR)
    expect(row.owner).toBeUndefined()
    const [item] = humanActions({ rows: [row], agents: [] })
    expect(item.text).toBe("Roboshop monitor 'errors' failing")
    expect(item.text).not.toMatch(/Unnamed agent|asks:/)
    expect(item.clears?.map(c => [c.label, parseMonitorIncidentAction(c.action)?.verb])).toEqual([['Pause monitor', 'pause'], ['Snooze 2 h', 'snooze'], ['Dismiss', 'dismiss']])
  })

  it('the real Work panel draws those three, no "Open to answer", no Open; a click dispatches the verb', () => {
    const row = KINDS.monitor()[0]
    const onNeedsYou = vi.fn()
    render(<WorkPanel rows={[row]} now={NOW} open closedGroups={[]} sort="newest" onToggleOpen={vi.fn()} onToggleGroup={vi.fn()} onSort={vi.fn()}
      onSelect={vi.fn()} onOpen={vi.fn()} onShow={vi.fn()} canShow={() => true} onNeedsYou={onNeedsYou} />)
    const article = screen.getByText(/monitor 'errors' failing/).closest('article')!
    expect(within(article).queryByText(/Unnamed agent/)).toBeNull()
    const labels = within(article).getAllByRole('button').map(b => b.textContent)
    expect(labels).toEqual(expect.arrayContaining(['Pause monitor', 'Snooze 2 h', 'Dismiss']))
    expect(labels).not.toContain('Open to answer')
    expect(labels).not.toContain('Open')
    for (const b of ['Pause monitor', 'Snooze 2 h', 'Dismiss']) expect((within(article).getByRole('button', { name: b }) as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(within(article).getByRole('button', { name: 'Snooze 2 h' }))
    expect(onNeedsYou).toHaveBeenCalledWith(row, 'monitor-snooze')
  })

  it('the badge pop-out item draws them too and sends main the toast action', () => {
    const toastAction = vi.fn(() => Promise.resolve({ ok: true }))
    ;(window as unknown as { workspace: unknown }).workspace = { toastAction }
    const [item] = humanActions({ rows: KINDS.monitor(), agents: [] })
    render(<NeedsYouItem item={item} onPrimary={vi.fn()} onOpen={vi.fn()} />)
    expect(screen.queryByRole('button', { name: /Answer in pane|Open/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(toastAction).toHaveBeenCalledWith({ toastId: 'toast-m', action: item.clears![2].action })
  })
})

// 438 r2 (Quill's review, PM ruling 2): a clear that does not happen (main refuses it, its handler throws, the call
// rejects, nothing answers) must never strand the row: its buttons come back and the row says why, on both surfaces.
// Every row of every kind above that carries clearing actions is held to it, so a new one is covered by listing it.
const flush = () => new Promise(r => setTimeout(r, 0))
const clearable = (Object.values(KINDS) as Array<() => WorkRow[]>).flatMap(make => make()).filter(row => humanActions({ rows: [row], agents: [] })[0]?.clears?.length)
const FAILURES: Array<[string, () => unknown, string]> = [
  ['refused', () => vi.fn(async () => ({ ok: false, reason: 'state save failed' })), 'state save failed'],
  ['refused with no reason', () => vi.fn(async () => ({ ok: false })), 'it did not complete'],
  ['rejected', () => vi.fn(async () => { throw new Error('IPC closed') }), 'IPC closed'],
  ['no answer', () => vi.fn(async () => undefined), 'it did not complete'],
]
const setWorkspace = (w: unknown) => { (window as unknown as { workspace: unknown }).workspace = w }

describe('438 r2 · a clearing action that fails leaves the row usable and says why', () => {
  it('the guard reaches the monitor row, the rows with no pane to answer in (Dismiss), the terms row (519), Workspace\'s notice about an agent (K1) and an ask with a pane (N1: Discard)', () => {
    expect(clearable.map(r => humanActions({ rows: [r], agents: [] })[0].kind).sort()).toEqual(['approval', 'monitor', 'question', 'question', 'question', 'question'])
    expect(clearable.some(r => r.aboutAgent)).toBe(true)
    expect(clearable.flatMap(r => humanActions({ rows: [r], agents: [] })[0].clears!.map(c => c.label))).toContain('Discard')
    expect(clearable.some(r => r.termsAccept)).toBe(true)
  })

  for (const row of clearable) for (const c of humanActions({ rows: [row], agents: [] })[0].clears!) for (const [how, make, reason] of FAILURES) {
    it(`badge item · ${row.id} · ${c.label} · ${how}: buttons come back, "Couldn't ${c.doing}: ${reason}"`, async () => {
      setWorkspace({ toastAction: make() })
      const [item] = humanActions({ rows: [row], agents: [] })
      render(<NeedsYouItem item={item} />)
      fireEvent.click(screen.getByRole('button', { name: c.label }))
      await flush()
      for (const b of item.clears!) expect((screen.getByRole('button', { name: b.label }) as HTMLButtonElement).disabled, b.label).toBe(false)
      expect(screen.getByRole('alert').textContent).toBe(`Couldn't ${c.doing}: ${reason}`)
    })

    it(`Work rail · ${row.id} · ${c.label} · ${how}: buttons come back, the row says "Couldn't ${c.doing}: ${reason}"`, async () => {
      setWorkspace({ toastAction: make() })
      render(<HomeWorkRail rows={[row]} now={NOW} preferences={{ ...readWorkRail(null), closedGroups: [] }} update={vi.fn()} narrow={false} onSelect={vi.fn()} onShow={vi.fn()} canShow={() => true} onHistory={vi.fn()} onMessages={vi.fn()} onActivity={vi.fn()} />)
      const article = screen.getByRole('region', { name: 'Needs you' }).querySelector('article')!
      fireEvent.click(within(article).getByRole('button', { name: c.label }))
      await flush()
      for (const b of humanActions({ rows: [row], agents: [] })[0].clears!) expect((within(article).getByRole('button', { name: b.label }) as HTMLButtonElement).disabled, b.label).toBe(false)
      expect(within(article).getByRole('alert').textContent).toBe(`Couldn't ${c.doing}: ${reason}`)
    })
  }

  it('nothing to send it to (no toastAction on the bridge) is a failure too, and a retry that succeeds clears the line', async () => {
    setWorkspace({})
    const [item] = humanActions({ rows: KINDS.monitor(), agents: [] })
    render(<NeedsYouItem item={item} />)
    fireEvent.click(screen.getByRole('button', { name: 'Pause monitor' }))
    await flush()
    expect(screen.getByRole('alert').textContent).toBe("Couldn't pause: Workspace did not answer")
    const toastAction = vi.fn(async () => ({ ok: true }))
    setWorkspace({ toastAction })
    fireEvent.click(screen.getByRole('button', { name: 'Pause monitor' }))
    await flush()
    expect(toastAction).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('alert')).toBeNull()
    // Done: main takes the item away; until then the buttons stay held so it is not sent twice.
    expect((screen.getByRole('button', { name: 'Dismiss' }) as HTMLButtonElement).disabled).toBe(true)
  })
})
