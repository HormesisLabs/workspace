/** 686b (release344, 23 Nov 14:27–15:49Z): the founder's "move when idle" of his PM restarted it every ~25 s for over an hour.
 *  Each try released the PM, the copy failed (ENAMETOOLONG on chained backup names under `.../subagents/`), and the rollback
 *  relaunched it. move-when-idle then matched /subagent/ in the error TEXT, took the failure for "a subagent is running",
 *  and tried again at the next idle moment. The PM's ruling: decide by a refusal or failure CODE, never by the words; a
 *  failure after the release waits 30 minutes, like automatic moves (686).
 *  r2 (the agent's review, tmp/next191/686-pm-restart-loop/686b/REVIEW-686b.md), on the combined tree (686 r6 + 688): one wait per
 *  pane across every scheduler, an attempt reserved before its await, a code on every failure by release phase, and no
 *  exception or `moving` record left behind. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
const instance = vi.hoisted(() => ({ secondary: false }))
vi.mock('../instance', async (orig) => {
  const actual = await orig<typeof import('../instance')>()
  return { ...actual, assertPrimaryForGlobalWrite: (...args: Parameters<typeof actual.assertPrimaryForGlobalWrite>) => {
    if (instance.secondary) throw new Error('this is a secondary Workspace instance: it never writes another account\'s files')
    return actual.assertPrimaryForGlobalWrite(...args)
  } }
})
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import type { AccountProfile, AccountSwitchResult, PendingMove } from '../../../shared/accounts'
import * as clone from '../clone-file'
import { MoveWhenIdleController, MOVE_FAILED_RETRY_MS, type WhenIdleDeps, type WhenIdleNotice, type WhenIdlePane } from './move-when-idle'
import { AutoSwitchController } from './autoswitch'
import { fileMoveCooldownStore, installMoveCooldownStore, moveCooldownUntil, resetMoveCooldowns } from './move-cooldown'
import { switchAccount, type SwitchDeps } from './switch'

const A: AccountProfile = { id: 'default', label: 'Default' } as AccountProfile
const B: AccountProfile = { id: 'moss', label: 'moss' } as AccountProfile
const COPY_FAILED = `not moved: copying the conversation failed (ENAMETOOLONG: name too long, open '/cfg/projects/-Users-me/1c65571a/subagents/agent-a.meta.json.bak-1-x.bak-2-y.hw-move-z.tmp'); the agent stays on "Default"`
const MOVED: AccountSwitchResult = { ok: true, paneId: 'pm', sessionId: 'pty-2', from: 'Default', to: 'moss', fromId: 'default', toId: 'moss', copied: 1, notice: 'moved' }

beforeEach(() => resetMoveCooldowns())
afterEach(() => { vi.restoreAllMocks(); resetMoveCooldowns(); instance.secondary = false })

function world(result: () => AccountSwitchResult | Promise<AccountSwitchResult>, over: Partial<WhenIdleDeps> = {}) {
  const w = { now: 1_800_000_000_000, moves: 0, notices: [] as WhenIdleNotice[], state: 'idle' as string }
  const pane: WhenIdlePane = { paneId: 'pm', sessionId: 'pty-1', title: 'PM', accountProfileId: 'default', claudeSessionId: 'conv-1', dormant: false } as WhenIdlePane
  const deps: WhenIdleDeps = {
    findPane: (ref) => (ref.paneId === 'pm' || ref.sessionId === 'pty-1' ? pane : null),
    resolveAccount: (r) => [A, B].find((p) => p.id === r || p.label === r) ?? null,
    targetProblem: () => null, headroom: () => null,
    snapshot: async () => ({ state: w.state as never, draft: false, subagentsRunning: false, armed: [] }),
    move: async () => { w.moves++; return result() },
    notifyAgent: () => {}, notify: (n) => { w.notices.push(n) }, publish: () => {}, now: () => w.now, log: () => {},
    ...over,
  }
  return { w, deps, ctl: new MoveWhenIdleController(deps) }
}

describe('686b: move-when-idle decides by the code, never the words', () => {
  it('the founder\'s loop: a move that failed after the release is not tried again back-to-back; once more after 30 min', async () => {
    const { w, ctl } = world(() => ({ ok: false, code: 'released', error: COPY_FAILED }))
    await ctl.queue({ paneId: 'pm', account: 'moss', requestedBy: 'human' })
    expect(w.moves).toBe(1)
    for (const step of [2_000, 2_000, MOVE_FAILED_RETRY_MS - 4_001]) { w.now += step; await ctl.tick() }
    expect(w.moves, 'no try inside the 30 minutes').toBe(1)
    expect(ctl.get('pm')).toMatchObject({ status: 'pending', waitingOn: expect.stringMatching(/last try failed/) })
    w.now += 1; await ctl.tick()
    expect(w.moves).toBe(2)
  })
  it('a refusal whose words name a subagents/ path but whose code is terminal drops the move, with a notice', async () => {
    const { w, ctl } = world(() => ({ ok: false, code: 'refused', error: 'not moved: its conversation (/cfg/projects/x/conv-1/subagents/agent-a.jsonl) could not be found on disk' }))
    await ctl.queue({ paneId: 'pm', account: 'moss', requestedBy: 'human' })
    expect(ctl.get('pm')).toBeNull()
    expect(w.notices.map((n) => n.kind)).toContain('dropped')
  })
  it.each(['turn', 'draft', 'subagent', 'in-progress', 'pane-changed', 'delivering'] as const)('the wait code %s waits for the next idle moment', async (code) => {
    let calls = 0
    const { w, ctl } = world(() => (++calls === 1 ? { ok: false, code, error: 'not moved: any words at all' } : MOVED))
    await ctl.queue({ paneId: 'pm', account: 'moss', requestedBy: 'human' })
    expect(ctl.get('pm')).toMatchObject({ status: 'pending' })
    w.now += 2_000; await ctl.tick()
    expect(w.moves).toBe(2)
  })
})

describe('686b r2: Yara\'s controller replays', () => {
  it('#1 two overlapping idle checks: only one moves, even when the first fails and starts the wait meanwhile', async () => {
    const gates: Array<() => void> = []
    const { w, deps, ctl } = world(() => ({ ok: false, code: 'released', error: COPY_FAILED }))
    w.state = 'working'
    await ctl.queue({ paneId: 'pm', account: 'moss', requestedBy: 'human' })
    // Hold every state check until released by hand.
    deps.snapshot = () => new Promise((resolve) => gates.push(() => resolve({ state: 'idle', draft: false, subagentsRunning: false, armed: [] })))
    const first = ctl.tick(), second = ctl.tick()
    await Promise.resolve()
    gates.shift()?.()
    await first
    expect(ctl.get('pm')?.retryAfter, 'the first try failed and started the wait').toBeGreaterThan(w.now)
    gates.shift()?.()
    await second
    expect(w.moves).toBe(1)
  })
  it('#2 asking again for the same pane keeps the wait a failed release started', async () => {
    const { w, ctl } = world(() => ({ ok: false, code: 'released', error: COPY_FAILED }))
    await ctl.queue({ paneId: 'pm', account: 'moss', requestedBy: 'human' })
    w.now += 2_000
    await ctl.queue({ paneId: 'pm', account: 'moss', requestedBy: 'human' })
    w.now += 2_000; await ctl.tick()
    expect(w.moves).toBe(1)
  })
  it('#3 a result with no code is never waited on by its flags: it drops', async () => {
    const { ctl } = world(() => ({ ok: false, busy: true, error: 'not moved: the agent is working' }) as unknown as AccountSwitchResult)
    await ctl.queue({ paneId: 'pm', account: 'moss', requestedBy: 'human' })
    expect(ctl.get('pm')).toBeNull()
  })
  it('#3 the cooldown code waits until its time, then tries', async () => {
    let calls = 0
    const { w, ctl } = world(() => (++calls === 1 ? { ok: false, code: 'cooldown', retryAfter: w.now + 10 * 60_000, error: 'not moved: its last move failed after it was stopped' } : MOVED))
    await ctl.queue({ paneId: 'pm', account: 'moss', requestedBy: 'human' })
    w.now += 10 * 60_000 - 1; await ctl.tick()
    expect(w.moves).toBe(1)
    w.now += 1; await ctl.tick()
    expect(w.moves).toBe(2)
  })
  it('#4 a move that throws never leaves the request moving: it waits, and Cancel still works', async () => {
    const { w, ctl } = world(() => { throw new Error('restarting it on "Default" failed: injected') })
    await ctl.queue({ paneId: 'pm', account: 'moss', requestedBy: 'human' }).catch(() => undefined)
    const left = ctl.get('pm') as PendingMove
    expect(left).toMatchObject({ status: 'pending' })
    expect(left.retryAfter).toBeGreaterThan(w.now)
    expect(ctl.cancel('pm')).toBe('cancelled')
  })
})

describe('686b r3: Yara\'s r2 replays (controller)', () => {
  it('#4 an idle check that returns after the request expired never moves the agent; the request ends with its notice', async () => {
    let release!: () => void
    const { w, deps, ctl } = world(() => MOVED)
    w.state = 'working'
    await ctl.queue({ paneId: 'pm', account: 'moss', requestedBy: 'human' })
    const deadline = ctl.get('pm')!.expiresAt
    deps.snapshot = () => new Promise((resolve) => { release = () => resolve({ state: 'idle', draft: false, subagentsRunning: false, armed: [] }) })
    w.now = deadline - 1
    const tick = ctl.tick()
    await Promise.resolve()
    w.now = deadline + 1
    release()
    await tick
    expect(w.moves).toBe(0)
    expect(ctl.get('pm')).toBeNull()
    expect(w.notices.map((n) => n.kind)).toContain('expired')
  })
})

describe('686b r2: switchAccount names every failure by whether the agent was released', () => {
  let root: string
  beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'hw-686b-')) })
  afterEach(() => { try { chmodSync(join(root, 'A', 'projects', 'app', 'conv-1.jsonl'), 0o644) } catch { /* gone */ } rmSync(root, { recursive: true, force: true }) })
  const write = (f: string, body: string) => { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, body) }
  function setup(over: { dormant?: boolean } = {}) {
    const profiles: AccountProfile[] = ['A', 'B'].map((id) => ({ id, label: id, provider: 'claude', configDir: join(root, id), createdAt: 0 }))
    const source = join(root, 'A', 'projects', 'app', 'conv-1.jsonl')
    write(source, '{"type":"user"}\n')
    const events: string[] = []
    const pane = { paneId: 'pm', sessionId: 'p1', tabId: 't', cwd: '/app', accountProfileId: 'A', claudeSessionId: 'conv-1', dormant: over.dormant === true }
    let n = 1
    const deps: SwitchDeps = {
      findPane: () => ({ ...pane }),
      resolveAccount: (id) => profiles.find((p) => p.id === id) ?? null, getAccount: (id) => profiles.find((p) => p.id === id) ?? null,
      claudeDirFor: (p) => p.configDir!, targetProblem: () => null, prepareTarget: () => {}, ensureHooks: async () => null,
      live: () => ({ state: 'idle', draft: false }), subagentsRunning: async () => false, resolveTranscript: async () => source,
      releaseAndWait: async () => { events.push('release') },
      relaunch: (_p, id) => { events.push(`launch ${id}`); pane.sessionId = `p${++n}`; pane.accountProfileId = id; return { ok: true, sessionId: pane.sessionId } },
      remapGraph: () => {}, journal: () => {}, log: () => {},
    }
    return { deps, events, source, pane }
  }
  const SOURCE_GONE_AT_RELEASE = (t: ReturnType<typeof setup>) => { t.deps.releaseAndWait = async () => { t.events.push('release'); chmodSync(t.source, 0o000) } ; const back = t.deps.relaunch; t.deps.relaunch = (p, id, m) => { chmodSync(t.source, 0o644); return back(p, id, m) } }

  it('#5 a copy that fails AFTER the release (r6 present: the source becomes unreadable at the release): released, brought back on A, the full wait', async () => {
    const t = setup()
    SOURCE_GONE_AT_RELEASE(t)
    const before = Date.now()
    const r = await switchAccount({ paneId: 'pm', account: 'B' }, t.deps)
    expect(t.events).toEqual(['release', 'launch A'])
    expect(r).toMatchObject({ ok: false, code: 'released' })
    expect((r as { retryAfter?: number }).retryAfter).toBeGreaterThanOrEqual(before + MOVE_FAILED_RETRY_MS)
  })
  it('#5 a destination that cannot take it is refused BEFORE the release (r6 preflight): refused, nothing released', async () => {
    const t = setup()
    write(join(root, 'B', 'projects'), 'a file where the folder should be')
    const r = await switchAccount({ paneId: 'pm', account: 'B' }, t.deps)
    expect([r, t.events]).toMatchObject([{ ok: false, code: 'refused' }, []])
  })
  it('#3 an unknown target is a terminal refusal with its code', async () => {
    const t = setup()
    expect(await switchAccount({ paneId: 'pm', account: 'nobody' }, t.deps)).toMatchObject({ ok: false, code: 'refused' })
  })
  it('#3 an asleep pane is never released: a copy failure there is failed, not released, and starts no wait', async () => {
    const t = setup({ dormant: true })
    const real = clone.cloneFileSync
    vi.spyOn(clone, 'cloneFileSync').mockImplementation((src: string, dst: string) => { real(src, dst); write(join(root, 'B', 'projects', 'app', 'conv-1', 'theirs.txt'), 'another writer') })
    const r = await switchAccount({ paneId: 'pm', account: 'B' }, t.deps)
    expect(t.events).toEqual([])
    expect(r).toMatchObject({ ok: false, code: 'failed' })
    expect(moveCooldownUntil('pm', Date.now()), 'no wait started').toBeNull()
  })
  it('#4 a rollback that throws is returned as a failure, never thrown', async () => {
    const t = setup()
    t.deps.releaseAndWait = async () => { t.events.push('release'); chmodSync(t.source, 0o000) }
    t.deps.relaunch = () => { chmodSync(t.source, 0o644); throw new Error('injected: the replacement pane could not be saved') }
    const r = await switchAccount({ paneId: 'pm', account: 'B' }, t.deps)
    expect(r).toMatchObject({ ok: false, code: 'released', error: expect.stringMatching(/restarting it on "A" failed too/) })
  })
  it('#2 one wait per pane across schedulers: after an automatic move fails past the release, a queued move is held; a person asking now is not', async () => {
    const t = setup()
    SOURCE_GONE_AT_RELEASE(t)
    expect(await switchAccount({ paneId: 'pm', account: 'B', reason: 'auto-limit' }, t.deps)).toMatchObject({ code: 'released' })
    t.events.length = 0
    expect(await switchAccount({ paneId: 'pm', account: 'B', reason: 'when-idle', allowMonitoring: true }, t.deps)).toMatchObject({ ok: false, code: 'cooldown' })
    expect(t.events, 'the queued move released nothing').toEqual([])
    t.deps.releaseAndWait = async () => { t.events.push('release') }
    expect(await switchAccount({ paneId: 'pm', account: 'B' }, t.deps)).toMatchObject({ ok: true })
    expect(t.events).toEqual(['release', 'launch B'])
  })
  it('Reviewer r2 #1: a target relaunch that throws after installing its session is not rolled back onto A', async () => {
    const t = setup()
    t.deps.relaunch = (_p, id) => {
      t.events.push(`launch ${id}`)
      if (id === 'B') { t.pane.sessionId = 'pB'; t.pane.accountProfileId = 'B'; throw new Error('injected: persisting the replacement failed after it started') }
      t.pane.sessionId = 'pA2'; return { ok: true, sessionId: 'pA2' }
    }
    const r = await switchAccount({ paneId: 'pm', account: 'B' }, t.deps)
    expect(t.events).toEqual(['release', 'launch B'])
    expect(r).toMatchObject({ ok: false, code: 'released' })
  })
  it('Reviewer r2 #2: automatic recovery keeps the failure deadline: a poll inside it does not push it out; the first poll at 30 min moves', async () => {
    const t = setup()
    SOURCE_GONE_AT_RELEASE(t)
    let now = 1_800_000_000_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    expect(await switchAccount({ paneId: 'pm', account: 'B', reason: 'when-idle', allowMonitoring: true }, t.deps)).toMatchObject({ code: 'released' })
    t.deps.releaseAndWait = async () => { t.events.push('release') }
    const auto = auto688(t, () => now)
    const start = now
    now = start + 29 * 60_000; await auto.onReadings()
    expect(t.events, 'minute 29: still waiting').toEqual(['release', 'launch A'])
    now = start + 30 * 60_000; await auto.onReadings()
    expect(t.events, 'minute 30: the first eligible reading moves it').toEqual(['release', 'launch A', 'release', 'launch B'])
  })
  it('Reviewer r2 #3: a secondary instance\'s refusal is terminal: refused, nothing released, and the queued move drops', async () => {
    const t = setup()
    instance.secondary = true
    expect(await switchAccount({ paneId: 'pm', account: 'B' }, t.deps)).toMatchObject({ ok: false, code: 'refused' })
    const ctl = new MoveWhenIdleController({
      findPane: () => ({ paneId: 'pm', sessionId: t.pane.sessionId, title: 'PM', accountProfileId: 'A', claudeSessionId: 'conv-1', dormant: false } as WhenIdlePane),
      resolveAccount: (r) => (r === 'B' ? ({ id: 'B', label: 'B' } as AccountProfile) : null), targetProblem: () => null, headroom: () => null,
      snapshot: async () => ({ state: 'idle', draft: false, subagentsRunning: false, armed: [] }),
      move: (p, toId) => switchAccount({ paneId: p.paneId, account: toId, reason: 'when-idle', allowMonitoring: true }, t.deps),
      notifyAgent: () => {}, notify: () => {}, publish: () => {}, now: () => Date.now(), log: () => {},
    })
    await ctl.queue({ paneId: 'pm', account: 'B', requestedBy: 'human' })
    expect(t.events).toEqual([])
    expect(ctl.get('pm'), 'dropped, never retried').toBeNull()
  })
  // 686b r3 (the agent's review of r2, #1): the wait outlives a Workspace restart. A "restart" here is what a new process
  // has: no wait in memory (resetMoveCooldowns), the store installed again from its file, and the queued rows restored.
  const auto688 = (t: ReturnType<typeof setup>, now: () => number) => new AutoSwitchController({
    settings: () => ({ enabled: true, policyAcceptedAt: 1, profileIds: ['A', 'B'], thresholdPercent: 95 }) as never,
    profiles: () => ['A', 'B'].map((id) => t.deps.getAccount(id)!) as never,
    usable: () => true, quota: (id) => ({ usedMax: id === 'A' ? 100 : 20, observedAt: now() }),
    panes: () => [{ paneId: 'pm', sessionId: t.pane.sessionId, title: 'PM', accountProfileId: t.pane.accountProfileId, state: 'idle', draft: false, limitStopAt: now() - 100 }],
    move: (paneId, toId, reason) => switchAccount({ paneId, account: toId, reason }, t.deps),
    now, notify: () => {}, resend: async () => true,
  })
  it('#1 r3: a failed release saves the pane\'s wait; after a restart, with NO queued row, a fresh 688 stop does not release it', async () => {
    const t = setup()
    SOURCE_GONE_AT_RELEASE(t)
    const file = join(root, 'move-cooldowns.json')
    installMoveCooldownStore(fileMoveCooldownStore(file))
    expect(await switchAccount({ paneId: 'pm', account: 'B', reason: 'auto-limit' }, t.deps)).toMatchObject({ code: 'released' })
    expect(t.events).toEqual(['release', 'launch A'])
    resetMoveCooldowns()
    installMoveCooldownStore(fileMoveCooldownStore(file))
    await auto688(t, () => Date.now()).onReadings()
    expect(t.events, 'no release after the restart').toEqual(['release', 'launch A'])
  })
  it('Reviewer R3: a transient store read failure must preserve the existing deadline', async () => {
    const t = setup()
    SOURCE_GONE_AT_RELEASE(t)
    const file = join(root, 'move-cooldowns.json')
    const disk = fileMoveCooldownStore(file)
    let now = 1800000000000
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    installMoveCooldownStore(disk)
    expect(await switchAccount({paneId:'pm', account:'B', reason:'auto-limit'}, t.deps)).toMatchObject({code:'released'})
    expect(disk.load()).toEqual({pm:now+MOVE_FAILED_RETRY_MS})
    resetMoveCooldowns()
    now += 2000
    chmodSync(file, 0o000)
    expect(() => disk.load()).toThrow(/EACCES|permission denied/i)
    installMoveCooldownStore(disk)
    chmodSync(file, 0o600)
    const recovered = disk.load()
    await auto688(t, () => now).onReadings()
    expect({recovered,events:t.events}).toEqual({recovered:{pm:now-2000+MOVE_FAILED_RETRY_MS},events:['release','launch A']})
  })
  it.each(['archive','successor','ordinary'] as const)('Reviewer R4 late notice adopts the current state: %s', async kind => {
    const t = setup()
    const start = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(start)
    const remap = vi.fn()
    const carry = vi.fn()
    t.deps.remapGraph = remap
    t.deps.holdInbox = () => ({count:1, restore:carry})
    t.deps.releaseAndWait = async () => {
      t.events.push('release')
      // 686b r5 (PM's ruling on the agent's r4 blocker): an archive is the leaf's archive flag; no PTY (dormant) is every release.
      if (kind === 'archive') { t.pane.dormant = true; (t.pane as { archived?: boolean }).archived = true }
      if (kind === 'successor') t.pane.sessionId = 'other-successor'
    }
    const result = await switchAccount({paneId:'pm', account:'B', stillWanted:() => t.events.length ? 'notice changed' : null}, t.deps)
    expect(result).toMatchObject({ok:false,code:'released',retryAfter:start+MOVE_FAILED_RETRY_MS})
    expect(existsSync(join(root,'B','projects','app','conv-1.jsonl'))).toBe(false)
    expect(t.events).toEqual(kind === 'ordinary' ? ['release','launch A'] : ['release'])
    if (kind === 'successor') {
      expect(remap).toHaveBeenCalledWith('pm','other-successor')
      expect(carry).toHaveBeenCalledWith('other-successor')
    }
    clock.mockReturnValue(start+2000)
    for (const reason of ['when-idle','auto-limit','auto-threshold','rebalance']) {
      expect(await switchAccount({paneId:'pm',account:'B',reason}, t.deps)).toMatchObject({code:'cooldown',retryAfter:start+MOVE_FAILED_RETRY_MS})
    }
    expect(t.events.filter(x => x === 'release')).toHaveLength(1)
  })

  it('#1 r3: a restored queued row brings its wait back for every scheduler, not only for itself', async () => {
    const t = setup()
    const now = Date.now()
    const ctl = new MoveWhenIdleController({
      findPane: () => ({ paneId: 'pm', sessionId: t.pane.sessionId, title: 'PM', accountProfileId: 'A', claudeSessionId: 'conv-1', dormant: false } as WhenIdlePane),
      resolveAccount: (r) => (r === 'B' ? ({ id: 'B', label: 'B' } as AccountProfile) : null), targetProblem: () => null, headroom: () => null,
      snapshot: async () => ({ state: 'working', draft: false, subagentsRunning: false, armed: [] }),
      move: (p, toId) => switchAccount({ paneId: p.paneId, account: toId, reason: 'when-idle', allowMonitoring: true }, t.deps),
      notifyAgent: () => {}, notify: () => {}, publish: () => {}, now: () => now, log: () => {},
    })
    ctl.restore([{ paneId: 'pm', toId: 'B', toLabel: 'B', requestedAt: now - 60_000, expiresAt: now + 3_600_000, requestedBy: 'human', status: 'awaiting-confirm', cardId: 'fresh', retryAfter: now + MOVE_FAILED_RETRY_MS - 2_000 }])
    await auto688(t, () => now).onReadings()
    expect(t.events, 'the 688 move waits for the restored row\'s deadline').toEqual([])
  })
  it('#2 Yara\'s chain with the real controllers: 688 moves a limit-stopped PM, its copy fails after the release; the pending idle move does not release it again', async () => {
    const t = setup()
    SOURCE_GONE_AT_RELEASE(t)
    let now = 1_800_000_000_000
    const auto = new AutoSwitchController({
      settings: () => ({ enabled: true, policyAcceptedAt: 1, profileIds: ['A', 'B'], thresholdPercent: 95 }) as never,
      profiles: () => ['A', 'B'].map((id) => ({ id, label: id, provider: 'claude', configDir: join(root, id), createdAt: 0 })) as never,
      usable: () => true, quota: (id) => ({ usedMax: id === 'A' ? 100 : 30, observedAt: now }),
      panes: () => [{ paneId: 'pm', sessionId: t.pane.sessionId, title: 'PM', accountProfileId: t.pane.accountProfileId, state: 'idle', draft: false, limitStopAt: 1 }],
      move: (paneId, toId, reason) => switchAccount({ paneId, account: toId, reason }, t.deps),
      now: () => now, notify: () => {}, resend: async () => true,
    })
    const idleDeps: WhenIdleDeps = {
      findPane: (ref) => (ref.paneId === 'pm' ? { paneId: 'pm', sessionId: t.pane.sessionId, title: 'PM', accountProfileId: t.pane.accountProfileId, claudeSessionId: 'conv-1', dormant: false } as WhenIdlePane : null),
      resolveAccount: (r) => (r === 'B' ? ({ id: 'B', label: 'B' } as AccountProfile) : null),
      targetProblem: () => null, headroom: () => null,
      snapshot: async () => ({ state: 'working', draft: false, subagentsRunning: false, armed: [] }),
      move: (p, toId) => switchAccount({ paneId: p.paneId, account: toId, reason: 'when-idle', allowMonitoring: true }, t.deps),
      notifyAgent: () => {}, notify: () => {}, publish: () => {}, now: () => now, log: () => {},
    }
    const whenIdle = new MoveWhenIdleController(idleDeps)
    await whenIdle.queue({ paneId: 'pm', account: 'B', requestedBy: 'human' })
    await auto.onReadings()
    expect(t.events).toEqual(['release', 'launch A'])
    idleDeps.snapshot = async () => ({ state: 'idle', draft: false, subagentsRunning: false, armed: [] })
    now += 2_000; await whenIdle.tick()
    expect(t.events, 'no second release two seconds later').toEqual(['release', 'launch A'])
    expect(whenIdle.get('pm')).toMatchObject({ status: 'pending', retryAfter: expect.any(Number) })
    expect(existsSync(t.source)).toBe(true)
  })
})
