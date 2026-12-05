import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
// 509 item 7 (26 Oct, after the switch to the "alexmo" account): panes resumed onto the new account dir came back deaf
// ("resumed 90 s ago and its session sent no hook"). Measured: the hooks WERE installed in that dir; every pane sat on
// Claude's first-run "Updates to Consumer Terms and Policies" screen, which fires no SessionStart until it is answered, and
// Workspace read it only as a generic select prompt: no Needs-you, nobody told, two panes deaf for 29+ min. Its default
// (Enter) accepts the terms with "Help improve our AI models" ON, so nothing may ever be typed into it.
// The REAL create() → onData → inbox path against a fake node-pty (the 230 harness), fed the captured bytes.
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
  agentOwnsForeground: vi.fn(async () => false),
  agentForegroundObservation: vi.fn(async () => ({ owned: false, takenAt: Date.now() })),
}))
import { agentForegroundObservation } from './claude-discovery'
const observe = vi.mocked(agentForegroundObservation)
vi.mock('../../shared/claude', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../shared/claude')>()),
  claudeEnvPrefix: () => '',
  claudeThemeFlag: () => '',
  claudeSpawnPromptFlag: () => '',
}))

import { ptyManager } from './pty-manager'
import { TERMS_DIALOG, AFTER_TERMS } from './agent-dialogs.fixtures'
import { detectAgentDialog, visibleText } from './agent-dialogs'
import { setupNeedOf } from './agent-setup-need'
import { RESUME_HOOK_WAIT_MS } from './draft-inbox'

const ZSH_PROMPT = '\x1b[?1h\x1b=\x1b[?2004h~/Work ❯ '
const ZSH_EXEC = 'claude --resume abc\x1b[?1l\x1b>\x1b[?2004l\r\r\n\x1b]2;claude --resume abc\x07'
const owns = (owned: boolean) => observe.mockImplementation(async () => ({ owned, takenAt: Date.now() }))
const briefWasTyped = (typed: string[]) => typed.some((t) => t.includes('the brief'))
type Internals = { inboxHookRoute(id: string): string | null }
const route = (id: string) => (ptyManager as unknown as Internals).inboxHookRoute(id)

describe('509 item 7 · the consumer-terms screen a new account dir shows', () => {
  it('is recognised as a Claude dialog from the captured bytes', () => {
    expect(detectAgentDialog(visibleText(TERMS_DIALOG))).toEqual({ kind: 'terms', label: 'accept or decline its new terms' })
    // Its echo after an answer is not the screen.
    expect(detectAgentDialog(visibleText(AFTER_TERMS))).toBeNull()
  })

  it('tells a spawner what it is (needs: accept-terms), who can clear it, and that nothing is typed', () => {
    const need = setupNeedOf({ kind: 'terms' }, { cwd: '/p', kind: 'claude' })
    expect(need).toMatchObject({ needs: 'accept-terms' })
    expect(need?.needsDetail).toMatch(/new terms/)
    expect(need?.needsDetail).toMatch(/Only the human/)
  })
})

describe('509 item 7 · a pane resumed onto a new account dir, on the terms screen', () => {
  const ids: string[] = []
  const events: Array<{ id: string; opened?: { kind: string }; closed?: { kind: string } }> = []
  const deaf: Array<{ id: string }> = []
  beforeEach(() => {
    vi.useFakeTimers()
    observe.mockReset()
    owns(false)
    events.length = 0
    deaf.length = 0
    ptyManager.setDialogListener?.((e) => events.push(e))
    ptyManager.setResumeNoHookListener?.((e) => deaf.push(e))
  })
  afterEach(async () => {
    ids.splice(0).forEach((id) => ptyManager.kill(id))
    ptyManager.setDialogListener?.(null)
    ptyManager.setResumeNoHookListener?.(null)
    await (ptyManager as unknown as { draftInbox: { failAll(r: string, g: number): Promise<void> } }).draftInbox.failAll('test over', 0)
    vi.useRealTimers()
  })
  async function resumedOnTerms() {
    const id = ptyManager.create({ cwd: process.cwd(), kind: 'claude', autoCommand: 'claude --resume abc' })
    ids.push(id)
    const pty = ptyInstances[ptyInstances.length - 1]
    const out = pty.onData.mock.calls[0][0] as (d: string) => void
    out(ZSH_PROMPT)
    await vi.advanceTimersByTimeAsync(300)
    out(ZSH_EXEC)
    owns(true)
    out(TERMS_DIALOG)
    await vi.advanceTimersByTimeAsync(500)
    return { id, out, typed: () => pty.write.mock.calls.map((c) => String(c[0])) }
  }

  it('raises the dialog (one Needs-you per pane), parks every message naming the screen, and nothing ever reaches it', async () => {
    const pane = await resumedOnTerms()
    const launched = pane.typed().length // the shell's launch line went before the screen
    expect(events).toEqual([{ id: pane.id, opened: expect.objectContaining({ kind: 'terms' }) }])
    const handle = ptyManager.queueInput(pane.id, 'the brief')
    void handle.delivery.catch(() => {})
    const decided = await handle.decided
    expect(decided.parked).toBe(true)
    expect(decided.reason).toMatch(/new terms/)
    ptyManager.deliverInbox(pane.id) // the chip's Deliver now cannot pass it either
    await vi.advanceTimersByTimeAsync(40 * 60_000)
    expect(briefWasTyped(pane.typed())).toBe(false)
    expect(pane.typed().slice(launched)).toEqual([]) // not a byte, so no Enter: it would accept the terms, training ON
    expect(ptyManager.getInboxSnapshot()[pane.id]?.reason).toMatch(/new terms/)
    // The screen has its own item; the pane is not also reported deaf while it is up.
    expect(deaf).toEqual([])
    expect(events).toHaveLength(1)
  })

  it('once the human answers, the hook wait starts again from the answer (retry once), so it is not read as deaf', async () => {
    const pane = await resumedOnTerms()
    await vi.advanceTimersByTimeAsync(29 * 60_000) // the founder answers half an hour later (42fc2ddb, 26 Oct)
    expect(route(pane.id)).not.toBe('resumeNoHook')
    ptyManager.write(pane.id, '\r')
    pane.out(AFTER_TERMS)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(events.at(-1)).toEqual({ id: pane.id, closed: expect.objectContaining({ kind: 'terms' }) })
    expect(route(pane.id)).toBe('resuming') // its SessionStart poll comes now; a resumed Claude is still never typed
    expect(deaf).toEqual([])
    // And if that poll never comes, the pane is reported once, RESUME_HOOK_WAIT_MS after the answer.
    await vi.advanceTimersByTimeAsync(RESUME_HOOK_WAIT_MS + 2_000)
    expect(route(pane.id)).toBe('resumeNoHook')
    expect(deaf).toEqual([expect.objectContaining({ id: pane.id })])
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(deaf).toHaveLength(1)
  })

  it('a resumed pane with no screen up and no hook is reported once, without waiting for a message', async () => {
    const id = ptyManager.create({ cwd: process.cwd(), kind: 'claude', autoCommand: 'claude --resume abc' })
    ids.push(id)
    const pty = ptyInstances[ptyInstances.length - 1]
    const out = pty.onData.mock.calls[0][0] as (d: string) => void
    out(ZSH_PROMPT)
    await vi.advanceTimersByTimeAsync(300)
    out(ZSH_EXEC)
    owns(true)
    await vi.advanceTimersByTimeAsync(RESUME_HOOK_WAIT_MS - 5_000)
    expect(deaf).toEqual([])
    await vi.advanceTimersByTimeAsync(10_000)
    expect(deaf).toEqual([expect.objectContaining({ id })])
  })

  it('325.1: a resumed pane whose SessionStart poll came is not reported deaf when the wait ends (soak J, 28 Oct)', async () => {
    const id = ptyManager.create({ cwd: process.cwd(), kind: 'claude', autoCommand: 'claude --resume abc' })
    ids.push(id)
    const pty = ptyInstances[ptyInstances.length - 1]
    const out = pty.onData.mock.calls[0][0] as (d: string) => void
    out(ZSH_PROMPT)
    await vi.advanceTimersByTimeAsync(300)
    out(ZSH_EXEC)
    owns(true)
    await vi.advanceTimersByTimeAsync(5_000)
    ptyManager.inboxPoll(id, { event: 'SessionStart', source: 'resume', sessionId: 'abc' }, () => {})
    await vi.advanceTimersByTimeAsync(RESUME_HOOK_WAIT_MS + 2_000)
    expect(deaf).toEqual([])
  })
})
