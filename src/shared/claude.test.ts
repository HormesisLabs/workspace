import { describe, it, expect } from 'vitest'
import {
  claudeThemeFlag,
  buildClaudeCommand,
  claudeEnvPrefix,
  colorfgbgFor,
  isFreshClaudeStart,
  isLaunchCommandTitle,
  injectClaudeSessionId,
  shellQuote,
} from './claude'

describe('shellQuote', () => {
  it('posix: single-quotes and escapes embedded single quotes (lossless)', () => {
    expect(shellQuote('hello world', 'posix')).toBe(`'hello world'`)
    expect(shellQuote("it's", 'posix')).toBe(`'it'\\''s'`)
    // Shell metacharacters are literal inside single quotes — no injection.
    expect(shellQuote('x & rm -rf / &', 'posix')).toBe(`'x & rm -rf / &'`)
  })

  it('win: double-quotes and neutralises cmd.exe breakout/expansion chars', () => {
    // & | < > ( ) are literal inside cmd double quotes — kept as-is.
    expect(shellQuote('x & calc &', 'win')).toBe('"x & calc &"')
    // Embedded double quote (the only real breakout) is escaped to "".
    expect(shellQuote('a"b', 'win')).toBe('"a""b"')
    // % and ! (variable / delayed expansion) are neutralised — none survive.
    const expanded = shellQuote('%PATH% !x!', 'win')
    expect(expanded.startsWith('"') && expanded.endsWith('"')).toBe(true)
    expect(expanded).not.toContain('%')
    expect(expanded).not.toContain('!')
    // Control chars / newlines collapse to spaces (no multi-line injection).
    expect(shellQuote('a\nb\tc', 'win')).toBe('"a b c"')
  })
  it('win: doubles a trailing backslash so the closing quote survives the CRT', () => {
    // A value ending in `\` must not let the CRT read `\"` as a literal quote —
    // the trailing backslash run is doubled before the closing quote.
    expect(shellQuote('C:\\path\\', 'win')).toBe('"C:\\path\\\\"')
    expect(shellQuote('ends\\\\', 'win')).toBe('"ends\\\\\\\\"')
    // A backslash NOT at the end is left alone.
    expect(shellQuote('a\\b', 'win')).toBe('"a\\b"')
  })

  // 549 (#73): what the target program receives, by the Microsoft C runtime's argv rules (ucrt, "Parsing C
  // command-line arguments"): 2n backslashes + `"` give n backslashes and a quote that counts; 2n+1 give n and a
  // literal `"`; other backslashes are literal; inside quotes `""` is a literal `"` and the quotes go on.
  function crtArgv(line: string): string[] {
    const out: string[] = []
    let cur = ''
    let inQuotes = false
    let started = false
    for (let i = 0; i < line.length;) {
      const c = line[i]
      if (c === '\\') {
        let n = 0
        while (line[i] === '\\') { n++; i++ }
        if (line[i] === '"') {
          cur += '\\'.repeat(n >> 1)
          if (n % 2) { cur += '"'; i++ }
        } else cur += '\\'.repeat(n)
        started = true
      } else if (c === '"') {
        if (inQuotes && line[i + 1] === '"') { cur += '"'; i += 2 } else { inQuotes = !inQuotes; i++ }
        started = true
      } else if ((c === ' ' || c === '\t') && !inQuotes) {
        if (started) { out.push(cur); cur = ''; started = false }
        i++
      } else { cur += c; started = true; i++ }
    }
    if (started) out.push(cur)
    return out
  }

  it('win: every value arrives as ONE argument, backslashes and quotes intact (CRT round trip)', () => {
    for (const value of ['C:\\path\\', 'a\\"b c', 'say \\"hi\\" now', 'x\\\\"y z', 'tail\\\\', 'a"b', 'plain words', 'C:\\a b\\']) {
      expect(crtArgv(`claude ${shellQuote(value, 'win')} --next`), value).toEqual(['claude', value, '--next'])
    }
  })
})

describe('claudeThemeFlag', () => {
  it('posix: emits single-quoted JSON so it survives an interactive shell', () => {
    expect(claudeThemeFlag('light', 'posix')).toBe(`--settings '{"theme":"light"}'`)
    expect(claudeThemeFlag('dark', 'posix')).toBe(`--settings '{"theme":"dark"}'`)
  })

  it('win: emits double-quoted JSON with escaped inner quotes (cmd.exe parses this)', () => {
    // cmd.exe turns "{\"theme\":\"dark\"}" into {"theme":"dark"}; single-quoted
    // JSON would arrive as the literal '{theme:dark}'. Verified empirically.
    expect(claudeThemeFlag('light', 'win')).toBe(`--settings "{\\"theme\\":\\"light\\"}"`)
    expect(claudeThemeFlag('dark', 'win')).toBe(`--settings "{\\"theme\\":\\"dark\\"}"`)
  })

  it('uses double-quotes inside the JSON object (claude --settings parses this)', () => {
    // Regression guard: prior bug used Claude's stored global theme because
    // some callers hardcoded their own string. The shape MUST stay quoted as
    // single-quotes-around-JSON or every posix spawn site breaks at once.
    const flag = claudeThemeFlag('light', 'posix')
    expect(flag.startsWith(`--settings '`)).toBe(true)
    expect(flag.endsWith(`'`)).toBe(true)
    expect(flag).toContain('"theme":"light"')
  })
})

describe('colorfgbgFor', () => {
  it('maps light → "0;15" (black fg / white bg)', () => {
    expect(colorfgbgFor('light')).toBe('0;15')
  })
  it('maps dark → "15;0" (white fg / black bg)', () => {
    expect(colorfgbgFor('dark')).toBe('15;0')
  })
})

describe('claudeEnvPrefix', () => {
  it('posix: emits a shell var-assignment that overrides COLORFGBG for the next command', () => {
    // Critical for `--resume`: claude silently drops `--settings` on resumed
    // sessions, so the env-var path (auto theme detection from COLORFGBG) is
    // the only thing that survives. Prefix MUST be parsed by the shell as
    // a single var assignment (no trailing `;`, no `export`).
    expect(claudeEnvPrefix('light', 'posix')).toBe(`COLORFGBG="0;15"`)
    expect(claudeEnvPrefix('dark', 'posix')).toBe(`COLORFGBG="15;0"`)
  })

  it('win: emits no prefix (cmd.exe has no inline VAR=value syntax)', () => {
    expect(claudeEnvPrefix('light', 'win')).toBe('')
    expect(claudeEnvPrefix('dark', 'win')).toBe('')
  })
})

describe('buildClaudeCommand', () => {
  it('posix: prefixes COLORFGBG and appends the --settings flag', () => {
    // The prefix is what makes the right theme stick even when claude is
    // resumed and ignores --settings. Both signals together: "belt and
    // suspenders" for fresh AND resumed spawns.
    expect(buildClaudeCommand('light', 'posix')).toBe(
      `COLORFGBG="0;15" claude --settings '{"theme":"light"}'`,
    )
    expect(buildClaudeCommand('dark', 'posix')).toBe(
      `COLORFGBG="15;0" claude --settings '{"theme":"dark"}'`,
    )
  })

  it('win: no env prefix, double-quoted --settings (valid in cmd.exe)', () => {
    expect(buildClaudeCommand('dark', 'win')).toBe(
      `claude --settings "{\\"theme\\":\\"dark\\"}"`,
    )
    // No leading space and no COLORFGBG="…" token that cmd would try to exec.
    expect(buildClaudeCommand('dark', 'win').startsWith('claude ')).toBe(true)
  })
})

describe('isFreshClaudeStart', () => {
  // Gate for `--session-id` injection. Must be true ONLY for commands that
  // begin a NEW conversation — wrong answer here either double-assigns a
  // session id onto a resume (breaking it) or fails to assign on a fresh
  // start (reopening the lost-split-pane bug).
  it('true for a bare claude / themed fresh start', () => {
    expect(isFreshClaudeStart('claude')).toBe(true)
    expect(isFreshClaudeStart(`COLORFGBG="0;15" claude --settings '{"theme":"light"}'`)).toBe(true)
    expect(isFreshClaudeStart('claude "fix the bug"')).toBe(true)
  })
  it('false for resume / continue / already-assigned / from-pr', () => {
    expect(isFreshClaudeStart('claude --resume abc')).toBe(false)
    expect(isFreshClaudeStart('claude --continue')).toBe(false)
    expect(isFreshClaudeStart('claude -c')).toBe(false)
    expect(isFreshClaudeStart('claude --session-id abc')).toBe(false)
    expect(isFreshClaudeStart('claude --from-pr 12')).toBe(false)
  })
  it('false for non-claude commands and empty input', () => {
    expect(isFreshClaudeStart('codex')).toBe(false)
    expect(isFreshClaudeStart('ls -la')).toBe(false)
    expect(isFreshClaudeStart('/usr/bin/claude-wrapper')).toBe(false)
    expect(isFreshClaudeStart(undefined)).toBe(false)
    expect(isFreshClaudeStart('')).toBe(false)
  })
  it('ignores resume/continue-looking text INSIDE the quoted prompt', () => {
    // The prompt is shell-quoted; a flag-like substring in it must NOT count.
    // (Regression: an issue title "Fix gcc -c build" used to suppress --session-id.)
    expect(isFreshClaudeStart(`claude --settings '{"x":1}' 'Fix gcc -c build step'`)).toBe(true)
    expect(isFreshClaudeStart('claude "Fix gcc -c build step"')).toBe(true)
    expect(isFreshClaudeStart(`claude 'please --resume the old chat'`)).toBe(true)
    expect(isFreshClaudeStart(`claude 'run with --continue mode'`)).toBe(true)
  })
  it('still detects a REAL resume flag even alongside a quoted prompt', () => {
    expect(isFreshClaudeStart(`claude --resume abc 'do -c thing'`)).toBe(false)
    expect(isFreshClaudeStart(`claude --resume=abc123 'note'`)).toBe(false)
  })
})

describe('injectClaudeSessionId', () => {
  it('inserts --session-id right after the claude token', () => {
    expect(injectClaudeSessionId('claude', 'UUID')).toBe('claude --session-id UUID')
    expect(injectClaudeSessionId(`COLORFGBG="0;15" claude --settings '{}'`, 'UUID')).toBe(
      `COLORFGBG="0;15" claude --session-id UUID --settings '{}'`,
    )
    expect(injectClaudeSessionId('claude "do a thing"', 'UUID')).toBe(
      'claude --session-id UUID "do a thing"',
    )
    // Windows fresh-spawn form: injection lands right after `claude`, keeping
    // the double-quoted --settings intact.
    expect(
      injectClaudeSessionId(`claude --settings "{\\"theme\\":\\"dark\\"}"`, 'UUID'),
    ).toBe(`claude --session-id UUID --settings "{\\"theme\\":\\"dark\\"}"`)
  })
  it('round-trips: injected command is no longer a fresh start', () => {
    const out = injectClaudeSessionId('claude --settings x', 'UUID')
    expect(isFreshClaudeStart(out)).toBe(false)
  })
})

describe('isLaunchCommandTitle', () => {
  it('catches the shell echo of every launch-command shape', () => {
    expect(isLaunchCommandTitle('claude --resume 7652e830-2ff4')).toBe(true)
    expect(isLaunchCommandTitle('claude --session-id abc-123')).toBe(true)
    expect(isLaunchCommandTitle('claude --continue')).toBe(true)
    expect(isLaunchCommandTitle('claude')).toBe(true)
    expect(isLaunchCommandTitle('codex resume 0197')).toBe(true)
    expect(isLaunchCommandTitle('  claude --resume x')).toBe(true) // leading ws
  })

  it('never eats a REAL title — even a lowercase one that mentions the binary', () => {
    expect(isLaunchCommandTitle('Claude Code')).toBe(false) // the default name
    expect(isLaunchCommandTitle('Codex')).toBe(false)
    expect(isLaunchCommandTitle('✳ Fix agent readiness check')).toBe(false)
    expect(isLaunchCommandTitle('claudia-dashboard build')).toBe(false) // word boundary
    expect(isLaunchCommandTitle('Recovered · landing CRO')).toBe(false)
    // The objection that reshaped this rule: lowercase titles that merely
    // MENTION the binary are names, not commands — a word after the binary
    // (not a flag, not `resume`) means someone is talking ABOUT claude.
    expect(isLaunchCommandTitle('claude api integration')).toBe(false)
    expect(isLaunchCommandTitle('codex evaluation notes')).toBe(false)
  })
})
