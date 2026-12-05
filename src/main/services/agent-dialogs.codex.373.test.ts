import { describe, expect, it } from 'vitest'
import { DialogWatch, detectAgentDialog, signInLineIn, visibleText } from './agent-dialogs'
import { CODEX_SIGN_IN } from './agent-dialogs.fixtures'

/**
 * 373 (founder: "we must handle codex as well"): Codex on a new machine opens on its sign-in screen. 230's DialogWatch
 * knew only Claude's screens (their footer "Enter to confirm"), so a Codex sign-in was no dialog at all: no "sign in" in
 * Needs you, and a brief could be typed into it (Enter picks "Sign in with ChatGPT"; on the API-key screen the brief
 * would be stored as the key). `CODEX_SIGN_IN` is real Codex 0.159.2 output (codex-capture/capture.py).
 *
 * The follow-on screens below are built from Codex 0.159.2's own strings (read from the binary; a real sign-in needs a
 * browser and an account, which a test does not have).
 *
 * r4 (PM design ruling, after r1–r3 each tried to read "signed in" off the screen and each was shown a redraw that fooled
 * it): the screen OPENS a sign-in hold and never ends one. Once a sign-in screen has been seen the pane is "sign-in
 * pending". r6 (PM ruling): only `releaseSignIn()` ends that, and pty-manager calls it for a human action alone ("I've
 * signed in", Deliver now); `reset()` (the CLI left) takes the dialog down and leaves the sign-in pending. The
 * frame/byte/pause cases the reviews raised are kept below as proofs that no screen does.
 */

const at = (row: number, col: number) => `\x1b[${row};${col}H`
const BROWSER_WAIT = `\x1b[2J${at(1, 3)}Finish signing in via your browser${at(3, 3)}If the link doesn't open automatically, press${at(3, 50)}c${at(3, 52)}to copy it:${at(4, 3)}https://auth.openai.com/oauth/authorize?client_id=x`
const DEVICE_CODE = `\x1b[2J${at(1, 3)}Follow these steps to sign in with ChatGPT using device code authorization:${at(3, 3)}1. Open this link in your browser and sign in${at(5, 3)}2. Enter this one-time code`
const API_KEY = `\x1b[2J${at(1, 3)}> Use your own OpenAI API key for usage-based billing${at(3, 3)}Paste or type your API key below. It will be stored locally in auth.json.`
const SIGNED_IN = `\x1b[2J${at(1, 3)}✓ Signed in with your ChatGPT account${at(5, 3)}Press${at(5, 9)}\x1b[1menter\x1b[22m${at(5, 15)}to continue`
const COMPOSER = `\x1b[?2026h\x1b[2J${at(1, 3)}>_ OpenAI Codex (v0.159.2)${at(5, 1)}› Ask Codex to do anything${at(9, 1)}? for shortcuts\x1b[?2026l\x1b[?2004h`
const MENU = 'Sign in with ChatGPT to use Codex as part of your paid plan\r\n1. Sign in with ChatGPT\r\n2. Sign in with Device Code\r\n3. Provide your own API key\r\nPress enter to continue'
const CLAUDE_LOGIN = 'Select login method:\r\n ❯ 1. Claude account with subscription\r\n   2. Anthropic Console account\r\n Enter to confirm · Esc to exit'
const CLAUDE_TRUST = 'Do you trust the files in this folder?\r\n ❯ 1. Yes, I trust this folder\r\n   2. No, exit\r\n Enter to confirm · Esc to cancel'
/** The capture's first complete frame (Codex's composer: header, prompt line, "? for shortcuts"); the sign-in comes after. */
const FIRST_FRAME_END = CODEX_SIGN_IN.indexOf('\x1b[?2026l') + '\x1b[?2026l'.length
const AFTER_V = CODEX_SIGN_IN.indexOf('(v') + 2
const HOUR = 3_600_000

const held = (w: DialogWatch) => w.current?.kind
/** A watch holding the real first sign-in screen, after the human pressed `key` on it. */
const active = (key = '\x1b') => { const w = new DialogWatch(); expect(w.feed(CODEX_SIGN_IN, 0).opened?.kind).toBe('login'); w.humanKey(1, key); return w }
/** Feed, and insist the sign-in was neither closed nor replaced. */
const stillHeld = (w: DialogWatch, data: string, now: number, what: string) => {
  const r = w.feed(data, now)
  if (r.closed || r.opened || w.current?.kind !== 'login') throw new Error(`${what}: the sign-in hold changed: ${JSON.stringify({ r, current: w.current })}`)
}

describe('373: Codex sign-in is a dialog, like Claude\'s', () => {
  it('the real first screen of a not-signed-in Codex reads "sign in"', () => {
    expect(detectAgentDialog(visibleText(CODEX_SIGN_IN))).toEqual({ kind: 'login', label: 'sign in' })
  })

  it.each([['browser wait', BROWSER_WAIT], ['device code', DEVICE_CODE], ['API key entry', API_KEY], ['signed in, press enter', SIGNED_IN]])('the %s screen is still the sign-in', (_, screen) => {
    expect(detectAgentDialog(visibleText(screen))).toEqual({ kind: 'login', label: 'sign in' })
  })

  it('an agent quoting the words in its reply (no screen around them) holds nothing', () => {
    expect(detectAgentDialog(visibleText('Codex says "Sign in with ChatGPT to use Codex as part of your paid plan". Done.\r\n'))).toBeNull()
    expect(detectAgentDialog(visibleText('the screen reads Finish signing in via your browser, so I waited\r\n'))).toBeNull()
  })

  it('the real first screen is recognised wherever the PTY cuts it, also inside an escape sequence', () => {
    for (let split = 1; split < CODEX_SIGN_IN.length; split++) {
      const w = new DialogWatch(); w.feed(CODEX_SIGN_IN.slice(0, split), 0); w.feed(CODEX_SIGN_IN.slice(split), 1)
      if (w.current?.kind !== 'login') throw new Error(`split ${split}: not recognised as the sign-in`)
    }
  })

  it('the fixture is a complete composer frame first (header, prompt, footer) and the sign-in after it', () => {
    const first = visibleText(CODEX_SIGN_IN.slice(0, FIRST_FRAME_END))
    expect(first).toContain('>_openaicodex(v')
    expect(first).toContain('?forshortcuts')
    expect(signInLineIn(first)).toBe(false)
    expect(AFTER_V).toBeLessThan(FIRST_FRAME_END)
  })
})

describe('373 r4: no screen, no cut and no pause ends a sign-in hold', () => {
  it('the whole sign-in played to Codex\'s composer: still held, still pending (r1–r3 released here)', () => {
    const w = new DialogWatch()
    expect(w.feed(CODEX_SIGN_IN, 1).opened).toMatchObject({ kind: 'login' })
    w.humanKey(2, '\r'); stillHeld(w, BROWSER_WAIT, 3, 'browser wait')
    stillHeld(w, SIGNED_IN, 4, 'signed in')
    w.humanKey(5, '\r'); stillHeld(w, COMPOSER, 6, 'composer')
    stillHeld(w, 'gpt-5 · 100% context left', 6 + HOUR, 'composer, an hour later')
    expect(w.signInPending).toBe(true)
    w.humanKey(7 + HOUR, '\r'); stillHeld(w, '› hello', 8 + HOUR, 'the human typing in the composer')
  })

  it('the same, one character per chunk', () => {
    const w = new DialogWatch()
    let t = 0
    for (const ch of CODEX_SIGN_IN) w.feed(ch, t++)
    expect(held(w)).toBe('login')
    w.humanKey(t++, '\r'); for (const ch of BROWSER_WAIT) stillHeld(w, ch, t++, 'browser wait')
    for (const ch of SIGNED_IN) stillHeld(w, ch, t++, 'signed in')
    w.humanKey(t++, '\r'); for (const ch of COMPOSER) stillHeld(w, ch, t++, 'composer')
  })

  // Review r1 (Nils V.): the browser-wait heading and its second line in two chunks.
  it('r1\'s case: a sign-in screen whose second line arrives later', () => {
    const w = active('\r')
    stillHeld(w, '\x1b[2J\x1b[H' + 'Finish signing in via your browser', 2, 'heading')
    stillHeld(w, '\r\n' + "If the link doesn't open automatically, press c to copy it:", 3, 'second line')
  })

  it.each([
    ['browser wait', '\r', BROWSER_WAIT],
    ['device code', '2', DEVICE_CODE],
    ['API key entry', '3', API_KEY],
    ['signed in, press enter', '\r', SIGNED_IN],
    ['the composer', '\r', COMPOSER],
  ])('%s after its key, cut at every byte, the second piece an hour later', (name, key, screen) => {
    for (let cut = 1; cut < screen.length; cut++) {
      const w = active(key)
      stillHeld(w, screen.slice(0, cut), 2, `${name} cut ${cut}: first piece`)
      stillHeld(w, screen.slice(cut), 2 + HOUR, `${name} cut ${cut}: second piece`)
    }
  })

  // Review r2: the captured screen replayed after Esc, cut after the header's "(v".
  it('r2\'s trace: the header of the composer behind the sign-in, then the rest', () => {
    const w = active()
    stillHeld(w, CODEX_SIGN_IN.slice(0, AFTER_V), 2, 'prefix')
    stillHeld(w, CODEX_SIGN_IN.slice(AFTER_V), 2 + HOUR, 'suffix')
  })

  // Review r3: replay only through the first complete frame (the composer), then nothing for 15 s and longer.
  it('r3\'s trace: a COMPLETE composer frame after Esc and the sign-in overlay withheld: held at 15 s, at an hour, and when it arrives', () => {
    const w = active()
    stillHeld(w, CODEX_SIGN_IN.slice(0, FIRST_FRAME_END), 2, 'the composer frame')
    // Nothing in the watch runs on a clock: there is no method to call that could release it.
    expect(Object.getOwnPropertyNames(DialogWatch.prototype).filter((m) => /settle|tick|timeout|expire/i.test(m))).toEqual([])
    stillHeld(w, '\x1b[?25h', 2 + 15_000, 'a cursor frame 15 s later')
    stillHeld(w, CODEX_SIGN_IN.slice(FIRST_FRAME_END), 2 + HOUR, 'the overlay, an hour later')
  })

  it('an active hold survives the captured redraw cut at EVERY byte, the suffix an hour later, checked after each chunk', () => {
    for (let cut = 1; cut < CODEX_SIGN_IN.length; cut++) {
      const w = active()
      stillHeld(w, CODEX_SIGN_IN.slice(0, cut), 2, `cut ${cut}: prefix`)
      stillHeld(w, CODEX_SIGN_IN.slice(cut), 2 + HOUR, `cut ${cut}: suffix`)
    }
  })

  it('Esc on the browser wait goes back to the menu, redrawn in two pieces', () => {
    const w = active('\r'); stillHeld(w, BROWSER_WAIT, 2, 'browser wait')
    w.humanKey(3, '\x1b')
    stillHeld(w, '\x1b[2J' + MENU.slice(0, 40), 4, 'menu, first piece')
    stillHeld(w, MENU.slice(40), 4 + HOUR, 'menu, second piece')
  })

  it('a cleared screen, a spinner frame, a stray line, the header alone', () => {
    const w = active('\r')
    for (const piece of ['\x1b[2J\x1b[H', '⠋', 'Opening your browser…', 'https://auth.openai.com/oauth/authorize?client_id=x', '\x1b[2J\x1b[2;3H>_ OpenAI Codex (v0.159.2)']) stillHeld(w, piece, 2, piece)
  })
})

describe('373 r4: what ends a sign-in hold', () => {
  it('releaseSignIn(): the hold closes once, the pane is no longer pending', () => {
    const w = active('\r'); w.feed(SIGNED_IN, 2); w.humanKey(3, '\r'); w.feed(COMPOSER, 4)
    expect(w.releaseSignIn().closed).toMatchObject({ kind: 'login' })
    expect(w.current).toBeNull()
    expect(w.signInPending).toBe(false)
    expect(w.releaseSignIn()).toEqual({})
    // The composer and the human's typing open nothing again.
    expect(w.feed('› hello\r\n', 5)).toEqual({})
  })

  it('r6: reset() (the CLI left the pane) takes the dialog down, and the sign-in stays pending; a CLI starting again is held from its start', () => {
    const w = active('\r')
    expect(w.reset()).toMatchObject({ kind: 'login' })
    expect(w.current).toBeNull()
    expect(w.signInPending, 'the CLI leaving proves nothing about the sign-in').toBe(true)
    // The shell's prompt in between opens nothing by itself.
    expect(w.feed('% codex\r\n', 5)).toEqual({})
    expect(w.resumeSignIn(6).opened).toMatchObject({ kind: 'login', label: 'sign in', since: 6 })
    expect(w.resumeSignIn(7), 'once').toEqual({})
    stillHeld(w, COMPOSER, 8, 'the new CLI opens on its composer')
    expect(w.signInScreenUp).toBe(false)
    expect(w.releaseSignIn().closed).toMatchObject({ kind: 'login' })
    expect(w.signInPending).toBe(false)
    expect(w.resumeSignIn(9), 'nothing pending, nothing to resume').toEqual({})
  })

  it('r6: a pane that never showed a sign-in screen has nothing to resume', () => {
    const w = new DialogWatch()
    w.feed(COMPOSER, 0)
    expect(w.resumeSignIn(1)).toEqual({})
    expect(w.current).toBeNull()
  })

  it('a sign-in screen that comes back after a release is a sign-in again (signed out, or its rest was still arriving)', () => {
    const w = active('\r'); w.feed('\x1b[2J\x1b[1;3H✓ Signed in wi', 2)
    w.releaseSignIn()
    expect(w.feed('th your ChatGPT account\x1b[5;3HPress enter to continue', 3).opened).toMatchObject({ kind: 'login' })
    expect(w.signInPending).toBe(true)
  })

  it('signInScreenUp only ever WITHHOLDS: true on every sign-in screen and on one line of one, false on the composer after a key', () => {
    const w = new DialogWatch(); w.feed(CODEX_SIGN_IN, 0)
    expect(w.signInScreenUp, 'the menu, no key yet').toBe(true)
    w.humanKey(1, '\r'); w.feed('\x1b[2J', 2)
    expect(w.signInScreenUp, 'an erase and nothing drawn: without a screen mirror, the screen the key was pressed on stands (373b)').toBe(true)
    w.feed('\x1b[1;3HFinish signing in via your browser', 3)
    expect(w.signInScreenUp, 'the heading alone').toBe(true)
    w.feed(SIGNED_IN, 4)
    expect(w.signInScreenUp, 'signed in, press enter').toBe(true)
    w.humanKey(5, '\r'); w.feed(COMPOSER, 6)
    expect(w.signInScreenUp, 'the composer').toBe(false)
    // …and the composer behind the sign-in reads the same: which is why this never grants a release.
    const behind = active(); behind.feed(CODEX_SIGN_IN.slice(0, FIRST_FRAME_END), 2)
    expect(behind.signInScreenUp).toBe(false)
    expect(behind.signInPending).toBe(true)
  })

  // 373b (review r6, P1): a key changes nothing on a screen. Until the display shows the blocking screen replaced, it is up.
  it.each([['Enter', '\r'], ['Esc', '\x1b'], ['a digit', '2']])('%s on the sign-in menu and NO output after it: the screen is still up (no mirror)', (_, key) => {
    const w = new DialogWatch(); w.feed(CODEX_SIGN_IN, 0)
    w.humanKey(1, key)
    expect(w.signInScreenUp, 'nothing was drawn').toBe(true)
    w.feed('\x1b[?25l\x1b[6;1H\x1b[?25h\x1b[0m', 2)
    expect(w.signInScreenUp, 'escape output that draws nothing').toBe(true)
    w.humanKey(3, key)
    expect(w.signInScreenUp, 'a second key on the unchanged screen').toBe(true)
    w.feed(COMPOSER, 4)
    expect(w.signInScreenUp, 'a replacement screen was drawn').toBe(false)
  })

  it('with a screen mirror, the DISPLAY decides: still up after a key and a partial redraw without a sign-in line; down once the mirror shows another screen', () => {
    const w = new DialogWatch(); w.feed(CODEX_SIGN_IN, 0)
    let screen = visibleText('Welcome to Codex\nSign in with ChatGPT to use Codex as part of your paid plan\n> 1. Sign in with ChatGPT\n  2. Sign in with Device Code\nPress enter to continue')
    w.shown = () => screen
    w.humanKey(1, '2')
    expect(w.signInScreenUp, 'no output').toBe(true)
    w.feed(`${at(6, 1)}  1. Sign in with ChatGPT${at(9, 1)}> 2. Sign in with Device Code`, 2)
    expect(w.signInScreenUp, 'the marker moved: text was drawn, none of it a sign-in line, and the menu is still on screen').toBe(true)
    screen = visibleText('>_ OpenAI Codex (v0.159.2)\n› Ask Codex to do anything\n? for shortcuts')
    expect(w.signInScreenUp, 'the mirror shows the composer').toBe(false)
    // The stream is still believed when it draws a sign-in screen the mirror has not parsed yet.
    w.feed(SIGNED_IN, 3)
    expect(w.signInScreenUp, 'drawn this instant, mirror one chunk behind').toBe(true)
  })

  // 373b r2 (review 373b, P1): the mirror parses on a later tick. While it is behind, what it shows is the PREVIOUS screen.
  it('a mirror that is behind the output proves nothing: up while behind, whatever its rows show; decided by its rows once caught up', () => {
    const w = new DialogWatch(); w.feed(CODEX_SIGN_IN, 0); w.humanKey(1, '\r'); w.feed(COMPOSER, 2)
    const composer = visibleText('>_ OpenAI Codex (v0.159.2)\n› Ask Codex to do anything\n? for shortcuts')
    let mirror = { text: composer, behind: true }
    w.shown = () => mirror
    expect(w.signInScreenUp, 'unparsed output is pending').toBe(true)
    mirror = { text: composer, behind: false }
    expect(w.signInScreenUp, 'caught up, composer').toBe(false)
    mirror = { text: visibleText('Finish signing in via your browser'), behind: false }
    expect(w.signInScreenUp, 'caught up, a sign-in line').toBe(true)
  })

  it('a sign-in frame arrives, then an answer key, the mirror still showing the screen before it: the key discards nothing (the reviewer\'s minimal case)', () => {
    const w = new DialogWatch(); w.feed(CODEX_SIGN_IN, 0); w.humanKey(1, '\r'); w.feed(COMPOSER, 2)
    const stale = visibleText('>_ OpenAI Codex (v0.159.2)\n› Ask Codex to do anything\n? for shortcuts')
    for (const shown of [() => stale, () => ({ text: stale, behind: false }), () => ({ text: stale, behind: true })]) {
      w.shown = shown
      w.feed(BROWSER_WAIT, 3)
      expect(w.signInScreenUp, 'the frame was received').toBe(true)
      w.humanKey(4, '\r')
      expect(w.signInScreenUp, 'Enter, and no display update').toBe(true)
      w.humanKey(5, '\x1b')
      expect(w.signInScreenUp, 'another key').toBe(true)
      w.feed(COMPOSER, 6)
    }
  })

  it('another dialog answered in front of a pending sign-in: its key does not carry a veto onto the screen drawn after it', () => {
    const w = new DialogWatch(); w.feed(CLAUDE_LOGIN, 0); w.humanKey(1, '\r'); w.feed('\x1b[2J\x1b[HLogin successful. Press Enter to continue…', 2); w.humanKey(3, '\r')
    w.feed(CLAUDE_TRUST, 4); w.humanKey(5, '\r')
    expect(w.signInScreenUp, 'trust answered, nothing drawn yet').toBe(true)
    w.feed('\x1b[2J\x1b[H❯ ', 6)
    expect(w.current?.kind).toBe('login')
    expect(w.signInScreenUp).toBe(false)
  })
})

describe('373 r4: Claude\'s sign-in follows the same rule; its other dialogs do not change', () => {
  it('"Select login method" is pending past the answer (r1–r3 and 230 closed it on the first line without a signature)', () => {
    const w = new DialogWatch()
    expect(w.feed(CLAUDE_LOGIN, 0).opened).toMatchObject({ kind: 'login' })
    expect(w.signInPending).toBe(true)
    w.humanKey(1, '\r')
    stillHeld(w, 'Opening browser to sign in…\r\nPaste code here if prompted >', 2, 'browser step')
    stillHeld(w, 'Login successful. Press Enter to continue…', 2 + HOUR, 'success line')
  })

  it('the folder-trust dialog after the sign-in takes over; answered while the sign-in is still pending, the pane is held as "sign in" again', () => {
    const w = new DialogWatch(); w.feed(CLAUDE_LOGIN, 0); w.humanKey(1, '\r'); w.feed('Login successful. Press Enter to continue…', 2); w.humanKey(3, '\r')
    const trust = w.feed(CLAUDE_TRUST, 4)
    expect(trust.closed).toMatchObject({ kind: 'login' })
    expect(trust.opened).toMatchObject({ kind: 'trust' })
    expect(w.signInPending).toBe(true)
    expect(w.signInScreenUp, 'another dialog is up').toBe(true)
    w.humanKey(5, '\r')
    const after = w.feed('❯ ', 6)
    expect(after.closed).toMatchObject({ kind: 'trust' })
    expect(after.opened).toMatchObject({ kind: 'login', label: 'sign in' })
    expect(w.signInScreenUp).toBe(false)
  })

  it('released while the trust dialog is up: the trust dialog stays, and its answer ends everything', () => {
    const w = new DialogWatch(); w.feed(CLAUDE_LOGIN, 0); w.humanKey(1, '\r'); w.feed(CLAUDE_TRUST, 2)
    expect(w.releaseSignIn()).toEqual({})
    expect(held(w)).toBe('trust')
    w.humanKey(3, '\r')
    expect(w.feed('❯ ', 4)).toEqual({ closed: expect.objectContaining({ kind: 'trust' }) })
    expect(w.current).toBeNull()
  })

  it('a trust dialog with no sign-in closes as before (answered = its signature is gone), and reset() ends it for good', () => {
    const w = new DialogWatch(); w.feed(CLAUDE_TRUST, 0); w.humanKey(1, '\r')
    expect(w.feed('❯ ', 2).closed).toMatchObject({ kind: 'trust' })
    expect(w.signInPending).toBe(false)
    const again = new DialogWatch(); again.feed(CLAUDE_TRUST, 0)
    expect(again.reset()).toMatchObject({ kind: 'trust' })
    expect(again.resumeSignIn(1)).toEqual({})
  })
})
