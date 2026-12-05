/**
 * 727: is a Codex pane stopped on a prompt that only a HUMAN click answers? Measured on codex-cli 0.172.0, 30 Nov 2026
 * (tmp/next191/727-codex-friction/DELIVERY.md §1, from five live panes' scrollback):
 *  - Codex asks the human: its terminal title becomes `[ ! ] Action Required | <thread> | <folder>` (blinking `[ . ]` /
 *    `[ ! ]`), its OSC 7501 report is `state=blocked kind=permission`, and it draws "Would you like to run the following
 *    command?". The pane stays so until someone clicks (Kip Y. sat 8 h on a `git add`).
 *  - Codex's own auto-reviewer is deciding: it draws "Reviewing approval request", keeps its spinner title and reports
 *    `working`. Nothing for a human or a lead to answer yet.
 * r2 (review F3): when the run has both, the NEWER of its title and its last OSC 7501 report decides (`titleNewer`, from
 * `noteCodexWords` in the order the bytes came): a later "Action Required" title after an earlier `working` report raises
 * the human's card, and a title lagging a newer `working` report does not. With no order known, the report decides.
 */
export const CODEX_ACTION_REQUIRED_TITLE = /^\s*\[ [.!] \] Action Required(?:\s*\||\s*$)/

export type CodexHumanWait = 'osc7501' | 'title'

export interface CodexHumanWaitFacts {
  /** The pane's OSC 7501 record (`ptyManager.programStatusOf`), absent when this run never reported. */
  report?: { state: string; kind?: string } | null
  /** The pane's own terminal title, as last seen in its stream (else `leaf.title`). */
  title?: string | null
  /** The title came after the last OSC 7501 report (`noteCodexWords`); undefined: order unknown. */
  titleNewer?: boolean
}

/** Which of Codex's own signals says a human must click, or null (its reviewer decides, or it is not waiting). */
export function codexAwaitsHuman(f: CodexHumanWaitFacts): CodexHumanWait | null {
  const titleSays = typeof f.title === 'string' ? CODEX_ACTION_REQUIRED_TITLE.test(f.title) : undefined
  const reportSays = f.report ? f.report.state === 'blocked' && f.report.kind === 'permission' : undefined
  const byTitle = titleSays ? 'title' : null, byReport = reportSays ? 'osc7501' : null
  if (reportSays === undefined) return byTitle
  if (titleSays === undefined) return byReport
  return f.titleNewer === true ? byTitle : byReport
}

/**
 * What the pane's own word says about a request still pending in Workspace's books: `human` (only a click there answers
 * it), `resting` (its own report says the turn is over: `idle` or `done`, so nothing is stopped on it any more), or null
 * (working, which includes its reviewer deciding, or no word at all). Workspace's state cannot say this: a pending call
 * keeps the pane `blocked` until exact evidence ends it (`pty-manager.ts` `setCodexLifecycle`).
 */
export type CodexPaneWord = 'human' | 'resting'
export function codexPaneWord(f: CodexHumanWaitFacts): CodexPaneWord | null {
  if (codexAwaitsHuman(f)) return 'human'
  // A title newer than that report (a new turn's spinner) says it is not resting.
  return f.report && (f.report.state === 'idle' || f.report.state === 'done') && f.titleNewer !== true ? 'resting' : null
}

/** The card's words: what the pane shows and what answers it. */
export const CODEX_HUMAN_WAIT_REASON = 'Codex shows "Action Required" in its pane: it is waiting for a human click there, not for its own reviewer'

const OSC_TITLE = /\x1b\][02];([^\x07\x1b]*)(?:\x07|\x1b\\)/g
/** The last whole OSC 0/2 title in a chunk of output, or undefined. A title split across chunks is missed; Codex redraws
 *  its "Action Required" title about twice a second, so the next one is seen. */
export function lastOscTitle(chunk: string): string | undefined {
  let last: string | undefined
  for (const m of chunk.matchAll(OSC_TITLE)) last = m[1]
  return last
}

/** 727 r2: a pane's own words, in the order its stream carried them. `seq` counts every title and every OSC 7501 report
 *  this run has sent; `pending` is an OSC still open at the end of the last chunk (r3, review r2 F1: a report split over
 *  two chunks was decoded by the 7501 tracker and missed here, so an older spinner title outvoted it). */
export interface CodexWords { title?: string; titleSeq: number; reportSeq: number; seq: number; pending?: string }

/** The 7501 tracker's own sequence limit (program-status.ts `MAX_SEQUENCE_BYTES`): a longer open sequence is dropped. */
export const CODEX_WORDS_MAX_PENDING = 4096
const OSC_WORD = /\x1b\](0|2|7501);([^\x07\x1b]*)(?:\x07|\x1b\\)/g
const OSC_DONE = /^\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/

/** Folds one chunk of output into `prev` (a new object; `prev` untouched), in byte order across chunk boundaries.
 *  `isReport`: the 7501 parser's verdict on a body (pty-manager passes `parseProgramStatus`), so a query or a report the
 *  tracker discards is not counted; by default anything but a query counts. */
export function noteCodexWords(chunk: string, prev: CodexWords | undefined, isReport: (body: string) => boolean = (b) => !b.startsWith('?')): CodexWords {
  const w: CodexWords = prev ? { ...prev, pending: undefined } : { titleSeq: 0, reportSeq: 0, seq: 0 }
  const text = (prev?.pending ?? '') + chunk
  let scan = text
  const open = text.lastIndexOf('\x1b]')
  if (open >= 0) {
    const tail = text.slice(open)
    // Still open: no terminator yet, and no other escape inside it (that would have ended it unfinished).
    if (!OSC_DONE.test(tail) && !/\x1b[^\\]/.test(tail.slice(2)) && tail.length <= CODEX_WORDS_MAX_PENDING) { w.pending = tail; scan = text.slice(0, open) }
  }
  // A lone ESC at the very end may be the start of the next OSC, or of the ST that ends the last one.
  if (w.pending === undefined && text.endsWith('\x1b')) { w.pending = '\x1b'; scan = text.slice(0, -1) }
  for (const m of scan.matchAll(OSC_WORD)) {
    if (m[1] === '7501') { if (isReport(m[2])) w.reportSeq = ++w.seq }
    else { w.title = m[2]; w.titleSeq = ++w.seq }
  }
  return w
}
