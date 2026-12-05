import { render, screen, act, fireEvent } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ToastContainer } from './ToastContainer'
import { notificationCenter } from '../../stores/notificationCenter'
import { sweepNotice } from '../../../shared/pane-archive'

/**
 * 516 item 4 r2 (28 Oct, found while preparing its §31 card): the budget sweep's "Slept N idle agents to make room"
 * notice and its Undo never reached the screen. Main sent it `quiet`, and the renderer only records a quiet notice
 * (history), never a card. Sleeping idle agents is routine housekeeping the human may still want to undo: a card that
 * flashes with Undo, without a sound (and main sends no OS banner).
 */
let push: (t: Record<string, unknown>) => void = () => {}
const toastAction = vi.fn(async () => ({ ok: true }))
let beeps = 0
class FakeAudioContext {
  state = 'running'; currentTime = 0; destination = {}
  createOscillator() { beeps++; return { connect() {}, frequency: {}, start() {}, stop() {}, disconnect() {}, onended: null } }
  createGain() { return { connect() {}, disconnect() {}, gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} } } }
  resume() { return Promise.resolve() }
}
beforeEach(() => {
  notificationCenter.reset()
  toastAction.mockClear(); beeps = 0
  vi.stubGlobal('AudioContext', FakeAudioContext)
  ;(window as unknown as { workspace: Record<string, unknown> }).workspace = {
    onToast: vi.fn((cb: (t: Record<string, unknown>) => void) => { push = cb; return () => {} }),
    settings: { get: vi.fn(async () => ({ notifications: { muteAll: false, minSeverity: 'info', nativeEnabled: true } })) },
    toastAction,
  }
})
afterEach(() => { vi.unstubAllGlobals() })

const TITLE = 'Slept 2 idle agents to make room'

describe('516 item 4: the budget sweep notice', () => {
  it('flashes as a card that names who slept and carries Undo', async () => {
    render(<ToastContainer currentTabId="elsewhere" activeDomain={null} />)
    act(() => push({ id: 'sweep-1', createdAt: Date.now(), ...sweepNotice(['Maya Z.', 'Elina Z.'], 'b1') }))
    expect(await screen.findByText(TITLE)).toBeInTheDocument()
    expect(screen.getByText(/^Maya Z\., Elina Z\. Each wakes on a click or a message/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    expect(toastAction).toHaveBeenCalledWith({ toastId: 'sweep-1', action: 'archive-sweep-undo:b1' })
  })

  it('makes no sound', async () => {
    render(<ToastContainer currentTabId="elsewhere" activeDomain={null} />)
    act(() => push({ id: 'sweep-2', createdAt: Date.now(), ...sweepNotice(['Maya Z.', 'Elina Z.'], 'b2') }))
    await screen.findByText(TITLE)
    expect(beeps).toBe(0)
  })

  it('control: an ordinary notice still sounds', async () => {
    render(<ToastContainer currentTabId="elsewhere" activeDomain={null} />)
    act(() => push({ id: 'n', createdAt: Date.now(), severity: 'info', title: 'Update ready', ttlMs: 15_000 }))
    await screen.findByText('Update ready')
    expect(beeps).toBe(1)
  })
})

describe('516 item 4: the notice text', () => {
  it.each([
    [['Maya Z.', 'Elina Z.'], 'Maya Z., Elina Z. Each wakes'],
    [['soak r2'], 'soak r2. Each wakes'],
    [['a', 'b', 'c', 'd', 'e'], 'a, b, c +2. Each wakes'],
  ])('%j → %s…', (names, start) => {
    expect(sweepNotice(names, 'b').detail.startsWith(start)).toBe(true)
    expect(sweepNotice(names, 'b').title).toBe(`Slept ${names.length} idle agent${names.length === 1 ? '' : 's'} to make room`)
  })
})

describe('711: the sweep notice for panes that never started', () => {
  const detail = (names: string[], fresh: string[]) => sweepNotice(names, 'b', fresh).detail
  it('says nothing new when every pane had a conversation', () => {
    expect(detail(['Maya Z.'], [])).toBe('Maya Z. Each wakes on a click or a message, where it left off.')
  })
  it('never says "left off" when none had started', () => {
    expect(detail(['Grace Y.'], ['Grace Y.'])).toBe('Grace Y. Never started: a click or a message starts it fresh.')
    expect(detail(['Grace Y.', 'Sara Z.'], ['Grace Y.', 'Sara Z.'])).toBe('Grace Y., Sara Z. Never started: a click or a message starts them fresh.')
  })
  it('in a mixed sweep, counts the ones that start fresh without repeating names', () => {
    expect(detail(['Will Z.', 'Grace Y.'], ['Grace Y.'])).toBe('Will Z., Grace Y. A click or message wakes each; 1 never started, so starts fresh.')
    expect(detail(['Will Z.', 'Grace Y.', 'Sara Z.'], ['Grace Y.', 'Sara Z.'])).toBe('Will Z., Grace Y., Sara Z. A click or message wakes each; 2 never started, so start fresh.')
  })
})

describe('711: what the sweep notice calls them', () => {
  const title = (names: string[], stuck?: boolean) => sweepNotice(names, 'b', [], stuck).title
  it('the stuck-pane reclaim says stuck', () => {
    expect(title(['A', 'B', 'C'], true)).toBe('Slept 3 stuck agents to make room')
    expect(title(['A'], true)).toBe('Slept 1 stuck agent to make room')
  })
  it('the ordinary sweep still says idle', () => {
    expect(title(['A', 'B'])).toBe('Slept 2 idle agents to make room')
  })
})
