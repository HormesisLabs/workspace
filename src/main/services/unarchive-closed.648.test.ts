/**
 * 648 item 3b (BirdBite, 17 Nov): `workspace.agents.unarchive` answered "pane not found" for a pane closed with
 * `workspace.layout.closePane`. Measured on 339: closing removes the leaf and kills its PTY (`tabStore.closePane`), so
 * there is nothing to wake; its conversation is remembered (`tabStore.lastConversationOfPane`, this run) and resumable
 * with `openClaudePane({ resumeSessionId })`. Close semantics are unchanged (the brief: not without a PM ok); the error
 * now says what happened and how to resume.
 */
import { expect, it, vi } from 'vitest'
vi.mock('electron', () => ({ app: { getPath: () => '/tmp/hw-unarchive-closed-648' } }))
vi.mock('./pane-archive-log', () => ({ appendArchiveEvents: vi.fn() }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('./toast', () => ({ pushToast: () => {} }))
vi.mock('./settings', () => ({ getArchivePrefsSync: vi.fn(() => ({ autoArchive: true, archiveIdleMinutes: 120, archiveTierHours: 24 })) }))
vi.mock('./pty-manager', () => ({ ptyManager: { setPtyHoldingSummary: () => {}, setPtyPressureListener: () => {} } }))
vi.mock('./agent-gc-host', () => ({ gatherGc: vi.fn(), liveGcSnapshotNow: vi.fn() }))
vi.mock('./tab-store', () => ({ tabStore: {
  findPaneById: () => null,
  lastConversationOfPane: (id: string) => id === 'closed-codex' ? { provider: 'codex', root: '01a1eb15-7e28-7ab2-8ee7-b98b600f00ac' } : null,
} }))
import { unarchivePanes } from './pane-archive-host'

it('3b: a closed pane is not "not found" with nothing more: the error says it was closed and how to resume its conversation', () => {
  const [closed, unknown] = unarchivePanes(['closed-codex', 'never'])
  expect(closed.ok).toBe(false)
  expect(closed.error).toContain('it was closed')
  expect(closed.error).toContain("workspace.openClaudePane({ agent: 'codex', resumeSessionId: '01a1eb15-7e28-7ab2-8ee7-b98b600f00ac' })")
  expect(unknown.error).toContain('closed (closing removes a pane; only an asleep pane can be woken) or never existed')
})
