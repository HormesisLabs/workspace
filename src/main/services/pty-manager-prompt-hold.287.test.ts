import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// 287: the REAL create() → onData → screen mirror → inbox → Deliver now path, against lane 278's fake Claude TUI (its
// composer box, prompts and paste echo are the measured 2.1.286 shapes). A click on a held pane is answered: delivered
// once the prompt is gone, or held with the rule and row that hold it — never a silent re-park, never an Enter into a
// real prompt.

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

describe('287 · Deliver now on a prompt hold, end to end', () => {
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

  async function readyPane() {
    const pane = spawnClaude()
    ids.push(pane.id)
    pane.out(ZSH_PROMPT + ZSH_EXEC + CLAUDE_INIT + COMPOSER(''))
    owns(true)
    const first = ptyManager.typeSubmitWithResult(pane.id, 'the first brief')
    await vi.advanceTimersByTimeAsync(3_000)
    expect(await first).toMatchObject({ typed: true, submitted: true })
    await vi.advanceTimersByTimeAsync(2_000)
    return pane
  }

  async function parkedBehind(screen: string) {
    const pane = await readyPane()
    pane.prompt(screen)
    await vi.advanceTimersByTimeAsync(10) // the mirror parses on the next tick
    const handle = ptyManager.queueInput(pane.id, 'the second brief')
    handle.delivery.catch(() => {})
    expect(await handle.decided).toMatchObject({ parked: true, reason: expect.stringMatching(/showing a prompt/) })
    return { pane, handle }
  }

  it.each([
    ['a Write permission prompt', PERMISSION_PROMPT + BLINK(true), 'question-no-composer', 'Do you want to create marker.txt?'],
    ['AskUserQuestion', ASK_PROMPT, 'select', '❯ 1. Yes, create it'],
    // At the fake pane's 80 columns the plan's question wraps, so its select row is the first match.
    ['plan approval', PLAN_PROMPT, 'select', '❯ 1. Yes, auto-accept edits'],
  ])('%s up: the click is held with the rule and the row; nothing typed, nothing answered', async (_name, screen, rule, line) => {
    const { pane } = await parkedBehind(screen)
    expect(ptyManager.getInboxItems(pane.id)[0]).toMatchObject({ dialog: 'answer a prompt', prompt: { rule, line } })
    expect(ptyManager.getInboxSnapshot()[pane.id]).toMatchObject({ dialog: 'answer a prompt', prompt: { rule, line } })
    const typedBefore = pane.typed().length
    const click = ptyManager.deliverInboxChecked(pane.id)
    // Past the typing path's 60 s readiness wait: a click that slipped past the inbox hold fails here on its outcome,
    // not on a test timeout (278's typing gate would still refuse to type into the prompt).
    await vi.advanceTimersByTimeAsync(65_000)
    expect(await click).toMatchObject({ outcome: 'held', dialog: 'answer a prompt', prompt: { rule, line } })
    await vi.advanceTimersByTimeAsync(12_000) // two prompt re-reads
    expect(pane.typed().length).toBe(typedBefore)
    expect(pane.answered()).toBe(0)
    expect(ptyManager.getInboxSnapshot()[pane.id]).toMatchObject({ count: 1, dialog: 'answer a prompt' })
  })

  it('the prompt gone (answered in the pane): the click delivers at once, through the composer, with one Enter', async () => {
    const { pane, handle } = await parkedBehind(PERMISSION_PROMPT)
    pane.clearPrompt()
    pane.out('\x1b[2J' + at(9, '  ⎿  Interrupted · What should Claude do instead?') + COMPOSER(''))
    const click = ptyManager.deliverInboxChecked(pane.id)
    await vi.advanceTimersByTimeAsync(3_000)
    expect(await click).toEqual({ outcome: 'delivered', count: 1 })
    expect(await handle.delivery).toMatchObject({ typed: true, submitted: true })
    expect(pane.enters()).toBe(2)
    expect(pane.answered()).toBe(0)
    expect(ptyManager.getInboxSnapshot()[pane.id]).toBeUndefined()
  })

  it('a hook-reported prompt names itself as the hook (no screen row)', async () => {
    const pane = await readyPane()
    ptyManager.setAgentHookState(pane.id, 'notification', 'Claude needs your permission to use Write')
    const handle = ptyManager.queueInput(pane.id, 'the second brief')
    handle.delivery.catch(() => {})
    expect(await handle.decided).toMatchObject({ parked: true })
    expect(ptyManager.getInboxItems(pane.id)[0]).toMatchObject({ prompt: { rule: 'hook' } })
    const click = ptyManager.deliverInboxChecked(pane.id)
    await vi.advanceTimersByTimeAsync(65_000)
    expect(await click).toMatchObject({ outcome: 'held', prompt: { rule: 'hook' } })
    expect(pane.enters()).toBe(1)
  })
})

// 287 r2 (N1, PM ruling): the human answers the prompt in the pane. That answer key went to the PROMPT, not the composer:
// it is no composer touch, so the parked message goes as soon as the prompt is gone — not after the 5-minute countdown.
describe('287 r2 · answering the prompt releases the parked message', () => {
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

  async function parkedBehind(screen: string, before?: (pane: ReturnType<typeof spawnClaude>) => Promise<void>) {
    const pane = spawnClaude()
    ids.push(pane.id)
    pane.out(ZSH_PROMPT + ZSH_EXEC + CLAUDE_INIT + COMPOSER(''))
    owns(true)
    const first = ptyManager.typeSubmitWithResult(pane.id, 'the first brief')
    await vi.advanceTimersByTimeAsync(3_000)
    expect(await first).toMatchObject({ typed: true, submitted: true })
    await vi.advanceTimersByTimeAsync(2_000)
    await before?.(pane)
    pane.prompt(screen)
    await vi.advanceTimersByTimeAsync(10)
    const handle = ptyManager.queueInput(pane.id, 'the second brief')
    handle.delivery.catch(() => {})
    expect(await handle.decided).toMatchObject({ parked: true, reason: expect.stringMatching(/showing a prompt/) })
    return { pane, handle }
  }
  /** The human's key goes to the prompt; Claude then draws the prompt gone and its composer back (as measured). */
  // 595: the composer comes back with whatever the human had typed before the prompt (default: nothing). Workspace now reads
  // an empty composer on screen as "no draft", so a fixture must draw the draft it means to protect.
  async function answer(pane: ReturnType<typeof spawnClaude>, key: string, composer = '') {
    ptyManager.write(pane.id, key)
    await vi.advanceTimersByTimeAsync(50)
    pane.clearPrompt()
    pane.out('\x1b[2J' + at(9, '  ⎿  Interrupted · What should Claude do instead?') + COMPOSER(composer))
  }

  it.each([
    ['Esc', '\x1b', PERMISSION_PROMPT],
    ['Enter', '\r', PERMISSION_PROMPT],
    ['the digit 3 ("No")', '3', PERMISSION_PROMPT],
    ['↓ then Enter', '\x1b[B', ASK_PROMPT],
  ])('%s answers it: the parked message is delivered within 6 s, one Enter, nothing answered by Workspace', async (_name, key, screen) => {
    const { pane, handle } = await parkedBehind(screen)
    const enters0 = pane.enters()
    if (key === '\x1b[B') { ptyManager.write(pane.id, key); await answer(pane, '\r') } else await answer(pane, key)
    const humanEnters = pane.typed().filter((t) => t === '\r').length - enters0 // the human's own answer Enter, if any
    await vi.advanceTimersByTimeAsync(6_000)
    expect(ptyManager.getInboxSnapshot()[pane.id]).toBeUndefined() // first: a touch would leave it parked (countdown)
    expect(pane.enters()).toBe(enters0 + humanEnters + 1)
    expect(await handle.delivery).toMatchObject({ typed: true, submitted: true })
  })

  it('a draft typed BEFORE the prompt stays protected after the answer: still parked as a draft, nothing typed', async () => {
    const { pane } = await parkedBehind(PERMISSION_PROMPT, async (p) => {
      ptyManager.write(p.id, 'my own words')
      p.out(COMPOSER('my own words'))
      await vi.advanceTimersByTimeAsync(10)
    })
    const typed0 = pane.typed().length
    await answer(pane, '\x1b', 'my own words')
    await vi.advanceTimersByTimeAsync(12_000)
    expect(pane.typed().length).toBe(typed0 + 1) // only the human's Esc
    expect(ptyManager.getInboxSnapshot()[pane.id]).toMatchObject({ count: 1, draft: true })
  })

  it('a paste while the prompt is up is no answer: it counts as text (672b: held as a draft until Claude draws the composer)', async () => {
    const { pane } = await parkedBehind(PERMISSION_PROMPT)
    ptyManager.write(pane.id, 'line one\nline two')
    await answer(pane, '\x1b', 'line one line two')
    await vi.advanceTimersByTimeAsync(12_000)
    expect(ptyManager.getInboxSnapshot()[pane.id]).toMatchObject({ count: 1, draft: true })
    expect(ptyManager.getInboxSnapshot()[pane.id].dialog).toBeUndefined()
  })

  it('672b r3: a paste while the prompt is up that Claude never SHOWED in the composer stays protected (asymmetric safety)', async () => {
    // Its text was never drawn, so the composer drawn back afterwards is no proof it is gone: a draft, never typed beside.
    const { pane } = await parkedBehind(PERMISSION_PROMPT)
    const typed0 = pane.typed().length
    ptyManager.write(pane.id, 'line one\nline two')
    await answer(pane, '\x1b')
    await vi.advanceTimersByTimeAsync(12_000)
    expect(ptyManager.getInboxSnapshot()[pane.id]).toMatchObject({ count: 1, draft: true })
    expect(pane.typed().length).toBe(typed0 + 2) // the human's paste and Esc only
  })

  it('a digit typed into a real composer on a misread screen (candidate A) is text: still a touch', async () => {
    const pane = spawnClaude()
    ids.push(pane.id)
    pane.out(ZSH_PROMPT + ZSH_EXEC + CLAUDE_INIT + COMPOSER(''))
    owns(true)
    const first = ptyManager.typeSubmitWithResult(pane.id, 'the first brief')
    await vi.advanceTimersByTimeAsync(3_000)
    expect(await first).toMatchObject({ submitted: true })
    await vi.advanceTimersByTimeAsync(2_000)
    pane.out(at(5, '❯ 1. ship the hotfix 2. then the suite') + COMPOSER('')) // a transcript line read as a select
    await vi.advanceTimersByTimeAsync(10)
    const handle = ptyManager.queueInput(pane.id, 'the second brief')
    handle.delivery.catch(() => {})
    expect(await handle.decided).toMatchObject({ parked: true })
    expect(ptyManager.getInboxItems(pane.id)[0]).toMatchObject({ prompt: { rule: 'select', line: '❯ 1. ship the hotfix 2. then the suite' } })
    ptyManager.write(pane.id, '7')
    pane.out(at(5, '') + COMPOSER('7')) // the false row scrolls away; the composer holds the human's "7"
    await vi.advanceTimersByTimeAsync(12_000)
    expect(ptyManager.getInboxSnapshot()[pane.id]).toMatchObject({ count: 1, draft: true })
  })
})
