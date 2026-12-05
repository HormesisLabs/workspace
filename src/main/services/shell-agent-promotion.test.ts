import { describe, expect, it } from 'vitest'
import { ShellAgentPromoter, watchesLeaf } from './shell-agent-promotion'
import { resolveShellAgent, type ProcessTreeSnapshot, type ShellAgentObservation } from './claude-discovery'

const shell = { id: 'p', sessionId: 'pty-1', paneKind: 'shell' as const }
const promoted = { ...shell, paneKind: 'claude' as const, promotedFrom: 'shell' as const }
const seen = (o: Partial<ShellAgentObservation>, takenAt = 1000): ShellAgentObservation => ({ foreground: null, state: 'absent', shellForeground: true, takenAt, ...o })

describe('ShellAgentPromoter', () => {
  it('promotes a shell the moment claude or codex holds its foreground', () => {
    expect(new ShellAgentPromoter().observe(shell, seen({ foreground: 'claude', state: 'present', shellForeground: false }))).toBe('claude')
    expect(new ShellAgentPromoter().observe(shell, seen({ foreground: 'codex', state: 'present', shellForeground: false }))).toBe('codex')
  })

  it('leaves a shell with no agent, or a backgrounded one, a shell', () => {
    const p = new ShellAgentPromoter()
    expect(p.observe(shell, seen({}))).toBeNull()
    expect(p.observe(shell, seen({ state: 'present', shellForeground: true }))).toBeNull() // ctrl-Z'd claude: not in the foreground
  })

  it('demotes only on the second absent observation of the same PTY, with the shell in the foreground', () => {
    const p = new ShellAgentPromoter()
    expect(p.observe(promoted, seen({}, 1000))).toBeNull()
    expect(p.observe(promoted, seen({}, 1000))).toBeNull() // the same snapshot is not a second look
    expect(p.observe(promoted, seen({}, 2000))).toBe('shell')
  })

  it('a racy table (agent gone once, back next tick) never flips the card', () => {
    const p = new ShellAgentPromoter()
    expect(p.observe(promoted, seen({}, 1000))).toBeNull()
    expect(p.observe(promoted, seen({ foreground: 'claude', state: 'present', shellForeground: false }, 2000))).toBeNull()
    expect(p.observe(promoted, seen({}, 3000))).toBeNull()
  })

  it('keeps a suspended agent (still resident) promoted, and an unknown table decides nothing', () => {
    const p = new ShellAgentPromoter()
    for (const t of [1000, 2000, 3000]) expect(p.observe(promoted, seen({ state: 'present' }, t))).toBeNull()
    for (const t of [4000, 5000]) expect(p.observe(promoted, seen({ state: 'unknown', shellForeground: false }, t))).toBeNull()
  })

  it('an absence seen on a replaced PTY starts over', () => {
    const p = new ShellAgentPromoter()
    expect(p.observe(promoted, seen({}, 1000))).toBeNull()
    expect(p.observe({ ...promoted, sessionId: 'pty-2' }, seen({}, 2000))).toBeNull()
    expect(p.observe({ ...promoted, sessionId: 'pty-2' }, seen({}, 3000))).toBe('shell')
  })

  it('follows a provider switch inside a promoted pane', () => {
    expect(new ShellAgentPromoter().observe(promoted, seen({ foreground: 'codex', state: 'present', shellForeground: false }))).toBe('codex')
  })

  it('never touches born agents, sign-in panes, archived or restoring panes', () => {
    const p = new ShellAgentPromoter()
    const gone = seen({}, 1000), later = seen({}, 2000)
    for (const leaf of [{ ...shell, paneKind: 'claude' as const }, { ...shell, paneKind: 'codex' as const }]) { p.observe(leaf, gone); expect(p.observe(leaf, later)).toBeNull() }
    const fg = seen({ foreground: 'claude', state: 'present', shellForeground: false })
    expect(p.observe({ ...shell, signInFor: 'acct' }, fg)).toBeNull()
    expect(p.observe({ ...shell, restoring: true }, fg)).toBeNull()
    expect(watchesLeaf({ paneKind: 'ssh' })).toBe(false)
    expect(watchesLeaf({ paneKind: 'view' })).toBe(false)
    expect(watchesLeaf({})).toBe(true) // a legacy leaf with no stored kind is a shell
  })
})

describe('resolveShellAgent (the kernel foreground answer)', () => {
  // zsh 10 (pgid 10) on a tty whose foreground group is 20: claude 20, and a tool it runs (pgid 20).
  const snap = (fg: number, comm = 'claude'): ProcessTreeSnapshot => ({
    childrenMap: new Map([[10, [20]], [20, [21]]]),
    commMap: new Map([[10, '/bin/zsh'], [20, comm], [21, 'git']]),
    pgidMap: new Map([[10, 10], [20, 20], [21, 20]]),
    tpgidMap: new Map([[10, fg], [20, fg], [21, fg]]),
    takenAt: 5,
  })
  it('reads the agent kind in the foreground group', () => {
    expect(resolveShellAgent(snap(20), 10).foreground).toBe('claude')
    expect(resolveShellAgent(snap(20, 'codex'), 10).foreground).toBe('codex')
  })
  it('a backgrounded agent is resident but not in the foreground', () => {
    const o = resolveShellAgent(snap(10), 10)
    expect(o).toMatchObject({ foreground: null, state: 'present', shellForeground: true })
  })
})
