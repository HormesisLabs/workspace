/** 579: what the CLIs really sent, byte for byte, into the test PTY of tmp/next191/579-osc-7501/probe/probe.py (5 Nov 2026).
 *  In order; only the TUI output between the reports is left out. */

/** Claude Code 2.1.318 once the terminal answered: a plain turn, a refused permission prompt, a dismissed AskUserQuestion, an
 *  interrupt, then /exit. Sequence 1 is its query, which it ends with BEL and follows with DA1 as a sentinel. */
export const CLAUDE_2_1_318 = [
  '\x1b]7501;?\x07',
  '\x1b]7501;state=idle:app=claude-code\x07',
  '\x1b]7501;state=working:app=claude-code\x07',
  '\x1b]7501;state=done:app=claude-code\x07',
  '\x1b]7501;state=working:app=claude-code\x07',
  '\x1b]7501;state=blocked:app=claude-code:kind=permission:msg=YXBwcm92ZSBCYXNoOiB0b3VjaCAvcHJpdmF0ZS90bXAvaHc1NzktcHJvYmUtbWFya2VyLW5ldmVyLWNyZWF0ZWQ=\x07',
  '\x1b]7501;state=idle:app=claude-code\x07',
  '\x1b]7501;state=working:app=claude-code\x07',
  '\x1b]7501;state=blocked:app=claude-code:kind=question:msg=YW5zd2VyOiBEbyB5b3UgcHJlZmVyIHRlYSBvciBjb2ZmZWU/IChUZWEgwrcgQ29mZmVlKQ==\x07',
  '\x1b]7501;state=idle:app=claude-code\x07',
  '\x1b]7501;state=working:app=claude-code\x07',
  '\x1b]7501;state=idle:app=claude-code\x07',
  '\x1b]7501;state=working:app=claude-code\x07',
  '\x1b]7501;state=clear\x07',
  '\x1b]7501;state=clear\x07',
  '\x1b]7501;state=clear\x07',
]

/** Codex 0.166.0 (--ask-for-approval on-request --sandbox read-only): the same plan minus the question. It sends NO query, reports
 *  unasked (the spec allows it), ends with ST, and says working for 0.3 s at boot with no turn running. */
export const CODEX_0_166_0 = [
  '\x1b]7501;state=idle:app=codex\x1b\\',
  '\x1b]7501;state=working:app=codex\x1b\\',
  '\x1b]7501;state=idle:app=codex\x1b\\',
  '\x1b]7501;state=working:app=codex\x1b\\',
  '\x1b]7501;state=done:app=codex\x1b\\',
  '\x1b]7501;state=idle:app=codex\x1b\\',
  '\x1b]7501;state=working:app=codex\x1b\\',
  '\x1b]7501;state=blocked:app=codex:kind=permission\x1b\\',
  '\x1b]7501;state=working:app=codex\x1b\\',
  '\x1b]7501;state=idle:app=codex\x1b\\',
  '\x1b]7501;state=working:app=codex\x1b\\',
  '\x1b]7501;state=idle:app=codex\x1b\\',
  '\x1b]7501;state=clear\x1b\\',
]

/** agy, start only: the probe never accepts a trust screen, so no turn ran. Note the key order differs from Claude's. */
export const ANTIGRAVITY_START = [
  '\x1b]7501;?\x07',
  '\x1b]7501;state=blocked:kind=auth:app=antigravity:msg=U2lnbiBpbiByZXF1aXJlZA==\x07',
  '\x1b]7501;state=blocked:kind=permission:app=antigravity:msg=VHJ1c3QgdGhpcyBmb2xkZXI/\x07',
  '\x1b]7501;state=idle:app=antigravity\x07',
]
