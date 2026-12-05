/**
 * C1 (357, 3 Dec): four BirdBite panes an agent had spawned sat at Claude's empty prompt for 10–16 h with no
 * conversation, each holding a live-agent slot while other starts queued; nothing freed them and their spawner was
 * never told. Driven through the real PTYManager (fake node-pty, the 308/640 harness) and the real AgentLivenessHost;
 * tab-store, the ledger and the spawner's inbox are ports.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
vi.mock('./claude-screen', async (orig) => ({ ...(await orig<typeof import('./claude-screen')>()), screenBlock: () => ({ block: null, composer: '' }), composerShowsBrief: () => ({ ok: true, composer: '' }) }))
vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: vi.fn(() => []) } }))
vi.mock('node-pty', () => {
  const instances: Array<Record<string, unknown>> = []
  return {
    spawn: () => {
      const inst = { pid: 4242, write: vi.fn(), onData: vi.fn(), onExit: vi.fn(), resize: vi.fn(), kill: vi.fn() }
      instances.push(inst)
      return inst
    },
    __ptyInstances: instances,
  }
})
import * as nodePty from 'node-pty'
type FakePty = { write: ReturnType<typeof vi.fn>; onData: ReturnType<typeof vi.fn> }
const ptyInstances = (nodePty as unknown as { __ptyInstances: FakePty[] }).__ptyInstances
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('./toast', () => ({ pushToast: () => {} }))
vi.mock('./scrollback-journal', () => ({ appendScrollback: () => {}, readScrollback: () => Promise.resolve({ data: '' }) }))
vi.mock('./terminal-theme', () => ({ getColorScheme: () => 'dark', colorfgbgFor: () => '15;0' }))
vi.mock('./claude-discovery', () => ({
  agentResidencyObservation: vi.fn(async () => ({ state: 'unknown', takenAt: Date.now(), shellForeground: false })),
  findClaudeDescendantPid: vi.fn(async () => null),
  findAgentDescendantPid: vi.fn(async () => null),
  // The agent owns its terminal (so a brief can be typed: the "briefed but slow" control).
  agentOwnsForeground: vi.fn(async () => true),
  agentForegroundObservation: vi.fn(async () => ({ owned: true, takenAt: Date.now() })),
}))
vi.mock('../../shared/claude', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../shared/claude')>()),
  claudeEnvPrefix: () => '', claudeThemeFlag: () => '', claudeSpawnPromptFlag: () => '',
}))

import { ptyManager } from './pty-manager'
import { AgentLivenessHost } from './agent-liveness-host'
import { NEVER_BRIEFED_FROM, NeverBriefedHost, tellThroughInbox, type NeverBriefedLeaf } from './never-briefed-host'
import { NEVER_BRIEFED_MS, spawnerReach } from './never-briefed'
import { FEATURES } from '../../shared/feature-flags'
import { HOOK_REASON, INBOX } from './draft-inbox'
import { WAKE, type WakeReply } from './hook-wake'
import { transcriptHasSince } from './transcript-tail-token'
import { appendFileSync, mkdtempSync, writeFileSync } from 'node:fs'
import { trackTempDir } from '../test-support/temp-dirs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const report = (body: string) => `\x1b]7501;${body}\x07`
const QUERY = '\x1b]7501;?\x07'
const PAINT = '\x1b[2J\x1b[H\x1b[38;2;215;119;87m✻\x1b[39m Welcome to Claude Code\r\n╭──╮\r\n❯ \r\n'
const MIN = 60_000

let first = 0
const ids: string[] = []
const launched = (tag: string) => ptyInstances.slice(first).filter((p) => p.write.mock.calls.some((c) => String(c[0]).includes(tag))).length

interface Pane { id: string; paneId: string; kind: 'claude' | 'codex'; out: (d: string) => void; leaf: NeverBriefedLeaf; name: string }
const panes: Pane[] = []
/** A pane and the function that feeds its PTY output. `demand: 'spawn'` = openClaudePane. */
function pane(paneId: string, autoCommand: string, leaf: NeverBriefedLeaf = {}, kind: 'claude' | 'codex' = 'claude'): Pane {
  const at = ptyInstances.length
  const id = ptyManager.create({ cwd: process.cwd(), kind, autoCommand, demand: 'spawn' })
  ids.push(id)
  const out = ptyInstances[at].onData.mock.calls[0][0] as (d: string) => void
  const p = { id, paneId, kind, out, leaf, name: paneId.replace(/^p-/, '') }
  panes.push(p)
  return p
}
/** Claude drew its welcome and composer and reports idle: an empty prompt. */
const atPrompt = (p: Pane) => { p.out(QUERY); p.out('\x1b[?2004h'); p.out(PAINT); p.out(report(`state=idle:app=${p.kind === 'codex' ? 'codex' : 'claude-code'}`)) }
const budgetOf = async (n: number) => {
  const settings = await import('./settings')
  vi.spyOn(settings, 'getPerformancePrefsSync').mockReturnValue({ liveAgentBudget: n, idleSuspendMinutes: 0, scrollbackMB: 16 } as never)
}
const counts = () => ptyManager.getSuspensionCounts()

const told: Array<{ sessionId: string; text: string }> = []
const rows: Array<{ paneId: string; title: string }> = []
const rowDetails: string[] = []
const resolved: string[] = []
/** An archived spawner: no PTY, listed nowhere; queueInput wakes it by its last PTY id through `archivedWaker`. */
let archivedLead: { paneId: string; oldId: string; name: string } | null = null
/** Send the spawner's line through the real inbox (`tellThroughInbox` → queueInput), as the wiring does. */
let realInbox = false
let ledger: Record<string, boolean | null> = {}
/** What the transcript lookup finds: nothing (the default), a file, or an error. */
let transcript: 'absent' | 'present' | 'unreadable' = 'absent'

/** The real liveness sweep (process census stubbed alive, the transcript lookup as `transcript` says) and, after it, the
 *  C1 pass with the sweep's time. */
function hosts() {
  const nb = new NeverBriefedHost({
    panes: () => panes.map((p) => ({ sessionId: p.id, paneId: p.paneId, tabId: 't-1', kind: p.kind, displayName: p.name })),
    leaf: (paneId) => panes.find((p) => p.paneId === paneId)?.leaf ?? null,
    verdict: (sessionId) => liveness.livenessOf(sessionId),
    ptyFacts: (sessionId, now) => ptyManager.neverBriefedFacts(sessionId, now),
    addressed: async (paneId) => (paneId in ledger ? ledger[paneId] : false),
    release: (sessionId, run, now) => ptyManager.releaseUnbriefed(sessionId, run, now),
    revoke: (sessionId, why) => { ptyManager.revokeUnbriefed(sessionId, why) },
    unbriefedSince: (sessionId, now) => ptyManager.unbriefedSince(sessionId, now),
    // As the wiring reads it (`never-briefed-wiring.ts`): the real `spawnerReach` over the PTY's own facts.
    spawner: (paneId) => {
      if (archivedLead?.paneId === paneId) {
        return { sessionId: archivedLead.oldId, paneId, name: archivedLead.name, reach: spawnerReach({ live: false, archived: true, capacityStop: null, exited: false, unbriefed: false }) }
      }
      const p = panes.find((x) => x.paneId === paneId)
      if (!p) return null
      const reach = spawnerReach({
        live: true, archived: false,
        capacityStop: ptyManager.capacityStopOf(p.id)?.kind ?? null,
        exited: liveness.livenessOf(p.id)?.liveness === 'exited',
        unbriefed: ptyManager.unbriefedSince(p.id) !== null,
      })
      const slotQueued = ptyManager.budgetHold(p.id) !== null
      const resumeFailed = ptyManager.getInboxItems(p.id).some((i) => i.reason === HOOK_REASON.resumeNoHook)
      return { sessionId: p.id, paneId: p.paneId, name: p.name, reach, slotQueued, resumeFailed }
    },
    tellSpawner: async (spawner, line, on) => {
      told.push({ sessionId: spawner.sessionId, text: line.text })
      if (realInbox) await tellThroughInbox((id, t, meta) => ptyManager.queueInput(id, t, meta), spawner.sessionId, line.text, on)
    },
    priorLine: async () => false,
    failedAttempt: async () => null,
    raiseRow: (p, row) => { rows.push({ paneId: p.paneId, title: row.title }); rowDetails.push(row.detail); return true },
    resolveRow: (paneId) => { resolved.push(paneId) },
  })
  const liveness: AgentLivenessHost = new AgentLivenessHost({
    panes: () => panes.map((p) => ({ sessionId: p.id, paneId: p.paneId, kind: p.kind, claudeSessionId: null, codexSessionId: null, cwd: process.cwd(), displayName: p.name })),
    ptyFacts: async (id) => { const f = await ptyManager.agentLivenessFacts(id); return f && { ...f, agentProcessAlive: f.deferred ? null : true } },
    conversationPath: async () => {
      if (transcript === 'unreadable') throw new Error('EACCES')
      return transcript === 'present' ? process.cwd() + '/package.json' : null
    },
    scrollbackTail: async () => '',
    interactions: async () => [],
    markAcknowledgement: async () => {},
    tellAgent: async () => {},
    notify: () => {},
    afterLiveness: (sweptAt) => nb.pass(sweptAt),
  })
  return { liveness, nb }
}

beforeEach(() => {
  first = ptyInstances.length; vi.useFakeTimers(); (FEATURES as { programStatus: boolean }).programStatus = true
  told.length = 0; rows.length = 0; rowDetails.length = 0; resolved.length = 0; archivedLead = null; realInbox = false; ledger = {}; transcript = 'absent'
})
afterEach(async () => {
  ;(FEATURES as { programStatus: boolean }).programStatus = false
  ptyManager.setAgentBudgetReclaimer(null)
  ptyManager.setArchivedWaker(null)
  ids.splice(0).forEach((id) => ptyManager.kill(id))
  panes.length = 0
  await (ptyManager as unknown as { draftInbox: { failAll(r: string, g: number): Promise<void> } }).draftInbox.failAll('test over', 0)
  vi.useRealTimers(); vi.restoreAllMocks()
})

/** The BirdBite shape at budget 2: a lead (resumed, working on) and the blank pane it spawned, then real work queued. */
async function fullBudgetWithABlank() {
  await budgetOf(2)
  const lead = pane('p-lead', 'claude --resume lead-c1')
  const blank = pane('p-blank', 'claude --session-id blank-c1', { spawnedByPaneId: 'p-lead' })
  await vi.advanceTimersByTimeAsync(2_000)
  atPrompt(lead); atPrompt(blank)
  await vi.advanceTimersByTimeAsync(12_000)
  expect(counts().liveAgents).toBe(2)
  const work = ptyManager.create({ cwd: process.cwd(), kind: 'claude', autoCommand: 'claude real-work-c1', demand: 'spawn' })
  ids.push(work)
  await vi.advanceTimersByTimeAsync(1_000)
  expect(ptyManager.budgetHold(work)).not.toBeNull()
  return { lead, blank, work }
}

describe('C1: a pane whose brief never landed stops holding a slot, and its spawner hears once', () => {
  it('the queued spawn starts at the 10-minute mark; the spawner gets exactly one line; nothing is typed into the pane', async () => {
    const { lead, blank, work } = await fullBudgetWithABlank()
    const { liveness } = hosts()
    const typedIntoBlank = () => ptyInstances[ptyInstances.length - 2].write.mock.calls.length
    // 9 min after its start: still within the grace. Nothing moves.
    await vi.advanceTimersByTimeAsync(9 * MIN - 15_000)
    await liveness.sweep()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(ptyManager.budgetHold(work)).not.toBeNull()
    expect(told).toHaveLength(0)
    const writesBefore = typedIntoBlank()
    // The 10-minute mark: the next sweep releases it and the waiter starts.
    await vi.advanceTimersByTimeAsync(NEVER_BRIEFED_MS - 9 * MIN)
    await liveness.sweep()
    await vi.advanceTimersByTimeAsync(1_000)
    // The symptom first: the start queued behind the blank pane begins.
    expect(ptyManager.budgetHold(work), 'the queued spawn still waits for a slot').toBeNull()
    expect(launched('real-work-c1')).toBe(1)
    expect(ptyManager.unbriefedSince(blank.id)).not.toBeNull()
    expect(counts()).toMatchObject({ liveAgents: 2, unbriefedAgents: 1 })
    expect(ptyManager.liveAgentsShown()).toBe(2)
    expect(ptyManager.getSuspensionSnapshot().find((r) => r.sessionId === blank.id)).toMatchObject({ unbriefed: true, uncounted: true })
    // Exactly one line, to the spawner, naming the pane, how long, and what to do.
    expect(told).toEqual([{ sessionId: lead.id, text: expect.stringMatching(/\(pane p-blank; started \d\d:\d\dZ\), which you started, has been up 10 min and never got its brief/) }])
    expect(told[0].text).toMatch(/queueInput\(\{ paneId: 'p-blank'.*closePane\(\{ tabId: 't-1', paneId: 'p-blank' \}\)/)
    for (let i = 0; i < 3; i++) { await vi.advanceTimersByTimeAsync(MIN); await liveness.sweep() }
    expect(told).toHaveLength(1)
    expect(rows).toHaveLength(0)
    // Nothing was closed, slept or typed: the blank pane is up and untouched.
    expect(typedIntoBlank()).toBe(writesBefore)
    expect(ptyManager.neverBriefedFacts(blank.id)).toMatchObject({ suspended: false, untouched: true })
  })

  it('it counts again at once when its brief lands (before any sweep), and a sweep forgets it', async () => {
    const { blank } = await fullBudgetWithABlank()
    const { liveness } = hosts()
    await vi.advanceTimersByTimeAsync(NEVER_BRIEFED_MS)
    await liveness.sweep()
    expect(ptyManager.unbriefedSince(blank.id)).not.toBeNull()
    const before = counts().liveAgents
    // Its brief arrives: a message waiting for it counts it again at once.
    void ptyManager.queueInput(blank.id, 'Lane 999 · the brief at last', { source: 'test' }).delivery.catch(() => {})
    expect(ptyManager.unbriefedSince(blank.id)).toBeNull()
    expect(counts()).toMatchObject({ liveAgents: before + 1, unbriefedAgents: 0 })
  })

  it('a spawner stopped at its usage limit cannot act: one Needs-you row, taken down when the pane is briefed', async () => {
    const { lead, blank } = await fullBudgetWithABlank()
    const { liveness } = hosts()
    ptyManager.setCapacityStop(lead.id, { kind: 'usage', at: Date.now() })
    await vi.advanceTimersByTimeAsync(NEVER_BRIEFED_MS)
    await liveness.sweep()
    await liveness.sweep()
    expect(told).toHaveLength(0)
    expect(rows).toEqual([{ paneId: 'p-blank', title: 'has had no brief for 10 min' }])
    ptyManager.write(blank.id, 'h')
    await liveness.sweep()
    expect(ptyManager.unbriefedSince(blank.id)).toBeNull()
    expect(resolved).toEqual(['p-blank'])
  })

  it('a spawner that is gone (its pane closed): one Needs-you row, never a line', async () => {
    const { lead } = await fullBudgetWithABlank()
    const { liveness } = hosts()
    ptyManager.kill(lead.id)
    panes.splice(panes.indexOf(lead), 1)
    await vi.advanceTimersByTimeAsync(NEVER_BRIEFED_MS)
    await liveness.sweep()
    await liveness.sweep()
    expect(told).toHaveLength(0)
    expect(rows).toEqual([{ paneId: 'p-blank', title: 'has had no brief for 10 min' }])
  })

  it('negative controls: briefed but slow, human typing, a Codex pane, a restored pane at an empty prompt, a pane the human opened', async () => {
    await budgetOf(0)
    const lead = pane('p-lead', 'claude --resume lead-c1')
    const slow = pane('p-slow', 'claude --session-id slow-c1', { spawnedByPaneId: 'p-lead' })
    const slowLedger = pane('p-slow-ledger', 'claude --session-id slow2-c1', { spawnedByPaneId: 'p-lead' })
    const typing = pane('p-typing', 'claude --session-id typing-c1', { spawnedByPaneId: 'p-lead' })
    const codex = pane('p-codex', 'codex', { spawnedByPaneId: 'p-lead' }, 'codex')
    const restored = pane('p-restored', 'claude --resume restored-c1', { spawnedByPaneId: 'p-lead', formerSessionIds: ['old-pty'] })
    const human = pane('p-human', 'claude --session-id human-c1')
    await vi.advanceTimersByTimeAsync(2_000)
    for (const p of panes) atPrompt(p)
    await vi.advanceTimersByTimeAsync(12_000)
    // Briefed but slow: its brief was typed (no turn, no transcript yet).
    void ptyManager.queueInput(slow.id, 'Lane 999 · a brief that is slow to start', { source: 'test' }).delivery.catch(() => {})
    await vi.advanceTimersByTimeAsync(5_000)
    expect(ptyManager.neverBriefedFacts(slow.id)).toMatchObject({ untouched: false, inboxPending: 0 })
    // Briefed, as the ledger says (delivered through a hook; nothing in this PTY shows it).
    ledger['p-slow-ledger'] = true
    // The human typed into it.
    ptyManager.write(typing.id, 'half a thought')
    const { liveness } = hosts()
    await vi.advanceTimersByTimeAsync(NEVER_BRIEFED_MS + MIN)
    await liveness.sweep()
    for (const p of [lead, slow, slowLedger, typing, codex, restored, human]) expect(ptyManager.unbriefedSince(p.id), p.paneId).toBeNull()
    expect(told).toHaveLength(0)
    expect(rows).toHaveLength(0)
    // An unreadable ledger proves nothing either.
    ledger['p-slow-ledger'] = null
    await liveness.sweep()
    expect(ptyManager.unbriefedSince(slowLedger.id)).toBeNull()
    // Its twin: the ledger read and found nothing addressed to it, so the same pane IS taken (the ledger was the keep).
    ledger['p-slow-ledger'] = false
    await liveness.sweep()
    expect(ptyManager.unbriefedSince(slowLedger.id)).not.toBeNull()
    expect(told).toEqual([{ sessionId: lead.id, text: expect.stringContaining('(pane p-slow-ledger; started ') }])
  })
})

describe('C1 r2 (review r1): only a fresh, successful reading of no transcript holds the release', () => {
  it('a transcript lookup that fails is not a reading of no transcript: the pane keeps its slot', async () => {
    const { blank, work } = await fullBudgetWithABlank()
    const { liveness } = hosts()
    transcript = 'unreadable'
    await vi.advanceTimersByTimeAsync(NEVER_BRIEFED_MS)
    await liveness.sweep()
    expect(liveness.livenessOf(blank.id)).toMatchObject({ liveness: 'stuck', cause: 'no-session', transcript: 'unread' })
    expect(ptyManager.unbriefedSince(blank.id)).toBeNull()
    expect(ptyManager.budgetHold(work)).not.toBeNull()
    expect(told).toEqual([])
  })

  it('released, then a sweep finds its conversation: it counts again (and its row comes down)', async () => {
    const { blank } = await fullBudgetWithABlank()
    const { liveness } = hosts()
    await vi.advanceTimersByTimeAsync(NEVER_BRIEFED_MS)
    await liveness.sweep()
    expect(ptyManager.unbriefedSince(blank.id)).not.toBeNull()
    const before = counts().liveAgents
    transcript = 'present'
    await liveness.sweep()
    expect(liveness.livenessOf(blank.id)?.liveness).toBe('live')
    expect(ptyManager.unbriefedSince(blank.id)).toBeNull()
    expect(counts()).toMatchObject({ liveAgents: before + 1, unbriefedAgents: 0 })
  })

  it('released, then a sweep cannot read: it counts again until a sweep reads no transcript; the spawner hears once', async () => {
    const { blank } = await fullBudgetWithABlank()
    const { liveness } = hosts()
    await vi.advanceTimersByTimeAsync(NEVER_BRIEFED_MS)
    await liveness.sweep()
    expect(ptyManager.unbriefedSince(blank.id)).not.toBeNull()
    transcript = 'unreadable'
    await liveness.sweep()
    expect(ptyManager.unbriefedSince(blank.id)).toBeNull()
    transcript = 'absent'
    await liveness.sweep()
    expect(ptyManager.unbriefedSince(blank.id)).not.toBeNull()
    expect(told).toHaveLength(1)
  })
})

/** The lead draws Claude's composer (bracketed paste on). */
const draws = async (p: Pane) => { atPrompt(p); await vi.advanceTimersByTimeAsync(30_000) }
/** Writes into this pane's own PTY that carry `tag`. */
const typedInto = (p: Pane, tag: string) => (ptyInstances.find((x) => x.onData.mock.calls[0]?.[0] === p.out)?.write.mock.calls ?? []).filter((c) => String(c[0]).includes(tag)).length
/** A sweep whose pass waits on the inbox's timers. */
const sweepWith = async (liveness: AgentLivenessHost) => { const s = liveness.sweep(); await vi.advanceTimersByTimeAsync(5_000); await s }

/** How a resumed Claude gets a message (`docs/hook-wake.md`, the 277/689 harness): its SessionStart(resume) hook polls the
 *  inbox, the reply carries the message, and Claude records it in its transcript (the receipt). Never typed. */
function hookOf(sessionId: string) {
  const dir = trackTempDir(mkdtempSync(join(tmpdir(), 'hw-c1-hook-')))
  const transcriptFile = join(dir, 'lead.jsonl')
  writeFileSync(transcriptFile, '{"type":"system","subtype":"turn_duration"}\n')
  const flush = () => transcriptHasSince(transcriptFile, '__test_flush_only__', 0)
  const advance = async (ms: number) => { await flush(); await vi.advanceTimersByTimeAsync(ms); await flush(); await vi.advanceTimersByTimeAsync(0) }
  const replies: WakeReply[] = []
  return {
    replies, advance,
    poll: () => ptyManager.inboxPoll(sessionId, { event: 'SessionStart', source: 'resume', transcriptPath: transcriptFile, sessionId: 'S-lead' }, (r) => replies.push(r)),
    /** Claude records the woken turn with the hook's context. */
    record: (context: string) => appendFileSync(transcriptFile, JSON.stringify({ type: 'user', message: { role: 'user', content: `<task-notification>\n<summary>SessionStart hook feedback</summary>\n</task-notification>\n<system-reminder>\n${context}\n</system-reminder>` } }) + '\n'),
  }
}

describe('C1 r2 (founder, card 802123df: "Orchard lead should be awakened"): an asleep or archived spawner is woken and told', () => {
  it('asleep: the line wakes it through the real inbox, reaches it once by its resume hook (never typed), and leaves nothing pending (it can sleep again)', async () => {
    await budgetOf(2)
    realInbox = true
    // The lead asleep in place: its PTY is up with its resume deferred (the 571 harness's `asleep`).
    const at = ptyInstances.length
    const leadId = ptyManager.create({ cwd: process.cwd(), kind: 'claude', autoCommand: 'claude --resume lead-asleep-c1', deferAutoCommand: true })
    ids.push(leadId)
    ptyManager.markSuspended(leadId)
    const lead: Pane = { id: leadId, paneId: 'p-lead', kind: 'claude', out: ptyInstances[at].onData.mock.calls[0][0] as (d: string) => void, leaf: {}, name: 'Orchard Lead' }
    panes.push(lead)
    const blank = pane('p-blank', 'claude --session-id blank-asleep-c1', { spawnedByPaneId: 'p-lead', agentIdentity: { role: 'Builder' } })
    await vi.advanceTimersByTimeAsync(2_000)
    atPrompt(blank)
    expect(ptyManager.neverBriefedFacts(leadId)).toMatchObject({ suspended: true })
    expect(launched('lead-asleep-c1')).toBe(0)
    const queued = vi.spyOn(ptyManager, 'queueInput')
    const { liveness } = hosts()
    await vi.advanceTimersByTimeAsync(NEVER_BRIEFED_MS)
    await sweepWith(liveness)
    expect(ptyManager.unbriefedSince(blank.id)).not.toBeNull()
    // Woken by the line: its resume fired, and the line waits in its inbox for the resumed Claude's hook.
    expect(told).toEqual([{ sessionId: leadId, text: expect.stringMatching(/\(pane p-blank; Builder; started \d\d:\d\dZ\), which you started/) }])
    expect(launched('lead-asleep-c1')).toBe(1)
    expect(queued.mock.calls).toEqual([[leadId, expect.stringContaining('(pane p-blank; Builder;'), { source: NEVER_BRIEFED_FROM }]])
    await draws(lead)
    // Its SessionStart(resume) hook polls: the line goes to it, once, and Claude records it.
    const hook = hookOf(leadId)
    hook.poll()
    await hook.advance(WAKE.settleMs + INBOX.sweepMs)
    expect(hook.replies).toEqual([expect.objectContaining({ release: true, context: expect.stringContaining('), which you started') })])
    hook.record(hook.replies[0].context!)
    await hook.advance(WAKE.receiptCheckMs)
    await expect(queued.mock.results[0].value.delivery).resolves.toMatchObject({ method: 'hook' })
    // Nothing left to keep it awake: it can sleep again.
    expect(ptyManager.getInboxItems(leadId)).toHaveLength(0)
    expect(ptyManager.neverBriefedFacts(leadId)).toMatchObject({ suspended: false, inboxPending: 0 })
    // Later sweeps: nothing more, to the lead or to the founder; nothing was ever typed into it.
    for (let i = 0; i < 3; i++) { await vi.advanceTimersByTimeAsync(MIN); await sweepWith(liveness) }
    expect(told).toHaveLength(1)
    expect(queued).toHaveBeenCalledTimes(1)
    expect(typedInto(lead, '(pane p-blank')).toBe(0)
    expect(rows).toHaveLength(0)
  })

  it('archived: the line wakes it under a new PTY (archivedWaker) and reaches it there once by its hook; no row', async () => {
    await budgetOf(3)
    realInbox = true
    archivedLead = { paneId: 'p-lead', oldId: 'lead-archived-pty', name: 'Orchard Lead' }
    let woken: Pane | null = null
    ptyManager.setArchivedWaker((id) => {
      if (id !== 'lead-archived-pty') return null
      woken = pane('p-lead', 'claude --resume lead-archived-c1')
      archivedLead = null
      return woken.id
    })
    const blank = pane('p-blank', 'claude --session-id blank-archived-c1', { spawnedByPaneId: 'p-lead' })
    await vi.advanceTimersByTimeAsync(2_000)
    atPrompt(blank)
    const queued = vi.spyOn(ptyManager, 'queueInput')
    const { liveness } = hosts()
    await vi.advanceTimersByTimeAsync(NEVER_BRIEFED_MS)
    await sweepWith(liveness)
    expect(told).toEqual([{ sessionId: 'lead-archived-pty', text: expect.stringContaining('(pane p-blank; started ') }])
    expect(woken).not.toBeNull()
    expect(launched('lead-archived-c1')).toBe(1)
    await draws(woken!)
    const hook = hookOf(woken!.id)
    hook.poll()
    await hook.advance(WAKE.settleMs + INBOX.sweepMs)
    expect(hook.replies).toEqual([expect.objectContaining({ release: true, context: expect.stringContaining('), which you started') })])
    hook.record(hook.replies[0].context!)
    await hook.advance(WAKE.receiptCheckMs)
    await expect(queued.mock.results[0].value.delivery).resolves.toMatchObject({ method: 'hook' })
    expect(ptyManager.getInboxItems(woken!.id)).toHaveLength(0)
    for (let i = 0; i < 3; i++) { await vi.advanceTimersByTimeAsync(MIN); await sweepWith(liveness) }
    expect(told).toHaveLength(1)
    expect(queued).toHaveBeenCalledTimes(1)
    expect(rows).toHaveLength(0)
  })
})

describe('C1 r2 (Fable EVALUATION.md §3.1, PM): told is not handled', () => {
  it('an asleep lead whose wake waits for a slot (the budget is full): the founder\'s row at the next sweep; it is never woken twice', async () => {
    await budgetOf(1)
    realInbox = true
    ptyManager.setAgentBudgetReclaimer(vi.fn(async () => {}))
    const at = ptyInstances.length
    const leadId = ptyManager.create({ cwd: process.cwd(), kind: 'claude', autoCommand: 'claude --resume lead-full-c1', deferAutoCommand: true })
    ids.push(leadId)
    ptyManager.markSuspended(leadId)
    panes.push({ id: leadId, paneId: 'p-lead', kind: 'claude', out: ptyInstances[at].onData.mock.calls[0][0] as (d: string) => void, leaf: {}, name: 'Orchard Lead' })
    const blank = pane('p-blank', 'claude --session-id blank-full-c1', { spawnedByPaneId: 'p-lead' })
    await vi.advanceTimersByTimeAsync(2_000)
    atPrompt(blank)
    await vi.advanceTimersByTimeAsync(12_000)
    const work = ptyManager.create({ cwd: process.cwd(), kind: 'claude', autoCommand: 'claude real-work-full-c1', demand: 'spawn' })
    ids.push(work)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(ptyManager.budgetHold(work)).not.toBeNull()
    const queued = vi.spyOn(ptyManager, 'queueInput')
    const { liveness } = hosts()
    await vi.advanceTimersByTimeAsync(NEVER_BRIEFED_MS)
    await sweepWith(liveness)
    // The freed slot goes to the start that was waiting; the lead is told, and its wake waits behind it.
    expect(launched('real-work-full-c1')).toBe(1)
    expect(told).toHaveLength(1)
    expect(ptyManager.budgetHold(leadId)).not.toBeNull()
    expect(launched('lead-full-c1')).toBe(0)
    expect(rows).toEqual([])
    // The next sweep: the founder's row, once, saying why; never a second line or wake.
    for (let i = 0; i < 4; i++) { await vi.advanceTimersByTimeAsync(MIN); await sweepWith(liveness) }
    expect(rows).toEqual([{ paneId: 'p-blank', title: expect.stringMatching(/^has had no brief for 1\d min$/) }])
    expect(rowDetails[0]).toMatch(/^It was started by Orchard Lead, which was told at \d\d:\d\dZ but is still waiting for a free running-agent place to wake up\./)
    expect(queued).toHaveBeenCalledTimes(1)
    expect(told).toHaveLength(1)
    expect(launched('lead-full-c1')).toBe(0)
  })
})
