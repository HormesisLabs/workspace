import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
vi.mock('./claude-screen', async (orig) => ({ ...(await orig<typeof import('./claude-screen')>()), screenBlock: () => ({ block: null, composer: '' }), composerShowsBrief: () => ({ ok: true, composer: '' }) }))

// 373: the first Codex agent on a new machine. Its pane opens on Codex's sign-in screen (real capture). The brief must
// wait there — Enter would pick "Sign in with ChatGPT", and on the API-key screen the brief would be saved as the key —
// the pane is reported as a sign-in (dialog 'login'), and once the human has signed in and Codex draws its composer the
// held brief is typed, once. The REAL create() → onData → gate path against a fake node-pty (258's harness).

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
  agentOwnsForeground: vi.fn(async () => true),
  agentForegroundObservation: vi.fn(async () => ({ owned: true, takenAt: Date.now() })),
}))
vi.mock('../../shared/claude', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../shared/claude')>()), claudeEnvPrefix: () => '', claudeThemeFlag: () => '', claudeSpawnPromptFlag: () => '' }))
vi.mock('./agent-last-message', async original => ({ ...(await original<typeof import('./agent-last-message')>()), readAgentLastMessage: vi.fn(async () => ({ found: false })) }))
vi.mock('./codex-launch-receipt', () => ({ watchCodexLaunchReceipt: vi.fn() }))
vi.mock('./tab-store', () => ({ tabStore: { findPaneBySessionId: () => ({ leaf: { codexSessionId: 'conversation', codexRolloutPath: '/rollout', cwd: '/test' } }) } }))

import { ptyManager } from './pty-manager'
import { readAgentLastMessage } from './agent-last-message'
import { watchCodexLaunchReceipt } from './codex-launch-receipt'
import { CODEX_SIGN_IN } from './agent-dialogs.fixtures'

const internal = ptyManager as any
const ids: string[] = []
const tick = (ms = 2500) => vi.advanceTimersByTimeAsync(ms)
const at = (row: number, col: number) => `\x1b[${row};${col}H`
const BROWSER_WAIT = `\x1b[2J${at(1, 3)}Finish signing in via your browser${at(3, 3)}If the link doesn't open automatically, press${at(3, 50)}c${at(3, 52)}to copy it:`
const SIGNED_IN = `\x1b[2J${at(1, 3)}✓ Signed in with your ChatGPT account${at(5, 3)}Press${at(5, 9)}\x1b[1menter\x1b[22m${at(5, 15)}to continue`
// 672b r4: Codex's placeholder is FAINT, the cursor right after `› ` (measured 0.166/0.172): the last-moment screen check
// reads anything else on the composer row as text.
const COMPOSER = `\x1b[?2026h\x1b[2J${at(1, 3)}>_ OpenAI Codex (v0.159.2)${at(5, 1)}› \x1b[2mAsk Codex to do anything\x1b[22m${at(9, 1)}? for shortcuts${at(5, 3)}\x1b[?2026l\x1b[?2004h`

beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(new Date('2026-10-08T08:00:00Z'))
  vi.mocked(readAgentLastMessage).mockResolvedValue({ found: false, conversationId: null, reason: 'fixture' } as never)
  vi.mocked(watchCodexLaunchReceipt).mockResolvedValue({ confirm: vi.fn(async () => ({ status: 'confirmed' })), retryAllowed: true, setTypedAt() {}, dispose() {} } as never)
})
afterEach(async () => { ids.splice(0).forEach(id => ptyManager.kill(id)); await internal.draftInbox.failAll('test over', 0); vi.useRealTimers(); vi.clearAllMocks() })


// r6 (PM ruling, after five review rounds): the pane is "sign-in pending" from the first sign-in screen on, and ONLY THE
// HUMAN ends that: "I've signed in" on the Needs-you item, or Deliver now on the inbox chip. No screen, no cut, no pause,
// no keystroke, no hook and no transcript does; the CLI is never asked. Every check below also asserts that not one byte
// is written to the CLI that the human did not key.
const FIRST_FRAME_END = CODEX_SIGN_IN.indexOf('\x1b[?2026l') + '\x1b[?2026l'.length
/** Far beyond the delivery and readiness timers a release would have to wait for (the longest is 60 s). */
const LONG = 10 * 60_000
// Each case advances fake time by tens of minutes; on a loaded host that alone can pass the default 5 s (reviews r5).
vi.setConfig({ testTimeout: 30_000 })
const CLAUDE_LOGIN = 'Select login method:\r\n ❯ 1. Claude account with subscription\r\n Enter to confirm · Esc to exit'

/** An agent pane on its CLI's sign-in screen with a brief parked behind it. */
async function signInPane(kind: 'codex' | 'claude' = 'codex', journalKey?: string) {
  const id = ptyManager.create({ cwd: process.cwd(), kind, autoCommand: kind, ...(journalKey ? { journalKey } : {}) }); ids.push(id)
  const pty = ptyInstances.at(-1)!
  const out = (text: string) => pty.onData.mock.calls[0][0](text)
  out('\x1b]133;A\x07'); await tick(500)
  out((kind === 'codex' ? CODEX_SIGN_IN : CLAUDE_LOGIN) + '\x1b[?2004h')
  const handle = ptyManager.queueInput(id, 'the brief'); void handle.delivery.catch(() => {})
  await tick(10_000)
  const writes = () => pty.write.mock.calls.map(c => String(c[0]))
  const launched = writes().length
  const human: string[] = []
  const closes: string[] = []
  ptyManager.setDialogListener((e) => { if (e.id === id && e.closed) closes.push(e.closed.kind) })
  return {
    id, out, handle, closes, pty,
    key: (k: string) => { human.push(k); ptyManager.write(id, k) },
    briefs: () => writes().filter(w => w.includes('the brief')).length,
    /** Held: the dialog is up, nothing was reported closed, and no byte was written that the human did not key. */
    held: (what: string) => {
      expect(ptyManager.agentDialog(id)?.kind, what).toBe('login')
      expect(ptyManager.signInPending(id), what).toBe(true)
      expect(closes, what).toEqual([])
      const auto = writes().slice(launched); for (const k of human) auto.splice(auto.indexOf(k), 1)
      expect(auto, `${what}: automatic bytes`).toEqual([])
    },
  }
}
type Pane = Awaited<ReturnType<typeof signInPane>>
/** The human signs in for real: Enter, browser wait, signed in, Enter, composer. */
const signIn = async (p: Pane) => { p.key('\r'); p.out(BROWSER_WAIT); await tick(5_000); p.out(SIGNED_IN); await tick(5_000); p.key('\r'); p.out(COMPOSER); await tick(10_000) }
/** Released: closed once, and the parked brief typed exactly once. */
const delivered = async (p: Pane) => {
  await tick(20_000)
  expect(ptyManager.agentDialog(p.id)).toBeNull()
  expect(ptyManager.signInPending(p.id)).toBe(false)
  expect(p.closes).toEqual(['login'])
  expect(await p.handle.delivery).toMatchObject({ typed: true })
  expect(p.briefs()).toBe(1)
}

afterEach(() => { ptyManager.setDialogListener(null) })

it('373: a new Codex on its sign-in screen holds the brief and reads as a sign-in; signed in, it is still held until the human says so', async () => {
  const p = await signInPane()
  p.held('on the menu')
  expect(await p.handle.decided).toMatchObject({ parked: true, reason: 'Codex asked you to sign in in this pane; once you have, click "I\'ve signed in" on its Needs-you item, or Deliver now' })
  expect(ptyManager.getAgentStates()[p.id]).toBe('blocked')
  // The sign-in screen is up: quit names it a setup screen (quit-guard asks nothing).
  expect(ptyManager.getBusyAgents([p.id])).toEqual([{ sessionId: p.id, state: 'blocked', dialog: 'login' }])
  await signIn(p)
  p.held('signed in, composer on screen')
  await tick(LONG)
  p.held('ten minutes later')
  // Its sign-in screens are gone, the human has not confirmed: the CLI may be working, so a quit must ask.
  expect(ptyManager.getBusyAgents([p.id])).toEqual([{ sessionId: p.id, state: 'blocked' }])
  expect(ptyManager.humanSaysSignedIn(p.id)).toEqual({ ok: true })
  await delivered(p)
})

it('373 r6: nothing the pane does on its own ends the hold: output, the human typing a prompt, a turn ending (Codex\'s Stop hook), ten minutes each', async () => {
  const p = await signInPane()
  await signIn(p)
  p.key('h'); p.out('h'); p.key('i'); p.out('i'); p.key('\r'); p.out('\r\n› hi\r\n• Hello.\r\n'); await tick(LONG)
  p.held('he asked Codex something himself and it answered')
  ptyManager.setCodexLifecycle(p.id, 'idle', { event: 'Stop' }); await tick(LONG)
  p.held('Codex reported its turn ended')
  ptyManager.setCodexLifecycle(p.id, 'working', { event: 'UserPromptSubmit' }); ptyManager.setCodexLifecycle(p.id, 'idle'); await tick(LONG)
  p.held('more lifecycle events')
  ptyManager.deliverInbox(p.id)
  await delivered(p)
})

it('373 r6: Claude\'s sign-in is held the same way: arrows + Enter on the login menu, a pasted code, text at the prompt, its Stop hook; then "I\'ve signed in"', async () => {
  const p = await signInPane('claude')
  expect(await p.handle.decided).toMatchObject({ parked: true, reason: 'Claude asked you to sign in in this pane; once you have, click "I\'ve signed in" on its Needs-you item, or Deliver now' })
  // Claude redraws its screen for each step (the menu does not stay above the next one).
  p.key('\x1b[A'); p.key('\r'); p.out('\x1b[2J\x1b[HOpening browser to sign in…\r\nPaste code here if prompted >'); await tick(LONG)
  p.held('ArrowUp + Enter, browser step')
  p.key('\x1b[B'); p.key('\x1b[200~4/0AbCdEf-code\x1b[201~'); p.key('\r'); p.out('\x1b[2J\x1b[HLogin successful.\r\n❯ '); await tick(LONG)
  p.held('a pasted code and Enter')
  p.key('h'); p.out('h'); p.key('\x7f'); p.out('\b \b'); await tick(LONG)
  p.held('text typed at the prompt')
  ptyManager.setAgentHookState(p.id, 'stop'); await tick(LONG)
  p.held('Claude reported its turn ended')
  expect(ptyManager.humanSaysSignedIn(p.id)).toEqual({ ok: true })
  await tick(5_000)
  expect(ptyManager.agentDialog(p.id)).toBeNull()
  expect(p.closes).toEqual(['login'])
})

// Review r1: the browser-wait screen in two PTY chunks after Enter. r2: the captured screen replayed after Esc and cut
// after the header's "(v". r3: replayed only through its first complete frame (the composer), the overlay withheld.
it.each([
  ['r1: browser wait, heading then second line', '\r', '\x1b[2J\x1b[1;3HFinish signing in via your browser', "\x1b[3;3HIf the link doesn't open automatically, press c to copy it:"],
  ['r2: the capture after Esc, cut after "(v"', '\x1b', CODEX_SIGN_IN.slice(0, CODEX_SIGN_IN.indexOf('(v') + 2), CODEX_SIGN_IN.slice(CODEX_SIGN_IN.indexOf('(v') + 2)],
  ['r3: the capture after Esc, cut after its complete composer frame', '\x1b', CODEX_SIGN_IN.slice(0, FIRST_FRAME_END), CODEX_SIGN_IN.slice(FIRST_FRAME_END)],
  ['the capture after Esc, cut inside the sign-in frame', '\x1b', CODEX_SIGN_IN.slice(0, CODEX_SIGN_IN.indexOf('Welcome') + 7), CODEX_SIGN_IN.slice(CODEX_SIGN_IN.indexOf('Welcome') + 7)],
])('373 r6, %s: no close and no automatic byte at 15 s, at ten minutes, or when the rest arrives; then exactly one delivery on the human\'s word', async (_, key, first, second) => {
  const p = await signInPane()
  p.key(key)
  p.out(first); await tick(15_000)
  p.held('15 s after the first piece')
  await tick(LONG)
  p.held('ten minutes after the first piece')
  p.out(second); await tick(LONG)
  p.held('ten minutes after the second piece')
  if (key === '\r') { p.out(SIGNED_IN); await tick(5_000); p.key('\r'); p.out(COMPOSER); await tick(10_000) } else await signIn(p)
  p.held('really signed in now')
  expect(ptyManager.humanSaysSignedIn(p.id)).toEqual({ ok: true })
  await delivered(p)
})

it('373 r6: the captured redraw after Esc cut at every 97th byte and at the frame boundary, 20 s between the pieces: never a byte', async () => {
  const cuts = [FIRST_FRAME_END - 1, FIRST_FRAME_END, FIRST_FRAME_END + 1]
  for (let c = 97; c < CODEX_SIGN_IN.length; c += 97) cuts.push(c)
  const p = await signInPane()
  for (const cut of cuts) {
    p.key('\x1b')
    p.out(CODEX_SIGN_IN.slice(0, cut)); await tick(20_000)
    p.held(`cut ${cut}: 20 s after the prefix`)
    p.out(CODEX_SIGN_IN.slice(cut)); await tick(20_000)
    p.held(`cut ${cut}: after the suffix`)
  }
})

describe('373 r6: the two human actions, and when they are refused', () => {
  it('"I\'ve signed in": refused while a sign-in screen is what the pane shows, accepted at the composer; not pending afterwards', async () => {
    const p = await signInPane()
    expect(ptyManager.humanSaysSignedIn(p.id)).toEqual({ ok: false, why: 'screen-up' })
    p.key('\r'); p.out(BROWSER_WAIT); await tick(2_000)
    expect(ptyManager.humanSaysSignedIn(p.id)).toEqual({ ok: false, why: 'screen-up' })
    p.out(SIGNED_IN); await tick(2_000)
    expect(ptyManager.humanSaysSignedIn(p.id), 'on "Signed in · Press enter to continue" a message would be typed into that screen').toEqual({ ok: false, why: 'screen-up' })
    p.held('refused three times')
    p.key('\r'); p.out(COMPOSER); await tick(10_000)
    expect(ptyManager.humanSaysSignedIn(p.id)).toEqual({ ok: true })
    await delivered(p)
    expect(ptyManager.humanSaysSignedIn(p.id)).toEqual({ ok: false, why: 'not-pending' })
  })

  it('Deliver now: not on the sign-in menu, not on the browser wait; at the composer it ends the hold and delivers once', async () => {
    const p = await signInPane()
    ptyManager.deliverInbox(p.id); await tick(10_000)
    p.held('Deliver now on the sign-in menu itself')
    p.key('\r'); p.out(BROWSER_WAIT); await tick(5_000)
    ptyManager.deliverInbox(p.id); await tick(10_000)
    p.held('Deliver now on the browser-wait screen')
    p.out(SIGNED_IN); await tick(2_000); p.key('\r'); p.out(COMPOSER); await tick(10_000)
    p.held('composer, nobody clicked')
    ptyManager.deliverInbox(p.id)
    await delivered(p)
  })

  it('a sign-in screen that comes back after the human\'s word (signed out again) holds the pane again', async () => {
    const p = await signInPane()
    await signIn(p)
    ptyManager.humanSaysSignedIn(p.id); await tick(20_000)
    expect(ptyManager.signInPending(p.id)).toBe(false)
    p.out(CODEX_SIGN_IN); await tick(1_000)
    expect(ptyManager.agentDialog(p.id)?.kind).toBe('login')
    expect(ptyManager.signInPending(p.id)).toBe(true)
  })
})

describe('373 r6: a CLI restart or a pane restart does not end a pending sign-in', () => {
  it('the CLI quits and is started again in the same pane (no sign-in screen this time): held from its start until the human acts', async () => {
    const p = await signInPane()
    p.key('\x03'); p.out('\x1b[?2004l\x1b[?1049l% '); await tick(2_000)
    expect(ptyManager.agentDialog(p.id), 'the dialog went with the CLI').toBeNull()
    expect(ptyManager.signInPending(p.id), 'the sign-in did not').toBe(true)
    // He signs in elsewhere (`codex login` in a terminal), then starts Codex in the pane again himself.
    p.key('codex\r'); p.out('codex\r\n'); await tick(1_000)
    expect(ptyManager.agentDialog(p.id), 'the shell echoing his command is no agent').toBeNull()
    p.out('\x1b[?2004h\x1b[?1049h' + COMPOSER); await tick(LONG)
    expect(ptyManager.agentDialog(p.id)?.kind, 'a composer and ten minutes').toBe('login')
    expect(p.briefs()).toBe(0)
    expect(ptyManager.humanSaysSignedIn(p.id)).toEqual({ ok: true })
    await tick(20_000)
    expect(ptyManager.signInPending(p.id)).toBe(false)
  })

  it('the pane is restarted (a new PTY for the same pane) and its CLI opens on its composer: held, and released by "I\'ve signed in"', async () => {
    const first = await signInPane('codex', 'pane-nora')
    first.held('first PTY')
    ptyManager.kill(first.id)
    const id = ptyManager.create({ cwd: process.cwd(), kind: 'codex', autoCommand: 'codex', journalKey: 'pane-nora' }); ids.push(id)
    const pty = ptyInstances.at(-1)!
    const out = (text: string) => pty.onData.mock.calls[0][0](text)
    out('\x1b]133;A\x07'); await tick(2_000)
    out('\x1b[?2004h' + COMPOSER); await tick(10_000)
    expect(ptyManager.signInPending(id), 'the pane, not the PTY, is pending').toBe(true)
    expect(ptyManager.agentDialog(id)?.kind).toBe('login')
    const handle = ptyManager.queueInput(id, 'second brief'); void handle.delivery.catch(() => {})
    await tick(LONG)
    expect(pty.write.mock.calls.map(c => String(c[0])).some(w => w.includes('second brief')), 'held for ten minutes').toBe(false)
    expect(ptyManager.humanSaysSignedIn(id)).toEqual({ ok: true })
    await tick(20_000)
    expect(await handle.delivery).toMatchObject({ typed: true })
    // And a third PTY for that pane is not held any more.
    ptyManager.kill(id)
    const again = ptyManager.create({ cwd: process.cwd(), kind: 'codex', autoCommand: 'codex', journalKey: 'pane-nora' }); ids.push(again)
    const pty3 = ptyInstances.at(-1)!
    pty3.onData.mock.calls[0][0]('\x1b]133;A\x07'); await tick(2_000)
    pty3.onData.mock.calls[0][0]('\x1b[?2004h' + COMPOSER); await tick(5_000)
    expect(ptyManager.signInPending(again)).toBe(false)
    expect(ptyManager.agentDialog(again)).toBeNull()
  })

  it('another pane is not affected', async () => {
    const a = await signInPane('codex', 'pane-a')
    a.held('pane a')
    const id = ptyManager.create({ cwd: process.cwd(), kind: 'codex', autoCommand: 'codex', journalKey: 'pane-b' }); ids.push(id)
    const pty = ptyInstances.at(-1)!
    pty.onData.mock.calls[0][0]('\x1b]133;A\x07'); await tick(2_000)
    pty.onData.mock.calls[0][0]('\x1b[?2004h' + COMPOSER); await tick(5_000)
    expect(ptyManager.signInPending(id)).toBe(false)
  })
})

// 373b, review r6 P1: a key changes nothing on a screen. Both human actions stay refused until the DISPLAY (the pane's
// screen mirror) shows the sign-in screen replaced.
describe('373b: a key with no new screen after it lifts no veto', () => {
  const NOTHING_DRAWN = '\x1b[?25l\x1b[6;1H\x1b[?25h\x1b[0m'
  const refusedBoth = async (p: Pane, what: string) => {
    expect(ptyManager.humanSaysSignedIn(p.id), `${what}: "I've signed in"`).toEqual({ ok: false, why: 'screen-up' })
    ptyManager.deliverInbox(p.id); await tick(10_000)
    p.held(`${what}: Deliver now`)
    expect(p.briefs(), what).toBe(0)
  }

  it.each([['Enter', '\r'], ['Esc', '\x1b'], ['a digit', '2']])('%s on the sign-in menu, then no output, then escape output that draws nothing: both actions refused, nothing typed; accepted once a new screen is drawn', async (_, key) => {
    const p = await signInPane()
    p.key(key); await tick(5_000)
    await refusedBoth(p, 'the key, no output')
    p.out(NOTHING_DRAWN); await tick(5_000)
    await refusedBoth(p, 'cursor and colour codes only')
    p.key(key); await tick(LONG)
    await refusedBoth(p, 'the key again, ten minutes')
    p.out(COMPOSER); await tick(5_000)
    expect(ptyManager.humanSaysSignedIn(p.id), 'the composer replaced the menu').toEqual({ ok: true })
    await delivered(p)
  })

  it('the marker moved (text drawn, none of it a sign-in line) and Enter with no output: the menu is still on screen, both refused', async () => {
    const p = await signInPane()
    p.key('\x1b[B'); p.out(`${at(6, 1)}  1. Sign in with ChatGPT     ${at(9, 1)}> 2. Sign in with Device Code`); await tick(2_000)
    p.key('2'); p.out(`${at(9, 1)}> 2. Sign in with Device Code`); await tick(2_000)
    await refusedBoth(p, 'a digit and a redrawn row')
    p.key('\r'); await tick(5_000)
    await refusedBoth(p, 'Enter, no output')
  })

  it('Deliver now after a real replacement delivers once (the positive control)', async () => {
    const p = await signInPane()
    p.key('\r'); await tick(2_000)
    await refusedBoth(p, 'Enter, no output')
    p.out(BROWSER_WAIT); await tick(2_000); p.out(SIGNED_IN); await tick(2_000); p.key('\r'); await tick(2_000)
    await refusedBoth(p, 'Enter on "Signed in", nothing drawn yet')
    p.out(COMPOSER); await tick(5_000)
    ptyManager.deliverInbox(p.id)
    await delivered(p)
  })
})

// 373b r2, review 373b P1: the screen mirror parses on a later tick. An action taken before it has parsed a sign-in frame
// that already arrived must be refused: by the output itself, by the key rule, or because the mirror is behind.
describe('373b r2: neither human action is accepted against a mirror that has not parsed the pane\'s output', () => {
  /** Pending, the composer drawn and parsed (the mirror shows no sign-in), a brief parked. */
  const atComposer = async () => { const p = await signInPane(); p.key('\r'); p.out(COMPOSER); await tick(5_000); p.held('composer, parsed'); return p }
  const stillHeld = (p: Pane, what: string) => { p.held(what); expect(p.briefs(), what).toBe(0) }

  it.each([['with Enter after it', true], ['with no key', false]])('a sign-in frame arrives and is not parsed yet, %s: "I\'ve signed in" is refused and nothing is typed; parsed, it is still refused', async (_, key) => {
    const p = await atComposer()
    p.out(BROWSER_WAIT); if (key) p.key('\r')
    expect(ptyManager.humanSaysSignedIn(p.id), 'same tick as the frame').toEqual({ ok: false, why: 'screen-up' })
    stillHeld(p, 'unparsed frame')
    await tick(5_000)
    expect(ptyManager.humanSaysSignedIn(p.id), 'parsed: the browser wait is on screen').toEqual({ ok: false, why: 'screen-up' })
    await tick(LONG); stillHeld(p, 'ten minutes')
  })

  it.each([['with Enter after it', true], ['with no key', false]])('the same frame, %s: Deliver now (both entry points) releases nothing', async (_, key) => {
    const p = await atComposer()
    p.out(BROWSER_WAIT); if (key) p.key('\r')
    ptyManager.deliverInbox(p.id)
    stillHeld(p, 'deliverInbox, unparsed frame')
    await tick(20_000); stillHeld(p, 'deliverInbox, 20 s later')
    const checked = ptyManager.deliverInboxChecked(p.id); void checked.catch(() => {})
    await tick(5_000)
    expect(await checked).toMatchObject({ outcome: 'held' })
    await tick(LONG); stillHeld(p, 'deliverInboxChecked waited for the mirror and found the sign-in')
  })

  it('output that is NOT a sign-in, not parsed yet: refused in the same tick (the mirror is behind), accepted once it has caught up', async () => {
    const p = await atComposer()
    p.out(`${at(3, 3)}h${at(5, 3)}`) // 672b r4: output above the composer (not onto its row: that would be text in it)
    expect(ptyManager.humanSaysSignedIn(p.id), 'the mirror has not parsed the last chunk').toEqual({ ok: false, why: 'screen-up' })
    stillHeld(p, 'mirror behind')
    const read = ptyManager.signInScreenRead(p.id); await tick(100); await read
    expect(ptyManager.humanSaysSignedIn(p.id), 'caught up: no sign-in screen').toEqual({ ok: true })
    await delivered(p)
  })

  it('Deliver now through the checked entry point waits for the mirror, then delivers once after a genuine replacement', async () => {
    const p = await atComposer()
    p.out(`${at(3, 3)}h${at(5, 3)}`) // 672b r4: output above the composer (not onto its row: that would be text in it)
    const checked = ptyManager.deliverInboxChecked(p.id); void checked.catch(() => {})
    await delivered(p)
    expect(await checked).not.toMatchObject({ outcome: 'held' })
  })
})

// 373b, review r6 P2: the hold comes back when an agent UI takes the screen, by the carried frame detection: however the
// PTY cut the alt-screen switch, and whoever started the CLI.
describe('373b: a pending sign-in is restored on every restart path, whatever the chunk boundaries', () => {
  const RESTARTS: Array<[string, string[]]> = [
    ['in one chunk', ['\x1b[?2004h\x1b[?1049h' + COMPOSER]],
    ['split inside the alt-screen switch', ['\x1b[?2004h\x1b[?10', '49h' + COMPOSER]],
    ['split after ESC', ['\x1b[?2004h\x1b', '[?1049h' + COMPOSER]],
    // r2 (review 373b, P2): the carry is the tail of everything unrecognised, not of the last chunk.
    ['in three chunks', ['\x1b[?2004h\x1b[?10', '4', '9h' + COMPOSER]],
    ['one byte per chunk', ['\x1b[?2004h', ...'\x1b[?1049h', COMPOSER]],
    ['one byte per chunk, the composer too', [...('\x1b[?2004h\x1b[?1049h' + COMPOSER)]],
  ]
  it.each(RESTARTS)('the CLI is started again by hand, its first frame %s: the item is back, a new brief is held as a sign-in, and only the human\'s word ends it', async (_, chunks) => {
    const p = await signInPane()
    p.key('\x03'); p.out('\x1b[?2004l\x1b[?1049l% '); await tick(2_000)
    expect(ptyManager.agentDialog(p.id)).toBeNull()
    p.key('codex\r'); p.out('codex\r\n'); await tick(1_000)
    for (const chunk of chunks) p.out(chunk)
    await tick(5_000)
    expect(ptyManager.agentDialog(p.id)?.kind, 'the sign-in item is raised again').toBe('login')
    const second = ptyManager.queueInput(p.id, 'second brief'); void second.delivery.catch(() => {})
    expect(await second.decided).toMatchObject({ parked: true })
    await tick(LONG)
    // The pane's inbox is paused for the sign-in itself, not by some other guard.
    expect(ptyManager.getInboxSnapshot()[p.id]).toMatchObject({ count: 2, dialog: 'sign in', reason: expect.stringContaining('asked you to sign in in this pane') })
    expect(p.pty.write.mock.calls.map(c => String(c[0])).some(w => w.includes('second brief')), 'ten minutes').toBe(false)
    expect(ptyManager.agentDialog(p.id)?.kind).toBe('login')
    expect(ptyManager.humanSaysSignedIn(p.id)).toEqual({ ok: true })
    await tick(20_000)
    expect(ptyManager.signInPending(p.id)).toBe(false)
    expect(ptyManager.agentDialog(p.id)).toBeNull()
    // No delivered byte is claimed here: the human typed `codex` in this pane, so the draft guard may still hold the
    // briefs. What is asserted is that the sign-in no longer does.
    expect(ptyManager.getInboxSnapshot()[p.id]?.dialog).toBeUndefined()
  })

  it.each(RESTARTS)('the pane is recreated with NO launch command and the CLI is started by hand, its first frame %s: held as a sign-in', async (_, chunks) => {
    const first = await signInPane('codex', 'pane-olga')
    first.held('first PTY')
    ptyManager.kill(first.id)
    const id = ptyManager.create({ cwd: process.cwd(), kind: 'codex', journalKey: 'pane-olga' }); ids.push(id)
    const pty = ptyInstances.at(-1)!
    const out = (text: string) => pty.onData.mock.calls[0][0](text)
    out('\x1b]133;A\x07'); await tick(2_000)
    ptyManager.write(id, 'codex\r'); out('codex\r\n'); await tick(1_000)
    for (const chunk of chunks) out(chunk)
    await tick(5_000)
    expect(ptyManager.signInPending(id), 'the pane, not the PTY, is pending').toBe(true)
    expect(ptyManager.agentDialog(id)?.kind).toBe('login')
    expect(ptyManager.humanSaysSignedIn(id)).toEqual({ ok: true })
    await tick(5_000)
    expect(ptyManager.signInPending(id)).toBe(false)
  })
})

it('373 r6: no status command and no transcript read stands behind any release (the automatic paths are gone from the source)', async () => {
  const { readFileSync } = await import('fs')
  const { join } = await import('path')
  const src = readFileSync(join(process.cwd(), 'src/main/services/pty-manager.ts'), 'utf8')
  const release = src.split('this.releaseSignIn(').length - 1
  expect(release, 'releaseSignIn is called from exactly two places: Deliver now and "I\'ve signed in"').toBe(2)
  expect(src).not.toMatch(/agent-sign-in-status|login status|auth status|noteTurnCompleted|maybeCheckSignIn/)
})
