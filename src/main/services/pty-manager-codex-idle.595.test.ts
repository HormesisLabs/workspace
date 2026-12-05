import { it, expect, vi, beforeEach, afterEach, describe } from 'vitest'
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
  findClaudeDescendantPid: vi.fn(async () => null),
  findAgentDescendantPid: vi.fn(async () => null),
  agentResidencyObservation: vi.fn(async () => ({ state: 'present', shellForeground: false, takenAt: Date.now() })),
  agentOwnsForeground: vi.fn(async () => false),
  agentForegroundObservation: vi.fn(async () => ({ owned: false, takenAt: Date.now() })),
}))
import { agentForegroundObservation, agentResidencyObservation } from './claude-discovery'
vi.mock('../../shared/claude', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../shared/claude')>()),
  claudeEnvPrefix: () => '', claudeThemeFlag: () => '', claudeSpawnPromptFlag: () => '',
}))
vi.mock('./agent-last-message', async original => ({ ...(await original<typeof import('./agent-last-message')>()), readAgentLastMessage: vi.fn(async () => ({ found: false })) }))
import { readAgentLastMessage } from './agent-last-message'
vi.mock('./codex-launch-receipt', () => ({ watchCodexLaunchReceipt: vi.fn() }))
const leaf = vi.hoisted(() => ({ cwd: '/test' } as { cwd: string; codexSessionId?: string }))
vi.mock('./tab-store', () => ({ tabStore: { findPaneBySessionId: () => ({ leaf }), listActiveAgentPanes: () => [] } }))
import { watchCodexLaunchReceipt } from './codex-launch-receipt'
import { ptyManager } from './pty-manager'
import { AFTER_DRAFT_HOLD, CODEX_BLOCKED_HOLD, CODEX_PICKER_HOLD, CODEX_WORKING_HOLD } from './draft-inbox'

// 595 (founder, 7 Nov: "why does HOME0's Codex planner keep jamming … how do we fix it for good?"). The REAL queueInput →
// DraftInbox → typeSubmit path of a Codex pane (532's harness: a fake node-pty, Codex's recorded screen bytes). A Codex
// pane is typed into only at its idle prompt: never into a running turn (that left briefs typed but unsent, "Codex did not
// take it on Enter", and parked every later message behind them), never under an approval, never into the session picker.
const internal = ptyManager as any
const ids: string[] = []
const confirm = vi.fn()
const tick = (ms = 2500) => vi.advanceTimersByTimeAsync(ms)
function ownership(owned: boolean) {
  vi.mocked(agentForegroundObservation).mockImplementation(async () => ({ owned, takenAt: Date.now() }))
  vi.mocked(agentResidencyObservation).mockImplementation(async () => ({ state: owned ? 'present' : 'absent', shellForeground: !owned, takenAt: Date.now() }))
}
const receipt = () => ({ confirm, retryAllowed: true, setTypedAt() {}, dispose() {} })
const saved = new Map<string, any>()
const notices: string[] = []
beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(new Date('2026-11-07T12:40:00Z'))
  ownership(true)
  delete leaf.codexSessionId
  vi.mocked(readAgentLastMessage).mockResolvedValue({ found: false, conversationId: null, reason: 'fixture' } as never)
  confirm.mockReset(); confirm.mockResolvedValue({ status: 'confirmed' })
  vi.mocked(watchCodexLaunchReceipt).mockResolvedValue(receipt() as never)
  saved.clear(); notices.length = 0
  ptyManager.setSerialInboxPersistence({
    save: async (_id, item) => { saved.set(item.id, { ...item }) },
    remove: async id => { saved.delete(id) },
    notice: async (_id, item, reason) => { notices.push(`${item.text}: ${reason}`) },
  })
})
afterEach(async () => {
  ids.splice(0).forEach(id => ptyManager.kill(id)); await internal.draftInbox.failAll('test over', 0)
  ptyManager.setSerialInboxPersistence(undefined)
  vi.useRealTimers(); vi.clearAllMocks()
})

// 672b r4: Codex draws its placeholder FAINT with the cursor right after `› ` (measured 0.166/0.172); the last-moment
// screen check reads anything else in the composer as text.
const BANNER = '\x1b[?2004h\x1b[1;1H>_ OpenAI Codex (v0.159.2)\x1b[3;3Hloading\x1b[36;1H› \x1b[2mAsk Codex to do anything\x1b[22m\x1b[36;3H'
const STARTED = '\x1b]0;HormesisWorkspace\x07\x1b[23;3HGPT-6-Astra default · ~/Work/rig\x1b[36;3H' // r4: cursor back on the composer, as Codex leaves it

async function codexPane(autoCommand = 'codex --approve-for-me') {
  const id = ptyManager.create({ cwd: process.cwd(), kind: 'codex', autoCommand }); ids.push(id)
  const pty = ptyInstances.at(-1)!
  const out = (s: string) => pty.onData.mock.calls[0][0](s)
  out('\x1b]133;A\x07')
  await tick(500); out(BANNER); out(STARTED); await tick(3000)
  const writes = () => pty.write.mock.calls.map(c => String(c[0]))
  const typed = (text: string) => writes().filter(w => w.includes(text))
  const enters = () => writes().filter(w => w === '\r').length
  return { id, out, typed, enters, writes }
}
/** The chip's click: its screen read and foreground lookup run on timers, so the clock moves while it is answered. */
const click = async (id: string, choice?: 'send-draft' | 'after-draft') => {
  const answer = ptyManager.deliverInboxChecked(id, choice)
  await tick(2000)
  return answer
}
const turn = async (id: string) => {
  ptyManager.setCodexLifecycle(id, 'working', { event: 'UserPromptSubmit' }); await tick(1000)
  ptyManager.setCodexLifecycle(id, 'idle', { event: 'Stop' }); await tick(5000)
}

describe('595 · a Codex pane is typed into only at its idle prompt', () => {
  it('630: confirmed stale evidence clears a lingering working hook without inventing completion', async () => {
    const p = await codexPane()
    leaf.codexSessionId = 'old-conversation'
    ptyManager.setCodexLifecycle(p.id, 'working', { event: 'UserPromptSubmit' })
    vi.mocked(readAgentLastMessage).mockResolvedValue({
      found: true, conversationId: 'old-conversation', text: null, timestamp: null,
      turnStartedAt: null, turnEnded: null, fromCurrentTurn: false, truncated: false, totalChars: 0,
      codexTurn: null, codexTurnStale: 'prior-process',
    })
    internal.refreshCodexTurnEvidence(Date.now(), p.id)
    await tick(1000)
    expect(internal.codexLifecycle.get(p.id)).toBeUndefined()
    expect(internal.sessions.get(p.id).codexTurnEvidence).toBeUndefined()
  })

  it('630: after restart, an interrupted old rollout does not hold delivery at an idle prompt', async () => {
    const p = await codexPane()
    leaf.codexSessionId = 'old-conversation'
    const old = Date.now() - 17 * 3600_000
    vi.mocked(readAgentLastMessage).mockImplementation(async (_pane, _max, deps) => ({
      found: true, conversationId: 'old-conversation', text: null, timestamp: null,
      turnStartedAt: old, turnEnded: null, fromCurrentTurn: false, truncated: false, totalChars: 0,
      codexTurn: (deps?.codexRuntime?.()?.startedAt ?? 0) > old ? null : { state: 'working', at: old, turnId: 'interrupted' },
    }))
    ptyManager.setCodexLifecycle(p.id, 'idle', { event: 'Stop' })
    {
      const brief = ptyManager.queueInput(p.id, 'BRIEF-630 restarted')
      await tick(6000)
      expect(p.typed('BRIEF-630 restarted')).toHaveLength(1)
      await expect(brief.delivery).resolves.toMatchObject({ typed: true, submitted: true })
    }
  })

  it('RED on de232493: a brief to a working Codex waits for the turn to end, then is typed once and taken', async () => {
    const p = await codexPane()
    ptyManager.setCodexLifecycle(p.id, 'working', { event: 'UserPromptSubmit' })
    await tick(1000)
    const brief = ptyManager.queueInput(p.id, 'BRIEF-595 working')
    await expect(brief.decided).resolves.toMatchObject({ parked: true, reason: CODEX_WORKING_HOLD })
    await tick(60_000)
    expect(p.typed('BRIEF-595 working'), 'never typed into the running turn').toHaveLength(0)
    expect(ptyManager.getInboxSnapshot()[p.id]).toMatchObject({ count: 1, reason: CODEX_WORKING_HOLD })
    expect(ptyManager.getInboxSnapshot()[p.id]?.redeliverAt, 'no countdown: it goes when the turn ends').toBeUndefined()
    ptyManager.setCodexLifecycle(p.id, 'idle', { event: 'Stop' })
    await tick(5000)
    expect(p.typed('BRIEF-595 working')).toHaveLength(1)
    await expect(brief.delivery).resolves.toMatchObject({ typed: true, submitted: true })
    expect(notices).toEqual([])
  })

  it('RED on de232493: a Codex showing an approval is never typed into, not even on a click', async () => {
    const p = await codexPane()
    ptyManager.setCodexLifecycle(p.id, 'blocked', { event: 'PermissionRequest' })
    await tick(1000)
    const brief = ptyManager.queueInput(p.id, 'BRIEF-595 blocked')
    await expect(brief.decided).resolves.toMatchObject({ parked: true, reason: CODEX_BLOCKED_HOLD })
    expect(await click(p.id)).toMatchObject({ outcome: 'held', dialog: 'answer a prompt' })
    await tick(30_000)
    expect(p.typed('BRIEF-595 blocked')).toHaveLength(0)
    ptyManager.setCodexLifecycle(p.id, 'idle', { event: 'Stop' })
    await tick(5000)
    expect(p.typed('BRIEF-595 blocked'), 'answered: it goes').toHaveLength(1)
  })

  it('RED on de232493: a pane restored onto Codex\'s session picker holds its brief until a conversation is bound', async () => {
    const p = await codexPane('codex resume')
    const brief = ptyManager.queueInput(p.id, 'BRIEF-595 picker')
    await expect(brief.decided).resolves.toMatchObject({ parked: true, reason: CODEX_PICKER_HOLD })
    expect(await click(p.id)).toMatchObject({ outcome: 'held', dialog: 'Codex session picker' })
    await tick(30_000)
    expect(p.typed('BRIEF-595 picker'), 'never typed into the picker (195cae2b, 7 Nov 11:48Z)').toHaveLength(0)
    leaf.codexSessionId = '019a5f00-0000-7000-8000-000000000595' // the human picked one: Codex bound it
    await tick(5000)
    expect(p.typed('BRIEF-595 picker')).toHaveLength(1)
  })

  it('a resume of a named conversation is not the picker', async () => {
    const p = await codexPane('codex resume 019a5f00-0000-7000-8000-000000000595')
    const brief = ptyManager.queueInput(p.id, 'BRIEF-595 named')
    await tick(5000)
    expect(p.typed('BRIEF-595 named')).toHaveLength(1)
    await expect(brief.delivery).resolves.toMatchObject({ submitted: true })
  })

  it('hook state idle but the rollout shows a running turn: nothing typed, re-parked; typed once the rollout is idle', async () => {
    const p = await codexPane()
    leaf.codexSessionId = '019a5f00-0000-7000-8000-00000000r011'
    const turnState = { state: 'working' as 'working' | 'idle' }
    vi.mocked(readAgentLastMessage).mockImplementation(async () => ({ found: true, conversationId: leaf.codexSessionId, codexTurn: { state: turnState.state } }) as never)
    const brief = ptyManager.queueInput(p.id, 'BRIEF-595 race')
    await tick(10_000)
    expect(p.typed('BRIEF-595 race'), 'Workspace never types into a running turn on its own').toHaveLength(0)
    expect(ptyManager.getInboxSnapshot()[p.id]).toMatchObject({ reason: CODEX_WORKING_HOLD })
    turnState.state = 'idle'
    ptyManager.setCodexLifecycle(p.id, 'idle', { event: 'Stop' })
    await tick(10_000)
    expect(p.typed('BRIEF-595 race')).toHaveLength(1)
    await expect(brief.delivery).resolves.toMatchObject({ typed: true })
  })

  it('messages queued during a turn drain in order, one per Codex turn, once it is idle', async () => {
    const p = await codexPane()
    ptyManager.setCodexLifecycle(p.id, 'working', { event: 'UserPromptSubmit' })
    await tick(1000)
    for (const n of ['one', 'two', 'three']) void ptyManager.queueInput(p.id, `BRIEF-595 ${n}`).decided
    await tick(30_000)
    expect(p.typed('BRIEF-595')).toHaveLength(0)
    ptyManager.setCodexLifecycle(p.id, 'idle', { event: 'Stop' })
    await tick(5000)
    expect(p.typed('BRIEF-595').map(w => w.match(/BRIEF-595 (\w+)/)?.[1])).toEqual(['one'])
    await turn(p.id)
    expect(p.typed('BRIEF-595').map(w => w.match(/BRIEF-595 (\w+)/)?.[1])).toEqual(['one', 'two'])
    await turn(p.id)
    expect(p.typed('BRIEF-595').map(w => w.match(/BRIEF-595 (\w+)/)?.[1])).toEqual(['one', 'two', 'three'])
  })

  it('the human\'s own click still types into a working Codex (Codex holds it until the turn ends)', async () => {
    const p = await codexPane()
    ptyManager.setCodexLifecycle(p.id, 'working', { event: 'UserPromptSubmit' })
    await tick(1000)
    const brief = ptyManager.queueInput(p.id, 'BRIEF-595 click')
    await brief.decided
    await click(p.id)
    await tick(3000)
    expect(p.typed('BRIEF-595 click')).toHaveLength(1)
    await expect(brief.delivery).resolves.toMatchObject({ typed: true, queuedForAgent: true })
  })
})

describe('595 r2 (review) · the turn state is read again in the tick of the paste', () => {
  it('RED on e4ee7941: a turn that starts during receipt setup re-parks the brief untyped; it goes when that turn ends', async () => {
    const p = await codexPane()
    vi.mocked(watchCodexLaunchReceipt).mockImplementationOnce(async () => {
      ptyManager.setCodexLifecycle(p.id, 'working', { event: 'UserPromptSubmit' })
      return receipt() as never
    })
    const brief = ptyManager.queueInput(p.id, 'REVIEW-595 race')
    await tick(10_000)
    expect(p.typed('REVIEW-595 race')).toHaveLength(0)
    expect(ptyManager.getInboxSnapshot()[p.id]).toMatchObject({ count: 1, reason: CODEX_WORKING_HOLD })
    ptyManager.setCodexLifecycle(p.id, 'idle', { event: 'Stop' })
    await tick(5000)
    expect(p.typed('REVIEW-595 race')).toHaveLength(1)
    await expect(brief.delivery).resolves.toMatchObject({ submitted: true })
  })

  it('a turn that starts during the last readiness wait (the final await before the paste) re-parks it too', async () => {
    const p = await codexPane()
    let armed = false
    vi.mocked(watchCodexLaunchReceipt).mockImplementationOnce(async () => { armed = true; return receipt() as never })
    // The readiness loop's composer check is its last await before the paste (for Codex it reads nothing, but it yields).
    const composerCheck = internal.claudeComposerBlock.bind(internal)
    const spy = vi.spyOn(internal, 'claudeComposerBlock').mockImplementation(async (...args: unknown[]) => {
      const answer = await composerCheck(...args)
      if (armed) { armed = false; ptyManager.setCodexLifecycle(p.id, 'working', { event: 'UserPromptSubmit' }) }
      return answer
    })
    void ptyManager.queueInput(p.id, 'REVIEW-595 late').decided
    await tick(10_000)
    expect(p.typed('REVIEW-595 late')).toHaveLength(0)
    ptyManager.setCodexLifecycle(p.id, 'idle', { event: 'Stop' })
    await tick(5000)
    expect(p.typed('REVIEW-595 late')).toHaveLength(1)
    spy.mockRestore()
  })

  it('an approval that comes up during receipt setup is never typed into, not even on the human\'s click', async () => {
    const p = await codexPane()
    ptyManager.setCodexLifecycle(p.id, 'working', { event: 'UserPromptSubmit' })
    await tick(1000)
    void ptyManager.queueInput(p.id, 'REVIEW-595 approval').decided
    vi.mocked(watchCodexLaunchReceipt).mockImplementationOnce(async () => {
      ptyManager.setCodexLifecycle(p.id, 'blocked', { event: 'PermissionRequest' })
      return receipt() as never
    })
    await click(p.id) // the human pushes it into the working turn; an approval appears meanwhile
    await tick(10_000)
    expect(p.typed('REVIEW-595 approval')).toHaveLength(0)
  })
})

describe('595 · a human draft in a Codex composer: one click, two ways on, never typed beside it', () => {
  async function withDraft() {
    const p = await codexPane()
    ptyManager.write(p.id, 'my own half-written line')
    const brief = ptyManager.queueInput(p.id, 'BRIEF-595 draft')
    await brief.decided
    return { ...p, brief }
  }

  it('RED on de232493: a plain Deliver now offers the choice and types nothing (it used to insert beside the draft)', async () => {
    const p = await withDraft()
    expect(await click(p.id)).toMatchObject({ outcome: 'held', draftChoice: true })
    await tick(5000)
    expect(p.typed('BRIEF-595 draft')).toHaveLength(0)
  })

  it('a working Codex with a draft: the click still never types beside it (672b: and asks nothing until the turn ends)', async () => {
    const p = await withDraft()
    ptyManager.setCodexLifecycle(p.id, 'working', { event: 'UserPromptSubmit' })
    await tick(1000)
    ptyManager.write(p.id, ' more') // still writing during the turn
    // 672b (founder, 25 Nov): mid-turn the chip asks nothing; the click is held without the draft choice.
    const midTurn = await click(p.id)
    expect(midTurn).toMatchObject({ outcome: 'held' })
    expect((midTurn as { draftChoice?: boolean }).draftChoice).toBeUndefined()
    expect(ptyManager.getInboxSnapshot()[p.id]?.draft).toBeFalsy()
    await tick(5000)
    expect(p.typed('BRIEF-595 draft')).toHaveLength(0)
    // The turn ends with the draft still there: now the choice is offered, and still nothing is typed beside it.
    ptyManager.setCodexLifecycle(p.id, 'idle', { event: 'Stop' })
    await tick(1000)
    expect(await click(p.id)).toMatchObject({ outcome: 'held', draftChoice: true })
    await tick(5000)
    expect(p.typed('BRIEF-595 draft')).toHaveLength(0)
  })

  it('"Send my draft first": the human\'s Enter is pressed for them, then the message follows after that turn', async () => {
    const p = await withDraft()
    const before = p.enters()
    expect(await click(p.id, 'send-draft')).toMatchObject({ outcome: 'busy' })
    expect(p.enters(), 'one Enter: the human\'s own send').toBe(before + 1)
    expect(p.typed('BRIEF-595 draft')).toHaveLength(0)
    // Codex takes the human's line: its prompt hook, its turn, its end.
    ptyManager.setCodexLifecycle(p.id, 'working', { event: 'UserPromptSubmit' })
    await tick(10_000)
    expect(p.typed('BRIEF-595 draft'), 'not into the human\'s turn').toHaveLength(0)
    ptyManager.setCodexLifecycle(p.id, 'idle', { event: 'Stop' })
    await tick(5000)
    expect(p.typed('BRIEF-595 draft')).toHaveLength(1)
    await expect(p.brief.delivery).resolves.toMatchObject({ submitted: true })
  })

  it('"Send my draft first" never presses Enter under an approval', async () => {
    const p = await withDraft()
    ptyManager.setCodexLifecycle(p.id, 'blocked', { event: 'PermissionRequest' })
    await tick(1000)
    const before = p.enters()
    expect(await click(p.id, 'send-draft')).toMatchObject({ outcome: 'held', reason: expect.stringContaining('answer it first') })
    expect(p.enters()).toBe(before)
  })

  it('"Keep my draft, deliver after it": nothing typed, nothing more to click; it goes after the human sends', async () => {
    const p = await withDraft()
    expect(await click(p.id, 'after-draft')).toMatchObject({ outcome: 'held', reason: AFTER_DRAFT_HOLD, afterDraft: true })
    expect(ptyManager.getInboxSnapshot()[p.id]).toMatchObject({ afterDraft: true, draft: true })
    await tick(10 * 60_000)
    expect(p.typed('BRIEF-595 draft')).toHaveLength(0)
    ptyManager.write(p.id, '\r') // the human sends it
    ptyManager.setCodexLifecycle(p.id, 'working', { event: 'UserPromptSubmit' }); await tick(5000)
    ptyManager.setCodexLifecycle(p.id, 'idle', { event: 'Stop' }); await tick(5000)
    expect(p.typed('BRIEF-595 draft')).toHaveLength(1)
    expect(ptyManager.getInboxSnapshot()[p.id]).toBeUndefined()
  })
})

it.each(['empty', 'draft', 'working'] as const)('641: revalidating task_complete after a repaint, composer=%s', async state => {
  const p = await codexPane()
  leaf.codexSessionId = 'conversation-641'
  ptyManager.setCodexLifecycle(p.id, 'working', { event: 'UserPromptSubmit' })
  const start = Date.now()
  await tick(1000)
  const end = Date.now()
  vi.mocked(readAgentLastMessage).mockResolvedValue({
    found: true, conversationId: leaf.codexSessionId, text: 'done', timestamp: end,
    turnStartedAt: start, turnEnded: true, fromCurrentTurn: true, truncated: false, totalChars: 4,
    codexTurn: { state: 'idle', at: end, turnId: 't641' },
  })
  internal.refreshCodexTurnEvidence(Date.now(), p.id)
  await tick(500)
  // The final TUI repaint follows task_complete; the Stop hook never arrives.
  p.out('\x1b[2J\x1b[10;1H› \x1b[2mAsk Codex to do anything\x1b[22m\x1b[10;3H')
  if (state === 'draft') { ptyManager.write(p.id, 'human text'); p.out('human text') }
  if (state === 'working') p.out('\x1b[8;1H• Working (esc to interrupt)\x1b[10;3H')
  const brief = ptyManager.queueInput(p.id, 'BRIEF-641 after complete')
  await tick(7000)
  internal.refreshCodexTurnEvidence(Date.now(), p.id)
  await tick(6000)
  expect(p.typed('BRIEF-641 after complete')).toHaveLength(state === 'empty' ? 1 : 0)
  if (state === 'empty') await expect(brief.delivery).resolves.toMatchObject({ typed: true, submitted: true })
})

it.each([false, true])('641: a receipt in a completed rollout releases an unobserved serial claim; human draft=%s', async draft => {
  const p = await codexPane()
  leaf.codexSessionId = 'receipt-641'
  const dispatch = Date.now() - 120_000
  internal.draftInbox.restoreSerial(p.id, { id: 'old641', text: 'EARLIER-641', createdAt: dispatch, dispatchedAt: dispatch })
  const { extractCodexLastMessage } = await import('./agent-last-message')
  const rows = [
    { type: 'response_item', timestamp: new Date(dispatch + 100).toISOString(), payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'EARLIER-641' }] } },
    { type: 'event_msg', timestamp: new Date(Date.now() - 100).toISOString(), payload: { type: 'task_complete', turn_id: 'receipt-turn', last_agent_message: 'done' } },
  ]
  vi.mocked(readAgentLastMessage).mockResolvedValue({ ...extractCodexLastMessage(rows.map(r => JSON.stringify(r)), true), found: true, conversationId: leaf.codexSessionId, truncated: false, totalChars: 4 })
  if (draft) ptyManager.write(p.id, 'human draft')
  const brief = ptyManager.queueInput(p.id, 'NEXT-641')
  await brief.decided
  internal.refreshCodexTurnEvidence(Date.now(), p.id)
  await tick(6000)
  expect(p.typed('NEXT-641')).toHaveLength(draft ? 0 : 1)
  expect(internal.draftInbox.serialOutstanding.get(p.id)?.id).not.toBe('old641')
  if (!draft) await expect(brief.delivery).resolves.toMatchObject({ typed: true, submitted: true })
})
