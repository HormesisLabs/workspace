/** 711: the act. Everything is read again in the tick that sleeps the pane: a replaced PTY (709 r2 #2), a draft typed or
 *  a queue emptied while evidence was gathered all stop it. */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { GcSnapshot } from './agent-gc'
import type { StalledPtyFacts } from './stalled-reclaim'

const NOW = 1_800_000_000_000
const H = 3_600_000
const world = vi.hoisted(() => ({
  rollout: undefined as string | undefined, uncounted: false, gone: false, typedAt: 0, dirty: false, sent: false, queued: 1, sessionId: 's1', facts: null as unknown as StalledPtyFacts, kind: 'claude' as 'claude' | 'codex', conversation: 'conv' as string | null,
  card: true, archived: undefined as undefined | { at: number }, duringGather: null as null | (() => void),
  slept: [] as string[], released: [] as string[], toasts: [] as string[], details: [] as string[],
}))

vi.mock('electron', () => ({ app: { getPath: () => '/tmp/hw-stalled-711' } }))
vi.mock('./pane-archive-log', () => ({ appendArchiveEvents: vi.fn() }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('./toast', () => ({ pushToast: (t: { title: string; detail: string }) => { world.toasts.push(t.title); world.details.push(t.detail) }, permissionCardOpen: (sid: string) => world.card && sid === 's1' }))
vi.mock('./settings', () => ({ getArchivePrefsSync: () => ({ autoArchive: true, archiveIdleMinutes: 120, archiveTierHours: 24 }) }))
vi.mock('./agent-liveness-wiring', () => ({ agentLivenessHost: () => ({ livenessOf: () => ({ liveness: 'stuck', cause: 'no-session', detail: '' }) }) }))
vi.mock('./pty-manager', () => ({
  ptyManager: {
    budgetQueueLength: () => world.queued,
    getSuspensionSnapshot: () => [...(world.gone ? [] : [{ sessionId: 's1', suspended: false, uncounted: world.uncounted || undefined }]), { sessionId: 'another-holder', suspended: false }],
    stalledFacts: (sid: string) => (sid === world.sessionId ? world.facts : null),
    getSessionRuntime: () => ({ kind: world.kind, pid: 1, visible: false, lastVisibleAt: 0, lastOutputAt: NOW - 9 * H, lastAgentOutputAt: NOW - 9 * H, lastHumanInputAt: 0, lastWorkEvidenceAt: 0 }),
    inboxPending: () => 0,
  },
}))
vi.mock('./tab-store', () => {
  const leaf = () => ({ id: 'p', paneKind: world.kind, sessionId: world.sessionId, ...(world.kind === 'claude' ? { claudeSessionId: world.conversation ?? undefined } : { codexSessionId: world.conversation ?? undefined, codexRolloutPath: world.rollout }), ...(world.archived ? { archived: world.archived } : {}) })
  return {
    tabStore: {
      listActiveAgentPanes: () => (world.archived ? [] : [{ tabId: 't', paneId: 'p', sessionId: world.sessionId, kind: world.kind, claudeSessionId: world.conversation, codexSessionId: world.conversation, displayName: 'Will Z.', group: 'Backend', domainId: 'hw', cwd: '/proj', title: 'Will Z.' }]),
      listArchivedAgentPanes: () => [],
      findPaneById: (id: string) => (id === 'p' ? { tabId: 't', leaf: leaf() } : null),
      findPaneBySessionId: () => ({ tabId: 't', leaf: leaf() }),
      get: () => ({ id: 't', cwd: '/proj', lastTypedAt: world.typedAt }),
      getLandingTabs: () => ({ focusedTabId: null, projectActiveTabIds: new Set<string>() }),
      listLiveShellPanes: () => [], listArchivedPanes: () => [], wokeAt: () => undefined, focusedPaneSessionId: () => null, setMainLeads: () => 0,
      archiveLeaf: (_t: string, id: string) => { world.slept.push(id); world.archived = { at: NOW }; return { ok: true } },
      releaseFailedStart: (id: string) => { world.released.push(id); world.archived = { at: NOW }; return { ok: true } },
    },
  }
})
vi.mock('./agent-gc-host', () => ({
  gatherGc: vi.fn(),
  liveGcSnapshotNow: (): GcSnapshot => ({
    now: NOW,
    panes: [{ paneId: 'p', sessionId: world.sessionId, tabId: 't', kind: world.kind, title: 'Will Z.', projectId: 'hw', group: 'Backend', state: world.facts.state, suspended: false, archived: false, visible: false, pinned: false, conversationId: world.conversation, lastAgentOutputAt: NOW - 9 * H, lastHumanInputAt: 0, lastOutputAt: NOW - 9 * H }],
    runs: [], interactions: world.sent ? [{ id: 'i', at: NOW - 3.5 * H, updatedAt: NOW - 3.5 * H, kind: 'delegation', status: 'delivered', source: { paneId: 'p', title: 'Will' }, target: { paneId: 'w', title: 'Worker' } }] : [], assignments: [], isResumable: () => world.conversation !== null, hasUnstagedWork: () => world.dirty, unstagedWorkSharers: () => 1,
  }),
}))
vi.mock('./pane-archive-signals', async (orig) => ({
  ...(await orig<typeof import('./pane-archive-signals')>()),
  finalReportKind: () => null,
  readProcessRows: async () => [],
}))

import { reclaimStalled, type ArchiveHostDeps } from './pane-archive-host'
import { __resetReclaimed, reclaimedStillAsleep } from './stalled-reclaim'

const deps: ArchiveHostDeps = {
  gatherGc: async () => { world.duringGather?.(); return { interactions: [] } },
  readProcessRows: async () => [{ pid: 1, ppid: 0, comm: '-zsh', command: '-zsh' }, { pid: 2, ppid: 1, comm: world.kind, command: world.kind }],
  scheduleEvidence: async () => ({ active: false, evidence: [], processFallbackSafe: true }),
  lastMessageReport: async () => null,
  now: () => NOW,
}
const blocked: StalledPtyFacts = { kind: 'claude', state: 'blocked', visible: false, suspended: false, composerDraft: false, dialog: undefined, blockedSince: NOW - 7 * H, startedAt: NOW - 9 * H, lastAgentOutputAt: NOW - 9 * H, activityAt: NOW - 9 * H, stuckSince: null, neverHadTurn: false }

beforeEach(() => {
  Object.assign(world, { rollout: undefined, uncounted: false, gone: false, typedAt: 0, dirty: false, sent: false, queued: 1, sessionId: 's1', facts: { ...blocked }, kind: 'claude', conversation: 'conv', card: true, archived: undefined, duringGather: null })
  world.slept.length = world.released.length = world.toasts.length = world.details.length = 0
  __resetReclaimed()
})

describe('711: reclaimStalled', () => {
  it('sleeps the proven pane, lists it as freed and offers Undo', async () => {
    expect(await reclaimStalled(1, deps)).toBe(1)
    expect(world.slept).toEqual(['p'])
    expect(reclaimedStillAsleep(() => NOW).map((r) => r.rule)).toEqual(['permission'])
    expect(world.toasts).toEqual(['Slept 1 stuck agent to make room'])
  })
  it('release348: a Codex on a (possibly stale) startup screen is not taken; the failed-start rule is off', async () => {
    Object.assign(world, { kind: 'codex', conversation: null, facts: { ...blocked, kind: 'codex', dialog: 'trust', blockedSince: null, neverHadTurn: true } })
    expect(await reclaimStalled(1, deps)).toBe(0)
    expect(world.released).toEqual([])
    expect(world.slept).toEqual([])
  })
  const during: Array<[string, () => void]> = [
    ['the PTY under the pane was replaced (709 r2 #2)', () => { world.sessionId = 's2' }],
    ['a draft appeared', () => { world.facts = { ...world.facts, composerDraft: true } }],
    ['the turn resumed', () => { world.facts = { ...world.facts, state: 'working' } }],
    ['the card was answered', () => { world.card = false }],
    ['nobody waits any more', () => { world.queued = 0 }],
  ]
  it.each(during)('does nothing when, during the gather, %s', async (_n, change) => {
    world.duringGather = change
    expect(await reclaimStalled(1, deps)).toBe(0)
    expect(world.slept).toEqual([])
    expect(world.toasts).toEqual([])
  })
  // Review r1 (tmp/reviews/711-stalled-reclaim-r1): each reached the archive on 450faf2f.
  it.each<[string, () => void]>([
    ['its PTY holds no counted slot (stopped at a limit)', () => { world.uncounted = true }],
    ['its PTY is not in the live budget at all', () => { world.gone = true }],
  ])('frees no slot when %s', async (_n, set) => {
    set()
    expect(await reclaimStalled(1, deps)).toBe(0)
    expect(world.slept).toEqual([])
  })
  it('stops counting the slot during the gather: no act', async () => {
    world.duringGather = () => { world.uncounted = true }
    expect(await reclaimStalled(1, deps)).toBe(0)
  })
  const stuckFacts = (): StalledPtyFacts => ({ ...blocked, state: 'unknown', blockedSince: null, stuckSince: NOW - 7 * H })
  describe.each<[string, () => StalledPtyFacts]>([['permission', () => ({ ...blocked })], ['stuck-starting', stuckFacts]])('%s', (_rule, facts) => {
    beforeEach(() => { world.facts = facts() })
    it('control: sleeps', async () => { expect(await reclaimStalled(1, deps)).toBe(1) })
    it('private uncommitted work holds it', async () => {
      world.dirty = true
      expect(await reclaimStalled(1, deps)).toBe(0)
    })
    it('private uncommitted work still holds it when a delegation keep is set aside', async () => {
      Object.assign(world, { dirty: true, sent: true })
      expect(await reclaimStalled(1, deps)).toBe(0)
    })
    it.each(['delivered', null] as const)('typing 30 min ago holds it (last report: %s)', async (report) => {
      world.typedAt = NOW - 30 * 60_000
      expect(await reclaimStalled(1, { ...deps, lastMessageReport: async () => report })).toBe(0)
    })
  })

  // Review r2 (tmp/reviews/711-stalled-reclaim-r2): the scan and the schedule were read before later awaits.
  const table = () => [{ pid: 1, ppid: 0, comm: '-zsh', command: '-zsh' }, { pid: 2, ppid: 1, comm: world.kind, command: world.kind }]
  const build = { pid: 3, ppid: 2, comm: 'node', command: 'node build.js' }
  it.each([false, true])('a running child holds the pane (starts after the first process scan: %s)', async (late) => {
    let child = !late
    expect(await reclaimStalled(1, { ...deps, readProcessRows: async () => (child ? [...table(), build] : table()), lastMessageReport: async () => { child = true; return null } })).toBe(0)
    expect(world.slept).toEqual([])
  })
  it('the last scan is a fresh one, never a shared or earlier snapshot', async () => {
    const asked: Array<{ fresh?: boolean } | undefined> = []
    await reclaimStalled(1, { ...deps, readProcessRows: async (o) => { asked.push(o); return table() } })
    expect(asked.at(-1)).toEqual({ fresh: true })
  })
  it('a last scan that cannot be read keeps the pane, whatever the schedule said', async () => {
    let reads = 0
    expect(await reclaimStalled(1, { ...deps, readProcessRows: async () => { if (++reads > 1) throw new Error('ps timed out'); return table() } })).toBe(0)
    expect(world.slept).toEqual([])
  })
  it.each([false, true])('the schedule of the pane\'s current conversation holds it (binding changes during the gather: %s)', async (late) => {
    world.conversation = late ? 'old' : 'new'
    expect(await reclaimStalled(1, {
      ...deps,
      scheduleEvidence: async (p) => ({ active: p.conversationId === 'new', evidence: ['scheduled task'], processFallbackSafe: true }),
      lastMessageReport: async () => { world.conversation = 'new'; return null },
    })).toBe(0)
    expect(world.slept).toEqual([])
  })
  it('after refusing a changed binding, the next pass reads the new conversation\'s schedule and keeps the pane', async () => {
    world.conversation = 'old'
    const observed: Array<string | null> = []
    const next: ArchiveHostDeps = {
      ...deps,
      scheduleEvidence: async (p) => { observed.push(p.conversationId); return { active: p.conversationId === 'new', evidence: ['scheduled task'], processFallbackSafe: true } },
      lastMessageReport: async () => { world.conversation = 'new'; return null },
    }
    expect(await reclaimStalled(1, next)).toBe(0)
    expect(await reclaimStalled(1, next)).toBe(0)
    expect(observed).toEqual(['old', 'new'])
    expect(world.slept).toEqual([])
  })
  it.each<[string, (n: number) => void]>([
    ['the conversation changes during the last scan', () => { world.conversation = 'other' }],
    ['the Codex rollout changes during the last scan', () => { world.rollout = '/r/other.jsonl' }],
  ])('%s: no act', async (_n, change) => {
    world.kind = world.facts.kind = 'codex'
    let reads = 0
    expect(await reclaimStalled(1, { ...deps, readProcessRows: async () => { if (++reads > 1) change(reads); return table() } })).toBe(0)
    expect(world.slept).toEqual([])
  })
  it('a binding that changed before the schedule was read and changed back is not proof', async () => {
    let reads = 0
    expect(await reclaimStalled(1, {
      ...deps,
      gatherGc: async () => { world.conversation = 'other'; return { interactions: [] } },
      readProcessRows: async () => { if (++reads > 1) world.conversation = 'conv'; return table() },
    })).toBe(0)
    expect(world.slept).toEqual([])
  })
  it('control for the Codex pair above: an unchanged Codex binding sleeps', async () => {
    world.kind = world.facts.kind = 'codex'
    world.rollout = '/r/one.jsonl'
    expect(await reclaimStalled(1, deps)).toBe(1)
  })

  it('wants none: acts on none', async () => {
    expect(await reclaimStalled(0, deps)).toBe(0)
    expect(world.slept).toEqual([])
  })
})
