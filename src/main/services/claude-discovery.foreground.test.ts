import { describe, it, expect } from 'vitest'
import { resolveAgentInputForeground, resolveAgentOwnsForeground, type ProcessTreeSnapshot } from './claude-discovery'

/**
 * The queue-input gate's ground truth: the kernel routes tty input to the
 * FOREGROUND process group, so "does the agent own the pane's foreground"
 * (ps tpgid) is the authoritative where-do-typed-bytes-go answer. These lock
 * the resolution logic against a synthetic process table — each case is a
 * real pane state the heuristics this replaced used to misread.
 */

function snap(
  rows: Array<[pid: number, ppid: number, pgid: number, tpgid: number, comm: string]>,
): ProcessTreeSnapshot {
  const childrenMap = new Map<number, number[]>()
  const commMap = new Map<number, string>()
  const pgidMap = new Map<number, number>()
  const tpgidMap = new Map<number, number>()
  for (const [pid, ppid, pgid, tpgid, comm] of rows) {
    commMap.set(pid, comm)
    pgidMap.set(pid, pgid)
    tpgidMap.set(pid, tpgid)
    const arr = childrenMap.get(ppid) ?? []
    arr.push(pid)
    childrenMap.set(ppid, arr)
  }
  return { childrenMap, commMap, pgidMap, tpgidMap }
}

const SHELL = 100

it('544 requires agy itself in the foreground, never a shell or sibling provider', () => {
  const s = snap([[SHELL, 1, 100, 200, '/bin/zsh'], [200, SHELL, 200, 200, '/tmp/agy']])
  expect(resolveAgentOwnsForeground(s, SHELL, 'antigravity')).toBe(true)
  expect(resolveAgentOwnsForeground(s, SHELL, 'claude')).toBe(false)
  expect(resolveAgentOwnsForeground(snap([[SHELL, 1, 100, 100, '/bin/zsh']]), SHELL, 'antigravity')).toBe(false)
})

it('matches Linux symlink target comm antigravity without false-matching unrelated binaries', () => {
  expect(resolveAgentOwnsForeground(snap([[SHELL, 1, 100, 200, '/bin/bash'], [200, SHELL, 200, 200, 'antigravity']]), SHELL, 'antigravity')).toBe(true)
  expect(resolveAgentOwnsForeground(snap([[SHELL, 1, 100, 200, '/bin/bash'], [200, SHELL, 200, 200, '/opt/google/antigravity-cli/antigravity']]), SHELL, 'antigravity')).toBe(true)
  expect(resolveAgentOwnsForeground(snap([[SHELL, 1, 100, 200, '/bin/bash'], [200, SHELL, 200, 200, 'agy-helper']]), SHELL, 'antigravity')).toBe(false)
  expect(resolveAgentOwnsForeground(snap([[SHELL, 1, 100, 200, '/bin/bash'], [200, SHELL, 200, 200, 'my-antigravity-tool']]), SHELL, 'antigravity')).toBe(false)
})

describe('resolveAgentOwnsForeground', () => {
  it('true when claude holds the foreground group', () => {
    const s = snap([
      [SHELL, 1, 100, 200, '/bin/zsh'], // shell backgrounded, fg = 200
      [200, SHELL, 200, 200, 'claude'],
    ])
    expect(resolveAgentOwnsForeground(s, SHELL, 'claude')).toBe(true)
  })

  it('false for a bare shell — the shell itself is the foreground', () => {
    // The #91 state: deferAutoCommand window, slow spawn, failed start. The
    // shell's tpgid is its own pgid, and nothing here is claude.
    const s = snap([[SHELL, 1, 100, 100, '/bin/zsh']])
    expect(resolveAgentOwnsForeground(s, SHELL, 'claude')).toBe(false)
  })

  it('false when claude EXISTS but is suspended (ctrl-Z) — shell took the tty back', () => {
    // Process-liveness said "ready" here; the kernel says input goes to zsh.
    const s = snap([
      [SHELL, 1, 100, 100, '/bin/zsh'],
      [200, SHELL, 200, 100, 'claude'], // alive, but NOT the foreground group
    ])
    expect(resolveAgentOwnsForeground(s, SHELL, 'claude')).toBe(false)
  })

  it('false when the human foregrounded something else (vim) over a live claude', () => {
    const s = snap([
      [SHELL, 1, 100, 300, '/bin/zsh'],
      [200, SHELL, 200, 300, 'claude'],
      [300, SHELL, 300, 300, 'vim'],
    ])
    expect(resolveAgentOwnsForeground(s, SHELL, 'claude')).toBe(false)
  })

  it('true while claude runs tools — children share its group, claude is among them', () => {
    const s = snap([
      [SHELL, 1, 100, 200, '/bin/zsh'],
      [200, SHELL, 200, 200, 'claude'],
      [201, 200, 200, 200, '/bin/bash'], // a Bash tool call, same group
    ])
    expect(resolveAgentOwnsForeground(s, SHELL, 'claude')).toBe(true)
  })

  it('distinguishes claude from codex, and matches codex for codex panes', () => {
    const s = snap([
      [SHELL, 1, 100, 200, '/bin/zsh'],
      [200, SHELL, 200, 200, 'codex'],
    ])
    expect(resolveAgentOwnsForeground(s, SHELL, 'claude')).toBe(false)
    expect(resolveAgentOwnsForeground(s, SHELL, 'codex')).toBe(true)
  })

  it('never matches a lookalike comm on a word boundary (claude-host)', () => {
    const s = snap([
      [SHELL, 1, 100, 200, '/bin/zsh'],
      [200, SHELL, 200, 200, '/usr/local/bin/claude-host'],
    ])
    expect(resolveAgentOwnsForeground(s, SHELL, 'claude')).toBe(false)
  })

  it('false when the shell is gone from the table, or has no controlling tty', () => {
    expect(resolveAgentOwnsForeground(snap([]), SHELL, 'claude')).toBe(false)
    const noTty = snap([[SHELL, 1, 100, 0, '/bin/zsh']]) // ps prints 0/-1 for no tty
    expect(resolveAgentOwnsForeground(noTty, SHELL, 'claude')).toBe(false)
    const negTty = snap([[SHELL, 1, 100, -1, '/bin/zsh']])
    expect(resolveAgentOwnsForeground(negTty, SHELL, 'claude')).toBe(false)
  })
})


it('launch readiness excludes an updater child in the Codex foreground group', () => {
  const s=snap([[SHELL,1,100,200,'/bin/zsh'],[200,SHELL,200,200,'codex'],[201,200,200,200,'/opt/homebrew/bin/ruby']])
  expect(resolveAgentOwnsForeground(s,SHELL,'codex')).toBe(true)
  expect(resolveAgentInputForeground(s,SHELL,'codex')).toBe(false)
  s.childrenMap.set(200,[]); s.commMap.delete(201); s.pgidMap.delete(201)
  expect(resolveAgentInputForeground(s,SHELL,'codex')).toBe(true)
})
it('a Codex native child under its Codex launcher is an input owner', () => {
  const s=snap([[SHELL,1,100,200,'/bin/zsh'],[200,SHELL,200,200,'codex'],[201,200,200,200,'/opt/bin/codex']])
  expect(resolveAgentInputForeground(s,SHELL,'codex')).toBe(true)
})

it('MCP servers sharing the group do not block an idle Codex TUI', () => {
  const s=snap([[SHELL,1,100,200,'/bin/zsh'],[200,SHELL,200,200,'codex'],[201,200,200,200,'/usr/bin/node']])
  expect(resolveAgentInputForeground(s,SHELL,'codex')).toBe(true)
})
