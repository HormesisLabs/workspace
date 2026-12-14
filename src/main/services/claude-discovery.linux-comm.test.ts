import { describe, expect, it } from 'vitest'
import { processTreeFromRows, resolveAgentInputForeground, resolveAgentOwnsForeground, resolveAgentResidency } from './claude-discovery'
import type { SnapshotRow } from './process-snapshot'

// Linux-shaped snapshot rows: `comm` is the kernel task name, `command` the command line.
const r = (pid: number, ppid: number, pgid: number, tpgid: number, comm: string, command = comm): SnapshotRow =>
  ({ pid, ppid, pgid, tpgid, cpu: 0, rss: 1, elapsed: '00:01', comm, command })
const tree = (rows: SnapshotRow[], platform: NodeJS.Platform) => processTreeFromRows(rows, 1000, platform)

describe('the process tree on Linux comm values', () => {
  it('a native agent with a bare comm owns the foreground', () => {
    const snap = tree([r(10, 1, 10, 20, 'bash', '-bash'), r(20, 10, 20, 20, 'claude', 'claude --resume 7f3a')], 'linux')
    expect(resolveAgentOwnsForeground(snap, 10, 'claude')).toBe(true)
  })

  it('a Node-script agent (comm node) is found through the script in command', () => {
    const snap = tree([r(10, 1, 10, 20, 'bash', '-bash'), r(20, 10, 20, 20, 'node', 'node /usr/local/bin/codex resume 7f3a')], 'linux')
    expect(resolveAgentOwnsForeground(snap, 10, 'codex')).toBe(true)
    expect(resolveAgentOwnsForeground(snap, 10, 'claude')).toBe(false)
    expect(resolveAgentResidency(snap, 10, 'codex').state).toBe('present')
  })

  it('an Antigravity binary reached through the agy symlink is found by its comm', () => {
    const snap = tree([r(10, 1, 10, 20, 'bash', '-bash'), r(20, 10, 20, 20, 'agy', 'agy chat')], 'linux')
    expect(resolveAgentOwnsForeground(snap, 10, 'antigravity')).toBe(true)
  })

  it('the Codex execution host with a cut comm is not the agent, and an idle pane is absent', () => {
    const snap = tree([r(10, 1, 10, 10, 'bash', '-bash'), r(30, 10, 30, 10, 'codex-code-mode', '/opt/example/codex/codex-code-mode-host')], 'linux')
    expect(resolveAgentResidency(snap, 10, 'codex').state).toBe('absent')
  })

  it('the agent binary running as a bundled tool is not an agent', () => {
    const snap = tree([r(10, 1, 10, 20, 'bash', '-bash'), r(20, 10, 20, 20, 'claude', 'ugrep -G needle')], 'linux')
    expect(resolveAgentOwnsForeground(snap, 10, 'claude')).toBe(false)
    expect(resolveAgentResidency(snap, 10, 'claude').state).toBe('absent')
  })

  it('a package manager under the agent at launch still holds the input gate back, by script name', () => {
    const snap = tree([r(10, 1, 10, 20, 'bash', '-bash'), r(20, 10, 20, 20, 'claude', 'claude'), r(40, 20, 20, 20, 'node', 'node /usr/local/bin/npm install')], 'linux')
    expect(resolveAgentInputForeground(snap, 10, 'claude')).toBe(false)
  })

  it('a login shell is a shell: residency reads its foreground', () => {
    const snap = tree([r(10, 1, 10, 10, 'bash', '-bash')], 'linux')
    expect(resolveAgentResidency(snap, 10, 'claude')).toEqual({ state: 'absent', takenAt: 1000, shellForeground: true })
  })
})

describe('macOS-shaped rows are unchanged', () => {
  it('names each process by its full-path comm', () => {
    const snap = tree([r(10, 1, 10, 20, '/bin/zsh', '-zsh'), r(20, 10, 20, 20, '/usr/local/bin/claude', 'claude --resume 7f3a')], 'darwin')
    expect(snap.commMap.get(20)).toBe('/usr/local/bin/claude')
    expect(resolveAgentOwnsForeground(snap, 10, 'claude')).toBe(true)
  })

  it('does not look inside an interpreter on macOS', () => {
    const snap = tree([r(10, 1, 10, 20, '/bin/zsh', '-zsh'), r(20, 10, 20, 20, '/usr/local/bin/node', 'node /usr/local/bin/claude')], 'darwin')
    expect(resolveAgentOwnsForeground(snap, 10, 'claude')).toBe(false)
  })
})
