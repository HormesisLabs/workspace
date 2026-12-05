import { describe, expect, it } from 'vitest'
import { agentChildTasks, paneProcessTasks, type ProcessRow } from './pane-archive-signals'
import { monitoringFrom } from './agent-monitoring'

/**
 * 324: Workspace's own wake poll (`hook-toast.js poll`, the async hook an idle Claude holds open, which lives for as
 * long as the idle agent since 320) is the CLI's plumbing, not background work. As work, it made every idle agent
 * read `monitoring` and gave it the hard archive keep `monitor-or-loop`, so no idle agent could ever sleep. Measured:
 * the founder's app (an idle pane whose claude's only children were the poll and the MCP server read `monitoring`) and
 * the delivery soak's scenario D on release266 + 320 (the human's Sleep refused: "live child process: … hook-toast.js poll").
 */
const SHELL = 100
const CLAUDE = 200
const row = (pid: number, ppid: number, comm: string, command = comm): ProcessRow => ({ pid, ppid, comm, command })
const POLL = '/usr/local/bin/node /Users/x/Library/Application Support/hormesis-workspace/hook-toast.js poll'
const MCP = '/usr/local/bin/node /Applications/Hormesis Workspace.app/Contents/Resources/app.asar.unpacked/dist/mcp-server/server.js'
const pane = (...children: ProcessRow[]) => [row(SHELL, 1, '-zsh'), row(CLAUDE, SHELL, 'claude', 'claude --resume abc'), ...children]

describe('the wake poll is plumbing (324)', () => {
  it('an idle Claude holding only its wake poll and the MCP server has no tasks and is not monitoring', () => {
    const rows = pane(row(201, CLAUDE, '/usr/local/bin/node', POLL), row(202, CLAUDE, '/usr/local/bin/node', MCP))
    expect(agentChildTasks(rows, SHELL, 'claude')).toEqual({ agentPid: CLAUDE, tasks: [] })
    expect(paneProcessTasks(rows, SHELL, 'claude')).toEqual({ agentPid: CLAUDE, agentTasks: [], shellTasks: [] })
    expect(monitoringFrom(rows, { shellPid: SHELL, kind: 'claude' }, null, 1)).toEqual({ active: false, evidence: [], at: 1 })
  })

  it('also as Claude may run it, under sh -c with the quoted paths and our marker', () => {
    const sh = `/bin/sh -c "/usr/local/bin/node" "/Users/x/Library/Application Support/hormesis-workspace/hook-toast.js" poll # hormesis-workspace-toast`
    expect(agentChildTasks(pane(row(201, CLAUDE, '/bin/sh', sh)), SHELL, 'claude').tasks).toEqual([])
  })

  it('stays work: every other hook-toast kind, a Bash tool command that mentions the poll, a look-alike script, a Codex child', () => {
    for (const command of [
      '/usr/local/bin/node /Users/x/Library/Application Support/hormesis-workspace/hook-toast.js permission',
      "/bin/zsh -c source /Users/x/.claude/shell-snapshots/snapshot-zsh-1.sh && eval 'node hook-toast.js poll' < /dev/null && pwd -P >| /tmp/x",
      'node my-hook-toast.js poll',
      'node hook-toast.js polling-loop',
    ]) {
      const rows = pane(row(201, CLAUDE, command.split(' ')[0], command))
      expect(agentChildTasks(rows, SHELL, 'claude').tasks.map((t) => t.pid), command).toEqual([201])
    }
    const codex = [row(SHELL, 1, '-zsh'), row(CLAUDE, SHELL, 'codex', 'codex'), row(201, CLAUDE, '/usr/local/bin/node', POLL)]
    expect(agentChildTasks(codex, SHELL, 'codex').tasks.map((t) => t.pid)).toEqual([201])
  })

  it('a real background task beside the poll still makes it monitoring', () => {
    const rows = pane(row(201, CLAUDE, '/usr/local/bin/node', POLL), row(203, CLAUDE, 'tail', 'tail -f deploy.log'))
    expect(monitoringFrom(rows, { shellPid: SHELL, kind: 'claude' }, null, 1)).toEqual({ active: true, evidence: ['background task: tail -f deploy.log'], at: 1 })
  })
})
