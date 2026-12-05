import { createHash } from 'crypto'
import type { ScreenSnapshot } from './claude-screen'

/** Same paste sanitation and newline/tab normalization as the submitted-prompt receipt. Store no prompt bytes. */
export function codexPromptHash(text: string): string {
  const normalized = text.replace(/\x1b\[20[01]~/g, '').replace(/\r\n|\r/g, '\n').replaceAll('\t', '    ').trim()
  return createHash('sha256').update(normalized).digest('hex')
}

/** A numbered select under the marker (an approval, the update menu `› 1. Update now`): a prompt, never the composer. */
const CODEX_SELECT_ROW = /^› \d+\.\s/

/**
 * 672b: where Codex's composer is: its first row starts with `›` in column 0, at or above the cursor with no blank row
 * between, and it runs down to the first blank row (exclusive). Measured on 0.166 and 0.172 (tmp/next191/672b-composer-state/
 * probe/midturn-run2): the composer, one blank row, then the footer, which is never read (it is not faint, it changes
 * colour and wraps its path over two rows, and mid-turn its hint becomes `tab to queue message`). Transcript prompts also
 * start with `› `, but a blank row always separates them from the cursor. Null when the cursor is not in a composer (a
 * select, a popup, an overlay).
 */
function codexComposerRows(snap: ScreenSnapshot): { top: number; end: number } | null {
  const { lines, cursorY: y } = snap
  for (let i = y; i >= 0 && i >= y - 40; i--) {
    const row = lines[i] ?? ''
    if (/^›(?: |$)/.test(row)) {
      if (CODEX_SELECT_ROW.test(row)) return null
      let end = i + 1
      while (end < lines.length && (lines[end] ?? '').trim()) end++
      return y < end ? { top: i, end } : null
    }
    if (!row.trim()) return null
  }
  return null
}

/**
 * 672b: what Codex's composer holds, for the composer state machine (composer-state.ts).
 * - `empty` ONLY on positive evidence: the first row shows Codex's FAINT placeholder after `› ` (`Ask Codex to do anything`,
 *   or any other faint example prompt) with no ink anywhere in the composer, and the cursor right after the marker.
 *   Codex draws that placeholder whenever its input is empty, idle and mid-turn (measured 0.166 and 0.172).
 * - `text`: ink after the marker or on a continuation row, whatever it says (a recalled prompt that reads "press Enter to
 *   confirm" is the human's text, not a dialog).
 * - null: no composer holding the cursor, or a composer with neither ink nor placeholder (e.g. two empty lines with text
 *   scrolled below): no evidence either way.
 * Without an ink reader (a hand-built snapshot) the placeholder counts as ink: never empty.
 */
export function codexComposerReading(snap: ScreenSnapshot | null): 'empty' | 'text' | null {
  if (!snap) return null
  const box = codexComposerRows(snap)
  if (!box) return null
  const ink = (i: number): string => (snap.ink ? snap.ink(i) : snap.lines[i] ?? '')
  let inked = ink(box.top).slice(1).trim() !== ''
  for (let i = box.top + 1; i < box.end && !inked; i++) inked = ink(i).trim() !== ''
  if (inked) return 'text'
  const faint = (snap.lines[box.top] ?? '').slice(1).trim() !== ''
  return faint && snap.ink && snap.cursorY === box.top && snap.cursorX === 2 && box.end === box.top + 1 ? 'empty' : null
}

/** 672b: the signature of Codex's composer: its rows (faint placeholder included) and the cursor RELATIVE to its first
 *  row, or null when no composer holds the cursor. A title, the working line, the status row, the footer, the transcript
 *  or the composer moving up or down the screen never change it (r2, review #1: only an edit is evidence). */
export function codexComposerSignature(snap: ScreenSnapshot): string | null {
  const box = codexComposerRows(snap)
  return box ? `${snap.lines.slice(box.top, box.end).join('\n')}\n@${snap.cursorX},${snap.cursorY - box.top}` : null
}

/** A Codex turn's live status line: `• Working (6s • esc to interrupt)`, `• Working (21m 45s • esc to interrupt) · 1
 *  background terminal running · …` (measured 0.166 founder screenshot, 0.172 probe/midturn-run2). */
const CODEX_WORKING_ROW = /^•\s.*\(\d[\dhms ]*•\s*esc to interrupt\)/

/**
 * 672b r2 (review #3): the screen itself says Codex is mid-turn: its live status line sits above the composer (measured:
 * 4 rows above the `›` row, a status row between). The lifecycle hook or the rollout reading can come late; the screen is
 * the founder's own view, so a turn it shows is a turn. The 30 rows above the cursor are read (r3: a multi-paragraph
 * draft puts the cursor far below its `›` row), and the row must start with Codex's bullet and carry its elapsed-time
 * parenthesis ending in `esc to interrupt)`: prose quoting the words is not it. Only the QUESTION relaxes on this: the
 * write path still needs its own proof of an empty composer.
 */
export function codexScreenWorking(snap: ScreenSnapshot | null): boolean {
  if (!snap) return false
  // r3 (review R2 #3): scan up from the CURSOR, not from a composer found by walking up to the first blank row: a draft
  // with a blank line (cursor in its second paragraph) hides its own `›` row from that walk, and the turn is still live.
  for (let i = snap.cursorY - 1; i >= 0 && i >= snap.cursorY - 30; i--) if (CODEX_WORKING_ROW.test(snap.lines[i] ?? '')) return true
  return false
}

/** Positive empty composer evidence only. Unknown placeholders/layouts fail closed; never infer emptiness from silence. */
export function codexEmptyComposer(screen: ScreenSnapshot | null): boolean {
  if (!screen || screen.lines.some(line => /esc to interrupt|enter to select|waiting for startup/i.test(line))) return false
  const row = screen.lines[screen.cursorY] ?? ''
  const marker = row.match(/^(\s*)› /)
  if (!marker || screen.cursorX !== marker[0].length) return false
  // Do not confuse a draft whose cursor was moved Home with an empty composer.
  const text = row.slice(marker[0].length).trim()
  // Recorded Codex startup/idle placeholder (agent-dialogs.codex.373 fixtures). The caller also requires
  // no tracked draft or pending human submit, so moving Home in human text cannot pass this check.
  return (text === '' || text === 'Ask Codex to do anything')
    && screen.lines.slice(screen.cursorY + 1).every(line => !line.trim() || /^\s*(?:\? for shortcuts|\d+% context left|GPT-|gpt-)/.test(line))
}
