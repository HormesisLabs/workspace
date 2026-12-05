import { it, expect, vi, beforeEach, afterEach, describe } from 'vitest'
// 445 (PM rulings 1–3, 20 Oct): Codex 0.159.2 can fail its own start ("account/read failed during TUI bootstrap …
// workspace routing discovery timed out") about 16 s in and exit; what was typed during "Waiting for startup" is lost
// ("Unsent draft"). The same REAL create() → onData → launch watch → gate path as martin-retry.437, against a fake
// node-pty; Codex's screen is the bytes the rig recorded (tmp/next191/445-codex-resume/evidence/).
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
import { ptyManager } from './pty-manager'

const internal = ptyManager as any
const ids: string[] = []
const confirm = vi.fn()
const tick = (ms = 2500) => vi.advanceTimersByTimeAsync(ms)
function ownership(owned: boolean) {
  vi.mocked(agentForegroundObservation).mockImplementation(async () => ({ owned, takenAt: Date.now() }))
  vi.mocked(agentResidencyObservation).mockImplementation(async () => ({ state: owned ? 'present' : 'absent', shellForeground: !owned, takenAt: Date.now() }))
}
const receipt = (over: Record<string, unknown> = {}) => ({ confirm, retryAllowed: true, setTypedAt() {}, dispose() {}, ...over })
beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(new Date('2026-10-20T13:46:00Z'))
  ownership(true)
  vi.mocked(readAgentLastMessage).mockResolvedValue({ found: false, conversationId: null, reason: 'fixture' } as never)
  confirm.mockReset(); confirm.mockResolvedValue({ status: 'confirmed' })
  vi.mocked(watchCodexLaunchReceipt).mockResolvedValue(receipt() as never)
})
afterEach(async () => {
  ids.splice(0).forEach(id => ptyManager.kill(id)); await internal.draftInbox.failAll('test over', 0)
  ptyManager.setCodexStartFailedListener?.(null)
  internal.setCodexStartWaitingListener?.(null)
  vi.useRealTimers(); vi.clearAllMocks()
})

// What Codex 0.159.2 drew in the rig: its TUI takes the terminal (paste mode on) with the startup banner up …
// 672b r4: the placeholder is FAINT with the cursor right after `› ` (measured on Codex 0.166/0.172); the last-moment
// screen check reads a composer row in normal ink as text and writes nothing.
const BANNER = '\x1b[?2004h\x1b[1;1H>_ OpenAI Codex (v0.159.2)\x1b[3;3Hloading\x1b[36;1H› \x1b[2mAsk Codex to do anything\x1b[22m\x1b[36;3H'
// … and, when its start is done, sets the terminal title, then draws the model footer.
const STARTED = '\x1b]0;HormesisWorkspace\x07\x1b[23;3HGPT-6-Astra default · ~/Work/rig\x1b[36;3H' // r4: cursor back on the composer
const BOOT_ERROR = 'Error: account/read failed during TUI bootstrap: account/read failed: workspace routing discovery timed out (code -32603)'

function launch(command: string) {
  const id = ptyManager.create({ cwd: process.cwd(), kind: 'codex', autoCommand: command }); ids.push(id)
  const pty = ptyInstances.at(-1)!
  const out = (s: string) => pty.onData.mock.calls[0][0](s)
  out('\x1b]133;A\x07')
  const writes = () => pty.write.mock.calls.map(c => String(c[0]))
  return {
    id, out, s: internal.sessions.get(id),
    launches: () => writes().filter(w => w.includes('--approve-for-me')),
    typed: (text: string) => writes().filter(w => w.includes(text)),
  }
}
type Pane = ReturnType<typeof launch>

it('561b: a quiet startup screen raises one redacted notice at 90 seconds and keeps input held', async () => {
  const waiting = vi.fn()
  internal.setCodexStartWaitingListener?.(waiting)
  const p = launch('codex --approve-for-me')
  await tick(500)
  p.out('\x1b[?2004h\x1b[2J\x1b[Hloading\r\nMade-up startup choice\r\nToken: sk-test-123456789012345678901234567890')
  await tick(88_000)
  expect(waiting).not.toHaveBeenCalled()
  await tick(2000)
  expect(waiting).toHaveBeenCalledTimes(1)
  expect(waiting.mock.calls[0][0]).toMatchObject({ sessionId: p.id, text: expect.stringContaining('Made-up startup choice') })
  expect(JSON.stringify(waiting.mock.calls)).not.toContain('sk-test-')
  expect(internal.inboxQuickHold(p.id).reason).toContain('Codex is still on its start screen: loading')
  const queued = ptyManager.queueInput(p.id, 'BRIEF-561b unknown prompt')
  void queued.delivery.catch(() => {})
  await expect(queued.decided).resolves.toMatchObject({ parked: true, reason: expect.stringContaining('still on its start screen: loading') })
  await tick(15_000)
  expect(waiting).toHaveBeenCalledTimes(1)
  expect(p.typed('BRIEF-561b unknown prompt')).toHaveLength(0)
  expect(p.launches()).toHaveLength(1)
  p.out(STARTED)
  await tick(1000)
  expect(waiting).toHaveBeenLastCalledWith({ sessionId: p.id, text: null })
})

it.each(['ready', 'hook', 'exit', 'kill'])('561b: no stale startup notice after %s before 90 seconds', async end => {
  const waiting = vi.fn()
  internal.setCodexStartWaitingListener(waiting)
  const p = launch('codex --approve-for-me')
  await tick(500); p.out(BANNER); await tick(1000)
  if (end === 'ready') p.out(STARTED)
  if (end === 'hook') ptyManager.setCodexLifecycle(p.id, 'idle', { event: 'Interrupt' })
  if (end === 'exit') { ptyManager.write(p.id, 'x'); die(p, 'bye') }
  if (end === 'kill') ptyManager.kill(p.id)
  await tick(95_000)
  expect(waiting).not.toHaveBeenCalled()
})
/** Codex exits to the shell: what it printed last, then the shim's exit and prompt marks. */
function die(p: Pane, printed: string, code = 1) {
  ownership(false)
  p.out(`\r\n${printed}\r\n\x1b]133;D;${code}\x07\x1b]133;A\x07$ `)
}
async function bootsAgain(p: Pane) { ownership(true); p.out(BANNER); await tick(1000) }

describe('445 rule 1: a Codex start that dies is relaunched (3 s, 10 s), only before a human key', () => {
  it('a fresh Codex that dies in its bootstrap is relaunched twice with backoff, then reported with its error line', async () => {
    const failed: Array<Record<string, unknown>> = []
    ptyManager.setCodexStartFailedListener(f => failed.push(f))
    const p = launch('codex --approve-for-me')
    await tick(500); p.out(BANNER); await tick(3000)
    expect(p.launches()).toHaveLength(1)
    die(p, BOOT_ERROR)
    await tick(2000)
    expect(p.launches(), 'not before the 3 s backoff').toHaveLength(1)
    await tick(2500)
    expect(p.launches(), 'first relaunch after 3 s').toHaveLength(2)
    await bootsAgain(p); await tick(2000)
    die(p, BOOT_ERROR)
    await tick(8000)
    expect(p.launches(), 'not before the 10 s backoff').toHaveLength(2)
    await tick(3500)
    expect(p.launches(), 'second relaunch after 10 s').toHaveLength(3)
    await bootsAgain(p); await tick(2000)
    die(p, BOOT_ERROR, 7)
    await tick(20_000)
    expect(p.launches(), 'two relaunches, no third').toHaveLength(3)
    expect(failed).toEqual([expect.objectContaining({ sessionId: p.id, exitCode: 7, errorLine: BOOT_ERROR })])
  })

  it('a Codex resume that dies in its bootstrap waits out the backoff too, and only the 445 report is raised', async () => {
    const failed: unknown[] = []
    const resumeExits: unknown[] = []
    ptyManager.setCodexStartFailedListener(f => failed.push(f))
    ptyManager.setResumeExitListener(e => resumeExits.push(e))
    try {
      const p = launch('codex resume 01a1598e-4109-7e72-878a-9e7c2d2102c1 --approve-for-me')
      await tick(500); p.out(BANNER.replace('loading', 'loading  Resuming session…')); await tick(3000)
      die(p, BOOT_ERROR)
      await tick(2000)
      expect(p.launches(), 'a Codex resume is not relaunched at once any more').toHaveLength(1)
      await tick(2500)
      expect(p.launches()).toHaveLength(2)
      await bootsAgain(p); die(p, BOOT_ERROR); await tick(14_000)
      expect(p.launches()).toHaveLength(3)
      await bootsAgain(p); die(p, BOOT_ERROR); await tick(20_000)
      expect(p.launches()).toHaveLength(3)
      expect(failed).toHaveLength(1)
      expect(resumeExits, 'one row per failure: the 437 resume row is not raised for Codex').toEqual([])
    } finally { ptyManager.setResumeExitListener(null) }
  })

  it('never relaunches after a human key in the pane', async () => {
    const p = launch('codex --approve-for-me')
    await tick(500); p.out(BANNER); await tick(3000)
    ptyManager.write(p.id, 'x')
    die(p, BOOT_ERROR)
    await tick(20_000)
    expect(p.launches()).toHaveLength(1)
  })

  it('a fresh Codex that exits after its first turn is not relaunched', async () => {
    const p = launch('codex --approve-for-me')
    await tick(500); p.out(BANNER); p.out(STARTED); await tick(3000)
    ptyManager.setCodexLifecycle(p.id, 'working', { event: 'UserPromptSubmit' })
    await tick(2000)
    die(p, 'bye', 0)
    await tick(20_000)
    expect(p.launches()).toHaveLength(1)
  })

  it('Relaunch on the row starts the same launch again; it is refused while the agent runs', async () => {
    ptyManager.setCodexStartFailedListener(() => {})
    const p = launch('codex --approve-for-me')
    await tick(500); p.out(BANNER); p.out(STARTED); await tick(3000)
    expect((await ptyManager.relaunchAgent(p.id)).ok, 'Codex is running').toBe(false)
    die(p, BOOT_ERROR); await tick(4500); await bootsAgain(p); die(p, BOOT_ERROR); await tick(14_000)
    await bootsAgain(p); die(p, BOOT_ERROR); await tick(20_000)
    expect(p.launches()).toHaveLength(3)
    expect(await ptyManager.relaunchAgent(p.id)).toEqual({ ok: true })
    expect(p.launches()).toHaveLength(4)
  })
})

describe('445 rule 2: briefs wait for Codex to finish starting; "taken" is Codex\'s own evidence', () => {
  it('a brief waits while the startup banner is up and is typed once Codex has started', async () => {
    const p = launch('codex --approve-for-me')
    await tick(500); p.out(BANNER)
    const delivery = ptyManager.typeSubmitWithResult(p.id, 'BRIEF-445 wait')
    await tick(8000)
    expect(p.typed('BRIEF-445 wait'), 'nothing is typed during "Waiting for startup"').toHaveLength(0)
    p.out(STARTED)
    await tick(4000)
    expect(p.typed('BRIEF-445 wait')).toHaveLength(1)
    await expect(delivery).resolves.toMatchObject({ submitted: true })
  })

  it('the first hook also ends the wait', async () => {
    const p = launch('codex --approve-for-me')
    await tick(500); p.out(BANNER)
    const delivery = ptyManager.typeSubmitWithResult(p.id, 'BRIEF-445 hook-ready')
    await tick(5000)
    expect(p.typed('BRIEF-445 hook-ready')).toHaveLength(0)
    ptyManager.setCodexLifecycle(p.id, 'idle', { event: 'Interrupt' })
    await tick(4000)
    expect(p.typed('BRIEF-445 hook-ready')).toHaveLength(1)
    await expect(delivery).resolves.toMatchObject({ submitted: true })
  })

  it('a Codex that never draws the banner (older versions) is typed into as before', async () => {
    const p = launch('codex --approve-for-me')
    await tick(500); p.out('Codex TUI\x1b[?2004h')
    const delivery = ptyManager.typeSubmitWithResult(p.id, 'BRIEF-445 plain')
    await tick(4000)
    expect(p.typed('BRIEF-445 plain')).toHaveLength(1)
    await expect(delivery).resolves.toMatchObject({ submitted: true })
  })

  it('a brief parked during a start that dies is delivered to the relaunched Codex, once', async () => {
    const p = launch('codex --approve-for-me')
    await tick(500); p.out(BANNER)
    const delivery = ptyManager.typeSubmitWithResult(p.id, 'BRIEF-445 parked')
    await tick(3000)
    die(p, BOOT_ERROR)
    await tick(4500)
    expect(p.launches()).toHaveLength(2)
    expect(p.typed('BRIEF-445 parked')).toHaveLength(0)
    await bootsAgain(p); p.out(STARTED); await tick(4000)
    expect(p.typed('BRIEF-445 parked')).toHaveLength(1)
    await expect(delivery).resolves.toMatchObject({ submitted: true })
  })

  it('a typed brief that Codex dropped as "Unsent draft" is re-delivered once to the relaunched Codex', async () => {
    // The rollout never shows it: Codex died holding it as a draft.
    confirm.mockImplementation((_t: string, o?: { timeoutMs?: number }) => new Promise(r => setTimeout(() => r({ status: 'unconfirmed' }), o?.timeoutMs ?? 0)))
    vi.mocked(watchCodexLaunchReceipt).mockResolvedValue(receipt({ retryAllowed: false, failureReason: 'brief not taken' }) as never)
    const p = launch('codex --approve-for-me')
    await tick(500); p.out('Codex TUI\x1b[?2004h'); await tick(3000)
    const delivery = ptyManager.typeSubmitWithResult(p.id, 'BRIEF-445 dropped')
    await tick(1500)
    expect(p.typed('BRIEF-445 dropped')).toHaveLength(1)
    die(p, `Unsent draft:\r\nBRIEF-445 dropped\r\n${BOOT_ERROR}`)
    await tick(4500)
    expect(p.launches()).toHaveLength(2)
    confirm.mockResolvedValue({ status: 'confirmed' })
    vi.mocked(watchCodexLaunchReceipt).mockResolvedValue(receipt() as never)
    ownership(true); p.out('Codex TUI\x1b[?2004h')
    await tick(8000)
    expect(p.typed('BRIEF-445 dropped'), 're-delivered once').toHaveLength(2)
    await expect(delivery).resolves.toMatchObject({ submitted: true, confirmed: true })
    await tick(20_000)
    expect(p.typed('BRIEF-445 dropped'), 'and only once').toHaveLength(2)
  })

  it('a brief Codex took (its UserPromptSubmit hook) counts as taken though the rollout receipt has not seen it', async () => {
    confirm.mockImplementation((_t: string, o?: { timeoutMs?: number }) => new Promise(r => setTimeout(() => r({ status: 'unconfirmed' }), o?.timeoutMs ?? 0)))
    vi.mocked(watchCodexLaunchReceipt).mockResolvedValue(receipt({ retryAllowed: false, failureReason: 'brief not taken' }) as never)
    const p = launch('codex --approve-for-me')
    await tick(500); p.out(BANNER); p.out(STARTED); await tick(3000)
    const delivery = ptyManager.typeSubmitWithResult(p.id, 'BRIEF-445 taken')
    await tick(1500)
    expect(p.typed('BRIEF-445 taken')).toHaveLength(1)
    ptyManager.setCodexLifecycle(p.id, 'working', { event: 'UserPromptSubmit' })
    await tick(8000)
    await expect(delivery).resolves.toMatchObject({ submitted: true, confirmed: true })
    expect(p.typed('BRIEF-445 taken'), 'never typed twice').toHaveLength(1)
  })
})
