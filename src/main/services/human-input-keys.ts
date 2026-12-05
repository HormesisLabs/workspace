import type { ComposerOp } from './composer-state'
/**
 * Is a terminal write a HUMAN KEY PRESS? (WS-027)
 *
 * Every byte the renderer sends through TERMINAL_WRITE reaches pty-manager's
 * write(), but not every byte is the human: xterm itself answers the TUI's
 * queries and reports focus changes and mouse motion (Claude enables both).
 * Those never touch the composer. Anything else is a key press, and a key
 * press means the composer is touched — there is deliberately no further
 * classification of what a key did (WS-027 r7: that inference failed six
 * review rounds, because nobody outside the agent can see its composer).
 */

// Terminal-generated input that no key press produces:
//  focus in/out, SGR and X10 mouse reports, DA1/DA2/DSR/CPR and kitty-flag
//  replies, DECRPM, DCS replies (XTVERSION), OSC replies (colour queries).
const REPORTS = new RegExp(
  [
    '\\x1b\\[[IO]',
    '\\x1b\\[<\\d+;\\d+;\\d+[Mm]',
    '\\x1b\\[M[\\s\\S]{3}',
    '\\x1b\\[[?>=][\\d;]*[cnRu]',
    '\\x1b\\[\\d+;\\d+R',
    '\\x1b\\[\\?[\\d;]*\\$y',
    '\\x1bP[\\s\\S]*?\\x1b\\\\',
    '\\x1b\\][\\s\\S]*?(?:\\x07|\\x1b\\\\)',
  ].join('|'),
  'g',
)

/** The keystrokes with terminal replies (focus, mouse, DA/DSR, OSC…) removed. */
export function stripTerminalReports(data: string): string {
  return data.replace(REPORTS, '')
}

export function isHumanKeystroke(data: string): boolean {
  return data.replace(REPORTS, '') !== ''
}

/**
 * What a human key press did to the composer, as far as the bytes say (WS-027
 * r8). r7 refused every inference; r8 keeps one, the cheapest and safest:
 * a plain Enter or a clear leaves the composer EMPTY, and only key presses
 * that put text in it make a draft likely. Everything ambiguous stays "text"
 * (backspace, unknown sequences), which keeps the message parked — if in
 * doubt, park.
 *
 *  - submit:     `\r` alone (or `\r\n`): the human sent their line.
 *  - clear:      Ctrl-C / Ctrl-U: the line is gone.
 *  - newline:    Shift/Alt-Enter (kitty `13;2u` / `13;3u`, `\x1b\r`, `\n`): a
 *                new line INSIDE the draft.
 *  - navigation: arrows, Home/End/PgUp/PgDn, Tab, Escape, F-keys: no text.
 *  - text:       anything else that is a key press.
 *  - none:       not a key press at all (terminal reports).
 */
export type HumanKeyKind = 'submit' | 'clear' | 'newline' | 'navigation' | 'text' | 'none'

const NAVIGATION = /^(?:\x1b\[[ABCDHF]|\x1b\[1;\d[ABCDHF]|\x1bO[ABCDHF]|\x1b\[\d+(?:;\d+)?~|\x1b\[\d+;\d+u|\t|\x1b\[Z|\x1b|\x1bOP|\x1bOQ|\x1bOR|\x1bOS)+$/
const NEWLINE = /^(?:\x1b\[13;[2-8]u|\x1b\r|\n|\x1b\[27;[2-8];13~)+$/

/**
 * 672b: what a key press can do to the composer, for the composer state machine (composer-state.ts). Only the bytes are
 * read; what the key DID is the agent's redraw's business.
 *  - noInsert: keys that can never put text in (measured on Claude 2.1.329 and Codex 0.166/0.172, 672 probe/noop and 672b
 *    probe/midturn-run2): Backspace, Delete, Esc, Left, Home, PgUp/PgDn, F1–F12, Shift-Tab, Ctrl-A/E/U/K/W/C, an empty
 *    paste, in any mix.
 *  - recall: those plus Up/Down (history), Tab (completion; Codex's "queue message"), Right or End (they can accept a
 *    faint suggestion at the end of the line): they can bring text the human did not type.
 *  - submit: Enter alone.
 *  - insert: anything else (printable keys, a paste with content, newline keys, an unknown sequence): if in doubt, text.
 *  Null: no key at all (terminal reports).
 */
const NO_INSERT_ATOM = '\\x7f|\\x08|\\x1b\\[3~|\\x1b\\[[DH]|\\x1bO[DH]|\\x1b\\[1;\\d[DH]|\\x1b\\[[156]~|\\x1b\\[Z|\\x1bO[PQRS]|\\x1b\\[(?:1[5-9]|2[0-4])~|\\x01|\\x05|\\x15|\\x0b|\\x17|\\x03|\\x1b\\[200~\\x1b\\[201~|\\x1b'
const COMPOSER_NO_INSERT = new RegExp(`^(?:${NO_INSERT_ATOM})+$`)
const COMPOSER_RECALL = new RegExp(`^(?:\\x1b\\[[ABCF]|\\x1bO[ABCF]|\\x1b\\[1;\\d[ABCF]|\\x1b\\[4~|\\t|${NO_INSERT_ATOM})+$`)

export function composerKeyOf(data: string): 'insert' | 'recall' | 'noInsert' | 'submit' | null {
  const keys = data.replace(REPORTS, '')
  if (!keys) return null
  if (keys === '\r' || keys === '\r\n') return 'submit'
  if (COMPOSER_NO_INSERT.test(keys)) return 'noInsert'
  if (COMPOSER_RECALL.test(keys)) return 'recall'
  return 'insert'
}

/**
 * 672b r3: the EDITS a key press makes, in order, for the composer state machine's replay (composer-state.ts
 * `ComposerOp`). Only what the bytes say: typed characters (a paste counts its characters), Backspace, Ctrl-U, Ctrl-C
 * (a clear only when the agent is idle: mid-turn it interrupts and leaves the text), cursor moves, recalls (Up, Down,
 * Tab, Right, End, Ctrl-E: they can bring text nobody typed), Enter, and `unknown` for anything nobody measured. Terminal
 * reports are dropped first.
 */
export function composerOpsOf(data: string, opts: { idle?: boolean } = {}): ComposerOp[] {
  const keys = data.replace(REPORTS, '')
  const ops: ComposerOp[] = []
  // r4: the typed text itself, per run, to tell whether it ends in a popup-opening token (`@x`, `/x`, a trailing `\`).
  const texts = new Map<ComposerOp, string>()
  const typed = (chars: number, newline: boolean, text: string) => {
    const last = ops[ops.length - 1]
    if (last?.op === 'type') { const t = (texts.get(last) ?? '') + text; const next: ComposerOp = { op: 'type', chars: last.chars + chars, newline: last.newline || newline }; texts.delete(last); texts.set(next, t); ops[ops.length - 1] = next }
    else { const next: ComposerOp = { op: 'type', chars, newline }; texts.set(next, text); ops.push(next) }
  }
  let i = 0
  while (i < keys.length) {
    const rest = keys.slice(i)
    let m: RegExpMatchArray | null
    if ((m = rest.match(/^\x1b\[200~([\s\S]*?)\x1b\[201~/))) {
      if (m[1].length) typed(m[1].replace(/\r\n/g, '\n').length, /[\r\n]/.test(m[1]), m[1])
      i += m[0].length; continue
    }
    if ((m = rest.match(/^(?:\x1b\[13;[2-8]u|\x1b\[27;[2-8];13~|\x1b\r|\n)/))) { typed(1, true, '\n'); i += m[0].length; continue }
    if ((m = rest.match(/^\r\n?/))) { ops.push({ op: 'enter' }); i += m[0].length; continue }
    if ((m = rest.match(/^(?:\x1b\[[DH]|\x1bO[DH]|\x1b\[1;\d[DH]|\x1b\[1~|\x01)/))) { ops.push({ op: 'moveAway' }); i += m[0].length; continue }
    if ((m = rest.match(/^(?:\x1b\[[ABCF]|\x1bO[ABCF]|\x1b\[1;\d[ABCF]|\x1b\[4~|\t|\x05)/))) { ops.push({ op: 'recall' }); i += m[0].length; continue }
    if ((m = rest.match(/^(?:\x1b\[3~|\x1b\[[56]~|\x1b\[Z|\x1bO[PQRS]|\x1b\[(?:1[5-9]|2[0-4])~|\x0b|\x17|\x1b\x7f)/))) { ops.push({ op: 'keep' }); i += m[0].length; continue }
    const c = rest[0]
    if (c === '\x7f' || c === '\x08') { ops.push({ op: 'backspace' }); i++; continue }
    if (c === '\x15') { ops.push({ op: 'clearLine' }); i++; continue }
    if (c === '\x03') { ops.push(opts.idle ? { op: 'clearAll' } : { op: 'keep' }); i++; continue }
    if (c === '\x1b') {
      // A lone Esc (or Esc before another known key) is no edit; any other escape sequence is unknown.
      if (rest.length === 1 || rest[1] === '\x1b') { ops.push({ op: 'esc' }); i++; continue }
      ops.push({ op: 'unknown' }); i += (rest.match(/^\x1b(?:\[[\d;?]*[\x20-\x2f]*[\x40-\x7e]|O.|.)/)?.[0].length ?? 1); continue
    }
    if (c.charCodeAt(0) >= 0x20) { const cp = rest.codePointAt(0)!; const n = cp > 0xffff ? 2 : 1; typed(1, false, rest.slice(0, n)); i += n; continue }
    ops.push({ op: 'unknown' }); i++
  }
  return ops.map((o) => {
    if (o.op !== 'type') return o
    const text = texts.get(o) ?? ''
    const popup = /(?:^|\s)[@/][^\s]*$|\\$/.test(text) ? true : /\s/.test(text) ? false : undefined
    return popup === undefined ? o : { ...o, popup }
  })
}

export function classifyHumanKeys(data: string): HumanKeyKind {
  const keys = data.replace(REPORTS, '')
  if (!keys) return 'none'
  if (keys === '\r' || keys === '\r\n') return 'submit'
  if (keys === '\x03' || keys === '\x15') return 'clear'
  if (NEWLINE.test(keys)) return 'newline'
  if (NAVIGATION.test(keys)) return 'navigation'
  return 'text'
}
