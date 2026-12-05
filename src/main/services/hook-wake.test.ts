import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { HookWake, WAKE, type HookOrigin, type WakeReply } from './hook-wake'

// 277: the wake of an IDLE Claude agent through its asyncRewake poll. The rules measured on claude 2.1.286
// (tmp/next191/277-hook-messaging/FEASIBILITY.md): a release into a running turn is DROPPED by Claude, so a poll is
// never released unless the pane is idle, is answered "no" the moment a turn starts, and a release counts only on a
// receipt — else the messages go back.

function rig() {
  let waiting: string[] = []
  let tokenSeq = 0
  const transcript = { text: '' }
  const settled: Array<{ pane: string; delivered: boolean }> = []
  const observed: Array<{ pane: string; at: number }> = []
  const marks: Array<{ path: string; from: number }> = []
  const wake = new HookWake({
    now: () => Date.now(),
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
    take: () => {
      if (!waiting.length) return null
      const token = `TOK${++tokenSeq}`
      const context = `BEGIN ${token}\n${waiting.join('\n')}\nEND ${token}`
      waiting = []
      return { context, token }
    },
    observedWake: (pane, at) => { observed.push({ pane, at }) },
    settle: (pane, delivered) => { settled.push({ pane, delivered }) },
    receipt: (path, token, from) => { marks.push({ path, from }); return transcript.text.includes(token) },
    mark: () => transcript.text.length,
  })
  const replies: WakeReply[] = []
  const poll = (pane = 'p', info: Parameters<HookWake['poll']>[1] = { event: 'Stop', transcriptPath: '/t/s.jsonl' }) => {
    const mine: WakeReply[] = []
    const cancel = wake.poll(pane, info, (r) => { mine.push(r); replies.push(r) })
    return { mine, cancel }
  }
  return { wake, poll, replies, settled, transcript, marks, observed, queue: (t: string) => { waiting.push(t) } }
}

describe('HookWake (277)', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('an idle pane with a live poll is woken: released once the turn has settled, delivered on the transcript receipt', async () => {
    const r = rig()
    r.wake.turnStarted('p')
    const p = r.poll()
    r.wake.turnEnded('p', false)
    r.queue('hello from the lead')
    expect(r.wake.kick('p')).toBe(false) // the turn ended a moment ago: a release now could land in it
    await vi.advanceTimersByTimeAsync(WAKE.settleMs)
    expect(p.mine).toHaveLength(1)
    expect(p.mine[0]).toMatchObject({ release: true })
    expect(p.mine[0].context).toContain('hello from the lead')
    expect(r.settled).toEqual([])
    r.transcript.text = '{"type":"user","message":{"content":"<task-notification>… BEGIN TOK1 …"}}'
    await vi.advanceTimersByTimeAsync(WAKE.receiptCheckMs)
    expect(r.settled).toEqual([{ pane: 'p', delivered: true }])
    expect(r.observed).toHaveLength(1)
    expect(r.observed[0].pane).toBe('p')
  })

  it('a turn start never lets the poll release into the running turn; the poll waits and wakes after the turn ends', async () => {
    const r = rig()
    r.wake.turnStarted('p')
    r.wake.turnEnded('p', false)
    const p = r.poll()
    r.wake.turnStarted('p') // the human pressed Enter
    r.queue('mid-turn message')
    await vi.advanceTimersByTimeAsync(WAKE.settleMs * 4)
    expect(r.wake.kick('p')).toBe(false)
    expect(p.mine).toEqual([])
    expect(r.wake.canWake('p')).toBe(false)
    r.wake.turnEnded('p', false)
    await vi.advanceTimersByTimeAsync(WAKE.settleMs)
    expect(p.mine[0]).toMatchObject({ release: true })
  })

  it('idleObserved (Workspace saw the idle prompt after an interrupt, no hook) counts as idle', async () => {
    const r = rig()
    r.wake.turnEnded('p', false)
    const p = r.poll()
    r.wake.turnStarted('p')
    r.queue('x')
    r.wake.idleObserved('p')
    await vi.advanceTimersByTimeAsync(WAKE.settleMs)
    expect(p.mine[0]).toMatchObject({ release: true })
  })

  it('a poll that arrives DURING a turn (a late Stop poll, a compaction\'s SessionStart) is held, never released into it', async () => {
    const r = rig()
    r.wake.turnEnded('p', false)
    r.wake.turnStarted('p')
    r.queue('waiting')
    const p = r.poll('p', { event: 'SessionStart', source: 'compact', transcriptPath: '/t/s.jsonl' })
    expect(r.wake.kick('p')).toBe(false)
    await vi.advanceTimersByTimeAsync(WAKE.settleMs * 4)
    expect(p.mine).toEqual([])
    r.wake.turnEnded('p', false) // the turn ends: now it may
    await vi.advanceTimersByTimeAsync(WAKE.settleMs)
    expect(p.mine).toHaveLength(1)
    expect(p.mine[0].release).toBe(true)
  })

  it('a tool (PostToolUse) also means mid-turn', () => {
    const r = rig()
    r.wake.turnEnded('p', false)
    const p = r.poll()
    r.wake.turnActivity('p')
    expect(r.wake.isIdle('p')).toBe(false)
    r.queue('x')
    expect(r.wake.kick('p')).toBe(false)
    expect(p.mine).toEqual([])
  })

  it('one poll per pane: a newer poll answers the older "no"; a closed poll is forgotten', () => {
    const r = rig()
    const a = r.poll()
    const b = r.poll()
    expect(a.mine).toEqual([{ release: false }])
    expect(b.mine).toEqual([])
    b.cancel()
    expect(r.wake.hasPoll('p')).toBe(false)
  })

  it('a poll is held at most pollHoldMs, then answered "again"', async () => {
    const r = rig()
    const p = r.poll()
    await vi.advanceTimersByTimeAsync(WAKE.pollHoldMs)
    expect(p.mine).toEqual([{ release: false, again: true }])
  })

  it('no receipt within receiptMs: the messages go back (settle false) and the pane is not woken again for a while', async () => {
    const r = rig()
    r.wake.turnEnded('p', false)
    r.poll()
    r.queue('lost?')
    await vi.advanceTimersByTimeAsync(WAKE.settleMs)
    expect(r.replies.at(-1)).toMatchObject({ release: true })
    await vi.advanceTimersByTimeAsync(WAKE.receiptMs)
    expect(r.settled).toEqual([{ pane: 'p', delivered: false }])
    expect(r.observed).toEqual([])
    expect(r.wake.backedOff('p')).toBe(true)
    r.wake.turnEnded('p', false)
    r.poll()
    r.queue('again')
    await vi.advanceTimersByTimeAsync(WAKE.settleMs * 2)
    expect(r.replies.filter((x) => x.release)).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(WAKE.failedBackoffMs) // its poll was answered "again" meanwhile
    r.poll()
    expect(r.replies.at(-1)).toMatchObject({ release: true })
  })

  it('r2 F3: a Stop is never a receipt — only the transcript entry the model saw (no path: no receipt, messages go back)', async () => {
    const r = rig()
    r.wake.turnEnded('p', false)
    r.poll('p', { event: 'Stop' }) // no transcript path
    r.queue('x')
    await vi.advanceTimersByTimeAsync(WAKE.settleMs)
    expect(r.wake.inFlight('p')).toBe(false) // r3 G3: a wake that could never be confirmed is not sent on its own …
    expect(r.wake.forceWake('p')).toBe(true) // … only by the human's Deliver now
    expect(r.wake.inFlight('p')).toBe(true)
    r.wake.turnEnded('p', true)
    r.wake.turnEnded('p', false)
    expect(r.settled).toEqual([])
    await vi.advanceTimersByTimeAsync(WAKE.receiptMs)
    expect(r.settled).toEqual([{ pane: 'p', delivered: false }])
  })

  // The verifier's unit RED (verifier/verify277.unit.test.ts, UNIT-misreceipt.txt), kept as a regression.
  it('r2 F3 (verifier): a release that never reached the model is NOT credited by the human turn\'s stop_hook_active Stop', async () => {
    const r = rig()
    r.wake.turnEnded('p', false)
    r.poll()
    r.queue('M1')
    await vi.advanceTimersByTimeAsync(WAKE.settleMs + 10)
    expect(r.replies.at(-1)?.release).toBe(true)
    r.wake.turnStarted('p') // the human's Enter at the same moment
    await vi.advanceTimersByTimeAsync(5_000)
    r.wake.turnEnded('p', true) // that turn's Stop handed over M2 / the reminder
    await vi.advanceTimersByTimeAsync(3_000)
    r.wake.turnEnded('p', false) // its stop_hook_active follow-up Stop
    await vi.advanceTimersByTimeAsync(WAKE.receiptMs)
    expect(r.settled).toEqual([{ pane: 'p', delivered: false }]) // M1 goes back; it is not counted delivered
  })

  it('r2 F2: each missed receipt doubles the wait before the next wake on its own (60 s, 120 s …, at most 10 min); a receipt resets it', async () => {
    const r = rig()
    const miss = async () => {
      r.wake.turnEnded('p', false)
      r.poll()
      r.queue('m')
      await vi.advanceTimersByTimeAsync(WAKE.settleMs)
      expect(r.wake.inFlight('p')).toBe(true)
      await vi.advanceTimersByTimeAsync(WAKE.receiptMs)
    }
    await miss()
    expect(r.wake.backedOff('p')).toBe(true)
    await vi.advanceTimersByTimeAsync(WAKE.failedBackoffMs)
    expect(r.wake.backedOff('p')).toBe(false)
    await miss()
    await vi.advanceTimersByTimeAsync(WAKE.failedBackoffMs)
    expect(r.wake.backedOff('p')).toBe(true) // the second miss waits twice as long
    await vi.advanceTimersByTimeAsync(WAKE.failedBackoffMs)
    expect(r.wake.backedOff('p')).toBe(false)
    r.wake.turnEnded('p', false)
    r.poll()
    r.queue('ok')
    await vi.advanceTimersByTimeAsync(WAKE.settleMs)
    r.transcript.text = `entry ${'TOK'}${3}`
    await vi.advanceTimersByTimeAsync(WAKE.receiptCheckMs)
    expect(r.settled.at(-1)).toEqual({ pane: 'p', delivered: true })
    await miss()
    await vi.advanceTimersByTimeAsync(WAKE.failedBackoffMs)
    expect(r.wake.backedOff('p')).toBe(false) // back to 60 s
  })

  it('r2 F2: Deliver now (forceWake) releases through the live poll even mid-turn and past a backoff; without a poll it cannot', async () => {
    const r = rig()
    r.wake.turnEnded('p', false)
    r.wake.turnStarted('p') // busy
    expect(r.wake.forceWake('p')).toBe(false) // no poll yet
    const p = r.poll()
    r.queue('now please')
    expect(r.wake.kick('p')).toBe(false) // never on its own into a running turn
    expect(r.wake.forceWake('p')).toBe(true)
    expect(p.mine[0]).toMatchObject({ release: true })
    expect(r.wake.inFlight('p')).toBe(true)
    await vi.advanceTimersByTimeAsync(WAKE.receiptMs)
    expect(r.settled).toEqual([{ pane: 'p', delivered: false }]) // the receipt still decides
  })

  it('idle evidence from the poll itself: Claude\'s idle_prompt, or a RESUMED session; a fresh startup is not (its brief is typed)', async () => {
    const r = rig()
    r.poll('a', { event: 'Notification', notificationType: 'idle_prompt' })
    r.poll('b', { event: 'SessionStart', source: 'resume' })
    r.poll('c', { event: 'SessionStart', source: 'startup' })
    r.poll('d', { event: 'Notification', notificationType: 'permission_prompt' })
    expect(['a', 'b', 'c', 'd'].map((x) => r.wake.isIdle(x))).toEqual([true, true, false, false])
    expect(['a', 'b', 'c', 'd'].map((x) => r.wake.live(x))).toEqual([true, true, true, true])
  })

  it('a Stop that continues the turn (messages handed over, or a reminder) is not idle', () => {
    const r = rig()
    r.wake.turnEnded('p', true)
    expect(r.wake.isIdle('p')).toBe(false)
    r.wake.turnEnded('p', false)
    expect(r.wake.isIdle('p')).toBe(true)
  })

  it('drop answers the poll and forgets the pane', () => {
    const r = rig()
    const p = r.poll()
    r.wake.drop('p')
    expect(p.mine).toEqual([{ release: false }])
    expect(r.wake.live('p')).toBe(false)
  })

  describe('r2 F1: a pane is bound to its own Claude session', () => {
    const origin = (sessionId: string | undefined, event: string, extra: Partial<HookOrigin> = {}): HookOrigin => ({ sessionId, event, ...extra })

    it('the first session binds; another session\'s hooks are foreign; a hook without a session id never counts', () => {
      const r = rig()
      expect(r.wake.own('p', origin('S1', 'SessionStart', { claudePid: 100, verdict: 'own' }))).toBe(true)
      expect(r.wake.session('p')).toBe('S1')
      expect(r.wake.own('p', origin('S1', 'Stop'))).toBe(true)
      expect(r.wake.own('p', origin('N1', 'Stop'))).toBe(false)
      expect(r.wake.own('p', origin('N1', 'SessionStart'))).toBe(false) // the verifier's forged poll: no pid, no proof
      expect(r.wake.own('p', origin(undefined, 'Stop'))).toBe(false)
      expect(r.wake.session('p')).toBe('S1')
    })

    it('a nested Claude never takes the pane, even at its SessionStart while the pane is idle', () => {
      const r = rig()
      r.wake.own('p', origin('S1', 'SessionStart', { claudePid: 100, verdict: 'own' }))
      r.wake.turnEnded('p', false)
      expect(r.wake.own('p', origin('N1', 'SessionStart', { claudePid: 200, verdict: 'nested' }))).toBe(false)
      expect(r.wake.own('p', origin('N1', 'SessionStart', { claudePid: 200 }))).toBe(false) // not looked at yet
      expect(r.wake.session('p')).toBe('S1')
    })

    it('r3 G1: /clear, /resume or /compact (same Claude process) moves the pane only at its SessionStart with that source; a restarted Claude needs the verdict', () => {
      const r = rig()
      r.wake.own('p', origin('S1', 'SessionStart', { claudePid: 100, verdict: 'own' }))
      // A pid match alone never moves it: any process the agent runs inherits CLAUDE_PID.
      expect(r.wake.own('p', origin('S2', 'Stop', { claudePid: 100 }))).toBe(false)
      expect(r.wake.own('p', origin('S2', 'UserPromptSubmit', { claudePid: 100, verdict: 'own' }))).toBe(false)
      expect(r.wake.own('p', origin('S2', 'SessionStart', { claudePid: 100 }))).toBe(false) // no source
      expect(r.wake.own('p', origin('S2', 'SessionStart', { claudePid: 100, source: 'startup' }))).toBe(false)
      expect(r.wake.session('p')).toBe('S1')
      for (const [sid, source] of [['S2', 'clear'], ['S3', 'resume'], ['S4', 'compact']]) {
        expect(r.wake.own('p', origin(sid, 'SessionStart', { claudePid: 100, source }))).toBe(true)
        expect(r.wake.session('p')).toBe(sid)
      }
      expect(r.wake.own('p', origin('S5', 'SessionStart', { claudePid: 300, source: 'startup' }))).toBe(false)
      expect(r.wake.own('p', origin('S5', 'Stop', { claudePid: 300, verdict: 'own' }))).toBe(false) // a restart starts with SessionStart
      expect(r.wake.own('p', origin('S5', 'SessionStart', { claudePid: 300, source: 'startup', verdict: 'own' }))).toBe(true)
    })

    it('a pane with no session yet binds the first hook that carries no pid (none was measured without one)', () => {
      const r = rig()
      expect(r.wake.own('p', origin('S1', 'Stop'))).toBe(true)
      expect(r.wake.own('q', origin('S1', 'Stop', { claudePid: 100 }))).toBe(false) // a pid: looked at first
    })

    it('r3 G1: a session change keeps the pane live and the old poll until the new session\'s own poll; it reads as a turn (no wake on its own), never as "no hooks"', async () => {
      const r = rig()
      r.wake.own('p', origin('S1', 'SessionStart', { claudePid: 100, verdict: 'own' }))
      r.wake.turnEnded('p', false)
      const old = r.poll('p', { event: 'Stop', sessionId: 'S1', transcriptPath: '/t/s1.jsonl' })
      expect(r.wake.own('p', origin('S2', 'SessionStart', { claudePid: 100, source: 'clear' }))).toBe(true)
      expect(old.mine).toEqual([]) // kept …
      expect(r.wake.hasPoll('p')).toBe(true)
      expect(r.wake.live('p')).toBe(true)
      expect(r.wake.isIdle('p')).toBe(false)
      expect(r.wake.turnAt('p')).toBeDefined() // the route reads "boundary", never null (typed)
      r.queue('m')
      await vi.advanceTimersByTimeAsync(WAKE.settleMs * 2)
      expect(old.mine).toEqual([]) // nothing released to the old session's poll
      const fresh = r.poll('p', { event: 'SessionStart', source: 'clear', sessionId: 'S2', claudePid: 100, transcriptPath: '/t/s2.jsonl' })
      expect(old.mine).toEqual([{ release: false }]) // … until the new session's own poll arrives
      expect(fresh.mine).toEqual([])
      r.wake.turnEnded('p', false) // the new session shows idle: now it may be woken
      await vi.advanceTimersByTimeAsync(WAKE.settleMs)
      expect(fresh.mine[0]).toMatchObject({ release: true })
    })

    it('r3 G1: a false same-process claim is undone when the replaced session runs a turn again', () => {
      const r = rig()
      r.wake.own('p', origin('REAL', 'SessionStart', { claudePid: 4242, verdict: 'own' }))
      expect(r.wake.own('p', origin('FORGED', 'SessionStart', { claudePid: 4242, source: 'clear' }))).toBe(true) // indistinguishable here
      expect(r.wake.own('p', origin('REAL', 'PostToolUse', { claudePid: 4242 }))).toBe(true) // the real session is still alive
      expect(r.wake.session('p')).toBe('REAL')
      // A genuine /clear: the cleared session never speaks again, so the new one keeps the pane.
      expect(r.wake.own('p', origin('S2', 'SessionStart', { claudePid: 4242, source: 'clear' }))).toBe(true)
      expect(r.wake.own('p', origin('S2', 'Stop', { claudePid: 4242 }))).toBe(true)
    })

    it('r4 H1(b): every session this process was bound to takes the pane back at its next turn, however many claims came first', () => {
      const r = rig()
      r.wake.own('p', origin('REAL', 'SessionStart', { claudePid: 4242, verdict: 'own' }))
      for (const f of ['F1', 'F2', 'F3']) expect(r.wake.own('p', origin(f, 'SessionStart', { claudePid: 4242, source: 'clear' }))).toBe(true)
      expect(r.wake.session('p')).toBe('F3')
      for (const ev of ['UserPromptSubmit', 'PostToolUse', 'Stop']) {
        r.wake.own('p', origin('F2', 'SessionStart', { claudePid: 4242, source: 'clear' })) // a claim again
        expect(r.wake.own('p', origin('REAL', ev, { claudePid: 4242 })), ev).toBe(true)
        expect(r.wake.session('p')).toBe('REAL')
      }
      // A session of this process that was never bound here (a nested pid aside) is still refused.
      expect(r.wake.own('p', origin('OTHER', 'PostToolUse', { claudePid: 4242 }))).toBe(false)
      // Claims are indistinguishable: a claimant's own turn hook takes it back too (the accepted limit), never typed.
      expect(r.wake.own('p', origin('F1', 'PostToolUse', { claudePid: 4242 }))).toBe(true)
    })

    it('r4 H2: a poll never takes a pane back (the poll script re-posts its original body after `again` or a retry); only a turn does', () => {
      const r = rig()
      r.wake.own('p', origin('OLD', 'SessionStart', { claudePid: 4242, verdict: 'own' }))
      expect(r.wake.own('p', origin('NEW', 'SessionStart', { claudePid: 4242, source: 'clear' }))).toBe(true)
      for (const ev of ['Stop', 'SessionStart', 'Notification', 'PostToolUse']) {
        expect(r.wake.own('p', origin('OLD', ev, { claudePid: 4242, poll: true })), ev).toBe(false)
        expect(r.wake.session('p')).toBe('NEW')
      }
      expect(r.wake.own('p', origin('OLD', 'Notification', { claudePid: 4242 }))).toBe(false) // not a turn
      expect(r.wake.session('p')).toBe('NEW')
    })

    it('r4 H1(b): the sessions are per process: a new Claude process starts over, and its pid is the one recorded', () => {
      const r = rig()
      r.wake.own('p', origin('S1', 'SessionStart', { claudePid: 100, verdict: 'own' }))
      r.wake.own('p', origin('S2', 'SessionStart', { claudePid: 100, source: 'clear' }))
      expect(r.wake.own('p', origin('R1', 'SessionStart', { claudePid: 200, verdict: 'own' }))).toBe(true) // Claude restarted
      expect(r.wake.claudePid('p')).toBe(200)
      expect(r.wake.own('p', origin('S1', 'Stop', { claudePid: 100 }))).toBe(false) // the old process: never again
      expect(r.wake.own('p', origin('S1', 'Stop', { claudePid: 200 }))).toBe(false) // nor its session under the new pid
      expect(r.wake.session('p')).toBe('R1')
    })

    it('r3 G1: a wake in flight at a session change goes back to the inbox without counting as a miss', async () => {
      const r = rig()
      r.wake.own('p', origin('S1', 'SessionStart', { claudePid: 100, verdict: 'own' }))
      r.wake.turnEnded('p', false)
      r.poll('p', { event: 'Stop', sessionId: 'S1', transcriptPath: '/t/s1.jsonl' })
      r.queue('m')
      await vi.advanceTimersByTimeAsync(WAKE.settleMs)
      expect(r.wake.inFlight('p')).toBe(true)
      r.wake.own('p', origin('S2', 'SessionStart', { claudePid: 100, source: 'clear' }))
      expect(r.settled).toEqual([{ pane: 'p', delivered: false }])
      expect(r.wake.backedOff('p')).toBe(false)
    })
  })

  // The verifier's r2 unit RED (verifier-r2/harness/verify277.unit.test.ts, UNIT-samepid-RED.txt), kept as a regression.
  describe('277 r2 verifier: a same-pid claim from a new session (any process the agent runs inherits CLAUDE_PID)', () => {
    it('does not rebind the pane, evict its poll, or forget that it is idle', () => {
      const r = rig()
      const replies: WakeReply[] = []
      expect(r.wake.own('p', { sessionId: 'REAL', claudePid: 4242, event: 'SessionStart', verdict: 'own' })).toBe(true)
      r.wake.turnEnded('p', false)
      r.wake.poll('p', { sessionId: 'REAL', claudePid: 4242, event: 'Stop', transcriptPath: '/x/t.jsonl' }, (x) => replies.push(x))
      // A forged POST from inside the pane: random session id, the pane Claude's pid (inherited env), SessionStart.
      const accepted = r.wake.own('p', { sessionId: 'FORGED', claudePid: 4242, event: 'SessionStart' })
      expect.soft(accepted, 'forged session accepted as the pane\'s own').toBe(false)
      expect.soft(r.wake.session('p')).toBe('REAL')
      expect.soft(replies, 'real poll evicted').toEqual([])
      expect.soft(r.wake.isIdle('p'), 'idle evidence wiped (route falls back to typing)').toBe(true)
    })
  })

  describe('r3 G3: a receipt that cannot be read never repeats a message without end', () => {
    it('the receipt is looked for from the transcript size recorded at the release', async () => {
      const r = rig()
      r.transcript.text = 'x'.repeat(1234)
      r.wake.turnEnded('p', false)
      r.poll()
      r.queue('m')
      await vi.advanceTimersByTimeAsync(WAKE.settleMs + WAKE.receiptCheckMs)
      expect(r.marks.at(-1)).toEqual({ path: '/t/s.jsonl', from: 1234 })
    })

    it(`after WAKE.maxMisses misses in a row the pane is not woken on its own any more; Deliver now still is; a receipt re-arms it`, async () => {
      const r = rig()
      for (let i = 0; i < WAKE.maxMisses; i++) {
        r.wake.turnEnded('p', false)
        r.poll()
        r.queue('m')
        await vi.advanceTimersByTimeAsync(WAKE.settleMs)
        expect(r.wake.inFlight('p')).toBe(true)
        await vi.advanceTimersByTimeAsync(WAKE.receiptMs + WAKE.failedBackoffMaxMs)
      }
      expect(r.settled.filter((x) => !x.delivered)).toHaveLength(WAKE.maxMisses)
      r.wake.turnEnded('p', false)
      r.poll()
      r.queue('m')
      await vi.advanceTimersByTimeAsync(WAKE.settleMs + WAKE.failedBackoffMaxMs)
      r.poll() // the earlier one was answered "again" meanwhile
      await vi.advanceTimersByTimeAsync(WAKE.settleMs)
      expect(r.wake.backedOff('p')).toBe(false)
      expect(r.wake.wakeable('p')).toBe(false)
      expect(r.wake.inFlight('p')).toBe(false) // no 4th wake on its own
      expect(r.wake.forceWake('p')).toBe(true) // the human's click still goes
      r.transcript.text += ` TOK${WAKE.maxMisses + 1}`
      await vi.advanceTimersByTimeAsync(WAKE.receiptCheckMs)
      expect(r.settled.at(-1)).toEqual({ pane: 'p', delivered: true })
      r.poll()
      expect(r.wake.wakeable('p')).toBe(true)
    })
  })
})
