import { render, act } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import { ToastContainer } from './ToastContainer'
import { notificationCenter } from '../../stores/notificationCenter'
import { workRows, type WorkPrompt } from '../../views/home-work-model'
import { needsYouDiscardAction } from '../../../shared/needs-you-class'

/**
 * N1 r3 (Codex round 2, probe 1). Two different questions from one pane share a title, a source tab and an attention
 * key (no incident id), with different toast ids. The container refreshes the pending row in place, so the row shows
 * the SECOND question under the FIRST id. Main closes an ask only by an id that is that ask, so Discard on the row the
 * founder sees must name the second question's id. Through the real ToastContainer and notification store.
 */
beforeEach(() => {
  notificationCenter.reset()
  ;(window as unknown as { workspace: Record<string, unknown> }).workspace = {
    onToast: vi.fn(() => () => {}),
    settings: { get: vi.fn(async () => ({ notifications: { muteAll: false, minSeverity: 'info', nativeEnabled: true } })) },
    toastAction: vi.fn(async () => {}),
  }
})
const receive = () => vi.mocked((window as any).workspace.onToast).mock.calls.at(-1)![0] as (n: any) => void
const KEY = '["pane:builder-pane"]'
const question = (id: string, detail: string) => ({
  id, severity: 'warn', ttlMs: 0, quiet: false, createdAt: Date.now(), source: { tabId: 'builder-tab', domainId: 'rig' },
  title: 'Rig Builder needs your answer', detail, attentionKey: KEY, intendedResponder: { kind: 'human', basis: 'native-permission', reason: 'Only you can answer this' },
  agentNotice: { kind: 'question', paneId: 'builder-pane', sessionId: 'builder-s', sourceEvent: 'claude-hook:stop' },
})
const rows = () => workRows({ runs: [], agents: [{ paneId: 'builder-pane', sessionId: 'builder-s', displayName: 'Rig Builder', state: 'idle' } as never], receipts: [],
  prompts: notificationCenter.getState().pending as unknown as WorkPrompt[], now: Date.now() }).rows.filter(r => r.group === 'Needs you')

it('the row refreshed in place shows the second question and its Discard names the second question\'s id', async () => {
  render(<ToastContainer currentTabId="elsewhere" />)
  await act(async () => {})
  act(() => receive()(question('toast-first', 'Which of the two layouts?')))
  expect(rows().map(r => [r.task, r.dismiss?.toastId])).toEqual([['Which of the two layouts?', 'toast-first']])
  act(() => receive()(question('toast-second', 'Different: may I delete the old export?')))
  expect(notificationCenter.getState().pending.map(n => n.id)).toEqual(['toast-first'])
  const [row, ...rest] = rows()
  expect(rest).toEqual([])
  expect(row.task).toBe('Different: may I delete the old export?')
  expect(row.dismiss).toEqual({ toastId: 'toast-second', action: needsYouDiscardAction(KEY), discard: true })
})
