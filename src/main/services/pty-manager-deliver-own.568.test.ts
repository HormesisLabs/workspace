import { afterEach, beforeEach, expect, it, vi } from 'vitest'
vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('node-pty', () => ({}))
vi.mock('./logger', () => ({ getLogger: () => ({ info() {}, warn() {}, error() {}, debug() {} }) }))
vi.mock('./toast', () => ({ pushToast() {} }))
import { ptyManager } from './pty-manager'
const host = ptyManager as any
const id = 'own-568'
let pane: any
const snap = (text: string) => ({ lines: ['────────────────────────────────────────', `❯ ${text}`, '────────────────────────────────────────'], cursorY: 1, cursorX: 5, cols: 80, rows: 3 })
beforeEach(() => {
  pane = { id, kind: 'claude', inputRevision: 4, pty: { write: vi.fn() },
    claudeOwnBrief: { text: 'our message', typedAt: 10, revision: 4, ready: true },
    screen: { read: async () => snap('our message'), readNow: () => snap('our message') } }
  host.sessions.set(id, pane)
  vi.spyOn(host, 'signInPending').mockReturnValue(false)
  vi.spyOn(host, 'humanReleasesSignIn').mockImplementation(() => {})
  vi.spyOn(host, 'agentOwnsPaneForeground').mockResolvedValue(true)
  vi.spyOn(host, 'agentInputLive').mockReturnValue(true)
  vi.spyOn(host, 'claudeLooksIdle').mockReturnValue(true)
})
afterEach(() => { host.sessions.delete(id); host.hookBusySessions.delete(id); vi.restoreAllMocks() })
it('submits exactly its recorded text once and keeps later messages on their normal route', async () => {
  expect(ptyManager.getInboxSnapshot()[id]).toMatchObject({ count: 1 })
  expect(await ptyManager.deliverInboxChecked(id)).toMatchObject({ outcome: 'busy' })
  expect(pane.pty.write).toHaveBeenCalledExactlyOnceWith('\r')
  expect(pane.claudeOwnBrief).toBeUndefined()
  await ptyManager.deliverInboxChecked(id)
  expect(pane.pty.write).toHaveBeenCalledTimes(1)
})
it.each(['edited', 'mismatch', 'dialog', 'working', 'foreground'])('does not press Enter on %s', async kind => {
  if (kind === 'edited') pane.inputRevision++
  if (kind === 'mismatch') pane.screen.readNow = () => snap('human text our message')
  if (kind === 'dialog') pane.dialog = { current: { label: 'permission' } }
  if (kind === 'working') host.hookBusySessions.add(id)
  if (kind === 'foreground') vi.mocked(host.agentOwnsPaneForeground).mockResolvedValue(false)
  expect(await ptyManager.deliverInboxChecked(id)).toMatchObject({ outcome: 'held' })
  expect(pane.pty.write).not.toHaveBeenCalled()
})
it('rechecks input after the awaited foreground lookup', async () => {
  vi.mocked(host.agentOwnsPaneForeground).mockImplementation(async () => { pane.inputRevision++; return true })
  expect(await ptyManager.deliverInboxChecked(id)).toMatchObject({ outcome: 'held' })
  expect(pane.pty.write).not.toHaveBeenCalled()
})

it('does not race the Enter of an in-flight original delivery', async () => {
  pane.claudeOwnBrief.ready = false
  expect(ptyManager.getInboxSnapshot()[id]).toBeUndefined()
  expect(await ptyManager.deliverInboxChecked(id)).toMatchObject({ outcome: 'busy' })
  expect(pane.pty.write).not.toHaveBeenCalled()
})
it('holds later automatic messages behind its recorded unsent input (595: as Workspace\'s own, not a human draft)', () => {
  expect(host.inboxQuickHold(id)).toMatchObject({ hold: true, own: true, paused: true })
  expect(host.inboxQuickHold(id).draft).toBeFalsy()
})
it('respects a new-turn pause before pressing Enter', async () => {
  ptyManager.setTurnPauseGate(() => 'new turns are paused')
  try {
    expect(await ptyManager.deliverInboxChecked(id)).toMatchObject({ outcome: 'held', reason: 'new turns are paused' })
    expect(pane.pty.write).not.toHaveBeenCalled()
  } finally { ptyManager.setTurnPauseGate(null) }
})
it('keeps collapsed long paste manual even if a partial screen happens to resemble it', async () => {
  pane.claudeOwnBrief.blocked = 'the full pasted text cannot be checked on screen'
  expect(await ptyManager.deliverInboxChecked(id)).toMatchObject({ outcome: 'held' })
  expect(pane.pty.write).not.toHaveBeenCalled()
})
