import { describe, it, expect } from 'vitest'
import { isClaudeCommand, paneClaudeVerdict, parseProcessTable } from './pane-claude-process'

// 277 r2 F1. Process chains as measured on claude 2.1.287 (tmp/next191/277-hook-messaging/r2/probe/RESULT.txt): the
// pane's Claude (75324) under its terminal's shell; a nested `claude -p` (77609) that the agent ran with its Bash tool,
// under `zsh -c` under the pane's Claude.
const PS = `
    1     0 /sbin/launchd
38980     1 /Applications/Hormesis Workspace.app/Contents/MacOS/Hormesis Workspace
75319 38980 /bin/zsh -l
75324 75319 claude --session-id 84cbb9c7 --model haiku
77600 75324 /bin/zsh -c -l source /Users/x/.claude/shell-snapshots/snapshot-zsh.sh && eval 'claude -p --model haiku '"'"'reply OK'"'"''
77609 77600 claude -p --model haiku reply OK
80000 75319 /bin/zsh -c claude --resume abc
80001 80000 /Users/x/.local/share/claude/versions/2.1.287 --resume abc
90000 38980 /bin/zsh -l
90001 90000 node /usr/local/lib/node_modules/@anthropic-ai/claude-code/cli.js
90002 90001 /bin/sh -c node /usr/local/lib/node_modules/@anthropic-ai/claude-code/cli.js -p hi
90003 90002 node /usr/local/lib/node_modules/@anthropic-ai/claude-code/cli.js -p hi
`
const table = parseProcessTable(PS)

describe('paneClaudeVerdict (277 r2 F1)', () => {
  it("the pane's Claude under its terminal's shell is the pane's own", () => {
    expect(paneClaudeVerdict(table, 75319, 75324)).toBe('own')
  })

  it('a nested claude -p the agent ran with its Bash tool is nested (a Claude sits between it and the terminal)', () => {
    expect(paneClaudeVerdict(table, 75319, 77609)).toBe('nested')
  })

  it("the terminal's process itself (Claude spawned directly in the pty) is own; a claude under it is nested", () => {
    expect(paneClaudeVerdict(table, 75324, 75324)).toBe('own')
    expect(paneClaudeVerdict(table, 75324, 77609)).toBe('nested')
  })

  it("a shell -c that only MENTIONS claude is not a Claude: a versioned build launched that way is the pane's own", () => {
    expect(paneClaudeVerdict(table, 75319, 80001)).toBe('own')
  })

  it('node-installed Claude: the top one is own, one under it is nested', () => {
    expect(paneClaudeVerdict(table, 90000, 90001)).toBe('own')
    expect(paneClaudeVerdict(table, 90000, 90003)).toBe('nested')
  })

  it("a Claude in another terminal, or a pid that is gone, is never this pane's", () => {
    expect(paneClaudeVerdict(table, 90000, 75324)).toBe('nested')
    expect(paneClaudeVerdict(table, 75319, 424242)).toBe('nested')
  })

  it('isClaudeCommand judges the executable, not the arguments', () => {
    expect(isClaudeCommand('claude --resume x')).toBe(true)
    expect(isClaudeCommand('/Users/x/.local/share/claude/versions/2.1.285 -p')).toBe(true)
    expect(isClaudeCommand('/bin/zsh -c claude -p hi')).toBe(false)
    expect(isClaudeCommand('node /opt/claude-code/node_modules/@anthropic-ai/claude-code/cli.js')).toBe(true)
    // 437 r15 (PM ruling): an interpreter with a Claude marker anywhere in its argv counts (fails closed).
    expect(isClaudeCommand('node server.js claude')).toBe(true)
    expect(isClaudeCommand('node server.js')).toBe(false)
  })
})
