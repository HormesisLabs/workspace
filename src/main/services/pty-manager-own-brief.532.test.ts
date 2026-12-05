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
vi.mock('./tab-store', () => ({ tabStore: { findPaneBySessionId: () => ({ leaf: { cwd: '/test' } }), listActiveAgentPanes: () => [] } }))
import { watchCodexLaunchReceipt } from './codex-launch-receipt'
import { ptyManager, CODEX_START_HOLD_MS } from './pty-manager'

import { OWN_BRIEF_PENDING, UNSUBMITTED_HOLD } from './draft-inbox'

// 532 item 8: the REAL queueInput → typeSubmit → serial claim path (the 445 harness: a fake node-pty, Codex's recorded
// screen bytes). A brief typed into a busy Codex whose Enter does not take is Workspace's own text: sent by Workspace
// when the turn ends, never when anything reached the composer since.
const internal = ptyManager as any
const ids: string[] = []
const confirm = vi.fn()
const tick = (ms = 2500) => vi.advanceTimersByTimeAsync(ms)
function ownership(owned: boolean) {
  vi.mocked(agentForegroundObservation).mockImplementation(async () => ({ owned, takenAt: Date.now() }))
  vi.mocked(agentResidencyObservation).mockImplementation(async () => ({ state: owned ? 'present' : 'absent', shellForeground: !owned, takenAt: Date.now() }))
}
const receipt = (over: Record<string, unknown> = {}) => ({ confirm, retryAllowed: true, setTypedAt() {}, dispose() {}, ...over })
const saved = new Map<string, any>()
const notices: string[] = []
beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(new Date('2026-10-29T13:20:00Z'))
  ownership(true)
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

const BANNER = '\x1b[?2004h\x1b[1;1H>_ OpenAI Codex (v0.159.2)\x1b[3;3Hloading\x1b[36;1H› Ask Codex to do anything'
const STARTED = '\x1b]0;HormesisWorkspace\x07\x1b[23;3HGPT-6-Astra default · ~/Work/rig'

async function busyCodexWithTypedBrief() {
  const id = ptyManager.create({ cwd: process.cwd(), kind: 'codex', autoCommand: 'codex --approve-for-me' }); ids.push(id)
  const pty = ptyInstances.at(-1)!
  const out = (s: string) => pty.onData.mock.calls[0][0](s)
  out('\x1b]133;A\x07')
  await tick(500); out(BANNER); out(STARTED); await tick(3000)
  const writes = () => pty.write.mock.calls.map(c => String(c[0]))
  const typed = (text: string) => writes().filter(w => w.includes(text))
  const enters = () => writes().filter(w => w === '\r').length
  // Codex is in a turn (the agent (2), a0c388ab, 29 Oct): its Enter queues, or here does not take at all.
  ptyManager.setCodexLifecycle(id, 'working', { event: 'UserPromptSubmit' })
  await tick(1000)
  const one = ptyManager.queueInput(id, 'BRIEF-532 one')
  await tick(3000)
  // 595: Workspace never types into a running Codex turn on its own any more; the human's click still does (Codex holds
  // it), which is how a brief now reaches this state.
  expect(typed('BRIEF-532 one')).toHaveLength(0)
  const click = ptyManager.deliverInboxChecked(id)
  await tick(3000)
  await click
  await expect(one.delivery).resolves.toMatchObject({ typed: true, submitted: false, queuedForAgent: true })
  const two = ptyManager.queueInput(id, 'BRIEF-532 two'); await two.decided
  await tick(2000)
  return { id, out, typed, enters, two }
}

describe('532 item 8 · a brief typed into a busy Codex whose submit did not take', () => {
  it('RED on 326: Workspace sends it itself once the turn ends, and the next brief follows', async () => {
    const p = await busyCodexWithTypedBrief()
    expect(p.typed('BRIEF-532 one')).toHaveLength(1)
    expect(ptyManager.getInboxItems(p.id)[0]?.reason, 'the queue waits on Workspace, not on a founder click').toBe(OWN_BRIEF_PENDING)
    const before = p.enters()
    await tick(10_000)
    expect(p.enters(), 'never an Enter while the turn runs').toBe(before)
    ptyManager.setCodexLifecycle(p.id, 'idle', { event: 'Stop' })
    await tick(5000)
    expect(p.enters(), 'one Enter of its own after the turn ended').toBe(before + 1)
    expect(p.typed('BRIEF-532 one'), 'never typed twice').toHaveLength(1)
    expect(p.typed('BRIEF-532 two'), 'the next waits for that turn to end').toHaveLength(0)
    // Codex takes it: its turn starts and ends; the next brief goes.
    ptyManager.setCodexLifecycle(p.id, 'working', { event: 'UserPromptSubmit' })
    await tick(1000)
    ptyManager.setCodexLifecycle(p.id, 'idle', { event: 'Stop' })
    await tick(5000)
    expect(p.typed('BRIEF-532 two')).toHaveLength(1)
    expect(notices).toEqual([])
    await tick(30_000)
    expect(p.enters(), 'and no further Enter of its own').toBeLessThanOrEqual(before + 2)
  })

  it('a human key in the pane since the typing: it parks for the human and Workspace presses nothing', async () => {
    const p = await busyCodexWithTypedBrief()
    ptyManager.write(p.id, 'x')
    const before = p.enters()
    ptyManager.setCodexLifecycle(p.id, 'idle', { event: 'Stop' })
    await tick(30_000)
    expect(p.enters()).toBe(before)
    expect(p.typed('BRIEF-532 two')).toHaveLength(0)
    expect(ptyManager.getInboxItems(p.id)[0]?.reason.startsWith(UNSUBMITTED_HOLD)).toBe(true)
    expect(notices).toHaveLength(1)
    expect(notices[0]).toMatch(/^BRIEF-532 one: brief was typed but not submitted, and someone typed/)
  })

  it('a focus report from the terminal is not an edit', async () => {
    const p = await busyCodexWithTypedBrief()
    ptyManager.write(p.id, '\x1b[I')
    const before = p.enters()
    ptyManager.setCodexLifecycle(p.id, 'idle', { event: 'Stop' })
    await tick(5000)
    expect(p.enters()).toBe(before + 1)
  })

  it('an Enter Codex never takes is reported once and never pressed again', async () => {
    const p = await busyCodexWithTypedBrief()
    confirm.mockImplementation((_t: string, o?: { timeoutMs?: number }) => new Promise(r => setTimeout(() => r({ status: 'unconfirmed' }), o?.timeoutMs ?? 0)))
    const before = p.enters()
    ptyManager.setCodexLifecycle(p.id, 'idle', { event: 'Stop' })
    await tick(60_000)
    expect(p.enters()).toBe(before + 1)
    expect(notices).toHaveLength(1)
    expect(notices[0]).toMatch(/Codex showed no sign of taking it/)
    expect(p.typed('BRIEF-532 two')).toHaveLength(0)
  })
})

describe('532 item 7 · a brief for a Codex still starting waits in the inbox, bounded, and never blocks the queue', () => {
  function starting() {
    const id = ptyManager.create({ cwd: process.cwd(), kind: 'codex', autoCommand: 'codex --approve-for-me' }); ids.push(id)
    const pty = ptyInstances.at(-1)!
    const out = (s: string) => pty.onData.mock.calls[0][0](s)
    out('\x1b]133;A\x07')
    const typed = (text: string) => pty.write.mock.calls.map(c => String(c[0])).filter(w => w.includes(text))
    return { id, out, typed }
  }

  it('RED on 326: parked (not a 504) while the banner is up past the 60 s gate, typed once Codex has started', async () => {
    const p = starting()
    await tick(500); p.out(BANNER); await tick(1000)
    const brief = ptyManager.queueInput(p.id, 'BRIEF-532 starting')
    let failed: unknown = null
    void brief.delivery.catch(e => { failed = e })
    await expect(brief.decided).resolves.toMatchObject({ parked: true, reason: expect.stringContaining("Codex is still on its start screen:") })
    await tick(90_000)
    expect(failed, 'not failed after the gate\'s 60 s').toBeNull()
    expect(p.typed('BRIEF-532 starting')).toHaveLength(0)
    p.out(STARTED)
    await tick(5000)
    expect(p.typed('BRIEF-532 starting')).toHaveLength(1)
    await expect(brief.delivery).resolves.toMatchObject({ submitted: true })
    // 722c: the PTY told the inbox the bytes went out, so this turn may now be consumed without a receipt.
    const box = internal.draftInbox
    expect(box.typedClaims.has(box.serialOutstanding.get(p.id))).toBe(true)
  })

  it('a start that never finishes fails the brief to its sender after the bound, and the next brief is not held behind it', async () => {
    const p = starting()
    await tick(500); p.out(BANNER); await tick(1000)
    const first = ptyManager.queueInput(p.id, 'BRIEF-532 never')
    const outcome = first.delivery.then(() => 'delivered', (e: Error) => e.message)
    await tick(CODEX_START_HOLD_MS + 70_000)
    await expect(outcome).resolves.toMatch(/still on its start screen/)
    const second = ptyManager.queueInput(p.id, 'BRIEF-532 next')
    void second.delivery.catch(() => {})
    p.out(STARTED)
    await tick(5000)
    expect(p.typed('BRIEF-532 next'), 'not parked behind the failed brief').toHaveLength(1)
  })
})

it('X2 a newer running rollout observed during foreground lookup must stop the automatic Enter',async()=>{
 const p=await busyCodexWithTypedBrief();
 ptyManager.setCodexLifecycle(p.id,'idle',{event:'Stop'});
 // Advance only the wall clock: invoke the same production submit port without the sweep racing this probe.
 vi.setSystemTime(Date.now()+4000);
 const s=internal.sessions.get(p.id); const before=p.enters();let reads=0;
 const fg=vi.spyOn(internal,'agentOwnsPaneForeground').mockImplementation(async()=>{
  if(++reads===2){s.codexTurnEvidence={state:'working',at:Date.now(),startedAt:Date.now(),checkedAt:Date.now(),conversationId:undefined,generation:s.residentGeneration};expect(internal.codexStateOf(s,Date.now())).toBe('working');}
  return true;
 });
 try {
  const action=internal.submitOwnCodexBrief(p.id,{text:'BRIEF-532 one'});
  await tick(100);
  await action;
  expect(p.enters(),'never submit while a newer Codex turn is running').toBe(before);
 }finally{fg.mockRestore()}
});

it.each(['x','\x1b[200~human paste\x1b[201~'])('X3 a human edit during final foreground lookup is refused: %j',async key=>{
 const p=await busyCodexWithTypedBrief();ptyManager.setCodexLifecycle(p.id,'idle',{event:'Stop'});vi.setSystemTime(Date.now()+4000);
 const before=p.enters();let reads=0;
 const fg=vi.spyOn(internal,'agentOwnsPaneForeground').mockImplementation(async()=>{if(++reads===2)ptyManager.write(p.id,key);return true});
 try{const action=internal.submitOwnCodexBrief(p.id,{text:'BRIEF-532 one'});await tick(100);await action;expect(p.enters()).toBe(before)}finally{fg.mockRestore()}
});

// 540: first prompt has no Stop/task_complete, so a deferred first Enter must not wait for one.
async function freshHeldBrief() {
  const id = ptyManager.create({ cwd: process.cwd(), kind: 'codex', autoCommand: 'codex --approve-for-me' }); ids.push(id)
  const pty = ptyInstances.at(-1)!
  const out = (text: string) => pty.onData.mock.calls[0][0](text)
  out('\x1b]133;A\x07')
  await tick(500); out(BANNER); out(STARTED); await tick(3000)
  const s = internal.sessions.get(id)
  const enters = () => pty.write.mock.calls.filter(c => c[0] === '\r').length
  const before = enters()
  pty.write.mockImplementation((text: string) => {
    if (text.includes('FIRST-540')) s.dialog = { current: { label: 'transient prompt' } }
  })
  const brief = ptyManager.queueInput(id, 'FIRST-540', { interactionId: 'first-540' })
  await tick(3000)
  await expect(brief.delivery).resolves.toMatchObject({ typed: true, submitted: false, enterWithheld: 'dialog' })
  expect(enters()).toBe(before)
  expect(s.turnSeenAt).toBeUndefined()
  expect(s.codexPromptHookAt).toBeUndefined()
  s.dialog = undefined
  return { id, s, pty, out, enters, before }
}

it('540: submits an untouched first brief once without any prior turn', async () => {
  const { enters, before, pty } = await freshHeldBrief()
  await tick(8000)
  expect(enters(), 'first prompt does not need a completed turn').toBe(before + 1)
  await tick(8000)
  expect(enters(), 'one Enter per owned record').toBe(before + 1)
  expect(pty.write.mock.calls.filter(c => String(c[0]).includes('FIRST-540'))).toHaveLength(1)
})

it.each(['human-key', 'human-stamp', 'resume', 'starting', 'exited', 'turn', 'pre-tool', 'auto-allowed', 'prior-rollout', 'foreground', 'dialog', 'withdrawn'])(
  '540: first-prompt recovery refuses %s', async reason => {
    const p = await freshHeldBrief()
    if (reason === 'human-key') ptyManager.write(p.id, 'human edit')
    if (reason === 'human-stamp') p.s.lastHumanActedAt = Date.now()
    if (reason === 'resume') p.s.launchIsResume = true
    if (reason === 'starting') p.s.codexBoot.phase = 'starting'
    if (reason === 'exited') p.s.codexBoot.exited = true
    if (reason === 'turn') ptyManager.setCodexLifecycle(p.id, 'working', { event: 'UserPromptSubmit' })
    if (reason === 'pre-tool') ptyManager.setCodexLifecycle(p.id, 'working', { event: 'PreToolUse' })
    if (reason === 'auto-allowed') ptyManager.setCodexLifecycle(p.id, 'working', { event: 'PermissionAutoAllowed' })
    if (reason === 'prior-rollout') { p.s.codexTurnObserved = true; p.s.codexTurnEvidence = undefined }
    if (reason === 'foreground') ownership(false)
    if (reason === 'dialog') p.s.dialog = { current: { label: 'permission' } }
    if (reason === 'withdrawn') internal.serialInboxPersistence.isWithdrawn = () => true
    await tick(8000)
    expect(p.enters()).toBe(p.before)
  },
)

it.each(['withdrawn', 'human', 'turn', 'pre-tool', 'dialog'])('540: %s during the final foreground lookup cancels Enter', async reason => {
  const p = await freshHeldBrief()
  let withdrawn = false, reads = 0
  internal.serialInboxPersistence.isWithdrawn = () => withdrawn
  vi.setSystemTime(Date.now() + 4000)
  const fg = vi.spyOn(internal, 'agentOwnsPaneForeground').mockImplementation(async () => {
    if (++reads === 2) {
      if (reason === 'withdrawn') withdrawn = true
      if (reason === 'human') ptyManager.write(p.id, 'edited')
      if (reason === 'turn') ptyManager.setCodexLifecycle(p.id, 'working', { event: 'UserPromptSubmit' })
      if (reason === 'pre-tool') ptyManager.setCodexLifecycle(p.id, 'working', { event: 'PreToolUse' })
      if (reason === 'dialog') p.s.dialog = { current: { label: 'permission' } }
    }
    return true
  })
  try {
    await internal.submitOwnCodexBrief(p.id, { text: 'FIRST-540', interactionId: 'first-540' })
    expect(reads).toBe(2)
    expect(p.enters()).toBe(p.before)
  } finally { fg.mockRestore() }
})

// 538 / 327 review: cancellation can land during the last foreground lookup.
it('withdrawn after typing but before its own Enter: never submits the cancelled brief', async () => {
  const p = await busyCodexWithTypedBrief()
  ptyManager.setCodexLifecycle(p.id, 'idle', { event: 'Stop' })
  vi.setSystemTime(Date.now() + 4000)
  let withdrawn = false
  const port = internal.serialInboxPersistence
  port.isWithdrawn = (id: string) => id === 'cancelled-brief' && withdrawn
  const before = p.enters()
  let reads = 0
  const foreground = vi.spyOn(internal, 'agentOwnsPaneForeground').mockImplementation(async () => {
    if (++reads === 2) withdrawn = true
    return true
  })
  try {
    const action = internal.submitOwnCodexBrief(p.id, { text: 'BRIEF-532 one', interactionId: 'cancelled-brief' })
    await tick(100)
    await action
    expect(withdrawn).toBe(true)
    expect(p.enters(), 'a withdrawn receipt forbids the deferred Enter').toBe(before)
  } finally { foreground.mockRestore() }
})
