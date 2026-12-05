import { describe, it, expect } from 'vitest'
import { matchAdapter, adapters, getAdapter } from './index'
import { claudeAdapter } from './claude'
import { codexAdapter } from './codex'

/**
 * Adapter regex contract — what does and doesn't match should be
 * deliberate. A loose regex pulls in `code-server`/`vscode-codex-ext`
 * style false positives; a tight one misses Claude Desktop's embedded
 * binary.
 */

describe('claude adapter matchProcess()', () => {
  it('matches a bare claude CLI invocation', () => {
    expect(claudeAdapter.matchProcess('/usr/local/bin/claude --resume abc')).toBe(true)
    expect(claudeAdapter.matchProcess('claude --continue')).toBe(true)
  })

  it("matches Claude Desktop's embedded claude binary", () => {
    expect(
      claudeAdapter.matchProcess(
        '/Users/me/Library/Application Support/Claude/claude-code/2.1.128/claude.app/Contents/MacOS/claude --output-format stream-json',
      ),
    ).toBe(true)
  })

  it('matches node-driven claude-code invocations', () => {
    expect(claudeAdapter.matchProcess('/usr/local/bin/node /path/to/claude-code/dist/cli.js')).toBe(true)
  })

  it('does NOT match unrelated commands containing "claude" as a substring', () => {
    expect(claudeAdapter.matchProcess('/Applications/Claude.app/Contents/Frameworks/Claude Helper.app')).toBe(false)
    expect(claudeAdapter.matchProcess('echo "running claude later"')).toBe(false)
    expect(claudeAdapter.matchProcess('/usr/bin/claude-server-extra')).toBe(false)
  })
})

describe('codex adapter matchProcess()', () => {
  it('matches a bare codex invocation', () => {
    expect(codexAdapter.matchProcess('/usr/local/bin/codex')).toBe(true)
    expect(codexAdapter.matchProcess('codex --resume xyz')).toBe(true)
    expect(codexAdapter.matchProcess('/opt/homebrew/bin/codex')).toBe(true)
  })

  it('does NOT match codex-related noise', () => {
    expect(codexAdapter.matchProcess('codex-server-extra')).toBe(false)
    expect(codexAdapter.matchProcess('echo "starting codex"')).toBe(false)
    expect(codexAdapter.matchProcess('/usr/bin/codexa-cli')).toBe(false)
  })
})

describe('matchAdapter() registry dispatch', () => {
  it('returns the claude adapter for a claude command', () => {
    const a = matchAdapter('/usr/local/bin/claude --continue')
    expect(a?.name).toBe('claude')
  })

  it('returns the codex adapter for a codex command', () => {
    const a = matchAdapter('/usr/local/bin/codex')
    expect(a?.name).toBe('codex')
  })

  it('returns null for unrelated commands', () => {
    expect(matchAdapter('zsh -l')).toBeNull()
    expect(matchAdapter('node server.js')).toBeNull()
    expect(matchAdapter('/usr/bin/grep claude something.log')).toBeNull()  // explicitly noise
  })

  it('prefers earlier adapters when both could match (defensive)', () => {
    // The registry order is [claudeAdapter, codexAdapter]. A line that
    // somehow matched both would resolve to claude. We don't have a
    // real case that triggers this — verify the iteration order is
    // stable.
    expect(adapters[0].name).toBe('claude')
    expect(adapters[1].name).toBe('codex')
  })
})

describe('getAdapter() lookup', () => {
  it('returns the adapter by name', () => {
    expect(getAdapter('claude')?.name).toBe('claude')
    expect(getAdapter('codex')?.name).toBe('codex')
  })

  it('returns null for unknown names', () => {
    expect(getAdapter('aider')).toBeNull()
    expect(getAdapter('')).toBeNull()
  })
})

describe('spawnCommand()', () => {
  it('claude uses --continue without a session id', () => {
    expect(claudeAdapter.spawnCommand({ cwd: '/x' })).toBe('claude --continue')
  })

  it('claude uses --resume with a session id', () => {
    expect(claudeAdapter.spawnCommand({ cwd: '/x', resumeSessionId: 'abc-123' })).toBe(
      'claude --resume abc-123',
    )
  })

  it('codex defaults to a bare invocation', () => {
    expect(codexAdapter.spawnCommand({ cwd: '/x' })).toBe('codex')
  })

  it('codex resume uses the `codex resume` subcommand (no --resume flag in current builds)', () => {
    expect(codexAdapter.spawnCommand({ cwd: '/x', resumeSessionId: 'sess-1' })).toBe('codex resume sess-1')
  })
})
