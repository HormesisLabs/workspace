import { describe, it, expect, vi, beforeEach } from 'vitest'
// 278 r3: this file's fake Claude draws no screen. The Enter's composer evidence (claude-screen.ts) has its own tests
// (claude-screen.278, pty-manager-reassert.278); here it reads as present, so these tests keep testing their own gate.
vi.mock('./claude-screen', async (orig) => ({ ...(await orig<typeof import('./claude-screen')>()), screenBlock: () => ({ block: null, composer: '' }), composerShowsBrief: () => ({ ok: true, composer: '' }) }))

// founder.139: archived panes hold no terminal. pty-manager's part is the PTY
// budget guard (refuse a spawn the kernel cannot serve, with a clear error),
// releasing a PTY without an exit broadcast, and waking an archived pane when
// input is queued to its dead session id.

const sent: Array<{ channel: string; payload: unknown }> = []
vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: vi.fn(() => [{ webContents: { send: (channel: string, payload: unknown) => sent.push({ channel, payload }) } }]) },
}))
const spawned: FakePty[] = []
let spawnError: Error | null = null
vi.mock('node-pty', () => ({
  spawn: vi.fn(() => {
    if (spawnError) throw spawnError
    const p = new FakePty()
    spawned.push(p)
    return p
  }),
}))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('./toast', () => ({ pushToast: () => {} }))
vi.mock('./scrollback-journal', () => ({ appendScrollback: () => {}, readScrollback: () => Promise.resolve('') }))
vi.mock('./terminal-theme', () => ({ getColorScheme: () => 'dark', colorfgbgFor: () => '15;0' }))
vi.mock('./claude-discovery', () => ({
  findClaudeDescendantPid: vi.fn(async () => null),
  findAgentDescendantPid: vi.fn(async () => null),
  agentOwnsForeground: vi.fn(async () => false),
}))

class FakePty {
  static nextPid = 1000
  pid = FakePty.nextPid++
  killed = false
  writes: string[] = []
  private exitCb: ((e: { exitCode: number }) => void) | null = null
  onData() {}
  onExit(cb: (e: { exitCode: number }) => void) { this.exitCb = cb }
  write(d: string) { this.writes.push(d) }
  resize() {}
  kill() {
    this.killed = true
    // node-pty delivers exit asynchronously from its waitpid thread.
    queueMicrotask(() => this.exitCb?.({ exitCode: 0 }))
  }
}

import { ptyManager } from './pty-manager'
import { IPC } from '../../shared/ipc-channels'
import { OutOfTerminalsError } from './pty-budget'
import { HOOK_REASON } from './draft-inbox'

const liveIds = (): string[] => ptyManager.listSessions().map((s) => s.id)

beforeEach(async () => {
  for (const id of liveIds()) ptyManager.kill(id)
  // Let the killed PTYs' exits deliver before the next test starts listening.
  await new Promise((r) => setTimeout(r, 0))
  sent.length = 0
  spawned.length = 0
  spawnError = null
  ptyManager.setPtyMaxForTest(null)
  ptyManager.setPtyPressureListener(null)
  ptyManager.setArchivedWaker(null)
  ptyManager.setPtyHoldingSummary(null)
  ptyManager.setPtmxCounterForTest(() => 0)
})

describe('PTY budget guard', () => {
  it('counts sessions against the cap and refuses the spawn that would exceed it, with the clear error', () => {
    ptyManager.setPtyMaxForTest(3)
    for (let i = 0; i < 3; i++) ptyManager.create({ cwd: '/', kind: 'shell' })
    expect(ptyManager.getPtyUsage()).toEqual({ used: 3, max: 3, level: 'full' })
    let err: unknown
    try {
      ptyManager.create({ cwd: '/', kind: 'shell' })
    } catch (e) {
      err = e
    }
    expect(err).toBeInstanceOf(OutOfTerminalsError)
    expect((err as Error).message).toBe('Out of terminals: 3/3, archive idle panes')
    // Refused BEFORE spawning: no fourth PTY, and nothing sits "starting".
    expect(spawned).toHaveLength(3)
    expect(liveIds()).toHaveLength(3)
  })

  it('appends what is holding the terminals (tier 3) when a summary is installed', () => {
    ptyManager.setPtyMaxForTest(1)
    ptyManager.setPtyHoldingSummary(() => 'Holding terminals: 1 working or asking')
    ptyManager.create({ cwd: '/', kind: 'shell' })
    expect(() => ptyManager.create({ cwd: '/', kind: 'shell' })).toThrow('Out of terminals: 1/1, archive idle panes. Holding terminals: 1 working or asking')
  })

  it('reports a kernel exhaustion failure at spawn as the same error, not a raw posix_spawnp message', () => {
    ptyManager.setPtyMaxForTest(511)
    spawnError = new Error('posix_spawnp failed.')
    expect(() => ptyManager.create({ cwd: '/', kind: 'shell', shell: '/bin/sh' })).toThrow(OutOfTerminalsError)
  })

  it('keeps a missing shell binary a missing-shell error', () => {
    ptyManager.setPtyMaxForTest(511)
    spawnError = new Error('posix_spawnp failed.')
    expect(() => ptyManager.create({ cwd: '/', kind: 'shell', shell: '/definitely/not/a/shell' })).toThrow('posix_spawnp failed.')
  })

  it('measures kernel ptys (ptmx fds), not sessions: a leaked fd counts against the cap', () => {
    ptyManager.setPtyMaxForTest(10)
    ptyManager.create({ cwd: '/', kind: 'shell' })
    ptyManager.setPtmxCounterForTest(() => 9) // one session, nine ptmx held
    expect(ptyManager.getPtyUsage()).toEqual({ used: 9, max: 10, level: 'high' })
    ptyManager.setPtmxCounterForTest(() => 10)
    expect(() => ptyManager.create({ cwd: '/', kind: 'shell' })).toThrow('Out of terminals: 10/10, archive idle panes')
    // Never below the live sessions, and an unreadable count falls back to them.
    ptyManager.setPtmxCounterForTest(() => null)
    expect(ptyManager.getPtyUsage().used).toBe(1)
  })

  it('an exhaustion spawn failure triggers the pressure pass even when the count reads ok', () => {
    ptyManager.setPtyMaxForTest(511)
    const seen: Array<[number, boolean]> = []
    ptyManager.setPtyPressureListener((u, exhausted) => seen.push([u.used, exhausted]))
    spawnError = new Error('posix_spawnp failed.')
    expect(() => ptyManager.create({ cwd: '/', kind: 'shell', shell: '/bin/sh' })).toThrow(OutOfTerminalsError)
    expect(seen).toEqual([[0, true]])
  })

  it('a refused spawn triggers the pressure pass too', () => {
    ptyManager.setPtyMaxForTest(1)
    ptyManager.create({ cwd: '/', kind: 'shell' })
    const seen: boolean[] = []
    ptyManager.setPtyPressureListener((_u, exhausted) => seen.push(exhausted))
    expect(() => ptyManager.create({ cwd: '/', kind: 'shell' })).toThrow(OutOfTerminalsError)
    expect(seen).toEqual([true])
  })

  it('tells the pressure listener once usage reaches 80%', () => {
    ptyManager.setPtyMaxForTest(10)
    const seen: number[] = []
    ptyManager.setPtyPressureListener((u) => seen.push(u.used))
    for (let i = 0; i < 9; i++) ptyManager.create({ cwd: '/', kind: 'shell' })
    expect(seen).toEqual([8, 9])
  })
})

describe('release', () => {
  it('kills the PTY and frees the budget slot without broadcasting an exit', async () => {
    ptyManager.setPtyMaxForTest(2)
    const id = ptyManager.create({ cwd: '/', kind: 'claude', autoCommand: 'claude --resume 11111111-1111-4111-8111-111111111111', deferAutoCommand: true })
    const pty = spawned[0]
    ptyManager.release(id)
    await new Promise((r) => setTimeout(r, 0))
    expect(pty.killed).toBe(true)
    expect(liveIds()).not.toContain(id)
    expect(ptyManager.getPtyUsage().used).toBe(0)
    // An exit event would make the renderer collapse the (archived) pane.
    expect(sent.filter((m) => m.channel === IPC.TERMINAL_EXIT && (m.payload as { id: string }).id === id)).toEqual([])
  })

  it('an ordinary kill still broadcasts its exit', async () => {
    const id = ptyManager.create({ cwd: '/', kind: 'shell' })
    ptyManager.kill(id)
    await new Promise((r) => setTimeout(r, 0))
    expect(sent.filter((m) => m.channel === IPC.TERMINAL_EXIT && (m.payload as { id: string }).id === id)).toHaveLength(1)
  })
})

describe('queued input to an archived pane', () => {
  it('asks the waker for a live session and parks the input on it, for the resumed session\'s hook (330: never typed)', async () => {
    const dead = 'dead-session-id'
    let woken: string | null = null
    ptyManager.setArchivedWaker((id) => {
      if (id !== dead) return null
      woken = ptyManager.create({ cwd: '/', kind: 'claude', autoCommand: 'claude --resume 22222222-2222-4222-8222-222222222222', deferAutoCommand: true })
      return woken
    })
    const p = ptyManager.typeSubmitWithResult(dead, 'hello')
    p.catch(() => {}) // parks until the resumed session's SessionStart(resume) poll takes it; not what this test waits for
    expect(woken).not.toBeNull()
    expect(ptyManager.getSession(woken!)?.pendingInput).toBeUndefined() // never handed to the typing path
    expect(ptyManager.getInboxItems(woken!)).toMatchObject([{ text: 'hello', reason: HOOK_REASON.resuming, viaHook: true }])
  })

  it('still throws for an unknown session that no archived pane owns', () => {
    ptyManager.setArchivedWaker(() => null)
    expect(() => ptyManager.typeSubmitWithResult('nope', 'x')).toThrow('no PTY session nope')
  })

  it('surfaces a refused wake (out of terminals) to the caller', () => {
    ptyManager.setArchivedWaker(() => {
      throw new OutOfTerminalsError(511, 511)
    })
    expect(() => ptyManager.typeSubmitWithResult('dead', 'x')).toThrow('Out of terminals: 511/511, archive idle panes')
  })
})
