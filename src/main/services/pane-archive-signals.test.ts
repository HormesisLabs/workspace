import { describe, expect, it } from 'vitest'

import {
  agentChildTasks,
  commandHead,
  isKnownMcpServer,
  paneProcessTasks,
  codexScheduleEvidence,
  emptyScheduleState,
  isFinalReport,
  parsePsRows,
  scanScheduleLines,
  scheduleEvidence,
  shellChildTasks,
  TranscriptScheduleReader,
  type ProcessRow,
} from './pane-archive-signals'

// ── ps fixtures, shaped like macOS `ps -axo pid=,ppid=,comm=,command=` ───────
// pid/ppid right-aligned to 5, comm left-aligned and padded to 16.
const psLine = (pid: number, ppid: number, comm: string, command: string) =>
  `${String(pid).padStart(5)} ${String(ppid).padStart(5)} ${comm.slice(0, 16).padEnd(16)} ${command}`

const SNAPSHOT = (cmd: string) =>
  `/bin/zsh -c source /Users/me/.claude/shell-snapshots/snapshot-zsh-1789387368270-1glitn.sh 2>/dev/null || true && setopt NO_EXTENDED_GLOB NO_BARE_GLOB_QUAL 2>/dev/null || true && { \\builtin unalias -- 'unsetenv'; \\builtin unset -f -- 'unsetenv'; } >/dev/null 2>&1 || true && eval '${cmd}' < /dev/null && pwd -P >| /tmp/claude-fe9f-cwd`

const row = (pid: number, ppid: number, comm: string, command = comm): ProcessRow => ({ pid, ppid, comm, command })

describe('parsePsRows', () => {
  it('slices the aligned command column, keeping spaces inside comm and command', () => {
    const out = [
      psLine(1, 0, '/sbin/launchd', '/sbin/launchd'),
      psLine(507, 1, '/usr/libexec/logd', '/usr/libexec/logd'),
      psLine(900, 1, 'Google Chrome Helper', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome Helper --type=gpu'),
      psLine(51086, 50000, 'codex', 'codex resume 01a071a2 --approve-for-me'),
      '',
    ].join('\n')
    expect(parsePsRows(out)).toEqual([
      row(1, 0, '/sbin/launchd'),
      row(507, 1, '/usr/libexec/log', '/usr/libexec/logd'),
      row(900, 1, 'Google Chrome He', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome Helper --type=gpu'),
      row(51086, 50000, 'codex', 'codex resume 01a071a2 --approve-for-me'),
    ])
  })

  it('falls back to first-word comm when rows are not aligned, and skips junk', () => {
    expect(parsePsRows('12 1 zsh -zsh\n  345 12 claude claude --resume x\nnot a row\n')).toEqual([
      row(12, 1, 'zsh', '-zsh'),
      row(345, 12, 'claude', 'claude --resume x'),
    ])
  })
})

describe('agentChildTasks', () => {
  const SHELL = 100
  const CLAUDE = 200
  const base = [
    row(SHELL, 1, '-zsh', '-zsh'),
    row(CLAUDE, SHELL, 'claude', 'claude --resume abc'),
    row(201, CLAUDE, '/usr/local/bin/n', '/usr/local/bin/node /Applications/Hormesis Workspace.app/Contents/Resources/app.asar.unpacked/dist/mcp-server/server.js'),
    row(202, CLAUDE, 'npx', 'npx -y @modelcontextprotocol/server-filesystem /tmp'),
    row(203, CLAUDE, 'caffeinate', 'caffeinate -i -t 300'),
    row(204, 202, 'node', 'node server-filesystem'), // an MCP server's own child: plumbing subtree
  ]

  it('an idle agent: MCP servers, caffeinate and the agent itself are not tasks', () => {
    expect(agentChildTasks(base, SHELL, 'claude')).toEqual({ agentPid: CLAUDE, tasks: [] })
  })

  it('reports a Bash-tool background task by its eval’d command, once at the top of its subtree', () => {
    const rows = [
      ...base,
      row(300, CLAUDE, '/bin/zsh', SHELL_SNAPSHOT_LOOP),
      row(301, 300, 'sleep', 'sleep 90'),
      row(302, 301, 'sleep', 'sleep 1'), // grandchild: same task
    ]
    const r = agentChildTasks(rows, SHELL, 'claude')
    expect(r.agentPid).toBe(CLAUDE)
    expect(r.tasks).toHaveLength(1)
    expect(r.tasks[0].pid).toBe(300)
    expect(r.tasks[0].command.startsWith(`cd /repo/tmp; until [ -s done ]; do grep -q 'READY' log || sleep 90; done`)).toBe(true)
    expect(r.tasks[0].command.length).toBeLessThanOrEqual(160)
  })

  it('a Bash task mentioning mcp is still a task (never waved through as an MCP server)', () => {
    const rows = [...base, row(310, CLAUDE, '/bin/zsh', SNAPSHOT('tail -f mcp-server.log'))]
    expect(agentChildTasks(rows, SHELL, 'claude').tasks).toEqual([{ pid: 310, command: 'tail -f mcp-server.log' }])
  })

  it('a non-wrapper child (hook, dev server) is reported with its full command', () => {
    const rows = [...base, row(320, CLAUDE, 'node', 'node node_modules/.bin/vite --port 5173')]
    expect(agentChildTasks(rows, SHELL, 'claude').tasks).toEqual([{ pid: 320, command: 'node node_modules/.bin/vite --port 5173' }])
  })

  it('codex: its code-mode host and MCP server are plumbing, a directly spawned command is a task', () => {
    const rows = [
      row(SHELL, 1, '-zsh'),
      row(400, SHELL, 'codex', 'codex resume 01a09a16 --approve-for-me'),
      row(401, 400, '/usr/local/bin/n', '/usr/local/bin/node /Applications/Hormesis Workspace.app/Contents/Resources/app.asar.unpacked/dist/mcp-server/server.js'),
      row(402, 400, '/opt/homebrew/Ca', '/opt/homebrew/Caskroom/codex/0.154.0/bin/codex-code-mode-host'),
      row(403, 400, 'node', 'node node_modules/.bin/vite --config harness137/vite.config.mjs'),
      row(404, 403, '/private/tmp/hor', '/private/tmp/x/node_modules/@esbuild/darwin-arm64/bin/esbuild --service=0.21.5 --ping'),
    ]
    expect(agentChildTasks(rows, SHELL, 'codex')).toEqual({ agentPid: 400, tasks: [{ pid: 403, command: 'node node_modules/.bin/vite --config harness137/vite.config.mjs' }] })
  })

  it('word-boundary agent match; shallowest agent wins; missing agent → null with no tasks', () => {
    const rows = [
      row(SHELL, 1, '-zsh'),
      row(500, SHELL, 'claude-host', 'claude-host'),
      row(501, 500, 'claude', 'claude -p nested'),
    ]
    expect(agentChildTasks(rows, SHELL, 'claude').agentPid).toBe(501)
    expect(agentChildTasks([row(SHELL, 1, '-zsh'), row(600, SHELL, 'vim', 'vim x')], SHELL, 'claude')).toEqual({ agentPid: null, tasks: [] })
    expect(agentChildTasks(base, SHELL, 'codex')).toEqual({ agentPid: null, tasks: [] })
  })
})

const SHELL_SNAPSHOT_LOOP = SNAPSHOT(
  `cd /repo/tmp; until [ -s done ]; do grep -q '"'"'READY'"'"' log || sleep 90; done\\012echo finished ${'x'.repeat(300)}`,
)

describe('paneProcessTasks: the whole shell subtree (review 3)', () => {
  const SHELL = 100
  it('claude exited, the human runs vite in the same shell → a shell task, no agent', () => {
    const rows = [row(SHELL, 1, '-zsh'), row(150, SHELL, 'node', 'node node_modules/.bin/vite --port 5173'), row(151, 150, 'esbuild', 'esbuild --service=0.21.5')]
    expect(paneProcessTasks(rows, SHELL, 'claude')).toEqual({ agentPid: null, agentTasks: [], shellTasks: [{ pid: 150, command: 'node node_modules/.bin/vite --port 5173' }] })
  })

  it('tail -f running beside claude → a shell task; claude plumbing is not', () => {
    const rows = [
      row(SHELL, 1, '-zsh'),
      row(200, SHELL, 'claude', 'claude --resume abc'),
      row(201, 200, 'caffeinate', 'caffeinate -i -t 300'),
      row(202, 200, 'node', '/usr/local/bin/node /Users/x/Work/HormesisWorkspace/dist/mcp-server/server.js'),
      row(160, SHELL, 'tail', 'tail -f build.log'),
    ]
    expect(paneProcessTasks(rows, SHELL, 'claude')).toEqual({ agentPid: 200, agentTasks: [], shellTasks: [{ pid: 160, command: 'tail -f build.log' }] })
  })

  it('a Codex background command (a direct child, no shell wrapper) → an agent task', () => {
    const rows = [
      row(SHELL, 1, '-zsh'),
      row(300, SHELL, 'codex', 'codex resume 019'),
      row(301, 300, 'codex-code-mode-host', '/opt/codex/bin/codex-code-mode-host'),
      row(302, 300, 'node', 'node /repo/node_modules/.bin/vite'),
    ]
    expect(paneProcessTasks(rows, SHELL, 'codex')).toEqual({ agentPid: 300, agentTasks: [{ pid: 302, command: 'node /repo/node_modules/.bin/vite' }], shellTasks: [] })
  })

  it('an agent under a wrapper shell: the wrapper is walked through, not reported', () => {
    const rows = [row(SHELL, 1, '-zsh'), row(110, SHELL, 'sh', 'sh -c claude'), row(200, 110, 'claude', 'claude'), row(111, 110, 'sleep', 'sleep 600')]
    expect(paneProcessTasks(rows, SHELL, 'claude')).toMatchObject({ agentPid: 200, shellTasks: [{ pid: 111 }] })
  })

  it('idle: nothing beside the agent', () => {
    const rows = [row(SHELL, 1, '-zsh'), row(200, SHELL, 'claude', 'claude')]
    expect(paneProcessTasks(rows, SHELL, 'claude')).toEqual({ agentPid: 200, agentTasks: [], shellTasks: [] })
  })
})

describe('isKnownMcpServer: known MCP launches only (review 4)', () => {
  it.each([
    '/usr/local/bin/node /Users/x/Work/HormesisWorkspace/dist/mcp-server/server.js',
    '/usr/local/bin/node /Applications/Hormesis Workspace.app/Contents/Resources/app.asar.unpacked/dist/mcp-server/server.js',
    '/Users/x/Work/DomOrbit/mcp-server/.venv/bin/python3 server.py',
    '/Users/x/Work/Tailorama/LogRaven/macos/dist/LogRaven.app/Contents/MacOS/lograven-mcp',
    'node /Users/x/Work/PollyTheTester/packages/mcp-code-scanner/dist/index.js',
    'npx -y @modelcontextprotocol/server-filesystem /tmp',
    'npx @playwright/mcp@latest',
    'npx -y chrome-devtools-mcp@latest',
    'uvx mcp-server-fetch',
  ])('plumbing: %s', (cmd) => {
    expect(isKnownMcpServer(cmd)).toBe(true)
  })

  it.each([
    'node node_modules/.bin/vitest --watch mcp-server',
    'vitest --watch mcp-server',
    'vitest run mcp-server/server.test.ts',
    'rg mcp src',
    'tail -f mcp-server.log',
    'npm run build:mcp',
    'node scripts/mcp-bundle.test.mjs',
  ])('work, not an MCP server: %s', (cmd) => {
    expect(isKnownMcpServer(cmd)).toBe(false)
  })

  it('a codex child running `vitest --watch mcp-server` is a task', () => {
    const rows = [row(1000, 1, '-zsh'), row(1001, 1000, 'codex', 'codex'), row(1002, 1001, 'node', 'node node_modules/.bin/vitest --watch mcp-server')]
    expect(paneProcessTasks(rows, 1000, 'codex').agentTasks).toEqual([{ pid: 1002, command: 'node node_modules/.bin/vitest --watch mcp-server' }])
  })

  it('commandHead: text before the first flag (spaces in paths kept); a runner plus its package', () => {
    expect(commandHead('npx -y --quiet chrome-devtools-mcp@latest --headless')).toBe('npx chrome-devtools-mcp@latest')
    expect(commandHead('/usr/local/bin/node /Applications/Hormesis Workspace.app/x/server.js')).toBe('/usr/local/bin/node /Applications/Hormesis Workspace.app/x/server.js')
    expect(commandHead('node node_modules/.bin/vitest --watch mcp-server')).toBe('node node_modules/.bin/vitest')
  })
})

describe('shellChildTasks', () => {
  it('an idle shell has none; a dev server is reported once at its top', () => {
    const idle = [row(100, 1, '-zsh'), row(101, 1, 'launchd')]
    expect(shellChildTasks(idle, 100)).toEqual([])
    const busy = [...idle, row(110, 100, 'npm', 'npm run dev'), row(111, 110, 'node', 'node vite')]
    expect(shellChildTasks(busy, 100)).toEqual([{ pid: 110, command: 'npm run dev' }])
  })
})

// ── Claude transcript records ────────────────────────────────────────────────
const T0 = Date.UTC(2026, 8, 15, 6, 0, 0)
const MIN = 60_000
const iso = (ms: number) => new Date(ms).toISOString()
const call = (at: number, id: string, name: string, input: unknown) =>
  JSON.stringify({ type: 'assistant', timestamp: iso(at), message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } })
const result = (at: number, id: string, content: unknown, toolUseResult?: unknown, isError?: boolean) =>
  JSON.stringify({ type: 'user', timestamp: iso(at), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, ...(isError ? { is_error: true } : {}) }] }, toolUseResult })
const userText = (at: number, text: string) => JSON.stringify({ type: 'user', timestamp: iso(at), message: { role: 'user', content: text } })
const notification = (taskId: string, body: string) => `<task-notification>\n<task-id>${taskId}</task-id>\n<tool-use-id>toolu_x</tool-use-id>\n${body}\n</task-notification>`

const judge = (lines: string[], now: number) => scheduleEvidence(scanScheduleLines(emptyScheduleState(), lines), now)

describe('schedule: ScheduleWakeup', () => {
  const wake = (at: number, id: string, delaySeconds: number) => [
    call(at, id, 'ScheduleWakeup', { delaySeconds, reason: 'poll', prompt: 'check the build' }),
    result(at + 1000, id, 'Next wakeup scheduled for … (in 1233s).', { scheduledFor: at + delaySeconds * 1000 + 33_000, clampedDelaySeconds: delaySeconds, wasClamped: false }),
  ]

  it('pending until due + 2 min grace (uses the harness scheduledFor), then expired', () => {
    const lines = wake(T0, 'toolu_w1', 1200)
    const due = T0 + 1200_000 + 33_000
    const pending = judge(lines, T0 + 10 * MIN)
    expect(pending.active).toBe(true)
    expect(pending.evidence[0]).toMatch(/^ScheduleWakeup due \d\d:\d\d \(in 1[01]m\)$/)
    expect(judge(lines, due + 2 * MIN - 1).active).toBe(true)
    expect(judge(lines, due + 2 * MIN)).toMatchObject({ active: false, evidence: [] })
  })

  it('counts the call before its result arrives; a failed call is dropped', () => {
    expect(judge([call(T0, 'toolu_w2', 'ScheduleWakeup', { delaySeconds: 600 })], T0 + MIN).active).toBe(true)
    expect(judge([call(T0, 'toolu_w3', 'ScheduleWakeup', { delaySeconds: 600 }), result(T0, 'toolu_w3', '<tool_use_error>bad</tool_use_error>', undefined, true)], T0 + MIN).active).toBe(false)
  })

  it('stop:true cancels pending wakeups and ends /loop mode', () => {
    const lines = [
      userText(T0, '<command-name>/loop</command-name>\n<command-args>check deploy</command-args>'),
      ...wake(T0 + MIN, 'toolu_w4', 1200),
      call(T0 + 2 * MIN, 'toolu_w5', 'ScheduleWakeup', { stop: true }),
      result(T0 + 2 * MIN, 'toolu_w5', 'Loop stopped — cancelled 1 pending wakeup(s)', { scheduledFor: 0, stopped: true }),
    ]
    expect(judge(lines.slice(0, 3), T0 + 3 * MIN).evidence).toEqual(expect.arrayContaining([expect.stringMatching(/^\/loop mode since/), expect.stringMatching(/^ScheduleWakeup due/)]))
    expect(judge(lines, T0 + 3 * MIN)).toMatchObject({ active: false, evidence: [] })
  })

  it('periodic: ≥2 wakeups spaced ≈ their delay stay active one interval past the last due time', () => {
    const d = 20 * 60 // 20m
    const lines = [
      call(T0, 'p1', 'ScheduleWakeup', { delaySeconds: d }),
      call(T0 + 21 * MIN, 'p2', 'ScheduleWakeup', { delaySeconds: d }),
      call(T0 + 43 * MIN, 'p3', 'ScheduleWakeup', { delaySeconds: d }),
    ]
    const lastDue = T0 + 63 * MIN
    const after = judge(lines, lastDue + 10 * MIN)
    expect(after).toEqual({ active: true, evidence: ['woken periodically: 3 wakeups ~20m apart'] })
    expect(judge(lines, lastDue + 20 * MIN).active).toBe(false)
    // Spacing far from the delay is not a period: a one-off re-arm an hour later.
    const irregular = [call(T0, 'q1', 'ScheduleWakeup', { delaySeconds: d }), call(T0 + 90 * MIN, 'q2', 'ScheduleWakeup', { delaySeconds: d })]
    expect(judge(irregular, T0 + 115 * MIN).active).toBe(false)
  })
})

describe('schedule: CronCreate / CronDelete', () => {
  const create = (at: number, id: string, jobId: string, input: Record<string, unknown>, oneShot = false) => [
    call(at, id, 'CronCreate', input),
    result(
      at + 50,
      id,
      oneShot
        ? `Scheduled one-shot task ${jobId} (${input.cron}). Session-only (not written to disk, dies when Claude exits). It will fire once then auto-delete.`
        : `Scheduled recurring job ${jobId} (${input.cron}). Session-only (not written to disk, dies when Claude exits). Auto-expires after 7 days. Use CronDelete to cancel sooner.`,
      { id: jobId, humanSchedule: input.cron, recurring: !oneShot, durable: false },
    ),
  ]

  it('a recurring job not deleted is active; deleting it by the id from its result ends it', () => {
    const lines = create(T0, 'toolu_c1', 'c5f36212', { cron: '17 7,19 * * *', prompt: 'run the monitor' })
    expect(judge(lines, T0 + 60 * MIN)).toEqual({ active: true, evidence: ['CronCreate job c5f36212 (17 7,19 * * *) not deleted'] })
    expect(judge([...lines, call(T0 + 61 * MIN, 'toolu_c2', 'CronDelete', { id: 'c5f36212' })], T0 + 62 * MIN)).toMatchObject({ active: false, evidence: [] })
  })

  it('the job id is read from the result text when the structured result is absent', () => {
    const lines = [call(T0, 'toolu_c3', 'CronCreate', { cron: '*/12 * * * *', prompt: 'x' }), result(T0, 'toolu_c3', 'Scheduled recurring job fff0e76e (Every 12 minutes).')]
    expect(judge(lines, T0 + MIN).evidence).toEqual(['CronCreate job fff0e76e (*/12 * * * *) not deleted'])
  })

  it('a recurring job expires with the harness 7-day limit; a failed create never counts', () => {
    const lines = create(T0, 'toolu_c4', 'aaaa1111', { cron: '*/23 * * * *', prompt: 'x' })
    expect(judge(lines, T0 + 7 * 24 * 60 * MIN + MIN).active).toBe(false)
    expect(judge([call(T0, 'toolu_c5', 'CronCreate', { cron: '* * * * *' }), result(T0, 'toolu_c5', '<tool_use_error>invalid</tool_use_error>')], T0 + MIN).active).toBe(false)
  })

  it('a one-shot pinned to a minute is pending until it fires; unparseable one-shot stays pending', () => {
    const fire = new Date(2026, 8, 15, 23, 53).getTime() // local time, like the harness
    const created = fire - 3 * 60 * MIN
    const lines = create(created, 'toolu_c6', 'd40e8d0c', { cron: '53 23 15 09 *', recurring: false, prompt: 'overnight run' }, true)
    expect(judge(lines, fire - MIN).active).toBe(true)
    expect(judge(lines, fire + 3 * MIN).active).toBe(false)
    const wild = create(created, 'toolu_c7', 'e0e0e0e0', { cron: '*/5 * * * *', recurring: false, prompt: 'x' }, true)
    expect(judge(wild, created + 24 * 60 * MIN).active).toBe(true)
  })
})

describe('schedule: Monitor', () => {
  const started = (at: number, id: string, input: Record<string, unknown>, text: string, structured?: unknown) => [
    call(at, id, 'Monitor', { command: 'tail -f build.log', description: 'watch build', ...input }),
    result(at + 100, id, text, structured),
  ]
  const armed = started(T0, 'toolu_m1', { timeout_ms: 1_800_000 }, 'Monitor started (task b5nk0v8ra, timeout 1800000ms). You will be notified on each event.', { taskId: 'b5nk0v8ra', timeoutMs: 1_800_000, persistent: false })

  it('started and not stopped → active', () => {
    expect(judge(armed, T0 + 5 * MIN)).toEqual({ active: true, evidence: [expect.stringMatching(/^Monitor b5nk0v8ra started \d\d:\d\d not stopped: watch build$/)] })
  })

  it('TaskStop ends it', () => {
    expect(judge([...armed, call(T0 + 6 * MIN, 'toolu_m2', 'TaskStop', { task_id: 'b5nk0v8ra' })], T0 + 7 * MIN).active).toBe(false)
  })

  it('a task-notification with a terminal status (user line or queue-operation) ends it; running does not', () => {
    const done = userText(T0 + 6 * MIN, notification('b5nk0v8ra', '<status>completed</status>\n<summary>done</summary>'))
    expect(judge([...armed, done], T0 + 7 * MIN).active).toBe(false)
    const queued = JSON.stringify({ type: 'queue-operation', operation: 'enqueue', timestamp: iso(T0 + 6 * MIN), content: notification('b5nk0v8ra', '<status>killed</status>') })
    expect(judge([...armed, queued], T0 + 7 * MIN).active).toBe(false)
    const event = userText(T0 + 6 * MIN, notification('b5nk0v8ra', '<summary>Monitor event: "watch build"</summary>\n<event>[Monitor timed out — re-arm if needed.]</event>'))
    expect(judge([...armed, event], T0 + 7 * MIN).active).toBe(false)
    const running = userText(T0 + 6 * MIN, notification('b5nk0v8ra', '<status>running</status>'))
    expect(judge([...armed, running], T0 + 7 * MIN).active).toBe(true)
  })

  it('an elapsed timeout ends it; a persistent monitor has none', () => {
    expect(judge(armed, T0 + 100 + 30 * MIN).active).toBe(false)
    const persistent = started(T0, 'toolu_m3', { persistent: true }, 'Monitor started (task brkhjtigr, persistent — runs until TaskStop or session end).')
    expect(judge(persistent, T0 + 48 * 60 * MIN).evidence).toEqual([expect.stringMatching(/^Monitor brkhjtigr started/)])
  })

  it('a Monitor whose call failed validation never started', () => {
    const failed = started(T0, 'toolu_m4', { timeout: 5 }, '<tool_use_error>InputValidationError: Monitor failed</tool_use_error>')
    expect(judge(failed, T0 + MIN).active).toBe(false)
  })
})

describe('schedule: /loop mode and robustness', () => {
  it('a /loop command puts the pane in loop mode (no wakeup yet: stays on)', () => {
    const lines = [userText(T0, '<command-message>loop</command-message>\n<command-name>/loop</command-name>')]
    expect(judge(lines, T0 + 5 * 60 * MIN)).toEqual({ active: true, evidence: [expect.stringMatching(/^\/loop mode since \d\d:\d\d$/)] })
  })

  it('an autonomous loop wakeup enters loop mode; it lapses after 2× the last delay without a re-arm', () => {
    const lines = [call(T0, 'l1', 'ScheduleWakeup', { delaySeconds: 600, prompt: '<<autonomous-loop-dynamic>>' })]
    expect(judge(lines, T0 + 15 * MIN).evidence).toEqual([expect.stringMatching(/^\/loop mode since/)])
    expect(judge(lines, T0 + 23 * MIN).active).toBe(false)
  })

  it('tool names inside prompt snapshots, attachments or quoted tool output do NOT count', () => {
    const snapshot = JSON.stringify({ type: 'attachment', timestamp: iso(T0), attachment: { type: 'prompt_snapshot', systemPrompt: ['Tools: "ScheduleWakeup" "CronCreate" "Monitor" <command-name>/loop</command-name>'] } })
    const assistantText = JSON.stringify({ type: 'assistant', timestamp: iso(T0), message: { content: [{ type: 'text', text: '{"type":"tool_use","name":"ScheduleWakeup","input":{"delaySeconds":999}}' }] } })
    const quoted = JSON.stringify({ type: 'user', timestamp: iso(T0), message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_other', content: '"name":"CronCreate" <command-name>/loop</command-name>' }] } })
    expect(judge([snapshot, assistantText, quoted], T0 + MIN)).toMatchObject({ active: false, evidence: [] })
  })

  it('a torn last line is skipped and counted', () => {
    const good = call(T0, 'toolu_t1', 'ScheduleWakeup', { delaySeconds: 600 })
    // Torn after the tool name: passes the substring gate, fails JSON.parse.
    const torn = good.replace('toolu_t1', 'toolu_t2').slice(0, good.indexOf('"ScheduleWakeup"') + 20)
    const state = scanScheduleLines(emptyScheduleState(), [good, torn])
    expect(state.unparseable).toBe(1)
    expect(scheduleEvidence(state, T0 + MIN).active).toBe(true)
  })

  it('codex has no schedule tools', () => {
    expect(codexScheduleEvidence()).toMatchObject({ active: false, evidence: [] })
  })
})

describe('TranscriptScheduleReader', () => {
  /** In-memory file with recorded readRange calls. Byte offsets = UTF-8 bytes. */
  function fakeFs(initial = '') {
    const file = { data: Buffer.from(initial, 'utf8'), mtimeMs: 1, ino: 7 as number | undefined, missing: false, failRead: false }
    const ranges: Array<[number, number]> = []
    const deps = {
      stat: async () => {
        if (file.missing) throw Object.assign(new Error('ENOENT: no such file'), { code: 'ENOENT' })
        return { size: file.data.length, mtimeMs: file.mtimeMs, ino: file.ino }
      },
      readRange: async (_p: string, start: number, end: number) => {
        if (file.failRead) throw new Error('EIO: read failed')
        ranges.push([start, end])
        return file.data.subarray(start, end).toString('utf8')
      },
    }
    const append = (s: string) => { file.data = Buffer.concat([file.data, Buffer.from(s, 'utf8')]); file.mtimeMs++ }
    return { file, ranges, deps, append }
  }
  const wakeLine = (at: number, id: string) => call(at, id, 'ScheduleWakeup', { delaySeconds: 600, reason: 'poll — ünïcode' }) + '\n'
  const monitorLines = (id: string, task: string) =>
    call(T0, id, 'Monitor', { command: 'tail -f x', timeout_ms: 3_600_000 }) + '\n' + result(T0, id, `Monitor started (task ${task}, timeout 3600000ms).`) + '\n'

  it('rescans only appended bytes', async () => {
    const first = userText(T0, 'hello') + '\n'
    const fs = fakeFs(first)
    const reader = new TranscriptScheduleReader(fs.deps)
    expect(await reader.evidenceFor('/t.jsonl', T0 + MIN)).toMatchObject({ active: false, evidence: [] })
    const firstBytes = Buffer.byteLength(first)
    expect(fs.ranges).toEqual([[0, firstBytes]])
    const w = wakeLine(T0, 'toolu_a')
    fs.append(w)
    expect((await reader.evidenceFor('/t.jsonl', T0 + MIN)).active).toBe(true)
    expect(fs.ranges[1]).toEqual([firstBytes, firstBytes + Buffer.byteLength(w)])
    // Unchanged file: no read at all, evidence re-judged at the new time.
    expect((await reader.evidenceFor('/t.jsonl', T0 + 60 * MIN)).active).toBe(false)
    expect(fs.ranges).toHaveLength(2)
  })

  it('holds a line split across the read boundary until its newline arrives', async () => {
    const full = monitorLines('toolu_s', 'bsplit01')
    const cut = full.indexOf('\n') + 30 // mid second line (the tool_result)
    const fs = fakeFs(full.slice(0, cut))
    const reader = new TranscriptScheduleReader(fs.deps)
    const partial = await reader.evidenceFor('/t.jsonl', T0 + MIN)
    expect(partial.evidence).toEqual([expect.stringMatching(/^Monitor \(awaiting task id\)/)])
    fs.append(full.slice(cut))
    const whole = await reader.evidenceFor('/t.jsonl', T0 + MIN)
    expect(whole.evidence).toEqual([expect.stringMatching(/^Monitor bsplit01 started/)])
    const firstLineBytes = Buffer.byteLength(full.slice(0, full.indexOf('\n') + 1))
    expect(fs.ranges[1][0]).toBe(firstLineBytes) // resumed at the torn line's start
  })

  it('reads in chunks and grows a chunk for a record longer than it, counting multi-byte text correctly', async () => {
    const body = wakeLine(T0, 'toolu_c1') + userText(T0, 'é'.repeat(400)) + '\n' + call(T0, 'toolu_c2', 'TaskStop', { task_id: 'none' }) + '\n'
    const fs = fakeFs(body)
    const reader = new TranscriptScheduleReader({ ...fs.deps, chunkBytes: 256 })
    expect((await reader.evidenceFor('/t.jsonl', T0 + MIN)).active).toBe(true)
    expect(fs.ranges.length).toBeGreaterThan(2)
    expect(fs.ranges.every(([s, e]) => e > s)).toBe(true)
    // Everything consumed: an append is read from exactly the old end.
    fs.append(wakeLine(T0, 'toolu_c3'))
    await reader.evidenceFor('/t.jsonl', T0 + MIN)
    expect(fs.ranges[fs.ranges.length - 1][0]).toBe(Buffer.byteLength(body))
  })

  it('a shrunk or replaced file is rescanned from 0', async () => {
    const fs = fakeFs(monitorLines('toolu_r1', 'bold0001'))
    const reader = new TranscriptScheduleReader(fs.deps)
    expect((await reader.evidenceFor('/t.jsonl', T0 + MIN)).active).toBe(true)
    fs.file.data = Buffer.from(userText(T0, 'fresh session') + '\n')
    fs.file.mtimeMs++
    expect(await reader.evidenceFor('/t.jsonl', T0 + MIN)).toMatchObject({ active: false, evidence: [] })
    expect(fs.ranges[fs.ranges.length - 1][0]).toBe(0)
    // Same size, different inode: replaced.
    const replacement = Buffer.from(userText(T0, 'fresh sessioN') + '\n')
    fs.file.data = replacement
    fs.file.ino = 8
    await reader.evidenceFor('/t.jsonl', T0 + MIN)
    expect(fs.ranges[fs.ranges.length - 1]).toEqual([0, replacement.length])
  })

  it('fails closed: no path, a missing file, a read error', async () => {
    const fs = fakeFs(wakeLine(T0, 'toolu_f'))
    const reader = new TranscriptScheduleReader(fs.deps)
    expect(await reader.evidenceFor(null, T0)).toEqual({ active: true, unreadable: true, missing: true, evidence: ['transcript not found; cannot prove no schedule'] }) // 315: no transcript at all
    fs.file.missing = true
    const missing = await reader.evidenceFor('/t.jsonl', T0 + 60 * MIN)
    expect(missing.active).toBe(true)
    expect(missing.unreadable).toBe(true)
    expect(missing.evidence[0]).toMatch(/ENOENT/)
    fs.file.missing = false
    fs.file.failRead = true
    const failed = await reader.evidenceFor('/t.jsonl', T0 + 60 * MIN)
    expect(failed).toEqual({ active: true, unreadable: true, evidence: [expect.stringMatching(/EIO: read failed/)] })
  })

  it('sinceMs (D30 display): only schedules made since the agent process started count; untimed ones are dropped', async () => {
    const fs = fakeFs(wakeLine(T0, 'toolu_s1'))
    const reader = new TranscriptScheduleReader(fs.deps)
    // A wakeup scheduled before the restart is still due, but its process died.
    expect((await reader.evidenceFor('/t.jsonl', T0 + MIN)).active).toBe(true)
    expect(await reader.evidenceFor('/t.jsonl', T0 + MIN, { sinceMs: T0 + 1 })).toMatchObject({ active: false, evidence: [] })
    expect((await reader.evidenceFor('/t.jsonl', T0 + MIN, { sinceMs: T0 })).active).toBe(true)
  })

  it('concurrent reads of one path apply appended lines once; the cache is bounded', async () => {
    const fs = fakeFs(wakeLine(T0, 'toolu_x1'))
    const reader = new TranscriptScheduleReader({ ...fs.deps, maxEntries: 2 })
    await Promise.all([reader.evidenceFor('/a', T0), reader.evidenceFor('/a', T0), reader.evidenceFor('/a', T0)])
    expect(fs.ranges).toHaveLength(1)
    await reader.evidenceFor('/b', T0)
    await reader.evidenceFor('/c', T0) // evicts /a
    await reader.evidenceFor('/a', T0)
    expect(fs.ranges.filter(([s]) => s === 0)).toHaveLength(4)
  })
})

describe('isFinalReport', () => {
  it.each([
    'Work done.\n\nDELIVERED: patch at tmp/x.patch, 42 tests pass',
    'Summary…\n**DELIVERED:** all three signals',
    '## NOT DELIVERED: tsc fails in foo.ts',
    '- NOT DELIVERED: blocked on credentials\n\nFiles: a.ts\n',
    'DELIVERED: yes\nFiles:\n- /abs/path.ts',
    '**NOT DELIVERED**: waiting on review',
  ])('positive: %j', (t) => expect(isFinalReport(t)).toBe(true))

  it.each([
    null,
    undefined,
    '',
    'I have DELIVERED: the patch, but more remains.',
    'DELIVERED: early claim\na\nb\nc\nstill working on d',
    'delivered: lower-case is not the protocol',
    'The report will end with NOT DELIVERED: if blocked.',
  ])('negative: %j', (t) => expect(isFinalReport(t)).toBe(false))
})


it('472 process fallback requires no registered cron and no Monitor/loop in the latest turn', () => {
  const monitor = call(T0, 'm', 'Monitor', { timeout_ms: 1000 })
  expect(judge([monitor], T0 + MIN).processFallbackSafe).not.toBe(true)
  const nextTurn = JSON.stringify({ type: 'user', message: { content: 'A new ordinary task' } })
  expect(judge([monitor, nextTurn], T0 + MIN).processFallbackSafe).toBe(true)
  const cron = call(T0, 'c', 'CronCreate', { cron: '* * * * *' })
  expect(judge([cron], T0 + 10 * 24 * 60 * MIN).processFallbackSafe).not.toBe(true)
  expect(codexScheduleEvidence().processFallbackSafe).toBe(true)
})


it('472 a torn final transcript record cannot prove process fallback safe', async () => {
  const text = userText(T0, 'ordinary task') + '\n' + call(T0, 'm', 'Monitor', {}).slice(0, -2)
  const reader = new TranscriptScheduleReader({
    stat: async () => ({ size: Buffer.byteLength(text), mtimeMs: T0 }),
    readRange: async (_path, start, end) => text.slice(start, end),
  })
  expect((await reader.evidenceFor('/t.jsonl', T0 + MIN)).processFallbackSafe).not.toBe(true)
})
