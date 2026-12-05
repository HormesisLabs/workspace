import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { SnapshotRow } from './process-snapshot'

/**
 * 437 r5 (17 Oct soak D/H/C): a woken pane's resumed Claude ran its first hook ~1 s after the wake, while another
 * caller's `ps` (started before that Claude existed) was in flight. The verdict joined that read, did not find the
 * hook's own Claude, judged it "under another Claude: never this pane's" and kept that verdict for the session, so its
 * wake poll never registered and every later message to the pane waited forever.
 *
 * The real ProcessSnapshotReader over a fake `ps`: each read sees the process world as it is when `ps` starts.
 */
type Row = { pid: number; ppid: number; command: string }
const world: Row[] = []
const reads: Array<{ rows: Row[]; resolve: () => void }> = []
let now = 1_000_000

vi.mock('./process-snapshot', async (orig) => {
  const real = await orig<typeof import('./process-snapshot')>()
  const reader = new real.ProcessSnapshotReader(() => new Promise<SnapshotRow[]>((resolve) => {
    const rows = world.map(r => ({ ...r, pgid: r.pid, tpgid: -1, cpu: 0, rss: 0, elapsed: '0:01', comm: r.command.split(' ')[0] }))
    reads.push({ rows, resolve: () => resolve(rows) })
  }), () => now)
  return { ...real, readSharedProcessSnapshot: (opts?: { fresh?: boolean }) => reader.get(opts) }
})
import { readSharedProcessSnapshot } from './process-snapshot'
import { readProcessTable, paneClaudeVerdict } from './pane-claude-process'

const SHELL = { pid: 44000, ppid: 1, command: '/bin/zsh -l' }
const CLAUDE = { pid: 44007, ppid: 44000, command: 'claude --resume conv-r1' }
const settle = () => new Promise(r => setTimeout(r, 0))

describe('437 r5/r6: readProcessTable({ fresh: true }) is a read started after the call; the default shares', () => {
  beforeEach(() => { world.splice(0, world.length, SHELL); reads.length = 0; now += 60_000 })

  it('a read in flight from before the resumed Claude started is not the one that judges its hook', async () => {
    const earlier = readSharedProcessSnapshot() // the launch watch's census, while the pane is still at its shell
    now += 300 // the resume starts and runs its SessionStart hook (in the soak: ~1 s after the wake)
    world.push(CLAUDE)
    const table = readProcessTable({ fresh: true })
    reads[0].resolve(); await earlier; await settle()
    reads.at(-1)!.resolve()
    expect(paneClaudeVerdict(await table, SHELL.pid, CLAUDE.pid)).toBe('own')
  })

  it('a recent read (inside the 1 s snapshot reuse) from before the Claude started is not reused either', async () => {
    const earlier = readSharedProcessSnapshot(); reads[0].resolve(); await earlier
    now += 400
    world.push(CLAUDE)
    const table = readProcessTable({ fresh: true }); await settle()
    reads.at(-1)!.resolve()
    expect(reads).toHaveLength(2)
    expect(paneClaudeVerdict(await table, SHELL.pid, CLAUDE.pid)).toBe('own')
  })

  it('the default is the shared table (no ps of its own): a read in flight is joined', async () => {
    const earlier = readSharedProcessSnapshot()
    now += 300
    world.push(CLAUDE)
    const table = readProcessTable()
    reads[0].resolve(); await earlier
    expect(reads).toHaveLength(1)
    expect((await table).has(CLAUDE.pid)).toBe(false) // what hookVerdict sees first: a miss, then its one fresh read
  })

  it('a nested claude under the pane\'s Claude is still nested on the fresh read', async () => {
    world.push(CLAUDE, { pid: 44100, ppid: 44007, command: '/bin/zsh -c claude -p hi' }, { pid: 44101, ppid: 44100, command: 'claude -p hi' })
    const table = readProcessTable({ fresh: true }); await settle()
    reads.at(-1)!.resolve()
    expect(paneClaudeVerdict(await table, SHELL.pid, 44101)).toBe('nested')
  })
})

describe('437 r8: the owner identity read (one `ps -p`, start times from lstart)', async () => {
  const { parsePidRows, ownerChain, sameIdentity } = await import('./pane-claude-process')
  const LSTART = '44000     1 Fri Oct 17 05:40:58 2026     /bin/zsh -l\n44007 44000 Fri Oct 17 05:41:00 2026     claude --resume conv-r1\n'

  it('parses pid, parent, start time and command from `ps -o pid=,ppid=,lstart=,command=`', () => {
    const t = parsePidRows(LSTART)
    // 452: the reader runs `ps` with TZ=UTC, so lstart is UTC.
    expect(t.get(44007)).toMatchObject({ pid: 44007, ppid: 44000, args: 'claude --resume conv-r1', startedAt: Date.UTC(2026, 9, 17, 5, 41, 0) })
    expect(t.get(44000)?.startedAt).toBe(Date.UTC(2026, 9, 17, 5, 40, 58))
  })

  it('the same chain is the same process; another start time or another parent is not', () => {
    const chain = ownerChain(parsePidRows(LSTART), 44000, 44007)
    expect(chain.map(c => c.pid)).toEqual([44007, 44000])
    expect(sameIdentity(chain, parsePidRows(LSTART))).toBe(true)
    const later = parsePidRows(LSTART.replace('05:41:00', '05:42:30'))
    expect(sameIdentity(chain, later), 'pid reused 90 s later').toBe(false)
    const reparented = parsePidRows(LSTART.replace('44007 44000', '44007 45000'))
    expect(sameIdentity(chain, reparented), 'pid now under another parent').toBe(false)
    expect(sameIdentity(chain, parsePidRows(LSTART.split('\n')[0])), 'the Claude is gone').toBe(false)
  })

  it('r13: a Claude or a Codex anywhere above the caller (judged on the table given) makes it nested', async () => {
    const { isCodexCommand, parseProcessTable } = await import('./pane-claude-process')
    expect(isCodexCommand('codex --yolo')).toBe(true)
    expect(isCodexCommand('node /opt/homebrew/lib/node_modules/@openai/codex/bin/codex.js')).toBe(true)
    expect(isCodexCommand('/bin/zsh -c codex')).toBe(false) // a shell whose script mentions codex is not one
    const shell = parseProcessTable('4242 1 /bin/zsh -l\n5000 4242 /bin/zsh -l\n6000 5000 claude\n')
    expect(paneClaudeVerdict(shell, 4242, 6000)).toBe('own')
    expect(paneClaudeVerdict(parseProcessTable('4242 1 /bin/zsh -l\n5000 4242 claude\n6000 5000 claude\n'), 4242, 6000)).toBe('nested')
    expect(paneClaudeVerdict(parseProcessTable('4242 1 /bin/zsh -l\n5000 4242 codex\n6000 5000 claude\n'), 4242, 6000)).toBe('nested')
    expect(paneClaudeVerdict(parseProcessTable('4242 1 /bin/zsh -l\n6000 5000 claude\n'), 4242, 6000), 'a link missing').toBe('nested')
  })

  it('r15: an interpreter is an agent when ANY token after it is a marker (no option parsing; fails closed)', async () => {
    const { agentKind } = await import('./pane-claude-process')
    const CLAUDE_CLI = '/opt/homebrew/lib/node_modules/@anthropic-ai/claude-code/cli.js'
    const CODEX_CLI = '/opt/homebrew/lib/node_modules/@openai/codex/bin/codex.js'
    // Options with a separate value (Reviewer r14): the value is not taken for the script.
    expect(agentKind('node --inspect-port 0 /usr/local/bin/claude.js -p parent')).toBe('claude')
    expect(agentKind('node --inspect-port 0 /usr/local/bin/codex.js exec parent')).toBe('codex')
    expect(agentKind('node --inspect-port=0 /usr/local/bin/claude.js -p parent')).toBe('claude')
    expect(agentKind('node --max-old-space-size=512 /usr/local/bin/claude.js')).toBe('claude')
    expect(agentKind('node --max-old-space-size 512 /usr/local/bin/codex.js')).toBe('codex')
    expect(agentKind('node -r x /usr/local/bin/claude')).toBe('claude')
    expect(agentKind('node --import y /usr/local/bin/codex')).toBe('codex')
    expect(agentKind('node --unknown-flag value /usr/local/bin/claude.js')).toBe('claude')
    // The earlier forms.
    expect(agentKind(`node --no-warnings ${CLAUDE_CLI} -p parent`)).toBe('claude')
    expect(agentKind(`node --no-warnings ${CODEX_CLI} exec parent`)).toBe('codex')
    expect(agentKind('node -r ./preload.js /usr/local/bin/claude --resume x')).toBe('claude')
    expect(agentKind('node --require ./preload.js --import ./tsx.mjs /usr/local/bin/codex')).toBe('codex')
    expect(agentKind('npx -y @anthropic-ai/claude-code')).toBe('claude')
    expect(agentKind('npx codex')).toBe('codex')
    expect(agentKind('bunx @openai/codex')).toBe('codex')
    expect(agentKind('bun x @openai/codex exec')).toBe('codex')
    expect(agentKind('bun x claude')).toBe('claude')
    expect(agentKind('deno run -A /x/claude.js')).toBe('claude')
    expect(agentKind(CLAUDE_CLI), 'a package file run directly (shebang)').toBe('claude')
    expect(agentKind(`/usr/local/bin/node ${CLAUDE_CLI}`), 'absolute cli.js path').toBe('claude')
    // Fails closed: a marker anywhere after the interpreter counts, even as an option value or an argument.
    expect(agentKind('node -r claude server.js')).toBe('claude')
    expect(agentKind('node server.js --name claude')).toBe('claude')
    // Not agents: a shell's -c script (shells keep the executable rule); a name that only contains a marker; no interpreter.
    expect(agentKind('/bin/zsh -c claude -p hi')).toBeUndefined()
    expect(agentKind('/bin/bash -c codex exec x')).toBeUndefined()
    expect(agentKind('node /srv/claude-helper.js')).toBeUndefined()
    expect(agentKind('node server.js')).toBeUndefined()
    expect(agentKind('/bin/sleep 60')).toBeUndefined()
  })

  it('r15: start times: finite on EVERY link, the terminal included; 578 r2: and equal, whichever read they came from', async () => {
    const { sameIdentity } = await import('./pane-claude-process')
    const row = (pid: number, ppid: number, startedAt?: number) => [pid, { pid, ppid, args: 'x', ...(startedAt !== undefined ? { startedAt } : {}) }] as const
    const chain = [{ pid: 6000, ppid: 4242, startedAt: 1_000_000 }, { pid: 4242, ppid: 1, startedAt: 900_000 }]
    expect(sameIdentity(chain, new Map([row(6000, 4242, 1_001_000), row(4242, 1, 900_000)])), 'one second apart').toBe(false)
    expect(sameIdentity(chain, new Map([row(6000, 4242, 1_000_000), row(4242, 1, 901_000)])), 'the terminal exact too').toBe(false)
    expect(sameIdentity(chain, new Map([row(6000, 4242, 1_000_000), row(4242, 1, 900_000)]))).toBe(true)
    expect(sameIdentity(chain, new Map([row(6000, 4242), row(4242, 1, 900_000)])), 'no start time: refused').toBe(false)
    expect(sameIdentity(chain, new Map([row(6000, 4242, 1_000_000), row(4242, 1)])), 'the terminal without a start time: refused').toBe(false)
    expect(sameIdentity(chain, new Map([row(6000, 4242, 1_000_000), row(4242, 1, NaN)])), 'the terminal NaN: refused').toBe(false)
    expect(sameIdentity(chain, new Map([row(6000, 4242, 1_000_000), row(4242, 1, Infinity)])), 'the terminal Infinity: refused').toBe(false)
    expect(sameIdentity([chain[0], { pid: 4242, ppid: 1 }], new Map([row(6000, 4242, 1_000_000), row(4242, 1, 900_000)])), 'a nominated terminal without a start: refused').toBe(false)
  })
})
