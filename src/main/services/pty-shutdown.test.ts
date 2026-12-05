import { createRequire } from 'module'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PtyExitTracker, type TrackablePty } from './pty-shutdown'
import { hermeticEnv } from '../../shared/hermetic-env'

/**
 * 293: quit must not end while any PTY's exit is still in flight — node-pty
 * delivers it through a ThreadSafeFunction, and one that lands after Electron
 * starts freeing the JS env aborts the app (SIGABRT in
 * Napi::Error::ThrowAsJavaScriptException). The end-to-end crash is reproduced
 * by scripts/pty-quit-harness.mjs (see pty-quit.harness.test.ts).
 */

type Listener = (e: { exitCode: number; signal?: number }) => void
function fakePty(pid: number, exitOn: string[] = ['SIGHUP'], delayMs = 10) {
  const exitListeners: Listener[] = []
  const signals: string[] = []
  const pty: TrackablePty & { signals: string[]; listeners: () => number; exit: () => void } = {
    pid,
    signals,
    kill(sig = 'SIGHUP') {
      signals.push(sig)
      if (exitOn.includes(sig)) setTimeout(() => pty.exit(), delayMs)
    },
    onExit(l) {
      exitListeners.push(l)
      return { dispose: () => { const i = exitListeners.indexOf(l); if (i >= 0) exitListeners.splice(i, 1) } }
    },
    listeners: () => exitListeners.length,
    exit: () => { for (const l of [...exitListeners]) l({ exitCode: 0 }) },
  }
  return pty
}

describe('PtyExitTracker', () => {
  afterEach(() => { vi.useRealTimers() })

  it('drain resolves only after every exit has delivered, SIGKILLing what ignores SIGHUP', async () => {
    vi.useFakeTimers()
    const t = new PtyExitTracker()
    const polite = fakePty(1, ['SIGHUP'], 20)
    const stubborn = fakePty(2, ['SIGKILL'], 20)
    t.track(polite)
    t.track(stubborn)
    const done = vi.fn()
    void t.drain({ hupGraceMs: 500, killGraceMs: 500, settleMs: 0 }).then(done)
    await vi.advanceTimersByTimeAsync(499)
    expect(stubborn.signals).toEqual(['SIGHUP'])
    expect(done).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(2)
    expect(stubborn.signals).toEqual(['SIGHUP', 'SIGKILL'])
    expect(done).not.toHaveBeenCalled() // SIGKILL sent, exit not delivered yet
    await vi.advanceTimersByTimeAsync(25)
    expect(done).toHaveBeenCalledWith(expect.objectContaining({ total: 2, exitedOnHup: 1, exitedOnKill: 1, stragglers: [] }))
    expect(t.liveCount).toBe(0)
  })

  it('F1: a PTY already hung up (pane closed before quit) gets no second SIGHUP, but is still waited for and SIGKILLed', async () => {
    vi.useFakeTimers()
    const t = new PtyExitTracker()
    const closing = fakePty(8, ['SIGKILL'], 10) // still in its own shutdown: only SIGKILL ends it here
    t.track(closing)
    t.hangUp(closing)
    expect(closing.signals).toEqual(['SIGHUP'])
    const done = vi.fn()
    void t.drain({ hupGraceMs: 300, killGraceMs: 300, settleMs: 0 }).then(done)
    await vi.advanceTimersByTimeAsync(299)
    expect(closing.signals).toEqual(['SIGHUP']) // no second hangup during the grace
    expect(done).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(20)
    expect(closing.signals).toEqual(['SIGHUP', 'SIGKILL'])
    expect(done).toHaveBeenCalledWith(expect.objectContaining({ total: 1, exitedOnKill: 1, stragglers: [] }))
  })

  it('F2: a PTY that appears while the drain runs is drained in a further round, inside one deadline', async () => {
    vi.useFakeTimers()
    const t = new PtyExitTracker()
    const first = fakePty(10, ['SIGKILL'], 10)
    t.track(first)
    const late = fakePty(11, ['SIGHUP'], 10)
    const done = vi.fn()
    void t.drain({ hupGraceMs: 200, killGraceMs: 200, lateGraceMs: 400, settleMs: 0 }).then(done)
    await vi.advanceTimersByTimeAsync(50)
    t.track(late) // spawned mid-drain (a path that bypassed create()'s refusal)
    await vi.advanceTimersByTimeAsync(250) // first round: SIGKILL at 200, exit at 210 → round 2 starts
    expect(late.signals).toEqual(['SIGHUP'])
    await vi.advanceTimersByTimeAsync(50)
    expect(done).toHaveBeenCalledWith(expect.objectContaining({ total: 2, rounds: 2, stragglers: [] }))
    expect(t.liveCount).toBe(0)
  })

  it('F2: rounds are bounded — a source that keeps spawning cannot hold quit past the deadline', async () => {
    vi.useFakeTimers()
    const t = new PtyExitTracker()
    let pid = 100
    const spawnWedged = () => { const p = fakePty(pid++, []); t.track(p); return p }
    spawnWedged()
    const timer = setInterval(spawnWedged, 50)
    const done = vi.fn()
    void t.drain({ hupGraceMs: 100, killGraceMs: 100, lateGraceMs: 200, settleMs: 0 }).then(done)
    await vi.advanceTimersByTimeAsync(600)
    clearInterval(timer)
    expect(done).toHaveBeenCalled()
    const report = done.mock.calls[0][0]
    expect(report.rounds).toBe(3)
    expect(report.ms).toBeLessThanOrEqual(410) // the 400 ms deadline (100 + 100 + 200) plus one timer tick
    expect(report.stragglers.length).toBe(report.total) // nothing exits; all named, none waited on beyond the deadline
  })

  it('every phase is bounded: a child that never exits is reported, not waited on forever', async () => {
    vi.useFakeTimers()
    const t = new PtyExitTracker()
    const wedged = fakePty(7, [])
    t.track(wedged)
    const done = vi.fn()
    void t.drain({ hupGraceMs: 100, killGraceMs: 100, settleMs: 10 }).then(done)
    await vi.advanceTimersByTimeAsync(215)
    expect(done).toHaveBeenCalledWith(expect.objectContaining({ total: 1, stragglers: [7] }))
    expect(wedged.listeners()).toBe(0) // its exit listener is dropped when the drain gives up
  })

  it('once shutdown begins, guarded callbacks are no-ops and adopted subscriptions are disposed', () => {
    const t = new PtyExitTracker()
    const pty = fakePty(3)
    const onExit = vi.fn()
    t.track(pty, { onExit })
    const onData = vi.fn()
    const sub = { dispose: vi.fn() }
    t.adopt(pty, sub)
    const guarded = t.guard('data', onData)
    guarded('before')
    t.begin()
    guarded('after')
    expect(onData.mock.calls).toEqual([['before']])
    expect(sub.dispose).toHaveBeenCalledTimes(1)
    pty.exit()
    expect(onExit).not.toHaveBeenCalled() // the owner's exit work is skipped during quit…
    expect(t.liveCount).toBe(0) // …but the delivery is still recorded
  })

  it('outside shutdown the owner exit handler runs once, and a throwing callback never escapes', async () => {
    const t = new PtyExitTracker()
    const pty = fakePty(4)
    const errors: unknown[] = []
    const { exited } = t.track(pty, { onExit: () => { throw new Error('boom') }, onError: (e) => errors.push(e) })
    expect(() => pty.exit()).not.toThrow()
    pty.exit() // a second delivery is ignored
    await exited
    expect(errors).toHaveLength(1)
    expect(pty.listeners()).toBe(0)
    expect(() => t.guard('data', (_d: string) => { throw new Error('x') }, () => {})('d')).not.toThrow()
  })

  it('a PTY already exited is not signalled at quit; adopt after exit disposes at once', async () => {
    const t = new PtyExitTracker()
    const gone = fakePty(5)
    t.track(gone)
    gone.exit()
    const late = { dispose: vi.fn() }
    t.adopt(gone, late)
    expect(late.dispose).toHaveBeenCalled()
    const report = await t.drain({ hupGraceMs: 10, killGraceMs: 10, settleMs: 0 })
    expect(report.total).toBe(0)
    expect(gone.signals).toEqual([])
  })
})

let spawn: ((file: string, args: string[], opts: object) => TrackablePty & { onData(cb: (d: string) => void): { dispose(): void } }) | null = null
try { spawn = createRequire(import.meta.url)('node-pty').spawn } catch { spawn = null }
const realPty = (process.platform === 'darwin' || process.platform === 'linux') && !!spawn

describe.skipIf(!realPty)('PtyExitTracker with real PTYs', () => {
  // 509 item 4 (the agent (2), 26 Oct: 12 HUP / 0 KILL instead of 8 / 4 under host load): the trapped children were given a
  // fixed 300 ms to start, and a loaded host had not run their `trap '' HUP` yet, so SIGHUP killed all twelve. Now each
  // child prints only after its trap is set and the drain starts once every child has printed; the trapped ones also
  // sleep 0.6 s first (the slow start, made certain). And the split is asserted per child, as the tracker decides it:
  // SIGKILL is sent exactly to the children still alive at the hangup deadline (a HUP-honouring child slowed by load may
  // be one of them), and a child that ignores SIGHUP is always one of them.
  it('drains streaming children, including ones that ignore SIGHUP, with every exit delivered', async () => {
    const t = new PtyExitTracker()
    const stream = 'while :; do printf "line %s\\n" "$RANDOM" || exit 1; sleep 0.01; done'
    const ptys = Array.from({ length: 12 }, (_, i) => spawn!('/bin/bash', ['-c', i < 4 ? `sleep 0.6; trap '' HUP; ${stream}` : stream], {
      cols: 80, rows: 24, cwd: '/', env: hermeticEnv(process.env, { TERM: 'xterm-256color' }),
    }))
    const sent = new Map<number, string[]>()
    const ready = ptys.map((p) => {
      const kill = p.kill.bind(p)
      sent.set(p.pid, [])
      p.kill = (sig?: string) => { sent.get(p.pid)!.push(sig ?? 'SIGHUP'); kill(sig) }
      return new Promise<void>((resolve) => { const d = p.onData(() => { d.dispose(); resolve() }) })
    })
    let bytesAfterBegin = 0
    for (const p of ptys) {
      t.track(p)
      t.adopt(p, p.onData(t.guard('data', (d: string) => { if (t.shuttingDown) bytesAfterBegin += d.length })))
    }
    await Promise.all(ready) // every trap is set: a child prints only after its `trap` line ran
    const report = await t.drain({ hupGraceMs: 800, killGraceMs: 2000, settleMs: 50 })
    expect(report).toMatchObject({ total: 12, stragglers: [] })
    const killed = ptys.filter((p) => sent.get(p.pid)!.includes('SIGKILL'))
    expect(ptys.every((p) => sent.get(p.pid)![0] === 'SIGHUP')).toBe(true)
    for (const p of ptys.slice(0, 4)) expect(sent.get(p.pid), `pid ${p.pid} ignores SIGHUP`).toEqual(['SIGHUP', 'SIGKILL'])
    expect(report.exitedOnKill).toBe(killed.length)
    expect(report.exitedOnHup).toBe(12 - killed.length)
    expect(bytesAfterBegin).toBe(0)
    expect(t.liveCount).toBe(0)
  }, 20_000)
})
