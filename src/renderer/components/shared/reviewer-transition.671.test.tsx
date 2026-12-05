import { render, screen, act } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ToastContainer } from './ToastContainer'
import { notificationCenter } from '../../stores/notificationCenter'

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


describe('review: new state on the same pane-wide attention key', () => {
  it('alerts a now-blocked ask after a calm one when the key and title match', () => {
    render(<ToastContainer currentTabId="elsewhere" activeDomain={null} />)
    act(() => push(ask('pane:cos-pane', { muted: true, calm: 'osc7501:done' })))
    const blocked = ask('pane:cos-pane', {detail: 'Which branch should I use?', agentNotice: {...ask('pane:cos-pane').agentNotice, agentReport:{state:'blocked',kind:'question'}}})
    act(() => push(blocked))
    expect({sound:beeps, card:!!screen.queryByText(TITLE), calm:notificationCenter.getState().pending[0]?.calm}).toEqual({sound:1, card:true, calm:undefined})
  })
  it('a calm replacement for a pane-muted notice stays silent on look-away', () => {
    render(<ToastContainer currentTabId="cos-tab" activeDomain={null} />)
    act(() => push(ask('pane:cos-pane', { muted: true })))
    act(() => push(ask('pane:cos-pane', { muted: true, calm:'osc7501:done', detail:'The status report is ready.' })))
    act(() => push(lookAway()))
    expect({sound:beeps, notifications:reportLookAwayAlerted.mock.calls.length, calm:notificationCenter.getState().pending[0]?.calm}).toEqual({sound:0,notifications:0,calm:'osc7501:done'})
  })
})
