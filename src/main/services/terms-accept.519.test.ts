import { describe, expect, it } from 'vitest'
import { PaneScreen } from './claude-screen'
import { DialogWatch } from './agent-dialogs'
import { AFTER_TERMS, TERMS_DIALOG } from './agent-dialogs.fixtures'
import { CONSENT_CHANGED, KNOWN_TERMS_VERSIONS, LAYOUT_CHANGED, SESSION_WAIT_MS, TERMS_MIN_COLS, tooNarrow, TERMS_DOWN, TERMS_ENTER, TERMS_UP, acceptTerms, acceptedReason, claudeVersionOfPath, readTermsScreen, type TermsAcceptPorts } from './terms-accept'

/**
 * 519 (28 Oct): four panes sat on Claude's "Updates to Consumer Terms and Policies" screen since 26 Oct; the founder had
 * to open each and answer it. Now one click does it, with the clicker's choice of "Help improve our AI models" (the
 * founder, card v3: "one should be able to choose training on or off"). The one rule is proved here on the CAPTURED screen bytes
 * (agent-dialogs.fixtures TERMS_DIALOG, a real pane's scrollback), through the real headless mirror (claude-screen
 * PaneScreen) and the real dialog watch, for both choices (the choice is a parameter):
 *  - Enter is sent only after the screen showed the pointer on the chosen option, twice;
 *  - a screen that is not the known layout gets nothing at all;
 *  - only the arrow toward the chosen option and Enter are ever sent (never a digit, never Esc).
 */

const SELECTED = '\x1b[38;2;177;185;249m'
const DIM = '\x1b[38;2;153;153;153m'
const ON = 'Accept terms · Help improve our AI models: ON'
const OFF = 'Accept terms · Help improve our AI models: OFF'
/** Ink's redraw of the two option rows (cursor on the footer row, three rows below option 1), pointer on `at`. */
const redraw = (at: 1 | 2) => '\r\x1b[3A' +
  `\x1b[2K${at === 1 ? `\x1b[3G${SELECTED}❯` : ''}\x1b[5G${DIM}1.\x1b[8G${at === 1 ? SELECTED : '\x1b[39m'}${ON}\x1b[39m\r\n` +
  `\x1b[2K${at === 2 ? `\x1b[3G${SELECTED}❯` : ''}\x1b[5G${DIM}2.\x1b[8G${at === 2 ? SELECTED : '\x1b[39m'}${OFF}\x1b[39m\r\n\r\n\x1b[3G`
/** A terms screen of another shape, drawn plainly (the variants Claude 2.1.312's bundle has, and broken ones). */
const variant = (options: string[], pointer = 0) => '\x1b[2J\x1b[H' + [
  '', '  Updates to Consumer Terms and Policies', '', "  Please select how you'd like to continue", '  Your choice takes effect immediately upon confirmation.', '',
  ...options.map((o, i) => `  ${i === pointer ? '❯' : ' '} ${i + 1}. ${o}`), '', '  Enter to confirm · Esc to cancel',
].join('\r\n')

/** A pane with Claude's terms select behind it: ↓/↑ move the pointer, Enter confirms the pointed option (prints its
 *  echo and the composer), and the session starts `startAfter` ms later (null: never). `echo`: Claude echoes this choice
 *  instead, and it stays on screen. Everything else is ignored. */
function pane(opts: { screen?: string; cols?: number; stuck?: boolean; pointer?: 1 | 2; startAfter?: number | null; version?: string | null; echo?: 'ON' | 'OFF' } = {}) {
  const screen = new PaneScreen(opts.cols ?? 120, 50)
  const watch = new DialogWatch()
  let clock = 1_000_000, pointer: 1 | 2 = opts.pointer ?? 1, rev = 0, startAt: number | undefined, closed = false
  const feed = (data: string) => { screen.feed(data); watch.feed(data, clock) }
  feed(opts.screen ?? TERMS_DIALOG)
  if (pointer === 2) feed(redraw(2))
  const sent: Array<{ keys: string; pointedAtSend: string | null }> = []
  const ports: TermsAcceptPorts = {
    screen: async () => screen.read(),
    send: (keys) => {
      // What the screen showed when the key went (the mirror is read synchronously after a full parse below).
      const snap = screen.readNow()
      const r = readTermsScreen(snap)
      sent.push({ keys, pointedAtSend: r.ok ? r.selected : null })
      rev++
      watch.humanKey(clock, keys)
      if (closed) return
      if ((keys === TERMS_DOWN || keys === '\x1b[A') && !opts.stuck) { pointer = keys === TERMS_DOWN ? 2 : 1; feed(redraw(pointer)) }
      if (keys === TERMS_ENTER) {
        closed = true
        feed(opts.echo ? `\x1b[2J\x1b[H\r\n  Accept terms · Help improve our AI models: ${opts.echo} ✔\r\n\r\n> ` : `\x1b[2J\x1b[H${pointer === 2 ? AFTER_TERMS : AFTER_TERMS.replace(': OFF', ': ON')}`)
        if (opts.startAfter !== null) startAt = clock + (opts.startAfter ?? 1500)
      }
    },
    inputRevision: () => rev,
    sessionStartAt: () => (startAt !== undefined && clock >= startAt ? startAt : undefined),
    termsUp: () => watch.current?.kind === 'terms',
    claudeVersion: async () => (opts.version === undefined ? '2.1.312' : opts.version),
    cols: () => opts.cols ?? 120,
    now: () => clock,
    sleep: async (ms) => { clock += ms; await screen.read() },
  }
  return { ports, sent, screen, watch, keyHuman: (k: string) => { rev++; watch.humanKey(clock, k) }, get pointer() { return pointer } }
}

/** The two choices the human picks between (both buttons on the row): every case is proved for both. */
const shipped = (p: TermsAcceptPorts) => acceptTerms(p, 'ON')
const off = (p: TermsAcceptPorts) => acceptTerms(p, 'OFF')

describe('519 · training ON, on the captured terms screen', () => {
  it('the captured screen reads as the known layout, its pointer on the ON option (the default)', async () => {
    const p = pane()
    expect(readTermsScreen(await p.screen.read())).toMatchObject({ ok: true, selected: 'ON', heading: true })
    expect(p.watch.current?.kind).toBe('terms')
  })

  it('the pointer on ON: the screen reads ON twice, then Enter only; the dialog closes and the session starts', async () => {
    const p = pane()
    const out = await shipped(p.ports)
    expect(out).toMatchObject({ ok: true, reason: 'Accepted, training on; session started', line: `1. ${ON}`, training: 'ON', version: '2.1.312' })
    expect(p.sent).toEqual([{ keys: TERMS_ENTER, pointedAtSend: 'ON' }])
    expect(p.watch.current).toBeNull()
    expect(readTermsScreen(await p.screen.read())).toMatchObject({ ok: false, why: 'absent' })
    const steps = out.trace.map((t) => ('sent' in t ? `sent ${t.sent}` : t.read))
    expect(steps.slice(0, 3)).toEqual(['pointer on ON', 'pointer on ON', 'sent enter'])
  })

  it('the pointer on OFF (the human moved it): ↑, then the screen reads ON twice, then Enter', async () => {
    const p = pane({ pointer: 2 })
    const out = await shipped(p.ports)
    expect(out).toMatchObject({ ok: true, reason: 'Accepted, training on; session started' })
    expect(p.sent).toEqual([{ keys: TERMS_UP, pointedAtSend: 'OFF' }, { keys: TERMS_ENTER, pointedAtSend: 'ON' }])
    expect(p.pointer).toBe(1)
  })

  it('a ↑ that does not move the pointer: no Enter', async () => {
    const p = pane({ pointer: 2, stuck: true })
    expect(await shipped(p.ports)).toMatchObject({ ok: false, stage: 'move', accepted: false, reason: 'The selection did not move to training on: nothing was accepted. Open the pane.' })
    expect(p.sent.map((s) => s.keys)).toEqual([TERMS_UP])
    expect(p.watch.current?.kind).toBe('terms')
  })

  it('someone else keys in the pane before Enter: no Enter', async () => {
    const p = pane()
    const sleep = p.ports.sleep
    p.ports.sleep = async (ms) => { p.keyHuman('x'); await sleep(ms) }
    expect(await shipped(p.ports)).toMatchObject({ ok: false, stage: 'human', accepted: false })
    expect(p.sent).toEqual([])
  })

  it('Claude echoes the other choice after Enter: said loudly, never as success (both choices)', async () => {
    const on = await shipped(pane({ echo: 'OFF' }).ports)
    expect(on).toMatchObject({ ok: false, stage: 'confirmed-other', accepted: true, reason: 'Claude shows "Help improve our AI models: OFF": turn it on in claude.ai → Settings → Privacy' })
    const offOut = await off(pane({ echo: 'ON' }).ports)
    expect(offOut).toMatchObject({ ok: false, stage: 'confirmed-other', accepted: true, reason: 'Claude shows "Help improve our AI models: ON": turn it off in claude.ai → Settings → Privacy' })
  })

  it('accepted, but no SessionStart follows: reported as such (accepted, training on), never as success', async () => {
    const out = await shipped(pane({ startAfter: null }).ports)
    expect(out).toMatchObject({ ok: false, stage: 'session', accepted: true, reason: expect.stringMatching(/^Accepted, training on; session not started/) })
    expect(out.ok ? '' : out.reason).toContain(`${SESSION_WAIT_MS / 1000} s`)
  })

  it.each([
    ['a grace-period "Not now" third option', variant([ON, OFF, 'Not now'])],
    ['the excluded-domain variant (one OFF option)', variant([`${OFF} (for emails with your domain)`])],
    ['the locked variant (one OFF option)', variant([OFF])],
    ['the options in another order', variant([OFF, ON])],
    ['option text reworded', variant([ON.replace('Accept terms', 'Accept the terms'), OFF.replace('Accept terms', 'Accept the terms')])],
    ['no pointer drawn', variant([ON, OFF], -1)],
  ])('a layout mismatch sends nothing: %s', async (_name, screen) => {
    for (const run of [shipped, off]) {
      const p = pane({ screen })
      expect(p.watch.current?.kind).toBe('terms')
      expect(await run(p.ports)).toMatchObject({ ok: false, stage: 'layout', reason: LAYOUT_CHANGED, accepted: false })
      expect(p.sent).toEqual([])
    }
  })

  it('a pane too narrow for the option rows (they wrap) is a mismatch: nothing is sent', async () => {
    const p = pane({ cols: 50 })
    expect(await shipped(p.ports)).toMatchObject({ ok: false, stage: 'layout' })
    expect(p.sent).toEqual([])
  })

  it('519 rig (28 Oct): a pane too narrow says so, with its width, not "screen changed" (a pane left at 11 columns)', async () => {
    // The narrowest pane the captured screen reads in, measured here, is the bar.
    const fits = async (cols: number) => { const sc = new PaneScreen(cols, 50); sc.feed(TERMS_DIALOG); return readTermsScreen(await sc.read()).ok }
    let min = 40
    while (min < 200 && !(await fits(min))) min++
    expect(TERMS_MIN_COLS).toBe(min)
    for (const cols of [11, min - 1]) {
      const p = pane({ cols })
      const out = await shipped(p.ports)
      expect(out).toMatchObject({ ok: false, stage: 'layout', reason: tooNarrow(cols), accepted: false })
      expect(out.ok ? '' : out.reason).toBe(`This pane is too narrow for Claude's terms screen (${cols} columns; it needs ${min}): widen or open the pane. Nothing was sent.`)
      expect(p.sent).toEqual([])
    }
    expect(await shipped(pane({ cols: min }).ports)).toMatchObject({ ok: true })
  })

  it('a pane the dialog watch does not hold on the terms screen gets nothing', async () => {
    const p = pane({ screen: '\x1b[2J\x1b[H' + AFTER_TERMS })
    expect(await shipped(p.ports)).toMatchObject({ ok: false, stage: 'layout' })
    expect(p.sent).toEqual([])
  })

  it('Lena T. (28 Oct): an unmeasured or unknown Claude version gets nothing ("open the pane", never a guess)', async () => {
    expect(KNOWN_TERMS_VERSIONS).toEqual(['2.1.308', '2.1.309', '2.1.310', '2.1.311', '2.1.312'])
    for (const version of ['2.1.313', '2.2.0', '2.1.299', null]) {
      const p = pane({ version })
      const out = await shipped(p.ports)
      expect(out).toMatchObject({ ok: false, stage: 'version', accepted: false })
      expect(out.reason).toMatch(/open the pane\. Nothing was sent\.$/)
      expect(p.sent).toEqual([])
    }
    expect(claudeVersionOfPath('/Users/x/.local/share/claude/versions/2.1.312')).toBe('2.1.312')
    expect(claudeVersionOfPath('/opt/homebrew/bin/node')).toBeNull()
    expect(claudeVersionOfPath('/Users/x/.local/share/claude/versions/2.1.312.tmp')).toBeNull()
  })
})

describe('519 · training OFF, on the captured terms screen', () => {
  it('↓, then the screen reads OFF twice, then Enter: the dialog closes and the session starts', async () => {
    const p = pane()
    const out = await off(p.ports)
    expect(out).toMatchObject({ ok: true, reason: acceptedReason('OFF'), line: `2. ${OFF}`, training: 'OFF', version: '2.1.312' })
    expect(acceptedReason('OFF')).toBe('Accepted, training off; session started')
    expect(p.sent.map((s) => s.keys)).toEqual([TERMS_DOWN, TERMS_ENTER])
    // The toggle read OFF before Accept was sent: the screen showed the pointer on OFF at the moment Enter went.
    expect(p.sent.find((s) => s.keys === TERMS_ENTER)?.pointedAtSend).toBe('OFF')
    expect(p.pointer).toBe(2)
    expect(p.watch.current).toBeNull()
  })

  it('a ↓ that does not move the pointer leaves the pane untouched by Enter (the default would accept ON)', async () => {
    const p = pane({ stuck: true })
    expect(await off(p.ports)).toMatchObject({ ok: false, stage: 'move', accepted: false })
    expect(p.sent.map((s) => s.keys)).toEqual([TERMS_DOWN])
    expect(p.watch.current?.kind).toBe('terms')
  })

  it('a pointer already on OFF gets Enter only', async () => {
    const p = pane({ pointer: 2 })
    expect((await off(p.ports)).ok).toBe(true)
    expect(p.sent).toEqual([{ keys: TERMS_ENTER, pointedAtSend: 'OFF' }])
  })

  it('someone else keys in the pane during the sequence: no Enter', async () => {
    const p = pane()
    const send = p.ports.send
    p.ports.send = (k) => { send(k); if (k === TERMS_DOWN) p.keyHuman('x') }
    expect(await off(p.ports)).toMatchObject({ ok: false, stage: 'human', accepted: false })
    expect(p.sent.map((s) => s.keys)).toEqual([TERMS_DOWN])
  })

  it('accepted, but no SessionStart follows: reported as such (accepted, training off), never as success', async () => {
    const p = pane({ startAfter: null })
    expect(await off(p.ports)).toMatchObject({ ok: false, stage: 'session', accepted: true, reason: expect.stringMatching(/^Accepted, training off; session not started/) })
    expect(p.sent.map((s) => s.keys)).toEqual([TERMS_DOWN, TERMS_ENTER])
  })

  it('Lena T. (28 Oct): the outcome carries every screen it read and every key it sent, for the log', async () => {
    const out = await off(pane().ports)
    const steps = out.trace.map((t) => ('sent' in t ? `sent ${t.sent}` : t.read))
    expect(steps.slice(0, 4)).toEqual(['pointer on ON', 'sent down', 'pointer on OFF', 'pointer on OFF'])
    expect(steps[4]).toBe('sent enter')
    const beforeEnter = out.trace[3] as { lines: string[] }
    expect(beforeEnter.lines.some((l) => l.includes(`❯ 2. ${OFF}`))).toBe(true)
    const refused = await off(pane({ screen: variant([ON, OFF, 'Not now']) }).ports)
    expect(refused.trace[0]).toMatchObject({ read: expect.stringMatching(/^changed: 3 options/) })
  })
})

describe('519 · the one rule, for both choices', () => {
  it('only the arrow toward the chosen option and Enter are ever sent, and every Enter goes with the pointer on it', async () => {
    const cases = [{}, { stuck: true }, { pointer: 2 as const }, { pointer: 2 as const, stuck: true }, { screen: variant([ON, OFF, 'Not now']) }, { startAfter: null }, { echo: 'ON' as const }, { echo: 'OFF' as const }]
    for (const choice of ['ON', 'OFF'] as const) {
      for (const opts of cases) {
        const p = pane(opts)
        await acceptTerms(p.ports, choice)
        for (const s of p.sent) expect([choice === 'ON' ? TERMS_UP : TERMS_DOWN, TERMS_ENTER]).toContain(s.keys)
        for (const s of p.sent.filter((x) => x.keys === TERMS_ENTER)) expect(s.pointedAtSend).toBe(choice)
      }
    }
  })
})

/**
 * Kip G.'s review of 519 (28 Oct, FAIL through 7b9e718f), R1: anything the human does while the sequence runs stops it,
 * whenever it comes: during the version lookup, during either screen read, in the same millisecond as our own key. The
 * pane's keys are counted (a count, not a clock), and the count is checked after every wait and just before each key.
 * X1–X8 are Kip's probes (tmp/reviews/519-r1), ported to this fixture with their scenarios and assertions unchanged.
 */
describe("519 r4 · the human's own keys always win (Kip G.'s probes)", () => {
  it('X1: a key during the version lookup: nothing at all is sent', async () => {
    for (const run of [shipped, off]) {
      const p = pane()
      p.ports.claudeVersion = async () => { p.keyHuman('x'); return '2.1.312' }
      expect(await run(p.ports)).toMatchObject({ ok: false, stage: 'human', accepted: false, reason: 'Someone typed in the pane meanwhile: nothing was sent. Open the pane.' })
      expect(p.sent).toEqual([])
    }
  })

  it('X2: a key during the final screen read: no Enter', async () => {
    for (const [run, pointer] of [[off, 2], [shipped, 1]] as const) {
      const p = pane({ pointer })
      const read = p.ports.screen
      let count = 0
      p.ports.screen = async () => { const snap = await read(); if (++count === 2) p.keyHuman('x'); return snap }
      expect(await run(p.ports)).toMatchObject({ ok: false, stage: 'human', accepted: false })
      expect(p.sent).toEqual([])
    }
  })

  it('X3: a key in the same millisecond as ours still counts (a count, not a clock): no Enter', async () => {
    const p = pane()
    const sleep = p.ports.sleep
    let count = 0
    p.ports.sleep = async (ms) => { if (++count === 1) p.keyHuman('x'); await sleep(ms) }
    expect(await off(p.ports)).toMatchObject({ ok: false, stage: 'human' })
    expect(p.sent.map((s) => s.keys)).toEqual([TERMS_DOWN])
  })

  it('X3, the other half: our own key that leaves the count where it was cannot be told from another: no Enter', async () => {
    const p = pane()
    p.ports.inputRevision = () => 1_000_000
    expect(await off(p.ports)).toMatchObject({ ok: false, stage: 'human', reason: 'Workspace could not tell its own key from another in the pane: nothing was accepted. Open the pane.' })
    expect(p.sent.map((s) => s.keys)).toEqual([TERMS_DOWN])
  })

  it("X8 / X8-ON: the human moves the pointer while the final read returns its earlier snapshot: no Enter on the other choice", async () => {
    for (const [run, pointer, key] of [[off, 2, TERMS_UP], [shipped, 1, TERMS_DOWN]] as const) {
      const p = pane({ pointer })
      const read = p.ports.screen
      let count = 0
      p.ports.screen = async () => {
        const snap = await read()
        if (++count === 2) { p.ports.send(key); p.sent.pop(); p.keyHuman(key); await p.screen.read() }
        return snap
      }
      expect(await run(p.ports)).toMatchObject({ ok: false, stage: 'human', accepted: false })
      expect(p.sent.filter((s) => s.keys === TERMS_ENTER)).toEqual([])
    }
  })

  it('a key during the pause between the two reads, or during the read after the arrow: no Enter', async () => {
    const between = pane({ pointer: 2 })
    const sleep = between.ports.sleep
    between.ports.sleep = async (ms) => { await sleep(ms); between.keyHuman('x') }
    expect(await off(between.ports)).toMatchObject({ ok: false, stage: 'human' })
    expect(between.sent).toEqual([])
    const afterArrow = pane()
    const read = afterArrow.ports.screen
    let count = 0
    afterArrow.ports.screen = async () => { const snap = await read(); if (++count === 2) afterArrow.keyHuman('x'); return snap }
    expect(await off(afterArrow.ports)).toMatchObject({ ok: false, stage: 'human' })
    expect(afterArrow.sent.map((s) => s.keys)).toEqual([TERMS_DOWN])
  })

  it("X9 / X10: a key or a withdrawn consent queued as a promise turn behind the last pre-key check: no key", async () => {
    for (const [want, pointer] of [['ON', 1], ['OFF', 1], ['OFF', 2]] as const) {
      const keyed = pane({ pointer })
      let calls = 0
      keyed.ports.claudeVersion = async () => { if (++calls >= 2) queueMicrotask(() => queueMicrotask(() => keyed.keyHuman(TERMS_DOWN))); return '2.1.312' }
      expect(await acceptTerms(keyed.ports, want)).toMatchObject({ ok: false, stage: 'human' })
      expect(keyed.sent.filter((s) => s.keys === TERMS_ENTER)).toEqual([])
      const revoked = pane({ pointer })
      let asks = 0, consented = true
      revoked.ports.claudeVersion = async () => { if (++asks >= 2) queueMicrotask(() => queueMicrotask(() => { consented = false })); return '2.1.312' }
      expect(await acceptTerms(revoked.ports, want, () => consented)).toMatchObject({ ok: false, stage: 'consent' })
      expect(revoked.sent).toEqual([])
    }
  })

  it('the Claude process changing before a key (the pinned process gone): no key', async () => {
    for (const [run, keys] of [[off, []], [shipped, []]] as const) {
      const p = pane()
      let calls = 0
      p.ports.claudeVersion = async () => (++calls === 1 ? '2.1.312' : null)
      expect(await run(p.ports)).toMatchObject({ ok: false, stage: 'version', reason: 'The Claude in this pane changed meanwhile: nothing was sent. Open the pane.' })
      expect(p.sent.map((s) => s.keys)).toEqual(keys)
    }
  })

  it('the terms dialog no longer the one answered (the watch lets go mid-run): no Enter', async () => {
    const p = pane()
    let checks = 0
    const up = p.ports.termsUp
    p.ports.termsUp = () => ++checks < 4 && up()
    expect(await off(p.ports)).toMatchObject({ ok: false, stage: 'layout', accepted: false })
    expect(p.sent.filter((s) => s.keys === TERMS_ENTER)).toEqual([])
  })

  it("R2: an automatic run's authorization withdrawn at any check stops it before its next key", async () => {
    // Each of the 8 checks of an OFF run in turn: after the version lookup and the first read, before ↓, after the poll
    // pause and its read, after the settle pause and the second read, and just before Enter.
    for (let at = 1; at <= 8; at++) {
      const p = pane()
      let checks = 0
      expect(await acceptTerms(p.ports, 'OFF', () => ++checks < at)).toMatchObject({ ok: false, stage: 'consent', reason: CONSENT_CHANGED, accepted: false })
      expect(p.sent.map((s) => s.keys)).toEqual(at <= 3 ? [] : [TERMS_DOWN])
    }
    // Standing throughout, it runs as before.
    expect(await acceptTerms(pane().ports, 'OFF', () => true)).toMatchObject({ ok: true })
  })
})
