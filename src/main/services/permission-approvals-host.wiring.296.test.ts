import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// 296 r2 (VERDICT-296 finding 1): the PRODUCTION wiring of the lead's push. The real approvals() host (not a stubbed
// wakeLead) must hand queueInput `hookOnly: true` — never typed into the lead's terminal — and a `stillWanted` that turns
// false the moment the episode leaves the lead stage. Every other 296 test stubs wakeLead, so a host reverted to
// release264's typed queueInput passed them all.

const f = vi.hoisted(() => ({ queued: [] as Array<{ id: string; text: string; meta: Record<string, unknown> }> }))
const WORKER = { sessionId: 'pty-maya', paneId: 'leaf-maya', tabId: 'tab-1', displayName: 'Maya A.', agentIdentity: { name: 'Maya A.' }, title: 'Frontend 2', tabTitle: 'Frontend 2', domainId: 'p1', kind: 'claude' }

vi.mock('electron', () => ({ app: { getPath: () => '/tmp' } }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }))
vi.mock('./database', () => {
  const row = { name: 'Roboshop', path: '/w' }
  const chain = { select: () => chain, from: () => chain, where: () => chain, get: () => row }
  return { getDb: () => chain, domains: { id: 'id', name: 'name', projectPath: 'path' } }
})
vi.mock('./settings', () => ({
  getApprovalPrefsSync: () => ({ enabled: true, leadMayAllow: true, leadWindowMin: 3, cardDeadlineMin: 10 }),
  getApprovalProxyPrefsSync: () => ({ digestMs: 60_000, revoked: [] }),
  getNotificationPrefsSync: () => ({ agentRelationships: {}, agentModes: {} }),
}))
vi.mock('./tab-store', () => ({ tabStore: { listActiveAgentPanes: () => [WORKER] } }))
vi.mock('./toast', () => ({ pushToast: vi.fn(), resolveApprovalNotice: vi.fn(), resolvePaneQuestion: vi.fn() }))
vi.mock('./pty-manager', () => ({ ptyManager: {
  getAgentStates: () => ({}),
  queueInput: (id: string, text: string, meta: Record<string, unknown> = {}) => {
    f.queued.push({ id, text, meta })
    return { itemId: `i${f.queued.length}`, decided: Promise.resolve({ parked: true, waiting: 0 }), delivery: new Promise(() => {}) }
  },
} }))
vi.mock('./question-coordinator', () => ({ resolveQuestionOwner: async () => ({ paneId: 'leaf-lena', sessionId: 'pty-lena', name: 'Lena T.' }) }))
vi.mock('./judge-service', () => ({ postJudgeCard: async () => ({ ok: true, card: { id: 'card-1' } }), withdrawJudge: vi.fn() }))
vi.mock('./approval-allowlist', async (orig) => {
  const real = await orig<typeof import('./approval-allowlist')>()
  const { FOUNDER_ALLOW_FIXTURE } = await import('./approval-allowlist.fixture')
  return { ...real, readFounderAllowRules: () => real.parseAllowRules(FOUNDER_ALLOW_FIXTURE) }
})

const CHAIN = 'cd web && npm run typecheck && npm test'
const req = (command: string) => ({ paneId: 'pty-maya', tool: 'Bash', input: { command, description: 'x' }, cwd: '/w' })

beforeEach(() => { vi.useFakeTimers(); f.queued.length = 0 })
afterEach(() => { vi.useRealTimers(); vi.resetModules() })

describe('permission-approvals-host · the lead push', () => {
  it('queues the lead message hook-only, from Workspace approvals, wanted only while the lead decides', async () => {
    const { approvals, APPROVAL_INBOX_SOURCE } = await import('./permission-approvals-host')
    const r = await approvals().request(req(CHAIN))
    if (!r.ok) throw new Error(`not opened: ${r.skip}`)
    expect(r.ep.stage).toBe('lead')
    expect(f.queued).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(f.queued).toHaveLength(1)
    const q = f.queued[0]
    expect(q.id).toBe('pty-lena')
    expect(q.text).toContain('Your worker Maya A.')
    expect(q.meta).toMatchObject({ source: APPROVAL_INBOX_SOURCE, hookOnly: true })
    const wanted = q.meta.stillWanted as () => boolean
    expect(typeof wanted).toBe('function')
    expect(wanted()).toBe(true)
    await approvals().leadDecide(r.ep.id, 'pty-lena', 'deny', 'not now')
    expect(wanted()).toBe(false) // decided: a hook that comes later hands nothing over
  })

  it('stops being wanted when the lead window expires to the founder', async () => {
    const { approvals } = await import('./permission-approvals-host')
    const r = await approvals().request(req(`${CHAIN} -- --run`))
    if (!r.ok) throw new Error(`not opened: ${r.skip}`)
    await vi.advanceTimersByTimeAsync(60_000)
    const wanted = f.queued[0].meta.stillWanted as () => boolean
    expect(wanted()).toBe(true)
    await vi.advanceTimersByTimeAsync(3 * 60_000)
    expect(approvals().get(r.ep.id)?.stage).toBe('founder')
    expect(wanted()).toBe(false)
  })
})
