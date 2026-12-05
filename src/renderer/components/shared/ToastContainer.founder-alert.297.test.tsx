import { render, screen, act, fireEvent } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ToastContainer } from './ToastContainer'
import { notificationCenter } from '../../stores/notificationCenter'
import { FOUNDER_ALERT_DISMISSED } from '../../../shared/founder-alert-window'

/**
 * 297 r2, the renderer half of "dedupe may only suppress an exact repeat of something the founder can already see":
 *   F2: dismissing (×) or clearing an agent's ask tells main (TOAST_ACTION `founder-alert:dismissed:<key>`), so that
 *       pane's next ask alerts instead of being folded into a card he no longer has;
 *   a repeat main folded into a card that is already gone (cleared while it was in flight) alerts like a new ask.
 */
let push: (t: Record<string, unknown>) => void = () => {}
const toastAction = vi.fn(async () => ({ ok: true }))
beforeEach(() => {
  notificationCenter.reset()
  toastAction.mockClear()
  ;(window as unknown as { workspace: Record<string, unknown> }).workspace = {
    onToast: vi.fn((cb: (t: Record<string, unknown>) => void) => { push = cb; return () => {} }),
    settings: { get: vi.fn(async () => ({ notifications: { muteAll: false, minSeverity: 'info', nativeEnabled: true } })) },
    toastAction,
  }
})

const KEY = '["pane:leaf-4"]'
const ask = (extra: Record<string, unknown> = {}) => ({
  id: `t-${Math.random()}`, createdAt: Date.now(), severity: 'warn', ttlMs: 0, title: 'BirdBite BigLead needs your answer',
  detail: 'Reply go and I will deploy.', attentionKey: KEY, intendedResponder: { kind: 'human', basis: 'founder-route', reason: 'lead' },
  agentNotice: { kind: 'question', sessionId: 'pane-4', paneId: 'leaf-4' }, source: { tabId: 'tab-4' }, ...extra,
})
const dismissedKeys = () => (toastAction.mock.calls as unknown as Array<[{ action: string }]>).map(([p]) => p.action)
  .filter(a => a.startsWith(FOUNDER_ALERT_DISMISSED)).map(a => a.slice(FOUNDER_ALERT_DISMISSED.length))

describe('297 r2 ToastContainer: founder alerts', () => {
  it('F2: the card\'s × tells main the ask left his screen', async () => {
    render(<ToastContainer currentTabId="elsewhere" activeDomain={null} />)
    act(() => push(ask()))
    fireEvent.click(await screen.findByLabelText('Dismiss toast'))
    expect(dismissedKeys()).toEqual([KEY])
  })

  it('F2: clearing it from the bell (resolve) tells main too; a routine notice does not', () => {
    render(<ToastContainer currentTabId="elsewhere" activeDomain={null} />)
    const t = ask()
    act(() => push(t))
    act(() => push({ id: 'r1', createdAt: Date.now(), severity: 'info', ttlMs: 0, title: 'Update ready', attentionKey: 'upd' }))
    act(() => { notificationCenter.resolve('r1'); notificationCenter.resolve(t.id) })
    expect(dismissedKeys()).toEqual([KEY])
  })

  it('a held repeat updates the card he can see in place: no second card, no second record', async () => {
    render(<ToastContainer currentTabId="elsewhere" activeDomain={null} />)
    act(() => push(ask()))
    act(() => push(ask({ detail: 'Reply go and I will deploy (still parked).', noFlash: true, updateOnly: true })))
    expect(screen.getAllByText('BirdBite BigLead needs your answer')).toHaveLength(1)
    expect(notificationCenter.getState().pending).toHaveLength(1)
    expect(notificationCenter.getState().pending[0].detail).toMatch(/still parked/)
  })

  it('a held repeat whose card is already gone alerts as a new ask (never lost)', async () => {
    render(<ToastContainer currentTabId="elsewhere" activeDomain={null} />)
    const first = ask()
    act(() => push(first))
    act(() => notificationCenter.resolve(first.id))
    act(() => push(ask({ noFlash: true, updateOnly: true })))
    expect(await screen.findByText('BirdBite BigLead needs your answer')).toBeInTheDocument()
    expect(notificationCenter.getState().pending).toHaveLength(1)
  })
})
