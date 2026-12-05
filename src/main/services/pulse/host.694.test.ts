import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PulsePorts } from './service'

/**
 * 694 r1 review (tmp/reviews/694-pulse-stall-r1/host-probes.txt): the host's `askOpen` port over the REAL judge store
 * and toast's REAL escalation registry. Mocks as in `../toast-escalation-evidence.375.test.ts`, plus the host's own
 * imports that need Electron or a database.
 */
type Pane = { paneId: string; sessionId: string; title: string }
const w = vi.hoisted(() => ({ panes: [] as Array<{ paneId: string; sessionId: string; title: string }> }))
vi.mock('../logger', () => ({ getLogger: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn() }) }))
vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [{ isFocused: () => true, isMinimized: () => false, isDestroyed: () => false, webContents: { send: () => {} } }] },
  Notification: class { static isSupported() { return false } on() {} show() {} },
  app: { focus: vi.fn(), getName: () => 'Hormesis Workspace', getPath: () => tmpdir() },
}))
vi.mock('../agent-graph/runner', () => ({ getRunStatus: () => [] }))
vi.mock('../settings', () => ({
  getNotificationPrefsSync: () => ({ nativeEnabled: false, muteAll: false, minSeverity: 'info', agentModes: {}, agentRelationships: {} }),
  getAttentionPolicySync: () => ({ rules: [], mode: 'normal', offHours: { enabled: false, start: '22:00', end: '08:00' }, digestTimes: [] }),
  setAttentionPolicy: vi.fn(async () => undefined),
  getNeedsYouLearnedSync: () => [],
  addNeedsYouLearned: vi.fn(async () => undefined),
}))
vi.mock('../tab-store', () => ({ tabStore: {
  findPaneBySessionId: (s: string) => { const p = w.panes.find((x) => x.sessionId === s); return p ? { tabId: `${p.paneId}-tab`, leaf: { id: p.paneId, paneKind: 'claude', userTitle: p.title } } : null },
  findPaneById: () => null,
  get: (tabId: string) => (w.panes.some((p) => `${p.paneId}-tab` === tabId) ? { id: tabId, domainId: 'birdbite' } : undefined),
  getTabDisplayName: (tabId: string) => w.panes.find((p) => `${p.paneId}-tab` === tabId)?.title,
  getTabDomainId: () => 'birdbite',
  listActiveAgentPanes: () => w.panes,
  listArchivedAgentPanes: () => [],
} }))
vi.mock('../pty-manager', () => ({ ptyManager: {
  queueInput: () => ({ decided: Promise.resolve({ parked: false }), delivery: Promise.resolve() }),
  humanKeyAt: () => undefined, humanSubmitAt: () => undefined, listSessions: () => [], getAgentStates: () => ({}), getSpawnedAt: () => 1,
} }))
vi.mock('../database', () => ({ domains: {}, getDb: () => ({ select: () => ({ from: () => ({ where: () => ({ get: () => ({ name: 'BirdBite' }) }) }) }) }) }))
vi.mock('drizzle-orm', () => ({ eq: () => ({}) }))
vi.mock('../attention-policy-host', () => ({ attentionPolicyHost: () => ({ apply: (p: unknown) => ({ payload: p, item: { class: 'question' }, decision: { channel: 'now', rule: 'test' } }) }) }))
vi.mock('../approval-helper-host', () => ({}))
vi.mock('../agent-transcript-at', () => ({}))
vi.mock('../lanes/host', () => ({}))
vi.mock('../surface-service', () => ({}))
vi.mock('../awake-clock', () => ({ asleepMs: () => 0 }))

const toast = await import('../toast')
const { __setJudgeStorePathsForTest } = await import('../judge-store')
const askOpen = async () => ((await import('./host')).pulse() as unknown as { p: PulsePorts }).p.askOpen!

let t = 0, dir = ''
let ASKER: Pane, OTHER: Pane
// The host reads each store at most once per 5 s; every case starts a minute later so it reads its own.
beforeEach(() => {
  t++
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(Date.UTC(2026, 10, 25, 6, 0) + t * 60_000)
  ASKER = { paneId: `asker-${t}`, sessionId: `asker-s-${t}`, title: 'Ana Z.' }
  OTHER = { paneId: `other-${t}`, sessionId: `other-s-${t}`, title: 'Kip X.' }
  w.panes = [ASKER, OTHER]
  dir = mkdtempSync(join(tmpdir(), 'pulse-694-host-'))
})
afterEach(() => { __setJudgeStorePathsForTest(null, null); rmSync(dir, { recursive: true, force: true }); vi.useRealTimers() })

const escalate = (pane: Pane, incidentId: string, ask: string) => toast.pushToast({ severity: 'warn', title: 'Needs you · BirdBite', detail: ask, ttlMs: 0,
  agentNotice: { kind: 'question', sourceEvent: 'tasks-escalate', paneId: pane.paneId, sessionId: pane.sessionId, incidentId, needsYou: { ask: 'escalation', need: 'decision' }, humanRequest: { basis: 'explicit-escalation', reason: ask } } as never })!

describe('694 host · askOpen', () => {
  it('a judge card: pending is open, decided is not, and a linked card the store cannot show is unknown', async () => {
    const path = join(dir, 'judge-cards.json')
    const card = (id: string, state: string) => ({ id, state, createdAt: '2026-11-25T05:00:00Z', provenance: {} })
    writeFileSync(path, JSON.stringify({ pend: card('pend', 'pending'), done: card('done', 'approved') }))
    __setJudgeStorePathsForTest(path, dir)
    const open = await askOpen()
    expect(open({ kind: 'judge', id: 'pend', at: 1 })).toBe(true)
    expect(open({ kind: 'judge', id: 'done', at: 1 })).toBe(false)
    expect(open({ kind: 'judge', id: 'gone', at: 1 })).toBe('unknown')
  })
  it('an unreadable judge file (set aside and read as empty by the store) is unknown, never "not open"', async () => {
    const path = join(dir, 'judge-cards.json')
    writeFileSync(path, '{"truncated"')
    __setJudgeStorePathsForTest(path, dir)
    expect((await askOpen())({ kind: 'judge', id: 'formerly-pending', at: 1 })).toBe('unknown')
  })
  it('an incident is open only while ITS asker\'s escalation is: the same caller-supplied id from another pane does not count', async () => {
    const ref = `release-approval-${t}`
    const mine = escalate(ASKER, ref, 'Approve the first release?')
    const theirs = escalate(OTHER, ref, 'Approve the second release?')
    expect(mine).not.toBe(theirs)
    const open = await askOpen()
    expect(open({ kind: 'incident', id: ref, at: 1, paneId: ASKER.paneId })).toBe(true)
    toast.resolveAttentionNotice(mine)
    vi.setSystemTime(Date.now() + 10_000)
    expect(toast.escalationOpen(ref)).toBe(true) // toast still holds the other pane's
    expect(open({ kind: 'incident', id: ref, at: 1, paneId: ASKER.paneId })).toBe(false)
    expect(open({ kind: 'incident', id: ref, at: 1, paneId: OTHER.paneId })).toBe(true)
    // An ask linked before 694 r2 has no asker: it cannot be told apart, so it never silences a stall.
    expect(open({ kind: 'incident', id: ref, at: 1 })).toBe(false)
  })
})

// 694 r4 review (tmp/reviews/694-pulse-stall-r4/rearm-probe.txt), verbatim: the real toast registry and a file store.
describe('694 r4 · a returning stall keeps its founder item', () => {
  
  it.each([false, true])('keeps the founder item for a rearmed owner-gone episode when old cleanup resumes (restart %s)', async (restart) => {
    const { pulse } = await import('./host')
    const { PulseService } = await import('./service')
    const { FilePulseStore } = await import('./store')
    const host = (pulse() as unknown as {p: PulsePorts}).p
    const store = new FilePulseStore(join(dir, 'pulse'))
    const owner = { paneId: ASKER.paneId, sessionId: ASKER.sessionId, name: 'Owner', projectId: 'birdbite', isLead: false, archived: false }
    let exited = true
    let resolutionAvailable = true
    const ports: PulsePorts = {
      ...host, store, pane: () => owner, lead: () => null, changed: () => {}, now: Date.now,
      liveness: () => ({ exists:true, archived:false, exited, state:'idle', lastOutputAt:Date.now(), transcriptAt:null, turnStartedAt:null, progressAt:null, parked:null }),
      resolveEscalation: key => {
        if (!resolutionAvailable) throw new Error('notice retirement temporarily unavailable')
        host.resolveEscalation(key)
      },
    }
    const svc = new PulseService(ports)
    const advance = () => vi.setSystemTime(Date.now() + 30_000)
    const current = () => Object.values(store.load('birdbite').episodes).find(e => e.recoveredAt == null)
    expect(svc.update({thread:'review',title:'Review thread'}, {paneId:owner.paneId}).ok).toBe(true)
    expect((await svc.tick()).escalated).toBe(1)
    const first = current()!
    const visible = () => toast.founderAsks().some(a => a.key === current()?.attentionKey)
    expect(visible()).toBe(true)
  
    advance()
    resolutionAvailable = false
    exited = false
    await svc.tick()
    expect(svc.get('birdbite', 'review')!.stall).toBeNull()
    advance()
    exited = true
    expect((await svc.tick()).escalated).toBe(1)
    const second = current()!
    expect(second.id).not.toBe(first.id)
    expect(second.attentionKey).toBeTruthy()
    expect(visible()).toBe(true)
  
    advance()
    resolutionAvailable = true
    const activeService = restart ? new PulseService(ports) : svc
    await activeService.tick()
    await activeService.tick()
    expect(activeService.get('birdbite','review')?.stall?.kind).toBe('owner-gone')
    expect(current()?.founderToldAt).toBe(second.founderToldAt)
    expect(visible(), JSON.stringify({firstKey:first.attentionKey,secondKey:second.attentionKey,founderAsks:toast.founderAsks().map(a=>a.key)})).toBe(true)
  })
  
})
