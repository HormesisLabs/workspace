/**
 * 230 (QA-1): Claude screens that sit IN FRONT of its composer and take the
 * next Enter as their answer. The worst is the folder-trust dialog every new
 * folder shows: its default is "No, exit", so a brief typed into it quits
 * Claude and is lost — while the readiness gate saw a live agent in paste mode
 * (Claude turns bracketed paste on before it draws the dialog).
 *
 * Nothing may be typed while one of these is up; the human answers it.
 * Pure: pty-manager feeds output through `DialogWatch` per agent pane.
 */

export type AgentDialogKind = 'codex-update' | 'trust' | 'theme' | 'login' | 'api-key' | 'bypass' | 'terms' | 'codex-hooks' | 'codex-restricted'

export interface AgentDialog {
  kind: AgentDialogKind
  /** Plain words for a Needs-you line: "trust this folder". */
  label: string
  since: number
}

// Claude lays dialog text out with cursor moves (CSI nG) instead of spaces, so
// signatures are matched on visible text with every escape and all whitespace
// removed, lower-cased.
const ESCAPES = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-9;?<>=]*[ -/]*[@-~]|\x1b[()][0-9A-Za-z]|\x1b[@-_]|[\x00-\x1f\x7f]/g
export function visibleText(data: string): string {
  return data.replace(ESCAPES, '').replace(/\s+/g, '').toLowerCase()
}

const SIGNATURES: Array<{ kind: AgentDialogKind; label: string; any: string[] }> = [
  { kind: 'trust', label: 'trust this folder', any: ['yes,itrustthisfolder', 'doyoutrustthefilesinthisfolder', 'isthisaprojectyoucreatedoroneyoutrust'] },
  { kind: 'theme', label: 'pick a text style', any: ['choosethetextstylethatlooksbest'] },
  { kind: 'login', label: 'sign in', any: ['selectloginmethod'] },
  { kind: 'api-key', label: 'approve an API key', any: ['doyouwanttousethisapikey'] },
  { kind: 'bypass', label: 'accept bypass-permissions mode', any: ['yes,iaccept'] },
  // 509: "Updates to Consumer Terms and Policies", drawn at start in a new account dir (a pane resumed onto it). It sends
  // no SessionStart until answered, and its default (Enter) accepts the terms with "Help improve our AI models" ON: the
  // founder's call only. The echo of the choice after the footer is not the screen (signatures count before it).
  { kind: 'terms', label: 'accept or decline its new terms', any: ['updatestoconsumertermsandpolicies', 'acceptterms·helpimproveouraimodels'] },
]

/** Claude's own select-dialog footer ("Enter to confirm · Esc to cancel"). A
 *  signature counts only when this follows it, so an agent merely TALKING about
 *  these dialogs (quoting "Yes, I trust this folder") never holds its briefs;
 *  a dialog drawn some other way is simply not recognised (the old behaviour). */
const FOOTER = 'entertoconfirm'

/** 373: Codex 0.159.2's sign-in screens (its own strings, normalised like `visibleText`): the method menu (real capture in
 *  agent-dialogs.fixtures CODEX_SIGN_IN), the browser wait, the device code, the API-key entry (a brief typed there would
 *  be saved as the key) and "Signed in", which still waits for Enter. */
const CODEX_SIGN_IN_SCREENS: Array<[string, string]> = [
  ['signinwithchatgpttousecodexaspartofyourpaidplan', 'pressentertocontinue'],
  ['finishsigninginviayourbrowser', "ifthelinkdoesn'topenautomatically"],
  ['followthesestepstosigninwithchatgptusingdevicecode', 'openthislinkinyourbrowserandsignin'],
  ['useyourownopenaiapikeyforusage-basedbilling', 'pasteortypeyourapikey'],
  ['signedinwithyourchatgptaccount', 'pressentertocontinue'],
]

/** 373 r2: one complete Codex sign-in screen: two of its own lines in order (a heading and the line below it, or the menu
 *  and its "Press enter to continue"), so an agent quoting one phrase holds nothing. */
function codexSignInScreen(visible: string): boolean {
  return CODEX_SIGN_IN_SCREENS.some(([first, then]) => {
    const a = visible.lastIndexOf(first)
    if (a < 0) return false
    const b = visible.indexOf(then, a + first.length)
    return b >= 0 && b - a < FOOTER_REACH
  })
}

/** 373 r4: does this text show a sign-in screen, or one line of one (a heading whose second line is still on its way)?
 *  Used only to WITHHOLD a release, never to grant one. */
export function signInLineIn(visible: string): boolean {
  return visible.includes('selectloginmethod') || CODEX_SIGN_IN_SCREENS.some((lines) => lines.some((line) => visible.includes(line)))
}

/** 577: Codex 0.166's folder prompt, its own strings in order. It draws for a git repository or a folder carrying `.codex/`,
 *  after the composer, and its default Enter is "Trust and continue": a brief's Enter typed there grants trust (measured). */
const CODEX_TRUST_LINES = ['trustthisfolder?codexcanread,edit,andrunfileshere', 'trustandcontinue', 'entercontinue·escquit'] as const

/** These lines, in order, in one screenful. */
function linesInOrder(visible: string, lines: readonly string[]): boolean {
  const first = visible.lastIndexOf(lines[0])
  let at = first
  for (const line of lines.slice(1)) at = at < 0 ? -1 : visible.indexOf(line, at)
  return at >= 0 && at - first < FOOTER_REACH
}

const CODEX_TRUST_BACK_LINES = [CODEX_TRUST_LINES[0], CODEX_TRUST_LINES[1], 'backtoagentcommandcenter', 'entercontinue·escback'] as const
const codexTrustScreen = (visible: string): boolean =>
  linesInOrder(visible, CODEX_TRUST_LINES) || linesInOrder(visible, CODEX_TRUST_BACK_LINES)

/** 577 r2: what `untrusted` draws at start, a resume included (`accounts/CLAUDE.md`). Its default Enter is the safe answer,
 *  but it is still the human's, and a brief's text is not an answer to it. */
const CODEX_RESTRICTED_LINES = ['openrestricted', 'entercontinue·escquit'] as const
const CODEX_RESTRICTED_BACK_LINES = ['openrestricted', 'entercontinue·escback'] as const

/** 577 r2: Codex's hooks review, its own strings on all three pages. Enter on the first opens the list, where a brief's
 *  "t" trusts every hook, and Enter there opens one hook, where "t" trusts it. Only lines drawn on rows that were empty
 *  count: Codex writes only the cells that changed, so a heading can reach the output with letters missing. */
const CODEX_HOOKS_FIRST = ['trustallandcontinue', 'enterconfirm·escskip'] as const
const CODEX_HOOKS_LIST = 'enterreview·escclose'
const CODEX_HOOK_BACK = '·escback'

function codexHooksScreen(visible: string): boolean {
  if (linesInOrder(visible, CODEX_HOOKS_FIRST) || visible.includes(CODEX_HOOKS_LIST)) return true
  const back = visible.lastIndexOf(CODEX_HOOK_BACK)
  if (back < 0) return false
  const page = visible.slice(Math.max(0, back - FOOTER_REACH), back)
  // A partial repaint can omit the selected option or the Enter key hint and still draw the folder-access explanation.
  if (page.endsWith('entercontinue') || page.includes('fromuntrustedfoldersstaydisabled')) return false
  return page.includes('hook')
}

/** 577: a trust screen Workspace can answer: whose it is, the folder it names and whether its yes is selected. */
export interface TrustScreen {
  provider: 'claude' | 'codex'
  /** The folder as `visibleText` reads it. Null for Codex: it draws the path in pieces, so only its own session's prompt is
   *  assumed, on the strength of the full signature. */
  folder: string | null
  yesSelected: boolean
}

/** Every line of a Claude or Codex trust screen, in order, or null. Anything less is a screen Workspace can't identify. */
export function readTrustScreen(visible: string): TrustScreen | null {
  const top = 'accessingworkspace:'
  const at = visible.lastIndexOf(top)
  const check = at < 0 ? -1 : visible.indexOf('quicksafetycheck:', at)
  const no = check < 0 ? -1 : visible.indexOf('no,exit', check)
  const yes = no < 0 ? -1 : visible.indexOf('yes,itrustthisfolder', no)
  const footer = yes < 0 ? -1 : visible.indexOf(FOOTER, yes)
  if (footer >= 0 && footer - at < FOOTER_REACH) {
    return { provider: 'claude', folder: visible.slice(at + top.length, check), yesSelected: visible.slice(no, footer).includes('❯yes,itrustthisfolder') }
  }
  if (codexTrustScreen(visible)) return { provider: 'codex', folder: null, yesSelected: visible.includes('›1.trustandcontinue') }
  return null
}

/** The dialog these (visible, normalised) characters show, if any. */
export function detectAgentDialog(visible: string): Omit<AgentDialog, 'since'> | null {
  // agy 1.4.12: require its own question, provider line, options and footer together.
  const agyTrust = visible.lastIndexOf('doyoutrustthecontentsofthisproject?')
  const agyFooter = visible.indexOf('navigate·enterconfirm', agyTrust)
  if (agyTrust >= 0 && agyFooter > agyTrust && agyFooter - agyTrust < FOOTER_REACH
    && visible.slice(agyTrust, agyFooter).includes('antigravityclirequirespermission')
    && visible.slice(agyTrust, agyFooter).includes('yes,itrustthisfolder')
    && visible.slice(agyTrust, agyFooter).includes('no,exit')) return { kind: 'trust', label: 'trust this folder' }
  // Codex 0.159.x renders this menu before any updater child exists, with
  // bracketed paste already on. Its default Enter starts the update.
  const update = visible.lastIndexOf('updatenow(runs')
  const header = Math.max(visible.lastIndexOf('updateavailable!'), visible.lastIndexOf('updateavailable·'))
  if (update >= 0 && header >= 0 && update > header && update - header < FOOTER_REACH) {
    return { kind: 'codex-update', label: 'choose a Codex update option' }
  }
  const skip = visible.lastIndexOf('skipuntilnextversion')
  const continueAt = Math.max(visible.lastIndexOf('pressentertocontinue'), visible.lastIndexOf('entercontinue·escskip'))
  if (skip >= 0 && continueAt > skip && continueAt - skip < FOOTER_REACH) {
    return { kind: 'codex-update', label: 'choose a Codex update option' }
  }
  // 373: Codex's sign-in, every screen of it until the composer.
  if (codexSignInScreen(visible)) return { kind: 'login', label: 'sign in' }
  if (codexTrustScreen(visible)) return { kind: 'trust', label: 'trust this folder' }
  if (linesInOrder(visible, CODEX_RESTRICTED_LINES) || linesInOrder(visible, CODEX_RESTRICTED_BACK_LINES)) {
    return { kind: 'codex-restricted', label: 'open this folder restricted' }
  }
  if (codexHooksScreen(visible)) return { kind: 'codex-hooks', label: 'review its hooks' }
  const footer = visible.lastIndexOf(FOOTER)
  if (footer < 0) return null
  for (const s of SIGNATURES) {
    if (s.any.some((sig) => { const at = visible.lastIndexOf(sig); return at >= 0 && at < footer && footer - at < FOOTER_REACH })) return { kind: s.kind, label: s.label }
  }
  return null
}
/** The footer is drawn within a screenful of the dialog's own text. */
const FOOTER_REACH = 1200


/**
 * 418: text without ANY of these cannot be a dialog: every branch of `detectAgentDialog` needs one of them (the first
 * update form its "Update now" line, the second its "Skip until next version", a Codex sign-in screen its first line,
 * every Claude dialog the footer). The watch looks for them in what was just printed and runs the full detection only
 * once one is in its window; a working agent's output has none, and the detection over the whole window on every
 * chunk was the largest single cost of terminal output in the main process.
 */
const DIALOG_ANCHORS: readonly string[] = ['navigate·enterconfirm', 'updatenow(runs', 'skipuntilnextversion', ...CODEX_SIGN_IN_SCREENS.map(([first]) => first), CODEX_TRUST_LINES[2], CODEX_HOOKS_FIRST[1], CODEX_HOOKS_LIST, CODEX_HOOK_BACK, FOOTER]
const ANCHOR_MAX = Math.max(...DIALOG_ANCHORS.map((a) => a.length))
export function hasDialogAnchor(visible: string): boolean {
  for (const anchor of DIALOG_ANCHORS) if (visible.includes(anchor)) return true
  return false
}

/** Enough visible characters to hold a whole signature split across chunks. */
const WINDOW = 4000

/** An escape sequence the chunk ends inside: an OSC without its terminator, a CSI without its final byte, a bare ESC. */
const UNFINISHED_ESCAPE = /(?:\x1b\][^\x07\x1b]*\x1b?|\x1b\[[0-9;?<>=]*[ -/]*|\x1b[()]?)$/
const CARRY_MAX = 256

/**
 * Per-pane: is a blocking dialog up NOW?
 *  - Up as soon as a signature appears in the recent output.
 *  - Down only through the human: after an answer key (Enter, Esc, a digit), output that no longer
 *    shows a signature means he answered it (a second dialog, such as theme then
 *    login, is detected again from its own render). The agent leaving the
 *    foreground (it quit) also ends it — `reset()`.
 * Workspace never answers a dialog by itself, so there is no other way out. 577: the human's Trust in Health is a key
 * press like any other, sent only to a screen `readTrustScreen` identifies.
 *
 * 373 r4 (PM design ruling, after three review rounds on screen-reading): a SIGN-IN is not answered the way the other
 * dialogs are, and the screen never says it is over. Once a sign-in screen (Claude's "Select login method", any of
 * Codex's) has been seen, the pane is `signInPending`, and its 'login' dialog stays up however the screen looks: a
 * composer drawn behind the sign-in, a redraw cut anywhere, any pause. There is no timer.
 * r6 (PM ruling): it ends ONLY through `releaseSignIn()`, which the owner calls for a human action ("I've signed in",
 * Deliver now). `reset()` (the CLI left the pane) takes the dialog down but leaves the sign-in pending; `resumeSignIn()`
 * puts the hold back when a CLI starts in the pane again.
 * Another dialog drawn meanwhile (folder trust after Claude's sign-in) takes over as `current`; when it is answered and
 * the sign-in is still pending, the pane is held as "sign in" again.
 */
export class DialogWatch {
  current: AgentDialog | null = null
  /** r4: this pane showed a sign-in screen and nothing but the screen has changed since. */
  signInPending = false
  private recent = ''
  /** 418: `recent` holds a dialog anchor, or may (true after any rewrite of it). False = it certainly holds none. */
  private anchored = false
  /** 418: visible characters appended to `recent` since anchors were last looked for. */
  private unscanned = 0
  private keyAt: number | null = null
  private afterKey = ''
  private carry = ''
  /** 373b: what the pane's terminal SHOWS now, as `visibleText` of its rows top to bottom (the owner's headless mirror
   *  of the screen), or null when there is no mirror. A key changes nothing on a screen; only this says it was replaced. */
  /** r2: with `behind` true when the mirror has not parsed everything the pane printed (its text is then stale). A bare
   *  string is read as a mirror that is up to date. */
  shown: (() => { text: string; behind: boolean } | string | null) | null = null
  /** 373b: whether a blocking screen was in the output when the last answer key was pressed. */
  private upAtKey = false

  /** A sign-in screen or a line of one, or any dialog, in this visible text. */
  private static blocks(text: string): boolean {
    return signInLineIn(text) || detectAgentDialog(text) != null
  }

  /** Is a sign-in screen (or a line of one), or another dialog, what the pane shows? A reason to WITHHOLD a release (the
   *  brief would land on that screen); never a reason to grant one. Three sources, any one withholds:
   *  another dialog is `current`; the output since the last answer key draws one (seen at once, before the mirror has
   *  parsed it); the mirror of the screen still shows one. 373b (review r6, P1): an answer key with no output after it
   *  does not lift this: the screen the key was pressed on is still drawn until the display says otherwise. */
  get signInScreenUp(): boolean {
    if (this.current && this.current.kind !== 'login') return true
    if (DialogWatch.blocks(this.keyAt != null ? this.afterKey : this.recent)) return true
    // A blocker was in the output when the key was pressed and nothing visible was drawn since: it still stands. r2
    // (review 373b, P1): with or without a mirror. The mirror may not have parsed that blocker yet, and a key must not
    // discard what the output already told us.
    if (this.keyAt != null && this.afterKey === '' && this.upAtKey) return true
    const shown = this.shown?.()
    if (shown == null) return false
    const mirror = typeof shown === 'string' ? { text: shown, behind: false } : shown
    // r2: a mirror that is behind the pane's output proves nothing about the screen: withhold until it has caught up.
    return mirror.behind || DialogWatch.blocks(mirror.text)
  }

  /** 577: the trust screen the display shows now, when one is up and the mirror has caught up; null: not identified. */
  get trustScreen(): TrustScreen | null {
    if (this.current?.kind !== 'trust') return null
    const shown = this.shown?.()
    if (shown == null) return null
    const mirror = typeof shown === 'string' ? { text: shown, behind: false } : shown
    return mirror.behind ? null : readTrustScreen(mirror.text)
  }

  /** r4: the sign-in is over, on evidence that is not the screen. Ends the 'login' hold if it is the one up. */
  releaseSignIn(): { closed?: AgentDialog } {
    if (!this.signInPending) return {}
    this.signInPending = false
    if (this.current?.kind !== 'login') return {}
    const closed = this.current
    this.current = null
    // What was drawn since the last key stays in view: a sign-in screen whose rest is still arriving is recognised again.
    this.recent = this.keyAt != null ? this.afterKey : ''
    this.anchored = true // rewritten: unknown until the next detection looks at all of it
    this.keyAt = null
    this.afterKey = ''
    return { closed }
  }

  feed(data: string, now: number): { opened?: AgentDialog; closed?: AgentDialog } {
    // 373 r2: a chunk can end inside an escape sequence ("…\x1b[3;" then "3HIf the link…"). Its tail is kept for the
    // next chunk, or its second half would read as text ("3h") in the middle of a signature.
    const text = this.carry + data
    const cut = UNFINISHED_ESCAPE.exec(text)
    this.carry = cut && cut[0].length <= CARRY_MAX ? cut[0] : ''
    const vis = visibleText(this.carry ? text.slice(0, text.length - this.carry.length) : text)
    if (!vis) return {}
    this.recent = (this.recent + vis).slice(-WINDOW)
    this.unscanned += vis.length
    if (this.current && this.keyAt != null) {
      this.afterKey = (this.afterKey + vis).slice(-WINDOW)
      const again = detectAgentDialog(this.afterKey)
      if (!again) {
        // r4: a sign-in is never over because its screen changed.
        if (this.current.kind === 'login') return {}
        const closed = this.current
        this.current = null
        this.keyAt = null
        this.recent = this.afterKey = ''
        this.anchored = false
        this.unscanned = 0
        if (!this.signInPending) return { closed }
        // The dialog in front of a pending sign-in was answered: the pane is held as "sign in" again.
        this.current = { kind: 'login', label: 'sign in', since: now }
        this.keyAt = now
        // What was just drawn showed no dialog: that is the display saying the answered one is gone.
        this.upAtKey = false
        return { closed, opened: this.current }
      }
      if (again.kind !== this.current.kind) {
        const closed = this.current
        this.current = { ...again, since: now }
        if (again.kind === 'login') this.signInPending = true
        this.keyAt = null
        this.afterKey = ''
        return { closed, opened: this.current }
      }
      return {}
    }
    if (this.current) return {}
    const hit = this.detectRecent()
    if (!hit) return {}
    this.current = { ...hit, since: now }
    if (hit.kind === 'login') this.signInPending = true
    return { opened: this.current }
  }

  /**
   * 418: the full detection over `recent`, the same answer for less work. While `recent` held no anchor at the last
   * look, a new one can only END inside what was appended since, so only that tail (plus an anchor's length before
   * it, for one split across chunks) is searched; characters dropped off the front only remove anchors. The whole
   * window is scanned by the full detection once an anchor is in it, exactly as before.
   */
  private detectRecent(): Omit<AgentDialog, 'since'> | null {
    if (!this.anchored) {
      const span = this.unscanned + ANCHOR_MAX - 1
      const tail = span >= this.recent.length ? this.recent : this.recent.slice(-span)
      this.unscanned = 0
      if (!hasDialogAnchor(tail)) return null
    }
    this.unscanned = 0
    this.anchored = hasDialogAnchor(this.recent)
    return this.anchored ? detectAgentDialog(this.recent) : null
  }

  /** The human pressed a key in the pane. Only an ANSWER counts — Enter, Esc
   *  or a digit — never an arrow: moving the selection redraws just the marker,
   *  and that must not read as the dialog having gone. */
  humanKey(now: number, data: string): void {
    if (!this.current || !isAnswerKey(data)) return
    // 373b: taken before the key resets the text it is read from; a second key on an unchanged screen keeps it.
    this.upAtKey = this.keyAt != null && this.afterKey === '' ? this.upAtKey : DialogWatch.blocks(this.keyAt != null ? this.afterKey : this.recent)
    this.keyAt = now
    this.afterKey = ''
  }

  /** r6: a CLI is starting in the pane while a sign-in is still pending: the pane is held as "sign in" from the start. */
  resumeSignIn(now: number): { opened?: AgentDialog } {
    if (!this.signInPending || this.current) return {}
    this.current = { kind: 'login', label: 'sign in', since: now }
    this.keyAt = now
    this.afterKey = ''
    this.upAtKey = false
    return { opened: this.current }
  }

  /** The agent is gone from the foreground: whatever it showed is over. */
  reset(): AgentDialog | null {
    const was = this.current
    this.current = null
    this.keyAt = null
    // r6: a pending sign-in is NOT over because the CLI left: only the human ends it (releaseSignIn). The dialog is
    // gone with the CLI; when a CLI starts in the pane again the owner calls resumeSignIn().
    this.recent = this.afterKey = this.carry = ''
    this.anchored = false
    this.unscanned = 0
    this.upAtKey = false
    return was
  }
}

/** Enter, a lone Esc or a digit, in whatever the terminal sent for the key. */
export function isAnswerKey(data: string): boolean {
  return /[\r\n]/.test(data) || data === '\x1b' || /^[0-9]$/.test(data) || /^\x1b\[27u$|^\x1b\[13u$/.test(data)
}

/**
 * QA-10 r2: has Claude drawn a permission prompt GONE? Only its own end-of-prompt
 * line counts — Esc, Ctrl-C and "No" all end in "Interrupted · What should Claude
 * do instead?" (Claude 2.1.x) — and only if no new prompt ("Do you want to …")
 * was drawn after it. `visible` is visibleText() of the output since the answer key.
 * An ignored key (a digit the prompt does not offer) only redraws the prompt and
 * never matches. A "Yes" is not seen here: its tool runs, and PostToolUse clears.
 */
const PROMPT_END = ['whatshouldclaudedoinstead', 'interrupted']
export function permissionPromptGone(visible: string): boolean {
  const end = Math.max(...PROMPT_END.map((m) => visible.lastIndexOf(m)))
  if (end < 0) return false
  return !visible.slice(end).includes('doyouwantto')
}
