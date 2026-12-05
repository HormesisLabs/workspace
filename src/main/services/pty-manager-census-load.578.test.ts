import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
// 578 (5 Nov, 14:13Z): the founder moved a batch of agents at load 111 on 12 cores. Three resumed Claudes ran their
// SessionStart poll and Workspace refused it: "Claude pid N is not what the process census showed (live read)". An idle
// resumed agent has no other hook until its next turn, so its messages parked: "it resumed, but its wake hook never
// started". The hooks were installed and had fired.
//
// Through the REAL inboxPoll, the REAL census (ProcessSnapshotReader, readProcessTable) and the REAL identity compare.
// Only `ps` is fake: it samples the world `psDelayMs` after it was asked, the way a loaded Mac runs it, and it prints what
// the real one prints: `etime` (what the old estimate read) and `lstart` (what the census reads since 578 r2).
vi.mock('./claude-screen', async (orig) => ({ ...(await orig<typeof import('./claude-screen')>()), screenBlock: () => ({ block: null, composer: '' }), composerShowsBrief: () => ({ ok: true, composer: '' }) }))
vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: vi.fn(() => []) }, app: { getPath: () => '/tmp' } }))
vi.mock('node-pty', () => {
  const instances: Array<Record<string, unknown>> = []
  return {
    spawn: () => {
      const inst = { pid: 4242, write: vi.fn(), onData: vi.fn(), onExit: vi.fn(), resize: vi.fn(), kill: vi.fn() }
      instances.push(inst)
      return inst
    },
    __ptyInstances: instances,
  }
})
import * as nodePty from 'node-pty'
type FakePty = { write: ReturnType<typeof vi.fn>; onData: ReturnType<typeof vi.fn> }
const ptyInstances = (nodePty as unknown as { __ptyInstances: FakePty[] }).__ptyInstances
const logs = vi.hoisted(() => [] as string[])
vi.mock('./logger', () => ({ getLogger: () => ({ info: (m: string) => { logs.push(String(m)) }, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('./toast', () => ({ pushToast: () => {} }))
vi.mock('./scrollback-journal', () => ({ appendScrollback: () => {}, readScrollback: () => Promise.resolve({ data: '' }) }))
vi.mock('./terminal-theme', () => ({ getColorScheme: () => 'dark', colorfgbgFor: () => '15;0' }))
vi.mock('./claude-discovery', () => ({
  findClaudeDescendantPid: vi.fn(async () => null),
  findAgentDescendantPid: vi.fn(async () => null),
  agentOwnsForeground: vi.fn(async () => true),
  agentForegroundObservation: vi.fn(async () => ({ owned: true, takenAt: Date.now() })),
}))
vi.mock('../../shared/claude', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../shared/claude')>()),
  claudeEnvPrefix: () => '', claudeThemeFlag: () => '', claudeSpawnPromptFlag: () => '',
}))
vi.mock('./agent-last-message', async original => ({ ...await original<typeof import('./agent-last-message')>(), readAgentLastMessage: async () => ({ found: false, conversationId: null, reason: 'fixture' }) }))
vi.mock('./codex-launch-receipt', async original => ({ ...(await original<typeof import('./codex-launch-receipt')>()), watchCodexLaunchReceipt: async () => ({ confirm: async () => ({ status: 'confirmed' }), retryAllowed: true, setTypedAt() {}, dispose() {} }) }))
vi.mock('./tab-store', () => ({ tabStore: { findPaneBySessionId: () => ({ leaf: { codexSessionId: 'fixture' } }) } }))

type Proc = { pid: number; ppid: number; command: string; start: number }
// `sampledEarly`: `ps` read the table at once and only then took `psDelayMs` to return. A slow `ps` is no proof of a late sample.
const world = vi.hoisted(() => ({ now: 0, psDelayMs: 0, sampledEarly: false, procs: [] as Proc[], live: [] as Proc[] }))

vi.mock('./process-snapshot', async (orig) => {
  const real = await orig<typeof import('./process-snapshot')>()
  const etime = (ms: number) => {
    const s = Math.floor(ms / 1000)
    return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`
  }
  const reader = new real.ProcessSnapshotReader(async () => {
    const asked = world.now
    world.now += world.psDelayMs
    const sampled = world.sampledEarly ? asked : world.now
    return world.procs.map((p) => ({ pid: p.pid, ppid: p.ppid, pgid: p.pid, tpgid: -1, cpu: 0, rss: 0, comm: p.command.split(' ')[0], command: p.command, elapsed: etime(sampled - p.start), startedAt: p.start }))
  }, () => world.now)
  return { ...real, readSharedProcessSnapshot: (opts?: { fresh?: boolean }) => reader.get(opts) }
})

// The pid-specific live read: exact `lstart`, whole seconds, parsed by the real parsePidRows.
vi.mock('./pane-claude-process', async (orig) => {
  const real = await orig<typeof import('./pane-claude-process')>()
  const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
  const two = (n: number) => String(n).padStart(2, '0')
  const lstart = (ms: number) => {
    const d = new Date(ms)
    return `${DAYS[d.getUTCDay()]} ${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()} ${two(d.getUTCHours())}:${two(d.getUTCMinutes())}:${two(d.getUTCSeconds())} ${d.getUTCFullYear()}`
  }
  return { ...real, readProcessTable: (opts: { fresh?: boolean; pids?: readonly number[] } = {}) => opts.pids
    ? Promise.resolve(real.parsePidRows(world.live.filter((p) => opts.pids!.includes(p.pid)).map((p) => `${p.pid} ${p.ppid} ${lstart(p.start)}     ${p.command}`).join('\n')))
    : real.readProcessTable(opts) }
})

import { mkdtempSync, writeFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { trackTempDir } from '../test-support/temp-dirs'
import { ptyManager } from './pty-manager'
import { INBOX } from './draft-inbox'
import type { HookCaller, PollInfo, WakeReply } from './hook-wake'

const START = Date.UTC(2026, 10, 5, 14, 12, 54) // whole second, as lstart prints it
const SHELL: Proc = { pid: 4242, ppid: 1, command: '/bin/zsh -l', start: START - 2_000 }
const CLAUDE: Proc = { pid: 6000, ppid: 4242, command: 'claude --resume conv-r1', start: START }
const RESUMED: HookCaller = { sessionId: 'S-resumed', claudePid: 6000 }

function spawn() {
  const id = ptyManager.create({ cwd: process.cwd(), kind: 'claude' })
  ;(ptyInstances[ptyInstances.length - 1].onData.mock.calls[0][0] as (d: string) => void)('\x1b[?2004h')
  return id
}

describe('578: a resumed Claude\'s first poll, with ps running late on a loaded Mac', () => {
  const ids: string[] = []
  let dir = ''
  let transcript = ''
  let round = 0
  beforeEach(() => {
    vi.useFakeTimers()
    dir = trackTempDir(mkdtempSync(join(tmpdir(), 'hw-578-census-')))
    transcript = join(dir, 'S-resumed.jsonl')
    writeFileSync(transcript, '{"type":"system","subtype":"turn_duration"}\n')
    logs.length = 0
    // Each test reads the same processes 2 s after the Claude started. The reader's 1 s reuse never spans two tests:
    // the clock is what it reads, so each test starts past the previous one's snapshot and is rewound by its own start.
    round += 1
    world.now = START + 2_000 + round * 10_000
    world.procs = [{ ...SHELL, start: SHELL.start + round * 10_000 }, { ...CLAUDE, start: CLAUDE.start + round * 10_000 }]
    world.live = world.procs.map((p) => ({ ...p }))
    world.psDelayMs = 0
    world.sampledEarly = false
  })
  afterEach(async () => {
    ids.splice(0).forEach((id) => ptyManager.kill(id))
    await vi.advanceTimersByTimeAsync(INBOX.sweepMs)
    ;(ptyManager as unknown as { draftInbox: { dispose(): void } }).draftInbox.dispose()
    vi.useRealTimers()
    rmSync(dir, { recursive: true, force: true })
  })

  function poll(id: string) {
    const replies: WakeReply[] = []
    const info: PollInfo = { event: 'SessionStart', source: 'resume', transcriptPath: transcript, ...RESUMED }
    ptyManager.inboxPoll(id, info, (r) => replies.push(r))
    return replies
  }
  const settle = async () => { for (let i = 0; i < 8; i++) await vi.advanceTimersByTimeAsync(0) }
  const refusal = () => logs.find((l) => l.includes('is not what the process census showed'))

  it('control: ps on time, the poll is kept', async () => {
    const id = spawn(); ids.push(id)
    const replies = poll(id)
    await settle()
    expect(replies).toEqual([])
    expect(ptyManager.wakeHookStatus(id)?.listening).toBe(true)
  })

  it('ps 4 s late (past the 2.5 s slack): the pane\'s own Claude keeps its poll, so a parked message can wake it', async () => {
    const id = spawn(); ids.push(id)
    world.psDelayMs = 4_000
    const replies = poll(id)
    await settle()
    expect(refusal(), 'its own Claude must not be refused').toBeUndefined()
    expect(replies, 'a refused poll is answered release:false and its hook exits').toEqual([])
    expect(ptyManager.wakeHookStatus(id)?.listening).toBe(true)
  })

  it('ps 9 s late: still its own Claude', async () => {
    const id = spawn(); ids.push(id)
    world.psDelayMs = 9_000
    const replies = poll(id)
    await settle()
    expect(replies).toEqual([])
    expect(ptyManager.wakeHookStatus(id)?.listening).toBe(true)
  })

  it('the review\'s case: ps 9 s late, the pid reused under the same parent 5 s after its start: refused, a slow ps proves nothing', async () => {
    const id = spawn(); ids.push(id)
    world.psDelayMs = 9_000
    world.sampledEarly = true
    world.live = world.live.map((p) => (p.pid === CLAUDE.pid ? { ...p, start: p.start + 5_000 } : p))
    const replies = poll(id)
    await settle()
    expect(replies).toEqual([{ release: false }])
    expect(refusal()).toMatch(/live read: pid 6000 started 5000 ms/)
    expect(ptyManager.wakeHookStatus(id)?.listening).toBe(false)
  })

  it('the same reuse with ps on time: refused too, a read\'s speed changes nothing', async () => {
    const id = spawn(); ids.push(id)
    world.live = world.live.map((p) => (p.pid === CLAUDE.pid ? { ...p, start: p.start + 2_000 } : p))
    const replies = poll(id)
    await settle()
    expect(replies).toEqual([{ release: false }])
    expect(refusal()).toMatch(/live read: pid 6000 started 2000 ms/)
  })

  it('pid reuse, ps late: a process that started long after the census read is refused, and the log says why', async () => {
    const id = spawn(); ids.push(id)
    world.psDelayMs = 4_000
    world.live = world.live.map((p) => (p.pid === CLAUDE.pid ? { ...p, start: p.start + 60_000 } : p))
    const replies = poll(id)
    await settle()
    expect(replies).toEqual([{ release: false }])
    expect(refusal()).toMatch(/live read: pid 6000 started .* ms/)
  })

  it('pid reuse the other way, ps late: a live start before the census\'s is refused', async () => {
    const id = spawn(); ids.push(id)
    world.psDelayMs = 4_000
    world.live = world.live.map((p) => (p.pid === CLAUDE.pid ? { ...p, start: p.start - 7_000 } : p))
    const replies = poll(id)
    await settle()
    expect(replies).toEqual([{ release: false }])
    expect(refusal()).toMatch(/live read: pid 6000 started .* ms/)
  })

  it('a changed parent, ps late: refused, and the log names the parent', async () => {
    const id = spawn(); ids.push(id)
    world.psDelayMs = 4_000
    world.live = [...world.live.map((p) => (p.pid === CLAUDE.pid ? { ...p, ppid: 7777 } : p)), { pid: 7777, ppid: 4242, command: '/bin/zsh -c x', start: world.procs[1].start }]
    const replies = poll(id)
    await settle()
    expect(replies).toEqual([{ release: false }])
    expect(refusal()).toMatch(/live read: .*(parent|links)/)
  })
})
