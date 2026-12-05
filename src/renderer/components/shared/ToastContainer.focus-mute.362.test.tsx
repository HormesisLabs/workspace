import { render, screen, act } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ToastContainer } from './ToastContainer'
import { notificationCenter } from '../../stores/notificationCenter'
import { needsYouPrompts, workPromptsOf } from '../../views/home-work-model'

/**
 * 362, the renderer half: main marks a notice about the pane on the founder's screen `muted`. It is recorded where it
 * belongs (Needs you, history) with no card and no sound; viewing its tab never sweeps it. r4: main's `{lookAwayPane}`
 * (he looked away from that pane) alerts every ask of it still pending and still muted, each once, from these records,
 * and reports them to main for the OS banner. Answered or cleared asks are gone, so they never alert.
 */
let push: (t: Record<string, unknown>) => void = () => {}
const toastAction = vi.fn(async () => ({ ok: true }))
const reportLookAwayAlerted = vi.fn()
let beeps = 0
class FakeAudioContext {
  state = 'running'; currentTime = 0; destination = {}
  createOscillator() { beeps++; return { connect() {}, frequency: {}, start() {}, stop() {}, disconnect() {}, onended: null } }
  createGain() { return { connect() {}, disconnect() {}, gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} } } }
  resume() { return Promise.resolve() }
}
beforeEach(() => {
  notificationCenter.reset()
  toastAction.mockClear(); reportLookAwayAlerted.mockClear(); beeps = 0
  vi.stubGlobal('AudioContext', FakeAudioContext)
  ;(window as unknown as { workspace: Record<string, unknown> }).workspace = {
    onToast: vi.fn((cb: (t: Record<string, unknown>) => void) => { push = cb; return () => {} }),
    settings: { get: vi.fn(async () => ({ notifications: { muteAll: false, minSeverity: 'info', nativeEnabled: true } })) },
    toastAction, reportLookAwayAlerted,
  }
})
const lookAway = () => ({ id: `la-${Math.random()}`, createdAt: Date.now(), severity: 'info', title: '', quiet: true, lookAwayPane: 'lead-pane' })
afterEach(() => { vi.unstubAllGlobals() })

const KEY = '["pane:lead-pane","judge:1c846c9f"]'
const TITLE = 'BirdBite BigLead · Needs your answer'
const ask = (extra: Record<string, unknown> = {}) => ({
  id: `t-${Math.random()}`, createdAt: Date.now(), severity: 'warn', ttlMs: 0, title: TITLE,
  attentionKey: KEY, intendedResponder: { kind: 'human', basis: 'explicit-escalation', reason: 'Escalated to you' },
  agentNotice: { kind: 'question', needsYou: { ask: 'escalation', need: 'decision' }, sessionId: 'lead-session', paneId: 'lead-pane', humanRequest: { basis: 'explicit-escalation', reason: 'x' } },
  source: { tabId: 'lead-tab' }, ...extra,
})
const needsYou = () => needsYouPrompts(workPromptsOf(notificationCenter.getState())).length

describe('362 ToastContainer: muted notices', () => {
  it('a muted ask: no card, no sound, but it sits in Needs you and the bell count', () => {
    render(<ToastContainer currentTabId="lead-tab" activeDomain={null} />)
    act(() => push(ask({ muted: true })))
    expect(screen.queryByText(TITLE)).toBeNull()
    expect(beeps).toBe(0)
    expect(notificationCenter.getState().pending).toHaveLength(1)
    expect(needsYou()).toBe(1)
  })

  it('control: the same ask un-muted (another agent, or he is away) flashes and sounds', async () => {
    render(<ToastContainer currentTabId="elsewhere" activeDomain={null} />)
    act(() => push(ask()))
    expect(await screen.findByText(TITLE)).toBeInTheDocument()
    expect(beeps).toBe(1)
    expect(needsYou()).toBe(1)
  })

  it('an agent ask from a split partner on the visible tab is no longer dropped from Needs you', async () => {
    render(<ToastContainer currentTabId="lead-tab" activeDomain={null} />)
    act(() => push(ask({ agentNotice: { kind: 'question', needsYou: { ask: 'escalation', need: 'decision' }, sessionId: 'partner', paneId: 'partner-pane' }, intendedResponder: { kind: 'human', basis: 'founder-route', reason: 'r' } })))
    expect(await screen.findByText(TITLE)).toBeInTheDocument()
    expect(needsYou()).toBe(1)
  })

  it('viewing (or refocusing) its tab never sweeps a muted ask out of Needs you', () => {
    const view = render(<ToastContainer currentTabId="elsewhere" activeDomain={null} />)
    // A plain question (not an escalation, which the sweep exempts anyway since 222).
    act(() => push(ask({ muted: true, intendedResponder: { kind: 'human', basis: 'founder-route', reason: 'r' }, agentNotice: { kind: 'question', needsYou: { ask: 'escalation', need: 'decision' }, sessionId: 'lead-session', paneId: 'lead-pane' } })))
    view.rerender(<ToastContainer currentTabId="lead-tab" activeDomain={null} />)
    act(() => { window.dispatchEvent(new Event('blur')); window.dispatchEvent(new Event('focus')) })
    expect(needsYou()).toBe(1)
  })

  it('a muted repeat updates the record in place (no second Needs-you row)', () => {
    render(<ToastContainer currentTabId="lead-tab" activeDomain={null} />)
    act(() => push(ask({ muted: true })))
    act(() => push(ask({ muted: true, detail: 'still waiting' })))
    expect(notificationCenter.getState().pending).toHaveLength(1)
    expect(notificationCenter.getState().pending[0].detail).toBe('still waiting')
  })

  it('look-away: the pending record flashes and sounds once, never a second row, and main hears it for the OS banner', async () => {
    render(<ToastContainer currentTabId="lead-tab" activeDomain={null} />)
    const first = ask({ muted: true })
    act(() => push(first))
    act(() => push(lookAway()))
    expect(await screen.findByText(TITLE)).toBeInTheDocument()
    expect(beeps).toBe(1)
    expect(notificationCenter.getState().pending.map(n => n.id)).toEqual([first.id])
    expect(notificationCenter.getState().pending[0].muted).toBe(false)
    expect(reportLookAwayAlerted).toHaveBeenCalledTimes(1)
    expect(reportLookAwayAlerted.mock.calls[0][0]).toMatchObject({ paneId: 'lead-pane', asks: [{ attentionKey: KEY, title: TITLE }] })
    act(() => push(lookAway()))
    expect(beeps).toBe(1)
    expect(reportLookAwayAlerted).toHaveBeenCalledTimes(1)
  })

  it('look-away for an ask already answered or cleared: nothing', () => {
    render(<ToastContainer currentTabId="lead-tab" activeDomain={null} />)
    const first = ask({ muted: true })
    act(() => push(first))
    act(() => push({ id: 'r', createdAt: Date.now(), severity: 'info', title: '', quiet: true, resolvedAttentionKey: KEY }))
    act(() => push(lookAway()))
    expect(screen.queryByText(TITLE)).toBeNull()
    expect(beeps).toBe(0)
    expect(needsYou()).toBe(0)
    expect(reportLookAwayAlerted).not.toHaveBeenCalled()
  })

  it('look-away for an ask he cleared himself: nothing', () => {
    render(<ToastContainer currentTabId="lead-tab" activeDomain={null} />)
    const first = ask({ muted: true, agentNotice: { kind: 'permission', sessionId: 'lead-session', paneId: 'lead-pane' } })
    act(() => push(first))
    act(() => notificationCenter.resolve(first.id))
    act(() => push(lookAway()))
    expect(beeps).toBe(0)
    expect(reportLookAwayAlerted).not.toHaveBeenCalled()
  })
})

// 362 r2: the agent's (Codex verifier) prepared regressions, adopted verbatim.

describe('362 independent adversarial retention', () => {
  const plain = (extra: Record<string, unknown> = {}) => ask({
    intendedResponder: { kind: 'human', basis: 'founder-route', reason: 'reviewer fixture' },
    agentNotice: { kind: 'question', needsYou: { ask: 'escalation', need: 'decision' }, sessionId: 'lead-session', paneId: 'lead-pane' },
    ...extra,
  })
  it('an unanswered look-away ask survives returning to its pane and remains counted', () => {
    const view = render(<ToastContainer currentTabId="lead-tab" activeDomain={null} />)
    act(() => push(plain({ muted: true })))
    view.rerender(<ToastContainer currentTabId="other-tab" activeDomain={null} />)
    act(() => push(lookAway()))
    expect(needsYou()).toBe(1)
    view.rerender(<ToastContainer currentTabId="lead-tab" activeDomain={null} />)
    act(() => window.dispatchEvent(new Event('focus')))
    expect(needsYou()).toBe(1)
    expect(notificationCenter.getState().pending).toHaveLength(1)
    expect(notificationCenter.getState().history?.[0].resolvedAt).toBeUndefined()
  })
  it('refocusing a split tab never resolves its unseen partner ask', () => {
    render(<ToastContainer currentTabId="lead-tab" activeDomain={null} />)
    act(() => window.dispatchEvent(new Event('blur')))
    act(() => push(plain({ agentNotice: {kind:'question',sessionId:'partner',paneId:'partner-pane'} })))
    expect(needsYou()).toBe(1)
    act(() => window.dispatchEvent(new Event('focus')))
    expect(needsYou()).toBe(1)
    expect(notificationCenter.getState().pending).toHaveLength(1)
  })
})

describe('362 r4 ToastContainer: look-away derives the alerts from Needs you', () => {
  const q = (n: number, pane = 'lead-pane') => ask({ id: `q-${pane}-${n}`, title: `${pane} ask ${n}`, attentionKey: `["pane:${pane}","q${n}"]`, muted: true,
    intendedResponder: { kind: 'human', basis: 'founder-route', reason: 'r' }, agentNotice: { kind: 'question', needsYou: { ask: 'escalation', need: 'decision' }, sessionId: pane, paneId: pane } })
  it('alerts every still-muted ask of that pane once, one sound; other panes untouched; never twice', async () => {
    render(<ToastContainer currentTabId="other-tab" activeDomain={null} />)
    act(() => { push(q(1)); push(q(2)); push(q(3)); push(q(1, 'partner-pane')) })
    act(() => push({ id: 'answered', createdAt: Date.now(), severity: 'info', title: '', quiet: true, resolvedAttentionKey: '["pane:lead-pane","q3"]' }))
    expect(beeps).toBe(0)
    act(() => push({ id: 'rb', createdAt: Date.now(), severity: 'info', title: '', quiet: true, lookAwayPane: 'lead-pane' }))
    expect(await screen.findByText('lead-pane ask 1')).toBeInTheDocument()
    expect(screen.getByText('lead-pane ask 2')).toBeInTheDocument()
    expect(screen.queryByText('lead-pane ask 3')).toBeNull()
    expect(screen.queryByText('partner-pane ask 1')).toBeNull()
    expect(beeps).toBe(1)
    const muted = notificationCenter.getState().pending.filter(n => n.muted).map(n => n.id)
    expect(muted).toEqual(['q-partner-pane-1'])
    expect(reportLookAwayAlerted.mock.calls[0][0].asks.map((a: { attentionKey: string }) => a.attentionKey)).toEqual(['["pane:lead-pane","q1"]', '["pane:lead-pane","q2"]'])
    expect(reportLookAwayAlerted.mock.calls[0][0].requestId).toBe('rb') // r6: the report answers this request
    act(() => push({ id: 'rb2', createdAt: Date.now(), severity: 'info', title: '', quiet: true, lookAwayPane: 'lead-pane' }))
    expect(beeps).toBe(1)
    expect(reportLookAwayAlerted).toHaveBeenCalledTimes(1)
    expect(notificationCenter.getState().pending).toHaveLength(3)
  })
  it('501 muted asks: one look-away alerts all 501 once (newest cards flash, one sound), reported once to main', async () => {
    render(<ToastContainer currentTabId="other-tab" activeDomain={null} />)
    act(() => { for (let i = 0; i < 501; i++) push(q(i)) })
    expect(beeps).toBe(0)
    act(() => push({ id: 'rb', createdAt: Date.now(), severity: 'info', title: '', quiet: true, lookAwayPane: 'lead-pane' }))
    expect(await screen.findByText('lead-pane ask 500')).toBeInTheDocument()
    expect(screen.queryByText('lead-pane ask 0')).toBeNull()
    expect(beeps).toBe(1)
    expect(notificationCenter.getState().pending.filter(n => n.muted)).toHaveLength(0)
    expect(needsYou()).toBe(501)
    expect(reportLookAwayAlerted.mock.calls[0][0].asks).toHaveLength(501)
  })
})


it.each(['stated-wait', 'rejected-admission'])('460 R2: cached %s never flashes, sounds or requests an OS banner on look-away', (kind) => {
  render(<ToastContainer currentTabId="lead-tab" activeDomain={null} />)
  act(() => notificationCenter.record({ ...ask(), pending: true, muted: true,
    ...(kind === 'rejected-admission' ? { attention: { admission: 'none', rule: 'admission:no-human-action', why: 'not an action' } } : {
      agentNotice: { kind: 'question', paneId: 'lead-pane', sessionId: 'lead-session', sourceEvent: 'claude-hook:stop', turnWait: { stated: true, asksNothing: true, kind: 'go-ahead', rule: 'park', summary: 'Waiting', ask: 'Waiting', tail: 'Waiting' } }
    })
  } as any))
  expect(needsYou()).toBe(0)
  act(() => push(lookAway()))
  expect({ beeps, reports: reportLookAwayAlerted.mock.calls.length, card: !!screen.queryByText(TITLE) }).toEqual({ beeps: 0, reports: 0, card: false })
  expect(notificationCenter.getState().pending).toHaveLength(1) // no source-task settlement inferred
})

it('460 R2: an ambiguous cached human prompt still alerts on look-away', () => {
  render(<ToastContainer currentTabId="lead-tab" activeDomain={null} />)
  act(() => notificationCenter.record({ ...ask(), pending: true, muted: true, agentNotice: { kind: 'question', paneId: 'lead-pane', sessionId: 'lead-session' } } as any))
  act(() => push(lookAway()))
  expect(needsYou()).toBe(1)
  expect(beeps).toBe(1)
  expect(reportLookAwayAlerted).toHaveBeenCalledTimes(1)
})
