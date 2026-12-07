import { describe, expect, it } from 'vitest'
import { agentChildTasks, paneProcessTasks, type ProcessRow } from './pane-archive-signals'

// Linux-shaped rows: `comm` is the kernel task name (no directory, 15 characters at most); `command` is the command line.
const row = (pid: number, ppid: number, comm: string, command: string): ProcessRow => ({ pid, ppid, comm, command })
const SHELL = row(100, 1, 'bash', '-bash')

describe('agentChildTasks on Linux comm values', () => {
  it('finds a native agent by its bare comm, and its child is a task', () => {
    const rows = [SHELL, row(200, 100, 'claude', 'claude --resume 7f3a'), row(300, 200, 'sleep', 'sleep 90')]
    expect(agentChildTasks(rows, 100, 'claude', 'linux')).toEqual({ agentPid: 200, tasks: [{ pid: 300, command: 'sleep 90' }] })
  })

  it('finds a Node-script agent whose comm is node, by the script in command', () => {
    const rows = [SHELL, row(200, 100, 'node', 'node /usr/local/bin/codex resume 7f3a'), row(300, 200, 'sleep', 'sleep 90')]
    expect(agentChildTasks(rows, 100, 'codex', 'linux')).toEqual({ agentPid: 200, tasks: [{ pid: 300, command: 'sleep 90' }] })
  })

  it('does not take the agent binary running as a bundled tool for the agent', () => {
    const rows = [SHELL, row(200, 100, 'claude', 'ugrep -G --ignore-files needle')]
    expect(agentChildTasks(rows, 100, 'claude', 'linux').agentPid).toBeNull()
  })

  it('does not take a node process that runs something else for the agent', () => {
    expect(agentChildTasks([SHELL, row(200, 100, 'node', 'node /srv/example/server.js')], 100, 'claude', 'linux').agentPid).toBeNull()
  })

  it('skips the Codex execution host as plumbing even when comm is cut at 15 characters', () => {
    const rows = [
      SHELL, row(200, 100, 'codex', '/opt/example/codex/codex --resume 7f3a'),
      row(300, 200, 'codex-code-mode', '/opt/example/codex/codex-code-mode-host --stdio'),
      row(400, 200, 'sleep', 'sleep 90'),
    ]
    expect(agentChildTasks(rows, 100, 'codex', 'linux').tasks).toEqual([{ pid: 400, command: 'sleep 90' }])
  })

  it('skips the Codex execution host when its row is cut and its command is not a path either', () => {
    const rows = [SHELL, row(200, 100, 'codex', 'codex'), row(300, 200, 'codex-code-mode', 'codex-code-mode-host')]
    expect(agentChildTasks(rows, 100, 'codex', 'linux').tasks).toEqual([])
  })

  it('treats a caffeinate shim under the agent as plumbing', () => {
    const rows = [SHELL, row(200, 100, 'claude', 'claude'), row(300, 200, 'caffeinate', 'caffeinate -i -w 200')]
    expect(agentChildTasks(rows, 100, 'claude', 'linux').tasks).toEqual([])
  })
})

describe('paneProcessTasks on Linux comm values', () => {
  it('counts the agent as the agent, not as a shell task', () => {
    const rows = [SHELL, row(200, 100, 'node', 'node /usr/local/bin/claude'), row(300, 200, 'sleep', 'sleep 90'), row(400, 100, 'vite', 'node /srv/example/node_modules/.bin/vite')]
    expect(paneProcessTasks(rows, 100, 'claude', 'linux')).toEqual({
      agentPid: 200,
      agentTasks: [{ pid: 300, command: 'sleep 90' }],
      shellTasks: [{ pid: 400, command: 'node /srv/example/node_modules/.bin/vite' }],
    })
  })
})

describe('macOS-shaped rows are unchanged', () => {
  it('matches the agent on its full-path comm, whatever the command says', () => {
    const rows = [row(100, 1, '/bin/zsh', '-zsh'), row(200, 100, '/usr/local/bin/claude', 'claude --resume 7f3a'), row(300, 200, '/usr/bin/caffeinate', 'caffeinate -i')]
    expect(agentChildTasks(rows, 100, 'claude', 'darwin')).toEqual({ agentPid: 200, tasks: [] })
  })

  it('does not look inside an interpreter on macOS', () => {
    expect(agentChildTasks([row(100, 1, '/bin/zsh', '-zsh'), row(200, 100, '/usr/local/bin/node', 'node /usr/local/bin/claude')], 100, 'claude', 'darwin').agentPid).toBeNull()
  })
})
