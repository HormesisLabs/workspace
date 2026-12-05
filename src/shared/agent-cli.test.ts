import { describe, expect, it } from 'vitest'
import { commandNotFound, cliMissingNotice, AGENT_CLIS } from './agent-cli'

describe('commandNotFound', () => {
  it("recognises each shell's own words for a missing claude", () => {
    expect(commandNotFound('zsh: command not found: claude\r\n', 'claude')).toBe(true)
    expect(commandNotFound('bash: claude: command not found\r\n', 'claude')).toBe(true)
    expect(commandNotFound('sh: 1: claude: not found\r\n', 'claude')).toBe(true)
    expect(commandNotFound("fish: Unknown command: claude\r\n", 'claude')).toBe(true)
    expect(commandNotFound('zsh: command not found: codex', 'codex')).toBe(true)
  })

  it('sees through colour codes', () => {
    expect(commandNotFound('\x1b[31mzsh: command not found: claude\x1b[0m', 'claude')).toBe(true)
  })

  it('is about THIS binary only', () => {
    // The echoed launch line names claude but is not an error.
    expect(commandNotFound("% COLORFGBG='15;0' claude --session-id abc --settings '{}'", 'claude')).toBe(false)
    expect(commandNotFound('zsh: command not found: claude-foo', 'claude')).toBe(false)
    expect(commandNotFound('zsh: command not found: codex', 'claude')).toBe(false)
    expect(commandNotFound('zsh: command not found: jq', 'claude')).toBe(false)
  })
})

describe('cliMissingNotice', () => {
  it('names the CLI and links its install page without offering to install it', () => {
    const text = cliMissingNotice('claude')
    expect(text).toContain("Couldn't start Claude Code")
    expect(text).toContain(AGENT_CLIS.claude.installUrl)
    expect(text).toContain("doesn't install it for you")
  })
})
