import { it, expect, vi, beforeEach } from 'vitest'
vi.mock('./logger', () => ({ getLogger: () => ({ info: vi.fn(), warn: vi.fn() }) }))
const sent: any[] = []
let natives = 0
vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [{ isFocused: () => false, isMinimized: () => false, isDestroyed: () => false, show() {}, focus() {}, restore() {}, webContents: { send: (_c: string, p: any) => sent.push(p) } }] },
  Notification: class { static isSupported() { return true } constructor() { natives++ } on() {} show() {} },
  app: { focus: vi.fn(), getName: () => 'HW' },
}))
const prefs = { nativeEnabled: true, muteAll: false, minSeverity: 'info', agentModes: {} as Record<string, string>, agentRelationships: {} as Record<string, string> }
vi.mock('./agent-graph/runner', () => ({ getRunStatus: () => [] }))
vi.mock('./settings', () => ({ getNotificationPrefsSync: () => prefs }))
vi.mock('./tab-store', () => ({ tabStore: {
  findPaneBySessionId: (s: string) => s === 'lead-session' ? { tabId: 'lead-tab', leaf: { id: 'lead-pane' } } : s === 'worker-session' ? { tabId: 'worker-tab', leaf: { id: 'worker-pane' } } : null,
  getTabDisplayName: () => undefined } }))
vi.mock('./database', () => ({ domains: {}, getDb: () => ({ select: () => ({ from: () => ({ where: () => ({ get: () => undefined }) }) }) }) }))
vi.mock('drizzle-orm', () => ({ eq: () => ({}) }))
const { pushToast } = await import('./toast')
let t = 1_000_000
beforeEach(() => { sent.length = 0; natives = 0; prefs.muteAll = false; prefs.agentModes = {}; t += 10_000_000; vi.spyOn(Date, 'now').mockImplementation(() => t) })
// Codex default approval mode is 'auto': PermissionRequest arrives without humanRequest.
const codexAutoPermission = (i: number, delegated = true) => pushToast({ severity: 'warn', ttlMs: 0, title: 'Codex needs approval', detail: `cmd ${i}`,
  source: { tabId: 'worker-tab' },
  agentNotice: { sessionId: 'worker-session', kind: 'permission', incidentId: `worker-session:call-${i}`,
    ...(delegated ? { recordedDelegation: { kind: 'interaction', id: 'r1', coordinatorSessionId: 'lead-session' } } : {}) } as any })
it('PROBE native: 5 distinct Codex-auto permission prompts from one delegated worker tab within 20s', () => {
  for (let i = 0; i < 5; i++) { codexAutoPermission(i); t += 3000 }
  process.stderr.write("\n"+['PROBE natives=', natives, 'nonquiet cards=', sent.filter(p => !p.quiet).length, 'recipient=', sent[0].intendedResponder?.kind].join(" ")+"\n")
})
it('PROBE same prompt repeated at 60s', () => {
  for (let i = 0; i < 4; i++) { codexAutoPermission(7); t += 60_000 }
  process.stderr.write("\n"+['PROBE same-prompt nonquiet cards=', sent.filter(p => !p.quiet).length, 'natives=', natives].join(" ")+"\n")
})
it('PROBE claude permission (no incidentId), same text at 60s intervals', () => {
  for (let i = 0; i < 4; i++) { pushToast({ severity: 'warn', ttlMs: 0, title: 'Claude needs your permission', detail: 'Claude needs your permission to use Bash', source: { tabId: 'lead-tab' }, agentNotice: { sessionId: 'lead-session', kind: 'permission', humanRequest: { basis: 'native-permission', reason: 'x' } } as any }); t += 60_000 }
  process.stderr.write("\n"+['PROBE claude-perm nonquiet cards=', sent.filter(p => !p.quiet).length, 'natives=', natives].join(" ")+"\n")
})
it('PROBE mute wins over native permission', () => {
  prefs.muteAll = true; codexAutoPermission(99)
  expect(sent.length).toBe(0); expect(natives).toBe(0)
})
it('PROBE 1001 identified prompts evicts the first slot', () => {
  for (let i = 0; i < 1001; i++) codexAutoPermission(10_000 + i)
  const before = sent.length; t += 60_000; codexAutoPermission(10_000)
  process.stderr.write("\n"+['PROBE after 1001 distinct, repeat of first prompt quiet=', sent[before].quiet].join(" ")+"\n")
})
it('PROBE top-level lead routine (Claude stop) with default prefs', () => {
  pushToast({ severity: 'info', ttlMs: 5000, title: 'Claude done', source: { tabId: 'lead-tab' }, agentNotice: { sessionId: 'lead-session', kind: 'routine' } as any })
  pushToast({ severity: 'info', title: 'Replay', agentNotice: { sessionId: 'lead-session', kind: 'permission', delivery: 'snapshot', humanRequest: { basis: 'native-permission', reason: 'x' } } as any })
  process.stderr.write("\n"+['PROBE lead routine quiet=', sent[0].quiet, 'snapshot quiet=', sent[1].quiet, 'natives=', natives].join(" ")+"\n")
})
