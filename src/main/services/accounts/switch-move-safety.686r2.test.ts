/** 686 r2: the agent's r1 replays (tmp/next191/686-pm-restart-loop-review/replay.cjs) as tests. Each names its required fix. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { appendFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import { copyConversation, switchAccount, type SwitchDeps } from './switch'
import { AutoSwitchController, FAILED_MOVE_RETRY_MS } from './autoswitch'
import type { AccountProfile } from '../../../shared/accounts'
import { evaluateAgentForArchive } from '../pane-archive'
import type { GcPane, GcSnapshot } from '../agent-gc'

const SID = '3f26db01-c8ca-4c32-939b-b2dc9036e393'
const STAMP = '2026-11-23T08:00:00.000Z'
const line = (o: object) => JSON.stringify(o) + '\n'
const write = (f: string, body: string) => { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, body) }

let root: string
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'hw-686r2-')) })
afterEach(() => rmSync(root, { recursive: true, force: true }))

function setup() {
  const profiles: AccountProfile[] = ['A', 'B'].map((id) => ({ id, label: id, provider: 'claude', configDir: join(root, id), createdAt: 0 }))
  const a = join(root, 'A', 'projects', 'app'), b = join(root, 'B', 'projects', 'app')
  const source = join(a, `${SID}.jsonl`)
  write(source, line({ timestamp: STAMP, message: 'PM conversation' }))
  const events: string[] = []
  const pane = { paneId: 'pm', sessionId: 'p1', tabId: 't', cwd: '/app', accountProfileId: 'A', claudeSessionId: SID, dormant: false }
  const deps: SwitchDeps = {
    findPane: () => ({ ...pane }), resolveAccount: (id) => profiles.find((p) => p.id === id) ?? null, getAccount: (id) => profiles.find((p) => p.id === id) ?? null,
    claudeDirFor: (p) => p.configDir!, targetProblem: () => null, prepareTarget: () => {}, ensureHooks: async () => null,
    live: () => ({ state: 'idle', draft: false }), subagentsRunning: async () => false, resolveTranscript: async () => source,
    releaseAndWait: async () => { events.push('release') }, relaunch: (_p, id) => { events.push(`launch ${id}`); return { ok: true, sessionId: 'p2' } },
    remapGraph: () => {}, journal: () => {}, log: () => {},
  }
  return { a, b, source, events, deps, move: () => switchAccount({ paneId: 'pm', account: 'B' }, deps) }
}

describe('686 r2 #1: the whole conversation is staged before the release; a refused move changes nothing published', () => {
  it('a destination that cannot hold the conversation (its projects path is a file): refused, never released or relaunched', async () => {
    const t = setup()
    write(join(root, 'B', 'projects'), 'ordinary file')
    const r = await t.move()
    expect([r.ok, t.events]).toEqual([false, []])
  })
  it('a move refused at the last check (a draft appeared) leaves the target\'s published subagent file exactly as it was', async () => {
    const t = setup()
    const side = join(SID, 'subagents', 'agent-x.jsonl'), before = line({ timestamp: '2026-11-20T10:00:00Z', message: 'B original' })
    write(join(t.a, side), line({ timestamp: STAMP, message: 'A source' }))
    write(join(t.b, side), before)
    let looks = 0
    t.deps.live = () => ({ state: 'idle', draft: ++looks > 1 })
    const r = await t.move()
    expect([r.ok, t.events, readFileSync(join(t.b, side), 'utf8')]).toEqual([false, [], before])
    expect(readdirSync(t.b).filter((n) => n.startsWith('.hw-move-')), 'no stage left behind').toEqual([])
  })
})

describe('686 r2 #2: what the agent wrote while it stopped arrives', () => {
  it('a second entry in the same millisecond, appended during the release, is on the target', async () => {
    const t = setup()
    const sub = join(SID, 'subagents', 'agent-a.jsonl')
    write(join(t.a, sub), line({ timestamp: STAMP, message: 'first' }))
    t.deps.releaseAndWait = async () => { t.events.push('release'); appendFileSync(join(t.a, sub), line({ timestamp: STAMP, message: 'second distinct entry' })) }
    const r = await t.move()
    expect([r.ok, readFileSync(join(t.b, sub), 'utf8').trim().split('\n').length]).toEqual([true, 2])
  })
})

describe('686 r2 #4: a keep-alive set while the move prepares holds it', () => {
  it('the release re-check refuses: nothing released, nothing launched', async () => {
    const t = setup()
    let keepAlive: string | null = null
    t.deps.ensureHooks = async () => { keepAlive = 'not moved: kept alive (PM in use); an automatic move would restart it'; return null }
    t.deps.releaseRefusal = () => keepAlive
    const r = await t.move()
    expect([r.ok, t.events]).toEqual([false, []])
    expect(r).toMatchObject({ error: /kept alive/ })
  })
})

describe('686 r2 #6: only names that END in our suffixes are ours', () => {
  it('a backup is skipped, a real attachment with a backup token in its middle is copied, a replaced file is backed up within 255 bytes', () => {
    const t = setup()
    const suffix = '.bak-1795420000000-12345678-1234-4123-8123-123456789abc'
    const legitimate = `result${suffix}.summary.json`, long = 'm'.repeat(250)
    const dirA = join(t.a, SID), dirB = join(t.b, SID)
    write(join(dirA, legitimate), 'real result'); write(join(dirA, `result${suffix}`), 'old artifact')
    write(join(dirA, long), 'newer'); write(join(dirB, long), 'older'); utimesSync(join(dirB, long), 1000, 1000)
    copyConversation(t.source, SID, join(root, 'B'), undefined, 'adopt')
    const names = readdirSync(dirB)
    expect(names.every((n) => Buffer.byteLength(n) <= 255)).toBe(true)
    // A wake adoption (569) keeps one backup of what it replaced, its name within the limit.
    expect(names.some((n) => n.includes('.bak-') && readFileSync(join(dirB, n), 'utf8') === 'older')).toBe(true)
    expect(names).not.toContain(`result${suffix}`)
    expect(names).toContain(legitimate)
  })
})

describe('686 r2 #3: a move that throws waits out the retry interval too, per pane', () => {
  it('readings at 0, 2 s, 30 min − 1 ms, 30 min, 30 min + 1 ms: tried at 0 and at 30 min only', async () => {
    let now = 1000
    const times: number[] = []
    const c = new AutoSwitchController({
      settings: () => ({ enabled: true, policyAcceptedAt: 1, profileIds: ['A', 'B'], thresholdPercent: 95 }) as never,
      profiles: () => ['A', 'B'].map((id) => ({ id, label: id, provider: 'claude', configDir: null, createdAt: 0 })) as never,
      usable: () => true, quota: (id) => ({ usedMax: id === 'A' ? 95 : 30, observedAt: now }),
      panes: () => [{ paneId: 'pm', sessionId: 's', title: 'PM', accountProfileId: 'A', state: 'idle', draft: false, limitStopAt: 1 }],
      move: async () => { times.push(now - 1000); throw new Error('injected failure persisting replacement pane') },
      now: () => now, notify: () => {}, resend: async () => true,
    })
    for (const delta of [0, 2000, FAILED_MOVE_RETRY_MS - 1, FAILED_MOVE_RETRY_MS, FAILED_MOVE_RETRY_MS + 1]) { now = 1000 + delta; await c.onReadings() }
    expect(times).toEqual([0, FAILED_MOVE_RETRY_MS])
  })
})

describe('686 r2 #5: the lead of a working lane is kept by the budget', () => {
  it.each(['slot', 'suspend'] as const)('%s', (rules) => {
    const now = 1_800_000_000_000
    const pane = { paneId: 'pm', sessionId: 'pm-s', tabId: 't', kind: 'claude', title: 'PM', projectId: 'hw', group: 'Lead', state: 'idle', suspended: false, archived: false, visible: false, pinned: false, conversationId: 'conv', lastAgentOutputAt: now - 3_600_000, lastHumanInputAt: 0, lastOutputAt: now - 3_600_000 } as GcPane
    const gc: GcSnapshot = { now, panes: [pane], runs: [], interactions: [], assignments: [], lanes: [{ id: 'active', state: 'working', ownerPaneId: 'builder', reviewerPaneId: 'reviewer', integratorPaneId: null, leadPaneId: 'pm', updatedAt: now }], isResumable: () => true, hasUnstagedWork: () => false, unstagedWorkSharers: () => 1 }
    const sig = { monitor: { active: false, evidence: [] }, fleetRole: 'chief' as const }
    const keeps = evaluateAgentForArchive({ gc, signals: new Map([['pm', sig]]), shells: [], archived: [] }, pane, { olderThanMs: 300_000, rules }).keeps.map((k) => k.code)
    expect(keeps).toContain('lead')
  })
})

describe('686 r2 #4 (wiring): moveAgentToAccount asks the live keep-alive at the release', () => {
  it('passes a releaseRefusal that reads the pane\'s keep-alive as it is then', async () => {
    vi.resetModules()
    const leaf: { id: string; keepAlive?: { reason: string; at: number; by: 'agent' } } = { id: 'pm' }
    let seen: SwitchDeps | undefined
    vi.doMock('../tab-store', () => ({ tabStore: { findPaneById: () => ({ tabId: 't', leaf }), findPaneBySessionId: () => null } }))
    vi.doMock('./switch', async (orig) => ({ ...(await orig<typeof import('./switch')>()), switchAccount: async (_input: unknown, deps: SwitchDeps) => { seen = deps; return { ok: false, error: 'stub' } } }))
    const { moveAgentToAccount } = await import('./switch-host')
    await moveAgentToAccount({ paneId: 'pm', account: 'B', reason: 'auto-limit' })
    expect(seen?.releaseRefusal?.('pm')).toBeNull()
    leaf.keepAlive = { reason: 'PM in use', at: Date.now(), by: 'agent' }
    expect(seen?.releaseRefusal?.('pm')).toMatch(/kept alive \(PM in use\)/)
    vi.doUnmock('../tab-store'); vi.doUnmock('./switch'); vi.resetModules()
  })
})
