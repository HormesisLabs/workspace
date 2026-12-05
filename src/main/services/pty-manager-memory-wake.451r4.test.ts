/**
 * 451 r4 (PM rulings 22 Oct, after release309's delivery soak failed at scenario D: "the r1 pane never went idle after
 * wake (resumed) (state queued)"; rig log "memory RED: swap 94 % of 20 GB"). Through the REAL pty-manager, draft inbox
 * and HookWake (the 330 harness), with the rig's configured live-agent budget (0, the default):
 *  1. memory red needs swap > 85 % AND RAM < 2 GB: the soak's shape (swap 94 %, RAM 4 GB) is amber, nothing is held,
 *     the woken pane goes idle and receives its message;
 *  2. at real red (RAM 1.5 GB) a wake that carries a message is never held by the memory gate, whether the pane was
 *     asleep, already held, or archived (woken through the archived waker); a background wake with nothing to deliver
 *     still waits.
 * r5 (review r4 FAIL, Hani F., her probes kept as tests): with a configured budget, a background waiter held ONLY by
 * memory reserves no configured slot ahead of a delivery (a waiter the configured budget holds still does); and the
 * human's "Resume conversation" in a shell pane is human demand from its first trigger, never a background wake.
 */
import { transcriptHasSince } from './transcript-tail-token'
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
// 278 r3: this file's fake Claude draws no screen. The Enter's composer evidence (claude-screen.ts) has its own tests
// (claude-screen.278, pty-manager-reassert.278); here it reads as present, so these tests keep testing their own gate.
vi.mock('./claude-screen', async (orig) => ({ ...(await orig<typeof import('./claude-screen')>()), screenBlock: () => ({ block: null, composer: '' }), composerShowsBrief: () => ({ ok: true, composer: '' }) }))

// (Mocks and helpers below are copied from pty-manager-draft-safe.test.ts.)
// WS-027 r7, end to end through the REAL pty-manager. A human's keys arrive via
// write() (the renderer's TERMINAL_WRITE funnel); another agent's message
// arrives via queueInput. The structural rule under test:
//  - a message is TYPED only into an untouched composer (no real key press
//    since Workspace last delivered to the pane);
//  - otherwise it parks, and is released only by the human ("Deliver now",
//    which inserts without an Enter) or by a Claude hook boundary
//    (takeInboxForHook), which hands it over without touching the composer.
// No probe from the review rounds may end with a relay typed onto a touched
// composer: each either stays parked or is delivered through the hook.

vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: vi.fn(() => []) }, app: { getPath: () => '/tmp' } }))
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
  findClaudeDescendantPid: vi.fn(async () => null),
  findAgentDescendantPid: vi.fn(async () => null),
  agentOwnsForeground: vi.fn(async () => true), // the agent is up
  agentForegroundObservation: vi.fn(async () => ({ owned: true, takenAt: Date.now() })),
  // The budget retry pass's census (r5's FIFO control runs it): unknown keeps every live agent counted.
  agentResidencyObservation: vi.fn(async () => ({ state: 'unknown', takenAt: Date.now(), shellForeground: false })),
}))
vi.mock('../../shared/claude', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../shared/claude')>()),
  claudeEnvPrefix: () => '', claudeThemeFlag: () => '', claudeSpawnPromptFlag: () => '',
}))

// Lane 258: these Codex fixtures now supply the session/receipt evidence a
// real TUI provides; draft safety is still exercised through the real inbox.
// This suite drives fake time; provider disk IO belongs to the real-file receipt suite.
vi.mock('./agent-last-message', async original => ({ ...await original<typeof import('./agent-last-message')>(), readAgentLastMessage: async () => ({found:false,conversationId:null,reason:'draft fixture'}) }))
vi.mock('./codex-launch-receipt', async original => ({ ...(await original<typeof import('./codex-launch-receipt')>()), watchCodexLaunchReceipt: async () => ({confirm: async () => ({status:'confirmed'}),retryAllowed:true,setTypedAt() {},dispose() {}}) }))
vi.mock('./tab-store', () => ({tabStore: {findPaneBySessionId: () => ({leaf:{codexSessionId:'fixture'}})}}))

import { ptyManager } from './pty-manager'
import { memoryBudgetTarget, setMemoryBudgetTarget } from './memory-budget'
import { memoryLevelOf } from '../../shared/host-governor'
import { visibleAgentStatus } from '../../shared/agent-visible-status'
import { INBOX, HOOK_REASON } from './draft-inbox'
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import { WAKE, type PollInfo, type WakeReply } from './hook-wake'
import { PROMPT_WAIT_MAX_MS } from './shell-integration'

// The process table the 277 F1 verdict reads: the fake pty (pid 4242) is the pane's Claude itself.
vi.mock('./pane-claude-process', async (orig) => {
  const real = await orig<typeof import('./pane-claude-process')>()
  const table = real.parseProcessTable('4242 1 claude --resume S-own\n')
  return { ...real, readProcessTable: async () => table }
})


const GB = 1024 ** 3
/** The soak rig at 04:11 on 22 Oct: swap 94 % of 20 GB; RAM as given. */
const rig = (ramGb: number) => ({ availableMem: ramGb * GB, swapUsed: 18.8 * GB, swapTotal: 20 * GB })

describe('451 r4: a wake that carries a message is never held by memory', () => {
  it('501: input arriving during replacement joins the held inbox without waking the old provider', async () => {
    const wake = vi.fn(() => null)
    ptyManager.setArchivedWaker(wake)
    const restore = ptyManager.holdInboxForReplacement('replacing-501')!
    try {
      const receipt = ptyManager.queueInput('replacing-501', 'arrived during replacement')
      expect(wake).not.toHaveBeenCalled()
      expect(await receipt.decided).toMatchObject({ parked: true })
      expect(ptyManager.getInboxSnapshot()['replacing-501'].count).toBe(1)
      restore(null)
      await expect(receipt.delivery).rejects.toThrow('pane closed during recovery')
    } finally { restore(null); ptyManager.setArchivedWaker(null) }
  })
  beforeAll(async () => {
    await Promise.all([import('./agent-last-message'), import('./codex-launch-receipt'), import('./claude-discovery'), import('./conversation-tail')])
  }, 60_000)
  const ids: string[] = []
  let dir = ''
  let transcript = ''
  async function advance(ms: number) {
    await transcriptHasSince(transcript, '__test_flush_only__', 0)
    await vi.advanceTimersByTimeAsync(ms)
    await transcriptHasSince(transcript, '__test_flush_only__', 0)
    await vi.advanceTimersByTimeAsync(0)
  }
  beforeEach(async () => {
    vi.useFakeTimers()
    dir = mkdtempSync(join(tmpdir(), 'hw-451r4-pty-'))
    transcript = join(dir, 'S-own.jsonl')
    writeFileSync(transcript, '{"type":"system","subtype":"turn_duration"}\n')
    const settings = await import('./settings')
    vi.spyOn(settings, 'getPerformancePrefsSync').mockReturnValue({ liveAgentBudget: 0, idleSuspendMinutes: 0, scrollbackMB: 16 })
  })
  afterEach(async () => {
    setMemoryBudgetTarget(null)
    ptyManager.setArchivedWaker(null)
    ids.splice(0).forEach((id) => ptyManager.kill(id))
    await advance(INBOX.sweepMs)
    ;(ptyManager as unknown as { draftInbox: { dispose(): void } }).draftInbox.dispose()
    vi.useRealTimers()
    vi.restoreAllMocks()
    rmSync(dir, { recursive: true, force: true })
  })

  /** The rig's sender (s1): a live agent. */
  async function liveAgent() {
    const id = ptyManager.create({ cwd: process.cwd(), kind: 'claude', autoCommand: 'claude --resume S-sender' })
    ids.push(id)
    await advance(PROMPT_WAIT_MAX_MS + 1_000)
    return id
  }
  /** A pane as unarchive / restore makes it: its `claude --resume` deferred until it is woken. */
  function resumable(opts: { asleep?: boolean } = {}) {
    const id = ptyManager.create({ cwd: process.cwd(), kind: 'claude', autoCommand: 'claude --resume S-own', deferAutoCommand: true })
    ids.push(id)
    const pty = ptyInstances[ptyInstances.length - 1]
    ;(pty.onData.mock.calls[0][0] as (d: string) => void)('\x1b[?2004h')
    if (opts.asleep) ptyManager.markSuspended(id)
    const launched = () => pty.write.mock.calls.some((c) => String(c[0]).includes('claude --resume S-own'))
    const typedRelay = () => pty.write.mock.calls.some((c) => String(c[0]).includes('RELAY'))
    return { id, launched, typedRelay }
  }
  const shown = (id: string) => visibleAgentStatus(ptyManager.getAgentStates()[id] ?? 'gone', false, ptyManager.getSession(id), undefined, Date.now())
  /** The resumed session's SessionStart(resume) poll, then the model's receipt: the message lands. */
  async function receives(id: string, text: string) {
    const replies: WakeReply[] = []
    ptyManager.inboxPoll(id, { event: 'SessionStart', source: 'resume', transcriptPath: transcript, sessionId: 'S-own' } as PollInfo, (r) => replies.push(r))
    await advance(WAKE.settleMs + INBOX.sweepMs)
    expect(replies[0]?.release).toBe(true)
    expect(replies[0].context).toContain(text)
  }

  it('ruling 3a, the soak\'s scenario D shape (swap 94 %, RAM 4 GB): amber, nothing held; unarchived, it goes idle and receives the message', async () => {
    const level = memoryLevelOf(rig(4)).level
    expect(level).toBe('amber')
    await liveAgent()
    setMemoryBudgetTarget(memoryBudgetTarget(level, ptyManager.getSuspensionCounts().liveAgents))
    const r1 = resumable()
    // `/api/agents/unarchive` fires the resume (here without the r4 exemption: amber alone must be enough).
    expect(ptyManager.triggerDeferredAutoCommand(r1.id)).toBe(true)
    await advance(PROMPT_WAIT_MAX_MS + 1_000)
    expect(r1.launched()).toBe(true)
    expect(shown(r1.id).state).not.toBe('queued')
    const handle = ptyManager.queueInput(r1.id, 'RELAY-D soak scenario D')
    await expect(handle.decided).resolves.toMatchObject({ parked: true, reason: HOOK_REASON.resuming })
    await receives(r1.id, 'RELAY-D soak scenario D')
    expect(r1.typedRelay()).toBe(false)
  })

  it('ruling 3b, real red (swap 94 %, RAM 1.5 GB): an asleep pane woken by a message is not held; a wake with nothing to deliver is', async () => {
    const level = memoryLevelOf(rig(1.5)).level
    expect(level).toBe('red')
    await liveAgent()
    setMemoryBudgetTarget(memoryBudgetTarget(level, ptyManager.getSuspensionCounts().liveAgents))
    // Control: a background wake with nothing to deliver waits at red (the memory-lowered budget is 1, live is 1).
    const idle = resumable({ asleep: true })
    expect(ptyManager.wakeSuspended(idle.id)).toBe(false)
    expect(ptyManager.budgetHold(idle.id)).toMatchObject({ tier: 'background', memory: true })
    // The message is the wake: it starts at once and the message lands through its SessionStart(resume) poll.
    const r1 = resumable({ asleep: true })
    const handle = ptyManager.queueInput(r1.id, 'RELAY-R at red')
    await expect(handle.decided).resolves.toMatchObject({ parked: true, reason: HOOK_REASON.resuming })
    await advance(PROMPT_WAIT_MAX_MS + 1_000)
    expect(r1.launched()).toBe(true)
    expect(ptyManager.budgetHold(r1.id)).toBeNull()
    await receives(r1.id, 'RELAY-R at red')
    expect(r1.typedRelay()).toBe(false)
    expect(idle.launched()).toBe(false)
  })

  it('ruling 3b: a pane the memory gate already holds is started by the message that arrives for it', async () => {
    await liveAgent()
    setMemoryBudgetTarget(memoryBudgetTarget(memoryLevelOf(rig(1.5)).level, ptyManager.getSuspensionCounts().liveAgents))
    const r1 = resumable({ asleep: true })
    expect(ptyManager.wakeSuspended(r1.id)).toBe(false)
    expect(ptyManager.budgetHold(r1.id)?.memory).toBe(true)
    ptyManager.queueInput(r1.id, 'RELAY-H held pane')
    await advance(PROMPT_WAIT_MAX_MS + 1_000)
    expect(r1.launched()).toBe(true)
    await receives(r1.id, 'RELAY-H held pane')
  })

  it('ruling 3b: an ARCHIVED pane woken by a message (the archived waker) is not held', async () => {
    await liveAgent()
    setMemoryBudgetTarget(memoryBudgetTarget(memoryLevelOf(rig(1.5)).level, ptyManager.getSuspensionCounts().liveAgents))
    let woken: ReturnType<typeof resumable> | null = null
    // tab-store's waker: unarchiveLeaf spawns a fresh PTY and fires its resume (held here: the memory budget is full).
    ptyManager.setArchivedWaker(() => {
      woken = resumable()
      ptyManager.triggerDeferredAutoCommand(woken.id)
      return woken.id
    })
    const handle = ptyManager.queueInput('archived-pane-id', 'RELAY-A archived pane')
    await expect(handle.decided).resolves.toMatchObject({ parked: true })
    await advance(PROMPT_WAIT_MAX_MS + 1_000)
    expect(woken!.launched()).toBe(true)
    expect(ptyManager.budgetHold(woken!.id)).toBeNull()
    await receives(woken!.id, 'RELAY-A archived pane')
  })

  /** A configured live-agent budget (the rig's is 0, which hid this). */
  async function configuredBudget(liveAgentBudget: number) {
    const settings = await import('./settings')
    vi.mocked(settings.getPerformancePrefsSync).mockReturnValue({ liveAgentBudget, idleSuspendMinutes: 0, scrollbackMB: 16 })
  }

  it('r5 (Hani F., fix 1): a waiter held only by memory reserves no configured slot ahead of a message', async () => {
    await liveAgent()
    await configuredBudget(2)
    setMemoryBudgetTarget(1)
    const idle = resumable({ asleep: true })
    expect(ptyManager.wakeSuspended(idle.id)).toBe(false)
    expect(ptyManager.budgetHold(idle.id)?.memory).toBe(true)
    // live 1 of a configured 2: the free slot is the message's; the memory-held waiter could not take it anyway.
    const target = resumable({ asleep: true })
    ptyManager.queueInput(target.id, 'RELAY-F free configured slot')
    await advance(PROMPT_WAIT_MAX_MS + 1_000)
    expect(target.launched(), 'memory-only background waiter must not hold this message').toBe(true)
    expect(ptyManager.budgetHold(target.id)).toBeNull()
    await receives(target.id, 'RELAY-F free configured slot')
    // The memory-held waiter still waits (live 2, memory budget 1).
    expect(idle.launched()).toBe(false)
    expect(ptyManager.budgetHold(idle.id)?.memory).toBe(true)
  })

  it('r5 control: a message the configured budget holds still reserves its slot ahead of a later message (FIFO)', async () => {
    await liveAgent()
    const second = await liveAgent()
    await configuredBudget(2)
    setMemoryBudgetTarget(1)
    // Live 2 of 2: the first message's pane is held by the CONFIGURED budget (not memory: it carries a message).
    const first = resumable({ asleep: true })
    await ptyManager.queueInput(first.id, 'RELAY-1 first').decided
    expect(ptyManager.budgetHold(first.id)).toMatchObject({ tier: 'background', live: 2, budget: 2 })
    expect(ptyManager.budgetHold(first.id)?.memory).toBeUndefined()
    // A slot frees; before the retry pass runs, a second message arrives: the slot is the first waiter's.
    ptyManager.kill(second)
    const later = resumable({ asleep: true })
    await ptyManager.queueInput(later.id, 'RELAY-2 later').decided
    expect(later.launched()).toBe(false)
    expect(ptyManager.budgetHold(later.id)).toMatchObject({ tier: 'background', position: 2 })
    await advance(PROMPT_WAIT_MAX_MS + 1_000)
    expect(first.launched()).toBe(true)
    expect(later.launched()).toBe(false)
    expect(ptyManager.budgetHold(later.id)).toMatchObject({ tier: 'background', live: 2, budget: 2, position: 1 })
  })

  /** tab-store's `resumeConversationInShellPane` (the module is mocked in this file), run as a slice over synthetic
   *  store dependencies and the REAL pty-manager, like the api-server slice suites. */
  async function resumeConversationSlice(spawn: () => string) {
    const ts = await import('typescript')
    const source = readFileSync(resolve('src/main/services/tab-store.ts'), 'utf8')
    const start = source.indexOf('  resumeConversationInShellPane(')
    const end = source.indexOf('\n  }', start) + 4
    const js = ts.transpileModule(`class Slice {${source.slice(start, end)}}`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
    const deps = {
      ptyManager, leaves: (tree: unknown) => [tree], ensureSessionResumableFromCwd: () => true,
      accountStore: () => ({ projectsDirFor: () => '/synthetic' }), logger: { info: () => {}, debug: () => {} },
      accountSpawnReason: () => null, updateLeaf: (tree: object, _id: string, patch: object) => ({ ...tree, ...patch }),
    }
    const Slice = new Function(...Object.keys(deps), `${js}; return Slice`)(...Object.values(deps))
    return Object.assign(new Slice(), {
      cache: new Map([['tab', { id: 'tab', cwd: dir, tree: { id: 'pane', sessionId: 'old-shell', paneKind: 'shell' } }]]),
      assertProviderRootSpawn: () => {}, promotionIdentity: () => ({}), commitTab: () => {}, forgetCodexTitle: () => {},
      syncTabTitleFromPanes: () => {}, respawnIdentity: () => ({}), spawnLeafPty: spawn,
    }) as { resumeConversationInShellPane(tab: string, pane: string, c: { sessionId: string; title: string; accountProfileId: string }): { ok: boolean } }
  }

  it('r5 (Hani F., fix 2): the human\'s Resume conversation is human demand, not a memory-gated background wake', async () => {
    await liveAgent()
    setMemoryBudgetTarget(1)
    let pane: ReturnType<typeof resumable> | null = null
    const store = await resumeConversationSlice(() => (pane = resumable()).id)
    expect(store.resumeConversationInShellPane('tab', 'pane', { sessionId: 'S-own', title: 'Chosen', accountProfileId: 'acct' }).ok).toBe(true)
    await advance(PROMPT_WAIT_MAX_MS + 1_000)
    expect(pane!.launched(), 'explicit human Resume must bypass memory gate').toBe(true)
    expect(ptyManager.budgetHold(pane!.id)).toBeNull()
  })

  it('r5: a Resume conversation the CONFIGURED budget holds waits as the human\'s, first in the queue', async () => {
    await liveAgent()
    await configuredBudget(1)
    const background = resumable({ asleep: true })
    await ptyManager.queueInput(background.id, 'RELAY-Q waiting first').decided
    expect(ptyManager.budgetHold(background.id)).toMatchObject({ tier: 'background', position: 1 })
    let pane: ReturnType<typeof resumable> | null = null
    const store = await resumeConversationSlice(() => (pane = resumable()).id)
    expect(store.resumeConversationInShellPane('tab', 'pane', { sessionId: 'S-own', title: 'Chosen', accountProfileId: 'acct' }).ok).toBe(true)
    expect(pane!.launched()).toBe(false)
    expect(ptyManager.budgetHold(pane!.id)).toMatchObject({ tier: 'human', position: 1 })
    expect(ptyManager.budgetHold(background.id)).toMatchObject({ tier: 'background', position: 2 })
  })
})
