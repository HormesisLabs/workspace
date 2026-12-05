import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// 278: after its first turn, Claude Code (2.1.285 and 2.1.286, measured in a
// real PTY) answers every paste with a terminal-mode re-assert, 0–400 ms later:
// `ESC(B SI ESC[?2004h ESC[?1000h ESC[?1002h ESC[?1003h ESC[?1006h`. The
// pre-Enter check read that as the input layer changing and reported every
// brief after a pane's first as "typed but the Enter was not sent (the pane
// went away)". These tests drive the REAL create() → onData → queueInput path
// against a fake node-pty that behaves that way.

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
import { TRUST_DIALOG } from './agent-dialogs.fixtures'

const ZSH_PROMPT = '\x1b[?1h\x1b=\x1b[?2004h~/Work ❯ '
const ZSH_EXEC = 'claude --session-id x\x1b[?1l\x1b>\x1b[?2004l\r\r\n\x1b]2;claude --session-id x\x07'
const CLAUDE_INIT = '\x1b[?2004h\x1b[?2031h\x1b[?1004h\x1b[c\x1b[?2004l\x1b[?2004h\x1b[?1049h\x1b[2J\x1b[H'
/** Byte-for-byte what claude 2.1.286 wrote 1 ms after a paste (probe-busy-286-resume.json). */
const CLAUDE_REASSERT = '\x1b(B\x0f\x1b[?2004h\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1006h'
const PASTE_START = '\x1b[200~'
const PASTE_END = '\x1b[201~'
/** r3: the fake Claude draws its screen like the real one (claude-screen.fixtures.ts: measured): a composer box between
 *  two `─` rules with the cursor in it, and a prompt REPLACES that box with a numbered select (cursor on it). */
const RULE = '─'.repeat(60)
const at = (row: number, text: string): string => `\x1b[${row + 1};1H\x1b[2K${text}`
const COMPOSER = (text: string): string => at(18, RULE) + at(19, `❯ ${text}`) + at(20, RULE) + at(22, '  ⏸ manual mode on') + `\x1b[20;${3 + text.length}H`
/** Claude 2.1.286's Write permission prompt, as the real-PTY run drew it (rows trimmed to fit 80x24). */
const PERMISSION_PROMPT = at(9, '⏺ Write(marker.txt)') + at(11, RULE) + at(12, ' Create file') + at(13, ' marker.txt')
  + at(15, ' Do you want to create marker.txt?') + at(16, ' ❯ 1. Yes') + at(17, '   2. Yes, allow all edits during this session (shift+tab)')
  + at(18, '   3. No') + at(20, ' Esc to cancel · Tab to amend') + '\x1b[22;1H\x1b[0J\x1b[17;2H'
/** AskUserQuestion (2.1.286, measured): its own rules around a select, the cursor on "❯ 1.", and no "Do you want to". */
const ASK_PROMPT = at(5, RULE) + at(6, ' ☐ Marker file') + at(8, 'Should I create the marker file?') + at(10, '❯ 1. Yes, create it')
  + at(11, '  2. No') + at(12, '  3. Type something.') + at(13, RULE) + at(14, '  4. Chat about this') + at(16, 'Enter to select · ↑/↓ to navigate · Esc to cancel')
  + '\x1b[18;1H\x1b[0J\x1b[11;1H'
/** Plan approval (2.1.286, measured): indented rules, no "Esc to cancel" at all. */
const PLAN_PROMPT = at(10, '  ' + RULE) + at(11, '   Claude has written up a plan and is ready to execute. Would you like to proceed?')
  + at(13, '   ❯ 1. Yes, auto-accept edits') + at(14, '     2. Yes, manually approve edits') + at(15, '     3. Tell Claude what to change')
  + '\x1b[17;1H\x1b[0J\x1b[14;4H'
/** The ⏺ on the pending tool line blinks: a cursor-positioned redraw AFTER the prompt's footer (r2 F1, measured). */
const BLINK = (on: boolean): string => `\x1b7\x1b[10;1H${on ? '⏺' : ' '}\x1b8`

type Session = { lastHumanKeyAt?: number }
const sessionOf = (id: string): Session =>
  (ptyManager as unknown as { sessions: Map<string, Session> }).sessions.get(id)!

/** A Claude pane whose fake TUI shows its composer, echoes a paste into it, and re-asserts its modes on every paste after
 *  its first submitted turn — as the real one does. `onPaste` runs after that. An Enter while a prompt is up ANSWERS it
 *  (`answered`), as the real one's default "1." would. */
function spawnClaude(onPaste?: (pane: { id: string; out: (d: string) => void; prompt: (screen: string) => void }) => void) {
  const id = ptyManager.create({ cwd: process.cwd(), kind: 'claude', autoCommand: 'claude' })
  const pty = ptyInstances[ptyInstances.length - 1]
  const out = pty.onData.mock.calls[0][0] as (d: string) => void
  let tookTurn = false
  let composer = ''
  let promptUp = false
  let answered = 0
  const prompt = (screen: string): void => { promptUp = true; out(screen) }
  pty.write.mockImplementation((data: string) => {
    if (data === '\r') {
      if (promptUp) { answered++; promptUp = false; return }
      tookTurn = true
      composer = ''
      out(COMPOSER(''))
      return
    }
    if (data.startsWith(PASTE_START)) {
      const body = data.slice(PASTE_START.length, data.length - PASTE_END.length)
      if (!promptUp) {
        composer += /[\r\n]/.test(body) ? `[Pasted text #1 +${body.split(/\r\n|\r|\n/).length - 1} lines]` : body
        out(COMPOSER(composer))
      }
      if (tookTurn) {
        out(CLAUDE_REASSERT)
        onPaste?.({ id, out, prompt })
      }
    }
  })
  const typed = () => pty.write.mock.calls.map((c) => String(c[0]))
  return { id, out, prompt, typed, enters: () => typed().filter((t) => t === '\r').length, answered: () => answered, clearPrompt: () => { promptUp = false } }
}
const owns = (owned: boolean) => observe.mockImplementation(async () => ({ owned, takenAt: Date.now() }))

describe('278 · Claude re-asserting its modes on a paste is not the pane going away', () => {
  const ids: string[] = []
  beforeEach(() => {
    vi.useFakeTimers()
    observe.mockReset()
    owns(false)
  })
  afterEach(async () => {
    ids.splice(0).forEach((id) => ptyManager.kill(id))
    await (ptyManager as unknown as { draftInbox: { failAll(r: string, g: number): Promise<void> } }).draftInbox.failAll('test over', 0)
    vi.useRealTimers()
  })

  async function readyPane(onPaste?: Parameters<typeof spawnClaude>[0]) {
    const pane = spawnClaude(onPaste)
    ids.push(pane.id)
    pane.out(ZSH_PROMPT + ZSH_EXEC + CLAUDE_INIT + COMPOSER(''))
    owns(true)
    const first = ptyManager.typeSubmitWithResult(pane.id, 'the first brief')
    await vi.advanceTimersByTimeAsync(3_000)
    expect(await first).toMatchObject({ typed: true, submitted: true })
    await vi.advanceTimersByTimeAsync(2_000)
    return pane
  }

  it('rechecks Auto when a delayed composer paint releases the withheld Enter', async () => {
    let allowed = true
    const pane = await readyPane(({ out }) => out(COMPOSER('')))
    const attempt = ptyManager.queueInput(pane.id, '/clear', { neverPark: true, stillWanted: () => allowed })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await attempt.delivery).toMatchObject({ typed: true, submitted: false })
    expect(pane.enters()).toBe(1)
    allowed = false
    pane.out(COMPOSER('/clear'))
    await vi.advanceTimersByTimeAsync(10_000)
    expect(pane.enters()).toBe(1)
  })

  // 725 r3: a command revoked between its paste and its Enter is erased, never sent.
  it('revocation after the paste prevents the automatic Enter and erases the line', async () => {
    let allowed = true
    const pane = await readyPane(() => { allowed = false })
    const result = ptyManager.queueInput(pane.id, '/clear', { neverPark: true, stillWanted: () => allowed }).delivery
    await vi.advanceTimersByTimeAsync(5000)
    expect(allowed).toBe(false)
    expect(await result).toMatchObject({ submitted: false, withdrawn: true })
    expect(pane.enters()).toBe(1)
    expect(pane.typed().at(-1)).toBe('\x15')
  })

  it('every brief after the first is submitted: the re-assert only delays the Enter past the settle window', async () => {
    const pane = await readyPane()
    for (const brief of ['the second brief', 'the third brief']) {
      const result = ptyManager.typeSubmitWithResult(pane.id, brief)
      await vi.advanceTimersByTimeAsync(3_000)
      expect(await result).toMatchObject({ typed: true, submitted: true })
      expect(pane.typed().at(-1)).toBe('\r')
      await vi.advanceTimersByTimeAsync(2_000)
    }
    expect(pane.enters()).toBe(3)
  })

  it('the agent exiting between the paste and the Enter still withholds the Enter (never into a shell)', async () => {
    const pane = await readyPane(({ out }) => {
      out('\x1b[?1049l\x1b[?2004l') // claude quits…
      out(ZSH_PROMPT) // …and zsh's prompt turns paste mode back on
      owns(false)
    })
    const result = ptyManager.typeSubmitWithResult(pane.id, 'the second brief')
    await vi.advanceTimersByTimeAsync(3_000)
    expect(await result).toMatchObject({ typed: true, submitted: false, enterWithheld: 'not-agent' })
    expect(pane.enters()).toBe(1)
  })

  it('the shell taking the foreground with paste mode left on still withholds the Enter', async () => {
    const pane = await readyPane(() => owns(false))
    const result = ptyManager.typeSubmitWithResult(pane.id, 'the second brief')
    await vi.advanceTimersByTimeAsync(3_000)
    expect(await result).toMatchObject({ typed: true, submitted: false, enterWithheld: 'not-agent' })
    expect(pane.enters()).toBe(1)
  })

  it('a dialog painted after the paste still withholds the Enter (its default answer may quit Claude)', async () => {
    const pane = await readyPane(({ out }) => out(TRUST_DIALOG))
    const result = ptyManager.typeSubmitWithResult(pane.id, 'the second brief')
    await vi.advanceTimersByTimeAsync(3_000)
    expect(await result).toMatchObject({ typed: true, submitted: false, enterWithheld: 'dialog' })
    expect(pane.enters()).toBe(1)
  })

  it('a human key while the Enter waits is never overridden: interrupted, no Enter', async () => {
    const pane = await readyPane(({ id }) => { sessionOf(id).lastHumanKeyAt = Date.now() })
    const result = ptyManager.typeSubmitWithResult(pane.id, 'the second brief')
    await vi.advanceTimersByTimeAsync(3_000)
    expect(await result).toMatchObject({ typed: true, submitted: false, interruptedByHuman: true })
    expect(pane.enters()).toBe(1)
  })

  // r3 (FAIL CLOSED): every prompt's default is option 1 — approve the tool, pick the first answer, accept the plan. r2
  // recognised prompt types one by one, so a blinking ⏺, AskUserQuestion and plan approval took the delayed Enter.
  // Now the Enter needs the composer, holding the brief, on screen; each prompt REPLACES the composer (measured).
  it.each([
    ['a permission prompt', PERMISSION_PROMPT],
    ['a permission prompt whose ⏺ blinks after its footer (r2 F1)', PERMISSION_PROMPT + BLINK(true) + BLINK(false) + BLINK(true)],
    ['AskUserQuestion (r2 F2)', ASK_PROMPT],
    ['plan approval (r2 F2)', PLAN_PROMPT],
  ])('%s painted during the wait: the Enter is withheld and the prompt is not answered', async (_name, screen) => {
    const pane = await readyPane(({ prompt }) => prompt(screen))
    const result = ptyManager.typeSubmitWithResult(pane.id, 'the second brief')
    await vi.advanceTimersByTimeAsync(5_000)
    expect(await result).toMatchObject({ typed: true, submitted: false, enterWithheld: 'prompt' })
    expect(pane.enters()).toBe(1)
    expect(pane.answered()).toBe(0)
  })

  it.each([
    ['a permission prompt', PERMISSION_PROMPT + BLINK(true)],
    ['AskUserQuestion', ASK_PROMPT],
    ['plan approval', PLAN_PROMPT],
  ])('%s already up: the brief is held in the inbox, untyped — and a click cannot push it through', async (_name, screen) => {
    const pane = await readyPane()
    pane.prompt(screen)
    await vi.advanceTimersByTimeAsync(10) // the screen mirror parses on the next tick, as output arrives in its own task
    const typedBefore = pane.typed().length
    const handle = ptyManager.queueInput(pane.id, 'the second brief')
    handle.delivery.catch(() => {})
    expect(await handle.decided).toMatchObject({ parked: true, reason: expect.stringMatching(/showing a prompt/) })
    ptyManager.deliverInbox(pane.id)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(pane.typed().length).toBe(typedBefore)
    expect(pane.answered()).toBe(0)
    expect(ptyManager.getInboxSnapshot()[pane.id]).toMatchObject({ count: 1, dialog: 'answer a prompt' })
  })

  it('a prompt already up when a brief gets past the inbox: nothing is typed, nothing answered, and it says why', async () => {
    const pane = await readyPane()
    pane.prompt(ASK_PROMPT)
    const typedBefore = pane.typed().length
    const result = ptyManager.typeSubmitWithResult(pane.id, 'the second brief').catch((e: Error) => e)
    await vi.advanceTimersByTimeAsync(65_000)
    expect(await result).toMatchObject({ message: expect.stringMatching(/composer was not ready for input \(a prompt is on screen/) })
    expect(pane.typed().length).toBe(typedBefore)
    expect(pane.answered()).toBe(0)
  })

  it('a pane its hook reports blocked withholds the Enter even before the prompt paints', async () => {
    const pane = await readyPane(({ id }) => ptyManager.setAgentHookState(id, 'notification', 'Claude needs your permission to use Write'))
    const result = ptyManager.typeSubmitWithResult(pane.id, 'the second brief')
    await vi.advanceTimersByTimeAsync(5_000)
    expect(await result).toMatchObject({ typed: true, submitted: false, enterWithheld: 'prompt' })
    expect(pane.enters()).toBe(1)
  })

  it('the hold lifts once the prompt is gone and the composer is back, and the brief is delivered', async () => {
    const pane = await readyPane()
    pane.prompt(PERMISSION_PROMPT)
    await vi.advanceTimersByTimeAsync(10)
    const handle = ptyManager.queueInput(pane.id, 'the second brief')
    expect(await handle.decided).toMatchObject({ parked: true })
    pane.clearPrompt()
    pane.out('\x1b[2J' + at(9, '  ⎿  Interrupted · What should Claude do instead?') + COMPOSER(''))
    await vi.advanceTimersByTimeAsync(5_000)
    expect(await handle.delivery).toMatchObject({ typed: true, submitted: true })
    expect(pane.enters()).toBe(2)
  })

  it('no composer evidence at all (the paste never showed up in it) withholds the Enter: never a guess', async () => {
    const pane = await readyPane(({ out }) => out(COMPOSER(''))) // Claude redraws an EMPTY composer after the paste
    const result = ptyManager.typeSubmitWithResult(pane.id, 'the second brief')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await result).toMatchObject({ typed: true, submitted: false, enterWithheld: 'no-composer' })
    expect(pane.enters()).toBe(1)
  })

  it('a composer that paints the paste late (load) still gets its Enter once it shows the brief', async () => {
    const pane = await readyPane(({ out }) => { out(COMPOSER('')); setTimeout(() => out(COMPOSER('the second brief')), 1_500) })
    const result = ptyManager.typeSubmitWithResult(pane.id, 'the second brief')
    await vi.advanceTimersByTimeAsync(6_000)
    expect(await result).toMatchObject({ typed: true, submitted: true })
    expect(pane.enters()).toBe(2)
  })

  it('a reply that merely says "do you want to" and a multi-line brief (placeholder) are not prompts: submitted', async () => {
    const pane = await readyPane()
    pane.out(at(9, '⏺ Do you want to keep the old name too?') + COMPOSER('')) // Claude puts the cursor back in its composer
    const result = ptyManager.typeSubmitWithResult(pane.id, 'line one\nDo you want to rename the helper?\nline three')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await result).toMatchObject({ typed: true, submitted: true })
  })

  it('a TUI that never stops re-asserting is bounded: the Enter is withheld within ~5 s, and says why', async () => {
    let storm: ReturnType<typeof setInterval> | undefined
    const pane = await readyPane(({ out }) => { storm = setInterval(() => out(CLAUDE_REASSERT), 100) })
    try {
      const result = ptyManager.typeSubmitWithResult(pane.id, 'the second brief')
      let settled = false
      void result.then(() => { settled = true })
      await vi.advanceTimersByTimeAsync(4_000)
      expect(settled).toBe(false)
      await vi.advanceTimersByTimeAsync(2_000)
      expect(await result).toMatchObject({ typed: true, submitted: false, enterWithheld: 'input-not-settled' })
      expect(pane.enters()).toBe(1)
    } finally {
      clearInterval(storm)
    }
  })
})
