import { describe, it, expect, vi, beforeEach } from 'vitest'
vi.mock('./logger', () => ({ getLogger: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn() }) }))

/**
 * 438: a failing monitor's item through the real toast pipeline (monitors/delivery.ts `monitorToast`). Main keeps the
 * monitor's title ("Roboshop monitor 'errors' failing"), offers Pause monitor / Snooze 2 h / Dismiss and no "Not a
 * question" (a notice with no agent is neither presented as an agent's ask nor offered the classifier: measured, so
 * toast.ts needs no monitor case; this pins that), and a repeat is an in-place update carrying the new count.
 * ("Unnamed agent asks: …" was the RENDERER's headline: human-actions.ts.) Mocks as in toast.test.ts.
 */
const mockSend = vi.fn()
vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [{ isFocused: () => false, isMinimized: () => false, isDestroyed: () => false, show: vi.fn(), focus: vi.fn(), restore: vi.fn(), webContents: { send: mockSend } }] },
  Notification: class { static isSupported() { return true } on() {} show() {} },
  app: { focus: vi.fn(), getName: () => 'Hormesis Workspace', getPath: () => '/tmp' },
}))
vi.mock('./agent-graph/runner', () => ({ getRunStatus: () => [] }))
vi.mock('./settings', () => ({ getNotificationPrefsSync: () => ({ nativeEnabled: true, muteAll: false, minSeverity: 'info', agentModes: {}, agentRelationships: {} }) }))
vi.mock('./tab-store', () => ({ tabStore: { findPaneBySessionId: () => null, getTabDisplayName: () => undefined } }))
vi.mock('./database', () => ({
  domains: { id: 'id', name: 'name', icon: 'icon', iconDataUrl: 'iconDataUrl' },
  getDb: () => ({ select: () => ({ from: () => ({ where: (c: { id: string }) => ({ get: () => (c.id === 'p' ? { name: 'Roboshop' } : undefined) }) }) }) }),
}))
vi.mock('drizzle-orm', () => ({ eq: (_c: unknown, id: string) => ({ id }) }))

const { pushToast } = await import('./toast')
const { monitorToast } = await import('./monitors/delivery')
const { dispatchToastAction } = await import('./toast-actions')
const { needsYouDismissAction } = await import('../../shared/needs-you-class')
const { parseMonitorIncidentAction } = await import('../../shared/monitor-incident')

const ERROR = "Eroare în script: TimeoutExpired: Command '['docker', 'exec', ...]' timed out after 120 seconds (line 1253)"
const monitor = { monitorKey: 'p:errors', projectName: 'Roboshop', name: 'errors', incidentId: 'p:errors|run', episode: 1, kind: 'run' as const, failures: 1, lastFailAt: 1000 }
const sent = () => mockSend.mock.calls.filter(c => c[0] === 'toast:push').map(c => c[1])

beforeEach(() => { mockSend.mockClear() })

describe('438 · a failing monitor through the toast pipeline', () => {
  it('keeps the monitor title, its three actions and no "Not a question"; it is the founder\'s', () => {
    const key = pushToast(monitorToast({ projectId: 'p', incidentId: 'p:errors|run#1', title: "Roboshop monitor 'errors' failing", detail: ERROR, monitor }))
    expect(key).toBeTruthy()
    const [t] = sent()
    expect(t.title).toBe("Roboshop monitor 'errors' failing")
    expect(t.title).not.toMatch(/Unnamed|asks|Eroare/)
    expect(t.presentation).toBeUndefined()
    expect(t.intendedResponder?.kind).toBe('human')
    expect(t.actions.map((a: { label: string; action: string }) => [a.label, parseMonitorIncidentAction(a.action)?.verb])).toEqual([['Pause monitor', 'pause'], ['Snooze 2 h', 'snooze'], ['Dismiss', 'dismiss']])
    expect(t.agentNotice.monitor).toMatchObject({ name: 'errors', failures: 1 })
  })

  it('a repeat failure is an in-place update of the same item, carrying the new count', () => {
    const first = pushToast(monitorToast({ projectId: 'p', incidentId: 'p:errors|run#7', title: "Roboshop monitor 'errors' failing", detail: ERROR, monitor: { ...monitor, episode: 7 } }))
    pushToast(monitorToast({ projectId: 'p', incidentId: 'p:errors|run#7', title: "Roboshop monitor 'errors' failing", detail: ERROR, monitor: { ...monitor, episode: 7, failures: 2, lastFailAt: 2000 } }))
    const [, again] = sent()
    expect(again.attentionKey).toBe(first)
    expect(again.updateOnly).toBe(true)
    expect(again.agentNotice.monitor).toMatchObject({ failures: 2, lastFailAt: 2000 })
  })

  it("the founder's Dismiss on an item with no pane to answer in resolves exactly that item", async () => {
    expect(dispatchToastAction(needsYouDismissAction('["x","inc#1"]'), 'toast-9')).toBe(true)
    await new Promise(r => setTimeout(r, 0))
    expect(sent().some(t => t.resolvedAttentionKey === '["x","inc#1"]')).toBe(true)
  })
})
