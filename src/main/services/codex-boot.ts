/**
 * 445: what Codex's own screen says about its start (pure; pty-manager feeds it every chunk of a Codex launch).
 *
 * Codex 0.159.2 takes the terminal (paste mode on, composer drawn) BEFORE its start is done: its footer reads
 * "loading" (a resume adds "Resuming session…"; a draft typed meanwhile shows "Waiting for startup"). Only when its
 * bootstrap is done does it set the terminal title and draw the model footer. The bootstrap can fail ("Error:
 * account/read failed during TUI bootstrap: … workspace routing discovery timed out (code -32603)", about 16 s in):
 * Codex exits to the shell and prints "Unsent draft:" with anything typed meanwhile, which is then lost.
 * Recorded on real panes: tmp/next191/445-codex-resume/evidence/ (rig307-1544, rig298-1604, rig307r2-1620).
 *
 * `starting` is positive evidence only: a Codex that never draws the banner (an older CLI, a fake in a test) is never
 * held by it.
 */

export type CodexBootPhase = 'launched' | 'starting' | 'up'

export interface CodexBoot {
  phase: CodexBootPhase
  /** When this launch was written (ms). */
  since: number
  /** The shell's exit mark arrived: the agent is gone, so no later title is Codex's. */
  exited: boolean
  /** Codex's own error line, from the start's failure (first one, clipped). */
  errorLine?: string
  /** The tail of the last chunk's plain text, so a marker split across chunks is still seen. */
  carry: string
}

/** Codex's startup banner: drawn while its bootstrap runs. */
export const CODEX_BOOT_BANNER_RE = /\bloading\b|Resuming session|Waiting for startup/
/** Codex printed this as it exited with a draft it never sent. */
export const CODEX_UNSENT_DRAFT_RE = /Unsent draft:/
/** A fatal line Codex prints on its way out; only whole lines (the line end seen). */
const ERROR_LINE_RE = /Error: [^\r\n]{4,}(?=[\r\n])/
/** OSC 0 / OSC 2: set the terminal title. */
const TITLE_RE = /\x1b\][02];/
/** The shell shim's OSC 133;D: what the shell ran (the agent) has exited. */
const EXIT_MARK = '\x1b]133;D'
/** Longest Codex error line kept. */
export const CODEX_ERROR_LINE_MAX = 240

export function newCodexBoot(now: number): CodexBoot {
  return { phase: 'launched', since: now, exited: false, carry: '' }
}

/** Escapes out, cursor-forward as spaces (Codex draws spaces that way), other cursor moves as line breaks. */
export function codexPlainText(raw: string): string {
  return raw
    .replace(/\x1b\[(\d*)C/g, (_, n: string) => ' '.repeat(Math.min(Number(n || 1), 200)))
    .replace(/\x1b\[[0-9;]*[Hf]/g, '\n')
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1bP[^\x1b]*\x1b\\/g, '')
    .replace(/\x1b\[[0-9;?<>=]*[ -/]*[@-~]/g, '')
    .replace(/\x1b[()][0-9A-Za-z]|\x1b[=>78NOMcDEHZ]/g, '')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')
}

/** The next state after one chunk of the launch's output, and whether Codex said it dropped a draft. */
export function scanCodexBoot(b: CodexBoot, raw: string): { boot: CodexBoot; draftLost: boolean } {
  const text = b.carry + codexPlainText(raw)
  let { phase, exited, errorLine } = b
  if (raw.includes(EXIT_MARK)) exited = true
  if (phase === 'launched' && CODEX_BOOT_BANNER_RE.test(text)) phase = 'starting'
  if (phase === 'starting' && !exited && TITLE_RE.test(raw)) phase = 'up'
  if (phase !== 'up' && errorLine === undefined) {
    const line = text.match(ERROR_LINE_RE)?.[0].trim()
    if (line) errorLine = line.length > CODEX_ERROR_LINE_MAX ? `${line.slice(0, CODEX_ERROR_LINE_MAX - 1)}…` : line
  }
  return { boot: { phase, since: b.since, exited, errorLine, carry: text.slice(-256) }, draftLost: CODEX_UNSENT_DRAFT_RE.test(text) }
}
