import { describe, it, expect, vi, beforeEach } from 'vitest'
// 445 rule 3 (PM, 20 Oct): after its relaunches, a Codex that could not start is ONE Needs-you row
// "Codex could not start: <its error line>" with Relaunch; a Codex pane with no recorded conversation says so when it
// comes back on Codex's own picker for its folder.

const pushed: Array<Record<string, any>> = []
vi.mock('./toast', () => ({ pushToast: vi.fn((t: Record<string, unknown>) => { pushed.push(t) }), resolveIncidentNotice: vi.fn() }))
const handlers = new Map<string, (action: string) => void>()
vi.mock('./toast-actions', () => ({ registerToastActionPrefix: vi.fn((prefix: string, fn: (a: string) => void) => { handlers.set(prefix, fn); return () => handlers.delete(prefix) }) }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('./tab-store', () => ({
  tabStore: {
    findPaneBySessionId: (id: string) => (id === 'pty-1' ? { tabId: 'tab-1', leaf: { id: 'pane-1', agentIdentity: { name: 'Ada F. (2) — Codex reviewer' } } } : null),
    getTabDomainId: () => 'project-1',
    getTabDisplayName: () => 'Codex',
  },
}))
const relaunch = vi.fn()
vi.mock('./pty-manager', () => ({ ptyManager: { relaunchAgent: (id: string) => relaunch(id) } }))

import { raiseCodexStartFailed, codexStartFailedTitle, wireCodexStartFailedActions, CODEX_RELAUNCH_ACTION, noticeUnrecordedCodexConversation } from './codex-start-failed'
import { updateCodexStartWaiting } from './codex-start-failed'
import { resolveIncidentNotice } from './toast'

it('561b: a held start screen is a sticky human request with pane navigation and resolves when ready', () => {
  updateCodexStartWaiting({ sessionId: 'pty-1', text: 'loading\nA made-up choice' })
  expect(pushed[0]).toMatchObject({ title: 'Codex is waiting: loading', ttlMs: 0,
    source: { paneId: 'pane-1', tabId: 'tab-1' }, agentNotice: { humanRequest: { basis: 'explicit-escalation' } } })
  expect(pushed[0].actions).toBeUndefined()
  updateCodexStartWaiting({ sessionId: 'pty-1', text: null })
  expect(resolveIncidentNotice).toHaveBeenCalledWith('pane-1', 'codex-start-waiting:pty-1')
})

const BOOT_ERROR = 'Error: account/read failed during TUI bootstrap: account/read failed: workspace routing discovery timed out (code -32603)'
beforeEach(() => { pushed.length = 0; relaunch.mockReset() })

describe('445: "Codex could not start" row', () => {
  it('names Codex\'s own error line and offers Relaunch, as a sticky founder item', () => {
    raiseCodexStartFailed({ sessionId: 'pty-1', errorLine: BOOT_ERROR, exitCode: 1 })
    expect(pushed).toHaveLength(1)
    expect(pushed[0]).toMatchObject({
      severity: 'error',
      title: `Codex could not start: ${BOOT_ERROR}`,
      ttlMs: 0,
      source: { tabId: 'tab-1', domainId: 'project-1' },
      actions: [{ label: 'Relaunch', action: `${CODEX_RELAUNCH_ACTION}pty-1` }],
      agentNotice: { kind: 'failure', sessionId: 'pty-1', paneId: 'pane-1', sourceEvent: 'codex-start-failed' },
    })
    expect(pushed[0].detail).toContain('Ada F. (2) — Codex reviewer')
  })

  it('says the exit code when Codex printed no error line, and nothing for a pane that is gone', () => {
    expect(codexStartFailedTitle(null, 7)).toBe('Codex could not start: it exited during startup (code 7)')
    expect(codexStartFailedTitle(null, null)).toBe('Codex could not start: it exited during startup')
    expect(raiseCodexStartFailed({ sessionId: 'pty-gone', errorLine: BOOT_ERROR, exitCode: 1 })).toBeUndefined()
    expect(pushed).toHaveLength(0)
  })

  it('Relaunch starts the same launch again; a refusal is said, not swallowed', async () => {
    const off = wireCodexStartFailedActions()
    try {
      relaunch.mockResolvedValueOnce({ ok: true })
      handlers.get(CODEX_RELAUNCH_ACTION)!(`${CODEX_RELAUNCH_ACTION}pty-1`)
      await vi.waitFor(() => expect(relaunch).toHaveBeenCalledWith('pty-1'))
      await new Promise((r) => setTimeout(r, 0))
      expect(pushed, 'a relaunch that started says nothing more').toHaveLength(0)
      relaunch.mockResolvedValueOnce({ ok: false, why: 'Codex is running in this pane' })
      handlers.get(CODEX_RELAUNCH_ACTION)!(`${CODEX_RELAUNCH_ACTION}pty-1`)
      await vi.waitFor(() => expect(pushed).toHaveLength(1))
      expect(pushed[0]).toMatchObject({ severity: 'info', title: "Codex wasn't relaunched", detail: 'Codex is running in this pane' })
    } finally { off() }
  })
})

describe('445: a Codex pane with no recorded conversation', () => {
  it('says so, and says what the picker does', () => {
    noticeUnrecordedCodexConversation({ tabId: 'tab-1', paneId: 'pane-1', cwd: '/Users/me/Work/BirdBite', domainId: 'project-1' })
    expect(pushed).toHaveLength(1)
    expect(pushed[0]).toMatchObject({
      severity: 'info',
      title: "This Codex agent's conversation was never recorded",
      source: { tabId: 'tab-1', domainId: 'project-1' },
    })
    expect(pushed[0].detail).toBe('Codex lists the conversations in /Users/me/Work/BirdBite: Enter resumes the one you pick, Esc starts a new one.')
  })
})
