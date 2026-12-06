import { stripAnsi } from './ansi-strip'

/**
 * The part of a shell pane's journal that is NOT this session's own output, given what the live PTY has already sent the
 * pane (`live`, written right after the replay).
 *
 * The journal mirrors the running session too, so replaying all of it and then the live bytes showed a fresh shell's
 * banner twice, and called it "restored from previous session". On Windows that was every new shell: ConPTY writes its
 * first bytes before the pane is on screen.
 *
 * Two shapes:
 *  - everything in the journal was also sent live (a pane whose journal started after its PTY): nothing is previous;
 *  - the journal ends with the start of `live`: the rest is previous. What is cut is re-emitted by `live`, so even a
 *    coincidental match loses nothing.
 * No match (a redacted secret, output that arrived before the pane listened): the whole journal, as before.
 */
export function journalBeforeSession(journal: string, live: string): string {
  if (!journal || !live) return journal
  if (live.includes(journal)) return ''
  // Longest k with journal.endsWith(live.slice(0, k)): the KMP border of `live`, run over the journal's tail.
  const tail = journal.slice(-live.length)
  const fail = new Int32Array(live.length)
  for (let i = 1, k = 0; i < live.length; i++) {
    while (k > 0 && live.charCodeAt(i) !== live.charCodeAt(k)) k = fail[k - 1]
    if (live.charCodeAt(i) === live.charCodeAt(k)) k++
    fail[i] = k
  }
  let k = 0
  for (let i = 0; i < tail.length; i++) {
    while (k > 0 && (k === live.length || tail.charCodeAt(i) !== live.charCodeAt(k))) k = fail[k - 1]
    if (tail.charCodeAt(i) === live.charCodeAt(k)) k++
  }
  return k ? journal.slice(0, journal.length - k) : journal
}

const VISIBLE_SLICE = 16 * 1024
/** Whether any of it would show on screen; stops at the first slice that does (a journal can be megabytes). */
export function hasVisibleText(stream: string): boolean {
  for (let i = 0; i < stream.length; i += VISIBLE_SLICE) {
    // eslint-disable-next-line no-control-regex
    if (/[^\x00-\x20\x7f]/.test(stripAnsi(stream.slice(i, i + VISIBLE_SLICE)))) return true
  }
  return false
}
