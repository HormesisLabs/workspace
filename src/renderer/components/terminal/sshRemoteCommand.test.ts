import { describe, it, expect } from 'vitest'
import { buildRemoteCommand } from './SshConnectModal'

describe('buildRemoteCommand', () => {
  it('returns undefined for a bare interactive shell', () => {
    expect(buildRemoteCommand({ target: 'me@box' })).toBeUndefined()
  })

  it('runs claude directly when not tmux', () => {
    expect(buildRemoteCommand({ target: 'x', runClaude: true })).toBe('claude')
  })

  it('cds then runs claude (cwd single-quoted)', () => {
    expect(buildRemoteCommand({ target: 'x', runClaude: true, cwd: '/srv/app' })).toBe(
      "cd '/srv/app' && claude",
    )
  })

  it('cd only keeps an interactive login shell', () => {
    expect(buildRemoteCommand({ target: 'x', cwd: '/srv/app' })).toBe(
      "cd '/srv/app' && exec $SHELL -l",
    )
  })

  it('wraps in tmux with a tmux-missing fallback', () => {
    expect(buildRemoteCommand({ target: 'x', tmux: true })).toBe(
      "if command -v tmux >/dev/null 2>&1; then tmux new -A -s 'hw'; else exec $SHELL -l; fi",
    )
  })

  it('tmux + claude + cwd uses -c start dir and falls back to cd+claude', () => {
    expect(
      buildRemoteCommand({ target: 'x', tmux: true, tmuxName: 'beth', runClaude: true, cwd: '/srv/app' }),
    ).toBe(
      "if command -v tmux >/dev/null 2>&1; then tmux new -A -s 'beth' -c '/srv/app' claude; else cd '/srv/app' && claude; fi",
    )
  })

  it('single-quotes a path with spaces / metachars (no injection)', () => {
    expect(buildRemoteCommand({ target: 'x', runClaude: true, cwd: '/home/me/My Proj' })).toBe(
      "cd '/home/me/My Proj' && claude",
    )
    expect(buildRemoteCommand({ target: 'x', runClaude: true, cwd: "a';rm -rf ~;'" })).toBe(
      "cd 'a'\\'';rm -rf ~;'\\''' && claude",
    )
  })
})
