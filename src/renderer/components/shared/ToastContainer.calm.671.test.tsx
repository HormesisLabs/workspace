import { render, screen, act } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ToastContainer } from './ToastContainer'
import { notificationCenter } from '../../stores/notificationCenter'
import { needsYouPrompts, workPromptsOf } from '../../views/home-work-model'

/**
 * 671, the renderer half (PM ruling D1, "not lost"): main sends a calm ask muted with `calm`. It sits in Needs you with its
 * text, with no card and no sound, and main's look-away never alerts it, though it alerts a muted ask of the same pane.
 */
let push: (t: Record<string, unknown>) => void = () => {}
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
  reportLookAwayAlerted.mockClear(); beeps = 0
  vi.stubGlobal('AudioContext', FakeAudioContext)
  ;(window as unknown as { workspace: Record<string, unknown> }).workspace = {
    onToast: vi.fn((cb: (t: Record<string, unknown>) => void) => { push = cb; return () => {} }),
    settings: { get: vi.fn(async () => ({ notifications: { muteAll: false, minSeverity: 'info', nativeEnabled: true } })) },
    toastAction: vi.fn(async () => ({ ok: true })), reportLookAwayAlerted,
  }
})
afterEach(() => { vi.unstubAllGlobals() })

const TITLE = 'Chief of Staff · Needs your answer'
const lookAway = () => ({ id: `la-${Math.random()}`, createdAt: Date.now(), severity: 'info', title: '', quiet: true, lookAwayPane: 'cos-pane' })
const ask = (key: string, extra: Record<string, unknown> = {}) => ({
  id: `t-${Math.random()}`, createdAt: Date.now(), severity: 'warn', ttlMs: 0, title: TITLE, detail: 'Nothing gets deleted until you say go.',
  attentionKey: key, intendedResponder: { kind: 'human', basis: 'founder-route', reason: 'a lead question' },
  agentNotice: { kind: 'question', sourceEvent: 'claude-hook:stop', sessionId: 'cos-session', paneId: 'cos-pane', humanRequest: { basis: 'founder-route', reason: 'r' }, agentReport: { state: 'done' } },
  source: { tabId: 'cos-tab' }, ...extra,
})
const needsYou = () => needsYouPrompts(workPromptsOf(notificationCenter.getState()))

describe('671 ToastContainer: calm asks', () => {
  it('in Needs you with its text, no card, no sound', () => {
    render(<ToastContainer currentTabId="elsewhere" activeDomain={null} />)
    act(() => push(ask('pane:cos-pane', { muted: true, calm: 'osc7501:done' })))
    expect(screen.queryByText(TITLE)).toBeNull()
    expect(beeps).toBe(0)
    expect(needsYou()).toHaveLength(1)
    expect(needsYou()[0]).toMatchObject({ detail: 'Nothing gets deleted until you say go.' })
    expect(notificationCenter.getState().pending[0].calm).toBe('osc7501:done')
  })

  it('look-away alerts the muted ask of that pane and never the calm one', () => {
    render(<ToastContainer currentTabId="cos-tab" activeDomain={null} />)
    act(() => push(ask('calm-key', { muted: true, calm: 'osc7501:done' })))
    act(() => push(ask('muted-key', { muted: true, agentNotice: { kind: 'question', needsYou: { ask: 'escalation', need: 'decision' }, sessionId: 'cos-session', paneId: 'cos-pane', humanRequest: { basis: 'explicit-escalation', reason: 'x' } }, intendedResponder: { kind: 'human', basis: 'explicit-escalation', reason: 'x' } })))
    act(() => push(lookAway()))
    expect(beeps).toBe(1)
    expect(reportLookAwayAlerted).toHaveBeenCalledTimes(1)
    const asks = (reportLookAwayAlerted.mock.calls[0][0] as { asks: Array<{ attentionKey: string }> }).asks
    expect(asks.map((a) => a.attentionKey)).toEqual(['muted-key'])
    const calm = notificationCenter.getState().pending.find((n) => n.attentionKey === 'calm-key')
    expect(calm).toMatchObject({ muted: true, calm: 'osc7501:done' })
  })

  it('a calm ask alone: look-away is silent', () => {
    render(<ToastContainer currentTabId="cos-tab" activeDomain={null} />)
    act(() => push(ask('calm-key', { muted: true, calm: 'osc7501:done' })))
    act(() => push(lookAway()))
    expect(beeps).toBe(0)
    expect(reportLookAwayAlerted).not.toHaveBeenCalled()
  })

  it('r2: a loud update (updateOnly, noFlash) for a calm row still retires it and alerts once', () => {
    render(<ToastContainer currentTabId="elsewhere" activeDomain={null} />)
    act(() => push(ask('pane:cos-pane', { muted: true, calm: 'osc7501:done' })))
    act(() => push(ask('pane:cos-pane', { updateOnly: true, noFlash: true, detail: 'Which branch should I use?', agentNotice: { kind: 'question', sourceEvent: 'claude-hook:stop', sessionId: 'cos-session', paneId: 'cos-pane', humanRequest: { basis: 'founder-route', reason: 'r' }, agentReport: { state: 'blocked', kind: 'question' } } })))
    expect(beeps).toBe(1)
    expect(screen.queryByText(TITLE)).not.toBeNull()
    expect(notificationCenter.getState().pending.find((n) => n.attentionKey === 'pane:cos-pane')?.calm).toBeUndefined()
  })
})

