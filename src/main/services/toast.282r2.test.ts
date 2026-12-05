import { beforeEach, describe, expect, it, vi } from 'vitest'

/** 282 r2 F2 — the verifier's main probe (verify/verifier-282-main.test.ts): no-pane hook notices are keyed by conversation. */
const f = vi.hoisted(() => ({ sent: [] as Array<Record<string, any>> }))
vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [{ isFocused: () => true, isMinimized: () => false, webContents: { send: (_: string, p: Record<string, any>) => f.sent.push(p) } }] },
  Notification: class { static isSupported() { return false } on() {} show() {} },
  app: { getName: () => 'Workspace', getPath: () => '/tmp' },
  nativeImage: { createFromDataURL: () => ({}) },
}))
vi.mock('./logger', () => ({ getLogger: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() }) }))
vi.mock('./database', () => ({ getDb: () => { throw Error('no branding') }, domains: {} }))
vi.mock('./agent-graph/runner', () => ({ getRunStatus: () => [] }))
vi.mock('./pty-manager', () => ({ ptyManager: { getAgentStates: () => ({}) } }))
vi.mock('./settings', () => ({ getNotificationPrefsSync: () => ({ nativeEnabled: false, minSeverity: 'info', muteAll: false, agentModes: {} }) }))
vi.mock('./attention-policy-host', () => ({ attentionPolicyHost: () => ({ apply: (payload: unknown) => ({ payload }) }) }))
vi.mock('./tab-store', () => ({ tabStore: {
  findPaneBySessionId: () => null, findPaneById: () => null, getTabDisplayName: () => undefined, getTabDomainId: () => undefined, get: () => undefined,
} }))

describe('282 r2 F2: no-pane hook notices', () => {
  beforeEach(() => { f.sent.length = 0; vi.resetModules() })
  const perm = (conv: string) => ({ severity: 'warn' as const, title: 'Claude needs you', detail: 'Claude needs your permission to use Bash', ttlMs: 0,
    source: { domainId: 'proj-roboshop', domainName: 'Roboshop' },
    agentNotice: { kind: 'permission' as const, sourceEvent: 'claude-hook:notification', conversationId: conv, humanRequest: { basis: 'native-permission' as const, reason: 'Native Claude permission prompt' } } })

  it('two different external agents in one project keep two attention keys (one pending item per agent)', async () => {
    const { pushToast } = await import('./toast')
    pushToast(perm('aaaa1111-conv'))
    pushToast(perm('bbbb2222-conv'))
    const keys = f.sent.filter(p => p.intendedResponder?.kind === 'human').map(p => p.attentionKey)
    expect(keys).toHaveLength(2)
    expect(keys[0]).not.toBe(keys[1])
    expect(keys).toEqual(['conversation:aaaa1111-conv', 'conversation:bbbb2222-conv'])
  })

  it('the same external agent asking again is the same item (updated in place)', async () => {
    const { pushToast } = await import('./toast')
    pushToast(perm('aaaa1111-conv'))
    pushToast({ ...perm('aaaa1111-conv'), detail: 'Claude needs your permission to use Edit' })
    expect(new Set(f.sent.map(p => p.attentionKey))).toEqual(new Set(['conversation:aaaa1111-conv']))
  })
})
