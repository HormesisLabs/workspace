import { describe, expect, it, vi } from 'vitest'

// 725 (PM condition 4): Claude only. A Codex pane is never measured, so it is never suggested and its chip never shows.
vi.mock('../tab-store', () => ({ tabStore: { listActiveAgentPanes: () => ['claude', 'codex'].map((kind) => ({ kind, paneId: kind, sessionId: `s-${kind}`, tabId: 't', displayName: kind, cwd: '/p', domainId: null, group: 'Lead' })) } }))
vi.mock('../pty-manager', () => ({ ptyManager: { getAgentStates: () => ({}), listSessions: () => [] } }))
vi.mock('../perma-agents/host', () => ({ permaBindingOf: () => null }))
vi.mock('electron', () => ({ app: { getPath: () => '/nowhere' }, ipcMain: {}, BrowserWindow: {}, shell: {}, dialog: {}, Notification: class {} }))

describe('725 Claude only', () => {
  it('only Claude panes are measured', async () => {
    const { livePanes } = await import('./live')
    expect(livePanes().map((p) => p.paneId)).toEqual(['claude'])
  })
})
