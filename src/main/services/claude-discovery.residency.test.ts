import { describe, it, expect } from 'vitest'
import { resolveAgentResidency, type ProcessTreeSnapshot } from './claude-discovery'

function snap(rows: Array<[number, number, number, number, string]>, takenAt = 1000): ProcessTreeSnapshot {
  const s: ProcessTreeSnapshot = { childrenMap: new Map(), commMap: new Map(), pgidMap: new Map(), tpgidMap: new Map(), takenAt }
  for (const [pid, ppid, pgid, tpgid, comm] of rows) {
    s.commMap.set(pid, comm); s.pgidMap.set(pid, pgid); s.tpgidMap.set(pid, tpgid)
    s.childrenMap.set(ppid, [...(s.childrenMap.get(ppid) ?? []), pid])
  }
  return s
}

describe('authoritative provider residency', () => {
  it('counts live foreground and backgrounded idle providers alike', () => {
    for (const fg of [10, 20]) {
      expect(resolveAgentResidency(snap([[10, 1, 10, fg, 'zsh'], [20, 10, 20, fg, '/bin/claude']]), 10, 'claude').state).toBe('present')
    }
  })
  it('finds providers under wrappers without confusing provider-named hosts or unrelated panes', () => {
    const s = snap([[10, 1, 10, 10, 'zsh'], [20, 10, 20, 10, 'wrapper'], [30, 20, 20, 10, '/bin/codex'], [40, 1, 40, 40, 'claude']])
    expect(resolveAgentResidency(s, 10, 'codex').state).toBe('present')
    expect(resolveAgentResidency(s, 10, 'claude').state).toBe('present') // switched provider still occupies global budget
    s.commMap.set(30, '/bin/codex-code-mode-host')
    expect(resolveAgentResidency(s, 10, 'codex').state).toBe('absent')
  })
  it('counts exec-replaced PTY roots and does not call an arbitrary foreground process a shell', () => {
    expect(resolveAgentResidency(snap([[10, 1, 10, 10, '/bin/claude']]), 10, 'claude').state).toBe('present')
    expect(resolveAgentResidency(snap([[10, 1, 10, 10, '/bin/make']]), 10, 'claude').shellForeground).toBe(false)
  })
  it('missing shell and untimestamped snapshots are unknown, not freed capacity', () => {
    expect(resolveAgentResidency(snap([]), 10, 'claude').state).toBe('unknown')
    expect(resolveAgentResidency(snap([[10, 1, 10, 10, 'zsh']], 0), 10, 'claude').state).toBe('unknown')
  })
  it('retains foreground evidence so a tool-owning shell is not treated as safely returned to prompt', () => {
    expect(resolveAgentResidency(snap([[10, 1, 10, 20, 'zsh'], [20, 10, 20, 20, 'make']]), 10, 'claude')).toEqual({ state: 'absent', takenAt: 1000, shellForeground: false })
  })
})
