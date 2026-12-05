import type { TermsTraining } from '../../shared/terms-accept'
import type { ScreenSnapshot } from './claude-screen'

/**
 * 519 (founder, 28 Oct: "can we fix this somehow no?"): Claude's "Updates to Consumer Terms and Policies" screen
 * (509 detects it, `agent-dialogs.ts` kind 'terms') answered for the human with the training the human chose on the
 * button or in the setting (the founder, card v3: "one should be able to choose training on or off"). Never from an
 * agent: no API or MCP route reaches this.
 *
 * The screen is a select, not a toggle (Claude 2.1.312 `l_r`, measured in its bundle; capture in
 * agent-dialogs.fixtures TERMS_DIALOG):
 *   ❯ 1. Accept terms · Help improve our AI models: ON      ← the default: Enter here accepts with training on
 *     2. Accept terms · Help improve our AI models: OFF
 *   Enter to confirm · Esc to cancel
 * Other variants exist (one OFF option for excluded domains or locked accounts, a third "Not now" in a grace period);
 * they are not the known layout and get nothing.
 *
 * Version gate (the agent, 28 Oct): only a Claude whose running binary is one of KNOWN_TERMS_VERSIONS gets anything; an
 * unknown version is "open the pane", never a guess. Measured: the bundles of 2.1.308–2.1.312 (versions/ of the
 * installed CLI) build the same option list (ON, then OFF; the variants above). A new release is added only after its
 * bundle is read the same way (strings "Accept terms · Help improve our AI models: ON|OFF" in the `l_r` dialog).
 *
 * The one rule: Enter is sent only after the screen, read on the pane's headless mirror, shows the pointer on the chosen
 * option, twice, STABLE_GAP_MS apart (on ON, the default, that is Enter alone; a pointer the human moved goes back with
 * ↑). Only the arrow toward the chosen option and Enter are ever sent: never a digit (a digit can pick and confirm at
 * once), never Esc (outside a grace period it leaves Claude).
 * Nothing but the human's own choice goes (Kip G.'s review, 28 Oct): the pane's keys are counted (`inputRevision`), and
 * after every wait (the version lookup, each screen read, each pause) and again just before each key, the sequence
 * stops when anyone else keyed, when the dialog or the Claude process it pinned changed, or when the authorization of
 * an automatic run (`consent`) no longer stands. Our own key must raise the count: one that does not cannot be told
 * apart from someone else's, and nothing more is sent.
 * Pure: the pane is reached through `TermsAcceptPorts` (terms-accept-host.ts wires the live one).
 */

/** Claude Code versions whose terms dialog was measured (above). */
export const KNOWN_TERMS_VERSIONS = ['2.1.308', '2.1.309', '2.1.310', '2.1.311', '2.1.312'] as const
/** The version in a native install's executable path (`…/claude/versions/2.1.312`); null for anything else. */
export function claudeVersionOfPath(path: string | null | undefined): string | null {
  return (path && /\/claude\/versions\/(\d+\.\d+\.\d+)$/.exec(path)?.[1]) || null
}

export const TERMS_DOWN = '\x1b[B'
export const TERMS_UP = '\x1b[A'
export const TERMS_ENTER = '\r'

const OPTION_ON = 'Accept terms · Help improve our AI models: ON'
const OPTION_OFF = 'Accept terms · Help improve our AI models: OFF'
const HEADING = 'Updates to Consumer Terms and Policies'
const SELECT_HEAD = "Please select how you'd like to continue"
const SELECT_NOTE = 'Your choice takes effect immediately upon confirmation.'
const FOOTER = 'Enter to confirm · Esc to cancel'
/** `❯ 1. text` or `1. text`, leading indent dropped. */
const OPTION_LINE = /^(❯\s+)?(\d+)\.\s+(.*)$/
/** Claude's echo of a confirmed choice ("Accept terms · … : ON ✔"). The other choice confirmed is the one outcome this
 *  exists to prevent: said loudly, never as success. */
const CONFIRMED = /Help improve our AI models: (ON|OFF)\s*✔/

export type TermsScreen =
  | { ok: true; selected: TermsTraining; line: string; heading: boolean }
  /** `absent`: nothing of the terms select is on screen. `changed`: some of it is, but not the known layout. */
  | { ok: false; why: 'absent' | 'changed'; detail: string }

/** What the terms screen shows right now, read the way the human sees it. Anything but the exact known layout is
 *  `changed`, and gets nothing. */
export function readTermsScreen(snap: ScreenSnapshot): TermsScreen {
  const t = snap.lines.map((l) => l.trim())
  const head = t.lastIndexOf(SELECT_HEAD)
  const foot = t.lastIndexOf(FOOTER)
  const anyOption = t.some((l) => l.endsWith(OPTION_ON) || l.endsWith(OPTION_OFF) || l.endsWith(`${OPTION_OFF} (for emails with your domain)`))
  if (head < 0 && foot < 0 && !anyOption) return { ok: false, why: 'absent', detail: 'no terms select on screen' }
  const changed = (detail: string): TermsScreen => ({ ok: false, why: 'changed', detail })
  if (head < 0) return changed(`no "${SELECT_HEAD}" line`)
  if (foot < 0 || foot < head) return changed(`no "${FOOTER}" footer below it`)
  if (t[head + 1] !== SELECT_NOTE) return changed(`the line under it is not "${SELECT_NOTE}"`)
  const body = t.slice(head + 2, foot).filter(Boolean)
  const options = body.map((l) => OPTION_LINE.exec(l))
  if (options.some((m) => !m)) return changed(`an unknown line among the options: "${body[options.findIndex((m) => !m)]}"`)
  if (options.length !== 2) return changed(`${options.length} options, not 2`)
  const [a, b] = options as RegExpExecArray[]
  if (a[2] !== '1' || a[3] !== OPTION_ON) return changed(`option 1 is "${a[3]}", not "${OPTION_ON}"`)
  if (b[2] !== '2' || b[3] !== OPTION_OFF) return changed(`option 2 is "${b[3]}", not "${OPTION_OFF}"`)
  const pointed = options.filter((m) => m![1])
  if (pointed.length !== 1) return changed(`${pointed.length} options carry the ❯ pointer`)
  const on = pointed[0] === a
  return { ok: true, selected: on ? 'ON' : 'OFF', line: `${on ? 1 : 2}. ${on ? OPTION_ON : OPTION_OFF}`, heading: t.slice(0, head).includes(HEADING) }
}

/** The choice Claude echoes as confirmed on screen, if any. */
export function confirmedChoice(snap: ScreenSnapshot): TermsTraining | null {
  for (const l of snap.lines) { const m = CONFIRMED.exec(l); if (m) return m[1] as TermsTraining }
  return null
}

export interface TermsAcceptPorts {
  /** The pane's screen once everything it printed is parsed; null when the pane is gone. */
  screen(): Promise<ScreenSnapshot | null>
  /** Keys to the pane as the human's own (the human-keystroke funnel: its dialog watch sees the answer). */
  send(keys: string, expectRevision?: number): void
  /** How many keys have reached this pane through that funnel (ours included): every key raises it, two in one
   *  millisecond too. undefined when the pane is gone. */
  inputRevision(): number | undefined
  /** When this pane's Claude last proved a SessionStart (its hook poll); undefined when never. */
  sessionStartAt(): number | undefined
  /** The pane's dialog watch still holds it on the terms screen (the live port: the same terms dialog as at the start). */
  termsUp(): boolean
  /** The version of the Claude the pane runs (its executable), or null when it cannot be told. The live port pins the
   *  process it identifies first: asked again, it answers null when the pane's Claude is no longer that process. */
  claudeVersion(): Promise<string | null>
  /** The pane's width in columns, when known: a pane narrower than TERMS_MIN_COLS wraps the screen out of shape. */
  cols?(): number | undefined
  now(): number
  sleep(ms: number): Promise<void>
}

export const MOVE_WAIT_MS = 3_000
export const STABLE_GAP_MS = 250
export const CLEAR_WAIT_MS = 10_000
export const SESSION_WAIT_MS = 45_000
const POLL_MS = 100

export type TermsStage = 'version' | 'layout' | 'move' | 'human' | 'consent' | 'pane' | 'clear' | 'confirmed-other' | 'session'
/** Every screen the sequence read and every key it sent, in order: written to the log so a refusal can be diagnosed. */
export type TermsTraceStep = { at: number; read: string; lines: string[] } | { at: number; sent: 'down' | 'up' | 'enter' }
/** `line`/`readAt`: the chosen option as read the second time, just before Enter. */
export type TermsAcceptOutcome =
  | { ok: true; reason: string; training: TermsTraining; sent: string[]; line: string; readAt: number; enterAt: number; sessionStartAt: number; version: string; trace: TermsTraceStep[] }
  /** `accepted`: Enter went (the chosen option read first); what failed came after it. */
  | { ok: false; stage: TermsStage; reason: string; detail?: string; training: TermsTraining; sent: string[]; accepted: boolean; version?: string | null; trace: TermsTraceStep[] }

/** The row's words for each outcome (the agent, 28 Oct: the exact outcome, never a vague one). */
export const acceptedReason = (want: TermsTraining): string => `Accepted, training ${want.toLowerCase()}; session started`
export const LAYOUT_CHANGED = 'Terms screen changed: open the pane. Nothing was sent.'
/** The authorization of an automatic run was withdrawn or changed while it ran (the setting turned off, or its choice). */
export const CONSENT_CHANGED = 'The setting changed while the pane was being answered: nothing was accepted.'
/** The narrowest pane the captured 2.1.312 screen reads in (measured in terms-accept.519.test.ts); narrower, its rows
 *  wrap. The 519 rig met a pane left at 11 columns, which read as "changed". */
export const TERMS_MIN_COLS = 57
export const tooNarrow = (cols: number): string =>
  `This pane is too narrow for Claude's terms screen (${cols} columns; it needs ${TERMS_MIN_COLS}): widen or open the pane. Nothing was sent.`

/**
 * The safe sequence: read; when the pointer is not on the chosen option, the arrow toward it (↓ to OFF, ↑ to ON); read
 * until it is on it; read again; Enter; then the dialog must be gone and the session must start. Stops, sending nothing
 * more, at the first thing that is not as expected: anyone else keying in the pane, the dialog or the Claude process
 * changing, or (`consent`, an automatic run) its authorization no longer standing; each is checked after every wait and
 * again just before each key.
 */
export async function acceptTerms(p: TermsAcceptPorts, want: TermsTraining, consent?: () => boolean): Promise<TermsAcceptOutcome> {
  const sent: string[] = []
  const trace: TermsTraceStep[] = []
  const training = want.toLowerCase()
  const toward = want === 'OFF' ? TERMS_DOWN : TERMS_UP
  let version: string | null = null
  // The pane's key count as of our last key (or the start): any other value now means someone else keyed.
  let mark = p.inputRevision()
  const fail = (stage: TermsStage, reason: string, detail?: string, accepted = false): TermsAcceptOutcome =>
    ({ ok: false, stage, reason, ...(detail ? { detail } : {}), training: want, sent: [...sent], accepted, version, trace })
  const nothing = (): string => (sent.length ? 'nothing was accepted' : 'nothing was sent')
  // Synchronous: before a key it runs after the last await, in the same synchronous run as the key, so nothing can come
  // between them (Kip G.'s X9/X10: a check inside an async helper leaves a promise turn before the caller's key).
  const interrupted = (): TermsAcceptOutcome | null => {
    if (p.inputRevision() !== mark) return fail('human', `Someone typed in the pane meanwhile: ${nothing()}. Open the pane.`)
    if (consent && !consent()) return fail('consent', CONSENT_CHANGED)
    if (!p.termsUp()) return fail('layout', LAYOUT_CHANGED, 'the dialog watch no longer holds the pane on the terms screen')
    return null
  }
  // The last await before a key: the same Claude process. The caller then runs interrupted() and the key itself.
  const sameClaude = async (): Promise<TermsAcceptOutcome | null> =>
    (await p.claudeVersion()) === version ? null : fail('version', `The Claude in this pane changed meanwhile: ${nothing()}. Open the pane.`)
  // Our key raises the count by exactly one: more is someone else's key too; none cannot be told from someone else's.
  const send = (keys: string): TermsAcceptOutcome | null => {
    p.send(keys, mark); sent.push(keys) // 672b r10: the host writes only if the revision is still the one checked
    trace.push({ at: p.now(), sent: keys === TERMS_ENTER ? 'enter' : keys === TERMS_UP ? 'up' : 'down' })
    const after = p.inputRevision()
    if (mark !== undefined && after !== undefined && after > mark + 1) return fail('human', 'Someone typed in the pane meanwhile: nothing was accepted. Open the pane.')
    if (mark === undefined || after !== mark + 1) return fail('human', 'Workspace could not tell its own key from another in the pane: nothing was accepted. Open the pane.')
    mark = after
    return null
  }
  // A screen out of shape in a pane too narrow for it says so (the founder can widen it); otherwise it changed.
  const layoutFail = (detail: string): TermsAcceptOutcome => {
    const cols = p.cols?.()
    return fail('layout', cols !== undefined && cols < TERMS_MIN_COLS ? tooNarrow(cols) : LAYOUT_CHANGED, detail)
  }
  const read = async (): Promise<TermsScreen | null> => {
    const s = await p.screen()
    if (!s) return null
    const r = readTermsScreen(s)
    trace.push({ at: p.now(), read: r.ok ? `pointer on ${r.selected}` : `${r.why}: ${r.detail}`, lines: s.lines })
    return r
  }

  if (!p.termsUp()) return fail('layout', LAYOUT_CHANGED, 'the pane is not on the terms screen')
  version = await p.claudeVersion()
  if (!version || !(KNOWN_TERMS_VERSIONS as readonly string[]).includes(version)) {
    return fail('version', `${version ? `Claude ${version}` : "This pane's Claude version"} is not one this screen was measured on: open the pane. Nothing was sent.`)
  }
  let stop = interrupted()
  if (stop) return stop
  let r = await read()
  if ((stop = interrupted())) return stop
  if (!r) return fail('pane', 'The pane closed: nothing was sent.')
  if (!r.ok) return layoutFail(r.detail)
  if (r.selected !== want) {
    if ((stop = await sameClaude()) || (stop = interrupted()) || (stop = send(toward))) return stop
    const until = p.now() + MOVE_WAIT_MS
    for (;;) {
      await p.sleep(POLL_MS)
      if ((stop = interrupted())) return stop
      r = await read()
      if ((stop = interrupted())) return stop
      if (!r) return fail('pane', 'The pane closed: nothing was accepted.')
      if (!r.ok) return layoutFail(`after ${want === 'OFF' ? '↓' : '↑'}: ${r.detail}`)
      if (r.selected === want) break
      if (p.now() >= until) return fail('move', `The selection did not move to training ${training}: nothing was accepted. Open the pane.`)
    }
  }
  // Read twice, STABLE_GAP_MS apart: Enter goes only on a settled pointer on the chosen option.
  await p.sleep(STABLE_GAP_MS)
  if ((stop = interrupted())) return stop
  const again = await read()
  if ((stop = interrupted())) return stop
  if (!again) return fail('pane', 'The pane closed: nothing was accepted.')
  if (!again.ok) return layoutFail(`before Enter: ${again.detail}`)
  if (again.selected !== want) return fail('move', `The selection left training ${training} before Accept: nothing was accepted. Open the pane.`)
  if ((stop = await sameClaude()) || (stop = interrupted())) return stop
  const readAt = p.now()
  send(TERMS_ENTER)
  const enterAt = p.now()

  const clearBy = enterAt + CLEAR_WAIT_MS
  for (;;) {
    await p.sleep(POLL_MS)
    const snap = await p.screen()
    trace.push({ at: p.now(), read: 'after Enter', lines: snap?.lines ?? [] })
    if (!snap) return fail('pane', `Accepted, training ${training}; the pane closed right after`, undefined, true)
    const echoed = confirmedChoice(snap)
    if (echoed && echoed !== want) return fail('confirmed-other', `Claude shows "Help improve our AI models: ${echoed}": turn it ${training} in claude.ai → Settings → Privacy`, undefined, true)
    if (!p.termsUp() && readTermsScreen(snap).ok === false) break
    if (p.now() >= clearBy) return fail('clear', `Accept was sent with training ${training}, but the terms screen is still up: open the pane`, undefined, true)
  }
  const startBy = enterAt + SESSION_WAIT_MS
  for (;;) {
    const at = p.sessionStartAt()
    if (at !== undefined && at >= enterAt) return { ok: true, reason: acceptedReason(want), training: want, sent: [...sent], line: again.line, readAt, enterAt, sessionStartAt: at, version, trace }
    if (p.now() >= startBy) return fail('session', `Accepted, training ${training}; session not started (no SessionStart in ${SESSION_WAIT_MS / 1000} s): open the pane`, undefined, true)
    await p.sleep(POLL_MS * 5)
  }
}
