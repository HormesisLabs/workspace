import { describe, expect, it } from 'vitest'
import { buildClaudeCommand, claudeLaunchParts, claudeSpawnPromptFlag, CLEAN_START_PREFIX, isResumeLaunch, prepareClaudeLaunch as prep, withCleanStart } from './claude'

const prepareClaudeLaunch = (cmd: string, scheme: 'light' | 'dark', shell: 'posix' | 'win') => prep(cmd, claudeLaunchParts(scheme, shell))

// First run polish (QA sentinel, 224): a stranger's first pane showed the internal launch line with COLORFGBG and
// --settings twice — renderer paths bake both in (buildClaudeCommand) and main added them again at trigger time.

const count = (s: string, sub: string) => s.split(sub).length - 1

describe('prepareClaudeLaunch', () => {
  it('adds the env prefix, theme flag and spawn prompt exactly once to what the renderer already built', () => {
    const baked = `${buildClaudeCommand('dark', 'posix')} --session-id 0d00b9ca-8c47-4e59-998e-aefcf92a46b4`
    const line = prepareClaudeLaunch(baked, 'dark', 'posix')
    expect(count(line, 'COLORFGBG=')).toBe(1)
    expect(count(line, '--settings')).toBe(1)
    expect(count(line, '--append-system-prompt')).toBe(1)
    expect(line).toBe(`COLORFGBG="15;0" claude --session-id 0d00b9ca-8c47-4e59-998e-aefcf92a46b4 --settings '{"theme":"dark"}' ${claudeSpawnPromptFlag()}`)
  })

  it('is idempotent, follows a theme change, and leaves a bare command whole', () => {
    const once = prepareClaudeLaunch('claude --resume abc', 'light', 'posix')
    expect(prepareClaudeLaunch(once, 'light', 'posix')).toBe(once)
    const switched = prepareClaudeLaunch(once, 'dark', 'posix')
    expect(switched).toContain('COLORFGBG="15;0"')
    expect(switched).not.toContain('light')
    expect(prepareClaudeLaunch('claude', 'dark', 'posix')).toBe(`COLORFGBG="15;0" claude --settings '{"theme":"dark"}' ${claudeSpawnPromptFlag()}`)
  })

  it("keeps a user's own prompt and flags", () => {
    const line = prepareClaudeLaunch(`${buildClaudeCommand('dark', 'posix')} 'fix the --settings page'`, 'dark', 'posix')
    expect(line).toContain("'fix the --settings page'")
    expect(count(line, "--settings '{")).toBe(1)
  })

  it('Windows: the cmd.exe theme flag is deduplicated too, and there is no env prefix', () => {
    const line = prepareClaudeLaunch(buildClaudeCommand('dark', 'win'), 'dark', 'win')
    expect(count(line, '--settings')).toBe(1)
    expect(line.startsWith('claude ')).toBe(true)
  })
})

describe('clean start', () => {
  it('a fresh start clears screen and scrollback first; Windows is left alone', () => {
    expect(withCleanStart('claude', 'posix')).toBe(`${CLEAN_START_PREFIX} claude`)
    expect(CLEAN_START_PREFIX).toBe("printf '\\033[H\\033[2J\\033[3J';")
    expect(withCleanStart('claude', 'win')).toBe('claude')
  })

  it('resume/continue launches are recognised (their screen is kept)', () => {
    expect(isResumeLaunch('COLORFGBG="15;0" claude --resume abc')).toBe(true)
    expect(isResumeLaunch('claude --continue')).toBe(true)
    expect(isResumeLaunch('codex resume 019')).toBe(true)
    expect(isResumeLaunch('claude --session-id 0d00 --settings \'{"theme":"dark"}\'')).toBe(false)
    expect(isResumeLaunch("claude 'please --resume the build'")).toBe(false)
  })
})
