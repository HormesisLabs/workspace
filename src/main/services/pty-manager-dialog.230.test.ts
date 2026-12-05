import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
// 278 r3: this file's fake Claude draws no screen. The Enter's composer evidence (claude-screen.ts) has its own tests
// (claude-screen.278, pty-manager-reassert.278); here it reads as present, so these tests keep testing their own gate.
vi.mock('./claude-screen', async (orig) => ({ ...(await orig<typeof import('./claude-screen')>()), screenBlock: () => ({ block: null, composer: '' }), composerShowsBrief: () => ({ ok: true, composer: '' }) }))

// 230 (QA-1): an agent spawned in a new folder sits on Claude's "Do you trust this folder?" dialog. Claude has turned
// bracketed paste ON before drawing it, so the founder.139 gate admitted a brief; its Enter picked the default
// "No, exit", Claude quit, the brief was lost — and queue-input answered ok. The REAL create() → onData → gate path
// against a fake node-pty (the founder.139 harness), fed the sentinel's captured bytes.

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
vi.mock('./logger', () => ({
  getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }),
}))
vi.mock('./toast', () => ({ pushToast: () => {} }))
vi.mock('./scrollback-journal', () => ({
  appendScrollback: () => {},
  readScrollback: () => Promise.resolve({ data: '' }),
}))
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
import { TRUST_DIALOG, COMPOSER_AFTER_TRUST } from './agent-dialogs.fixtures'
import { detectAgentDialog, visibleText } from './agent-dialogs'

const ZSH_PROMPT = '\x1b[?1h\x1b=\x1b[?2004h~/Work ❯ '
const ZSH_EXEC = 'claude --session-id x\x1b[?1l\x1b>\x1b[?2004l\r\r\n\x1b]2;claude --session-id x\x07'
const CLAUDE_INIT = '\x1b[?2004h\x1b[?2031h\x1b[?1004h\x1b[c\x1b[?2004l\x1b[?2004h\x1b[?1049h\x1b[2J\x1b[H'

function spawnClaude(): { id: string; pty: FakePty; out: (d: string) => void; typed: () => string[] } {
  const id = ptyManager.create({ cwd: process.cwd(), kind: 'claude', autoCommand: 'claude' })
  const pty = ptyInstances[ptyInstances.length - 1]
  const out = pty.onData.mock.calls[0][0] as (d: string) => void
  return { id, pty, out, typed: () => pty.write.mock.calls.map((c) => String(c[0])) }
}
const owns = (owned: boolean) => observe.mockImplementation(async () => ({ owned, takenAt: Date.now() }))
const briefWasTyped = (typed: string[]) => typed.some((t) => t.includes('the brief'))

describe('230 · a Claude dialog in front of the composer holds every brief', () => {
  const ids: string[] = []
  const events: Array<{ id: string; opened?: { kind: string }; closed?: { kind: string } }> = []
  beforeEach(() => {
    vi.useFakeTimers()
    observe.mockReset()
    owns(false)
    events.length = 0
    ptyManager.setDialogListener?.((e) => events.push(e))
  })
  afterEach(async () => {
    ids.splice(0).forEach((id) => ptyManager.kill(id))
    ptyManager.setDialogListener?.(null)
    // The inbox is a singleton: its sweep timer must not outlive this test's fake clock.
    await (ptyManager as unknown as { draftInbox: { failAll(r: string, g: number): Promise<void> } }).draftInbox.failAll('test over', 0)
    vi.useRealTimers()
  })
  async function onTrustDialog() {
    const pane = spawnClaude()
    ids.push(pane.id)
    pane.out(ZSH_PROMPT)
    await vi.advanceTimersByTimeAsync(300)
    pane.out(ZSH_EXEC)
    owns(true)
    pane.out(TRUST_DIALOG)
    return pane
  }

  it('QA-1: the brief is NOT typed into the trust dialog (its Enter would pick "No, exit"); the dialog is reported', async () => {
    const pane = await onTrustDialog()
    let settled = false
    void ptyManager.typeSubmit(pane.id, 'the brief').then(() => { settled = true }, () => { settled = true })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(briefWasTyped(pane.typed())).toBe(false)
    expect(pane.typed().filter((t) => t === '\r')).toHaveLength(0) // no Enter reached the dialog
    expect(settled).toBe(false)
    expect(ptyManager.agentDialog(pane.id)?.kind).toBe('trust')
    expect(events).toEqual([{ id: pane.id, opened: expect.objectContaining({ kind: 'trust', label: 'trust this folder' }) }])
  })

  it('an arrow key is not an answer; once he answers (Enter) and Claude draws its composer, the held brief is typed', async () => {
    const pane = await onTrustDialog()
    void ptyManager.typeSubmit(pane.id, 'the brief').catch(() => {})
    await vi.advanceTimersByTimeAsync(2_000)
    ptyManager.write(pane.id, '\x1b[B') // ↓ to "Yes, I trust this folder"
    pane.out('\x1b[2G\x1b[38;2;177;185;249m❯\x1b[4GYes,\x1b[9GI\x1b[11Gtrust\x1b[17Gthis\x1b[22Gfolder\x1b[39m')
    await vi.advanceTimersByTimeAsync(2_000)
    expect(briefWasTyped(pane.typed())).toBe(false)
    expect(ptyManager.agentDialog(pane.id)?.kind).toBe('trust')
    ptyManager.write(pane.id, '\r')
    pane.out(COMPOSER_AFTER_TRUST)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(ptyManager.agentDialog(pane.id)).toBeNull()
    expect(events.at(-1)).toEqual({ id: pane.id, closed: expect.objectContaining({ kind: 'trust' }) })
    expect(pane.typed()).toContain('\x1b[200~the brief\x1b[201~')
  })

  it('it waits for him past the usual 60 s — r2: for as long as the dialog is up (a Needs-you asks him), parked and named', async () => {
    const pane = await onTrustDialog()
    let err: unknown
    ptyManager.typeSubmit(pane.id, 'the brief').catch((e) => { err = e })
    await vi.advanceTimersByTimeAsync(40 * 60_000)
    expect(err).toBeUndefined()
    expect(briefWasTyped(pane.typed())).toBe(false)
    expect(ptyManager.getInboxSnapshot()[pane.id]).toMatchObject({ count: 1, dialog: 'trust this folder' })
  })

  it('230-r2 F1: a brief held behind the dialog for > 60 s is TYPED once he answers (the 60 s restart from the close)', async () => {
    const pane = await onTrustDialog()
    let err: unknown
    void ptyManager.typeSubmit(pane.id, 'the brief').catch((e) => { err = e })
    await vi.advanceTimersByTimeAsync(90_000) // he answers 1.5 min later (the verifier's fresh-b: 1 min 43 s)
    ptyManager.write(pane.id, '\r')
    pane.out(COMPOSER_AFTER_TRUST)
    await vi.advanceTimersByTimeAsync(3_000)
    expect(err).toBeUndefined()
    expect(pane.typed()).toContain('\x1b[200~the brief\x1b[201~')
  })

  it('230-r2 F4: a message to a dialog pane parks at once, and its reply and chip name the dialog; Deliver now cannot pass it; the answer delivers it', async () => {
    const pane = await onTrustDialog()
    await vi.advanceTimersByTimeAsync(1_000)
    const handle = ptyManager.queueInput(pane.id, 'the brief')
    void handle.delivery.catch(() => {})
    const decided = await handle.decided
    expect(decided.parked).toBe(true)
    expect(decided.reason).toMatch(/"trust this folder" screen/)
    expect(ptyManager.getInboxSnapshot()[pane.id]).toMatchObject({ count: 1, dialog: 'trust this folder' })
    ptyManager.deliverInbox(pane.id) // the chip's Deliver now
    await vi.advanceTimersByTimeAsync(5_000)
    expect(briefWasTyped(pane.typed())).toBe(false)
    expect(ptyManager.getInboxSnapshot()[pane.id]?.reason).toMatch(/"trust this folder" screen/)
    ptyManager.write(pane.id, '\r')
    pane.out(COMPOSER_AFTER_TRUST)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(pane.typed()).toContain('\x1b[200~the brief\x1b[201~')
  })

  it('230-r2 F1 (gate): a brief already waiting in the readiness gate when the dialog appears survives a > 60 s dialog', async () => {
    const pane = spawnClaude(); ids.push(pane.id)
    pane.out(ZSH_PROMPT); await vi.advanceTimersByTimeAsync(300); pane.out(ZSH_EXEC); owns(true)
    let err: unknown
    void ptyManager.typeSubmit(pane.id, 'the brief').catch((e) => { err = e }) // Claude still booting: parked in the gate
    await vi.advanceTimersByTimeAsync(1_000)
    pane.out(TRUST_DIALOG) // then the dialog draws
    await vi.advanceTimersByTimeAsync(90_000)
    expect(briefWasTyped(pane.typed())).toBe(false)
    ptyManager.write(pane.id, '\r')
    pane.out(COMPOSER_AFTER_TRUST)
    await vi.advanceTimersByTimeAsync(3_000)
    expect(err).toBeUndefined() // release223+230: "agent never became ready" here
    expect(pane.typed()).toContain('\x1b[200~the brief\x1b[201~')
  })

  it('Claude quitting (paste mode off) ends the dialog; nothing is typed into the shell', async () => {
    const pane = await onTrustDialog()
    void ptyManager.typeSubmit(pane.id, 'the brief').catch(() => {})
    await vi.advanceTimersByTimeAsync(1_000)
    owns(false)
    pane.out('\x1b[?2004l\r\n' + ZSH_PROMPT)
    await vi.advanceTimersByTimeAsync(3_000)
    expect(ptyManager.agentDialog(pane.id)).toBeNull()
    expect(events.at(-1)?.closed?.kind).toBe('trust')
    expect(briefWasTyped(pane.typed())).toBe(false)
  })

  it('an agent merely quoting the dialog (no Claude footer after it) holds nothing', async () => {
    const pane = spawnClaude()
    ids.push(pane.id)
    pane.out(ZSH_PROMPT)
    await vi.advanceTimersByTimeAsync(300)
    pane.out(ZSH_EXEC)
    owns(true)
    pane.out(CLAUDE_INIT + 'The dialog offers "No, exit" and "Yes, I trust this folder"; we must not type into it.\r\n')
    void ptyManager.typeSubmit(pane.id, 'the brief').catch(() => {})
    await vi.advanceTimersByTimeAsync(3_000)
    expect(ptyManager.agentDialog(pane.id)).toBeNull()
    expect(pane.typed()).toContain('\x1b[200~the brief\x1b[201~')
  })
})

describe('230 · QA-3: the pane state the map shows', () => {
  const ids: string[] = []
  beforeEach(() => { vi.useFakeTimers(); observe.mockReset(); owns(false) })
  afterEach(async () => { ids.splice(0).forEach((id) => ptyManager.kill(id)); ptyManager.setAgentExitedProbe?.(null); await (ptyManager as unknown as { draftInbox: { failAll(r: string, g: number): Promise<void> } }).draftInbox.failAll('test over', 0); vi.useRealTimers() })
  it('an agent on the trust dialog is blocked ("Needs you"), not idle', async () => {
    const pane = spawnClaude(); ids.push(pane.id)
    pane.out(ZSH_PROMPT); await vi.advanceTimersByTimeAsync(300); pane.out(ZSH_EXEC); owns(true)
    pane.out(TRUST_DIALOG)
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(ptyManager.getAgentStates()[pane.id]).toBe('blocked')
  })
  it('an agent that exited to its shell (the liveness verdict) is gone ("Agent exited"), not idle', async () => {
    const pane = spawnClaude(); ids.push(pane.id)
    pane.out(ZSH_PROMPT); await vi.advanceTimersByTimeAsync(300); pane.out(ZSH_EXEC); owns(true)
    pane.out(CLAUDE_INIT); await vi.advanceTimersByTimeAsync(3_000)
    ptyManager.setAgentExitedProbe?.((id) => id === pane.id)
    expect(ptyManager.getAgentStates()[pane.id]).toBe('gone')
  })
})

describe('QA-22 · a dialog drawn before the listener is wired (a relaunch restores panes ~5 s before agent liveness starts)', () => {
  const ids: string[] = []
  beforeEach(() => { vi.useFakeTimers(); observe.mockReset(); owns(false); ptyManager.setDialogListener?.(null) })
  afterEach(async () => { ids.splice(0).forEach((id) => ptyManager.kill(id)); ptyManager.setDialogListener?.(null); await (ptyManager as unknown as { draftInbox: { failAll(r: string, g: number): Promise<void> } }).draftInbox.failAll('test over', 0); vi.useRealTimers() })
  it('wiring the listener replays the dialog already up, so its Needs-you is raised like any other', async () => {
    const pane = spawnClaude(); ids.push(pane.id)
    pane.out(ZSH_PROMPT); await vi.advanceTimersByTimeAsync(300); pane.out(ZSH_EXEC); owns(true)
    pane.out(TRUST_DIALOG) // 00:36:36 in the sentinel's log: nobody listening yet
    expect(ptyManager.getAgentStates()[pane.id]).toBe('blocked') // the card already reads it as blocked
    const events: Array<{ id: string; opened?: { kind: string } }> = []
    ptyManager.setDialogListener?.((e) => events.push(e)) // 00:36:37: afterStartup('agent liveness')
    expect(events).toEqual([{ id: pane.id, opened: expect.objectContaining({ kind: 'trust', label: 'trust this folder' }) }])
  })
  it('no dialog up, nothing replayed', async () => {
    const pane = spawnClaude(); ids.push(pane.id)
    pane.out(ZSH_PROMPT); await vi.advanceTimersByTimeAsync(300); pane.out(ZSH_EXEC); owns(true); pane.out(CLAUDE_INIT)
    const events: unknown[] = []
    ptyManager.setDialogListener?.((e) => events.push(e))
    expect(events).toEqual([])
  })
})

describe('230 · detectAgentDialog', () => {
  it('reads the captured dialog despite column moves in place of spaces', () => {
    expect(detectAgentDialog(visibleText(TRUST_DIALOG))).toEqual({ kind: 'trust', label: 'trust this folder' })
    expect(detectAgentDialog(visibleText(COMPOSER_AFTER_TRUST))).toBeNull()
  })
})
