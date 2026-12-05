import { QUEUED_FOR_SLOT } from '../draft-inbox'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { BRIEF_DELIVERY, briefNeverShown, composerShowsOnlyPaste, deliverBrief, pastedLineCount, type BriefDeliveryPty } from './brief-delivery'
import type { SubmitConfirmation, TranscriptWatch } from '../queue-input-confirm'

// founder.139: graph node briefs get the queue-input receipt (typed →
// submitted → transcript) and ONE bounded repair. These drive the delivery
// logic over fake ports — a pty that records what was typed and a transcript
// that answers per attempt.

const BRIEF = 'You are Zoe.\n\nImplement the toolbar brief exactly.\n\nDELIVERED: <summary>\nNOT DELIVERED: <what remains>'
const LINES = pastedLineCount(BRIEF)
/** Claude's composer write for a paste, as captured from real scrollback. */
const composerPaste = (n: number, lines = LINES) =>
  `\x1b[H\r\x1b[2C\x1b[48B${lines ? `[Pasted text #${n} +${lines} lines]` : `[Pasted text #${n}]`}\x1b[K\x1b[51;1H`

class FakePty implements BriefDeliveryPty {
  typed: string[] = []
  cleared: number[] = []
  clearAllowed = true
  private taps = new Set<(d: string) => void>()
  /** What each typing attempt does: render output, throw, or report partial. */
  onType: Array<(pty: FakePty) => Promise<{ typed: boolean; submitted: boolean }> | { typed: boolean; submitted: boolean }> = []
  private stamp = 1000

  async typeSubmitWithResult(_id: string, text: string): ReturnType<BriefDeliveryPty['typeSubmitWithResult']> {
    const step = this.onType.shift() ?? (() => ({ typed: true, submitted: true }))
    const r = await step(this)
    if (r.typed) this.typed.push(text)
    return { ...r, typedAt: ++this.stamp }
  }
  tapAgentOutput(_id: string, onData: (d: string) => void) {
    this.taps.add(onData)
    return () => { this.taps.delete(onData) }
  }
  emit(data: string) {
    this.taps.forEach((t) => t(data))
  }
  async clearUnsubmittedPaste(_id: string, typedAt: number) {
    this.cleared.push(typedAt)
    return this.clearAllowed
  }
}

/** A transcript whose confirm() answers come from a script, one per call. */
function transcript(answers: SubmitConfirmation[]): { watch: () => Promise<TranscriptWatch>; confirms: number } {
  const state = { confirms: 0 }
  return {
    get confirms() { return state.confirms },
    watch: async () => ({
      confirm: async () => {
        state.confirms++
        return answers.shift() ?? { status: 'unconfirmed', reason: 'the brief did not appear in the agent transcript in time' }
      },
    }),
  }
}

const unconfirmed: SubmitConfirmation = { status: 'unconfirmed', reason: 'the brief did not appear in the agent transcript in time' }
const confirmed: SubmitConfirmation = { status: 'confirmed', receivedChars: BRIEF.length }
const target = { claudeSessionId: 'conv-1', cwd: '/repo' }

beforeEach(() => {
  BRIEF_DELIVERY.clearSettleMs = 0
})

describe('deliverBrief', () => {
  it('confirms a brief found intact in the transcript, typing it once', async () => {
    const pty = new FakePty()
    const t = transcript([confirmed])
    const d = deliverBrief(pty, { sessionId: 's', text: BRIEF, transcript: target, watch: t.watch })
    await expect(d.typed).resolves.toEqual({ kind: 'typed', submitted: true })
    await expect(d.outcome).resolves.toMatchObject({ status: 'confirmed', attempts: 1 })
    expect(pty.typed).toEqual([BRIEF])
    expect(pty.cleared).toEqual([])
  })

  it('an unconfirmed brief the composer provably holds is cleared safely and re-sent once', async () => {
    const pty = new FakePty()
    pty.onType = [(p) => { p.emit(composerPaste(1)); return { typed: true, submitted: true } }]
    const t = transcript([unconfirmed, unconfirmed, confirmed])
    const d = deliverBrief(pty, { sessionId: 's', text: BRIEF, transcript: target, watch: t.watch })
    const outcome = await d.outcome
    expect(outcome).toMatchObject({ status: 'confirmed', attempts: 2 })
    expect(outcome.detail).toMatch(/cleared from the composer and re-sent once/)
    expect(pty.cleared).toEqual([1001]) // the first typing's own stamp
    expect(pty.typed).toEqual([BRIEF, BRIEF])
  })

  it('re-sends only once: a second unconfirmed attempt is reported, never a third', async () => {
    const pty = new FakePty()
    const paste = (p: FakePty) => { p.emit(composerPaste(1)); return { typed: true, submitted: true } }
    pty.onType = [paste, paste]
    const d = deliverBrief(pty, { sessionId: 's', text: BRIEF, transcript: target, watch: transcript([]).watch })
    await expect(d.outcome).resolves.toMatchObject({ status: 'unconfirmed', attempts: 2, composer: 'holds-brief' })
    expect(pty.typed).toHaveLength(2)
    expect(pty.cleared).toHaveLength(1)
  })

  it('leaves the composer alone when it cannot be shown to hold exactly this brief', async () => {
    // The wrong line count; two pastes; a fragment sharing the line. (Nothing rendered at all is 230's dropped-at-boot
    // case: re-sent once, see below.)
    for (const render of [composerPaste(1, LINES + 3), composerPaste(1) + composerPaste(2), `\r\x1b[2Cgarbled frag[Pasted text #1 +${LINES} lines]\x1b[K`]) {
      const pty = new FakePty()
      pty.onType = [(p) => { p.emit(render); return { typed: true, submitted: true } }]
      const d = deliverBrief(pty, { sessionId: 's', text: BRIEF, transcript: target, watch: transcript([]).watch })
      await expect(d.outcome).resolves.toMatchObject({ status: 'unconfirmed', attempts: 1, composer: 'unknown' })
      expect(pty.cleared).toEqual([])
      expect(pty.typed).toHaveLength(1)
    }
  })

  it('a stale placeholder render followed by post-submit output is not proof: exactly one type, no clear', async () => {
    const pty = new FakePty()
    pty.onType = [(p) => {
      p.emit(composerPaste(1))
      // Claude accepted the Enter: history and a spinner are drawn after the
      // placeholder, but no transcript receipt arrives in the window.
      p.emit('\x1b[?25l\x1b[3A\r\x1b[38;2;153;153;153m> You are Zoe.\x1b[39m\x1b[K\r\n\x1b[38;2;215;119;87m✻\x1b[39m Thinking… (esc to interrupt)\x1b[K')
      return { typed: true, submitted: true }
    }]
    const d = deliverBrief(pty, { sessionId: 's', text: BRIEF, transcript: target, watch: transcript([]).watch })
    await expect(d.outcome).resolves.toMatchObject({ status: 'unconfirmed', attempts: 1, composer: 'unknown' })
    expect(pty.typed).toHaveLength(1)
    expect(pty.cleared).toEqual([])
  })

  it('output that arrives during the last look also withdraws the proof', async () => {
    const pty = new FakePty()
    pty.onType = [(p) => { p.emit(composerPaste(1)); return { typed: true, submitted: true } }]
    const answers: SubmitConfirmation[] = [unconfirmed]
    const watch = async (): Promise<TranscriptWatch> => ({
      confirm: async () => {
        const next = answers.shift()
        if (next) return next
        pty.emit('\r\n✻ Working…\x1b[K') // the late submit renders during the last look
        return unconfirmed
      },
    })
    const d = deliverBrief(pty, { sessionId: 's', text: BRIEF, transcript: target, watch })
    await expect(d.outcome).resolves.toMatchObject({ status: 'unconfirmed', attempts: 1, composer: 'unknown' })
    expect(pty.typed).toHaveLength(1)
    expect(pty.cleared).toEqual([])
  })

  it('does not re-send when pty-manager refuses the clear (e.g. a human typed meanwhile)', async () => {
    const pty = new FakePty()
    pty.clearAllowed = false
    pty.onType = [(p) => { p.emit(composerPaste(3)); return { typed: true, submitted: true } }]
    const d = deliverBrief(pty, { sessionId: 's', text: BRIEF, transcript: target, watch: transcript([]).watch })
    await expect(d.outcome).resolves.toMatchObject({ status: 'unconfirmed', attempts: 1, composer: 'holds-brief' })
    expect(pty.typed).toHaveLength(1)
  })

  it('a receipt that arrives in the last look is not answered with a clear or duplicate', async () => {
    const pty = new FakePty()
    pty.onType = [(p) => { p.emit(composerPaste(1)); return { typed: true, submitted: true } }]
    const d = deliverBrief(pty, { sessionId: 's', text: BRIEF, transcript: target, watch: transcript([unconfirmed, confirmed]).watch })
    await expect(d.outcome).resolves.toMatchObject({ status: 'confirmed', attempts: 1 })
    expect(pty.cleared).toEqual([])
    expect(pty.typed).toHaveLength(1)
  })

  it('a truncated brief the agent submitted is re-sent once without a clear', async () => {
    const pty = new FakePty()
    const t = transcript([{ status: 'mismatch', receivedChars: 20, sentChars: BRIEF.length }, confirmed])
    const d = deliverBrief(pty, { sessionId: 's', text: BRIEF, transcript: target, watch: t.watch })
    await expect(d.outcome).resolves.toMatchObject({ status: 'confirmed', attempts: 2 })
    expect(pty.cleared).toEqual([])
    expect(pty.typed).toEqual([BRIEF, BRIEF])
  })

  it('reports not-ready with nothing typed when the gate never admits the brief', async () => {
    const pty = new FakePty()
    pty.onType = [() => { throw Object.assign(new Error('agent never became ready — input not delivered'), { name: 'AgentNotReadyError' }) }]
    const d = deliverBrief(pty, { sessionId: 's', text: BRIEF, transcript: target, watch: transcript([]).watch })
    await expect(d.typed).resolves.toMatchObject({ kind: 'not-ready' })
    await expect(d.outcome).resolves.toMatchObject({ status: 'not-ready', composer: 'empty' })
    expect(pty.typed).toEqual([])
  })

  it('241: an agent that EXITED is not-ready with nothing typed, and the detail says it exited', async () => {
    const pty = new FakePty()
    pty.onType = [() => { throw Object.assign(new Error('agent has exited — nothing was typed'), { name: 'AgentExitedError' }) }]
    const d = deliverBrief(pty, { sessionId: 's', text: BRIEF, transcript: target, watch: transcript([]).watch })
    await expect(d.typed).resolves.toMatchObject({ kind: 'not-ready', detail: 'agent has exited — nothing was typed' })
    await expect(d.outcome).resolves.toMatchObject({ status: 'not-ready', composer: 'empty' })
    expect(pty.typed).toEqual([])
  })

  it('surfaces an outright typing failure to the caller', async () => {
    const pty = new FakePty()
    pty.onType = [() => { throw new Error('no PTY session s') }]
    const d = deliverBrief(pty, { sessionId: 's', text: BRIEF, transcript: null, watch: transcript([]).watch })
    const typed = await d.typed
    expect(typed.kind).toBe('error')
    await expect(d.outcome).rejects.toThrow(/no PTY session/)
  })

  it('a pane without a transcript (Codex) is unverifiable, not confirmed', async () => {
    const pty = new FakePty()
    const watch = vi.fn()
    const d = deliverBrief(pty, { sessionId: 's', text: BRIEF, transcript: null, watch })
    await expect(d.outcome).resolves.toMatchObject({ status: 'unverifiable' })
    expect(watch).not.toHaveBeenCalled()
  })

  it('an agent that read none of the bytes is unconfirmed with an unknown composer — never re-sent', async () => {
    const pty = new FakePty()
    pty.onType = [() => ({ typed: false, submitted: false })]
    const d = deliverBrief(pty, { sessionId: 's', text: BRIEF, transcript: target, watch: transcript([]).watch })
    await expect(d.typed).resolves.toEqual({ kind: 'not-read' })
    await expect(d.outcome).resolves.toMatchObject({ status: 'unconfirmed', composer: 'unknown', attempts: 1 })
  })
})

describe('composerShowsOnlyPaste', () => {
  it('matches the render captured from a real Claude pane', () => {
    const real = '\x1b[2mSend the FAIL verdict\x1b[22m\r\r\n\r\n\r\n\x1b[2C\x1b[3A\x1b[?25h\x1b(B\x0f\x1b[?25l\x1b[2D\x1b[3B\r\x1b[2C\x1b[3A[Pasted text #2 +154 lines]\x1b[K\r\x1b[2C\x1b[2B'
    expect(composerShowsOnlyPaste(real, 'x\n'.repeat(154) + 'end')).toBe(true)
    expect(composerShowsOnlyPaste(real, 'x\n'.repeat(12) + 'end')).toBe(false)
  })

  it('stays true across invisible repaints and the paste hint, false after any other visible text', () => {
    const render = '\r\x1b[2C\x1b[3A[Pasted text #2 +2 lines]\x1b[K'
    const body = 'a\nb\nc'
    expect(composerShowsOnlyPaste(render + '\r\x1b[2C\x1b[2B\x1b[38;2;153;153;153mpaste again to expand\x1b[39m   \x1b]0;✳ Claude Code\x07\x1b[?25h', body)).toBe(true)
    expect(composerShowsOnlyPaste(render + '\r\n\x1b[2m✻ Thinking…\x1b[22m', body)).toBe(false)
    expect(composerShowsOnlyPaste(render + '\x1b[1A> a b c', body)).toBe(false)
  })

  it('counts a single-line paste as no lines', () => {
    expect(composerShowsOnlyPaste('\r\x1b[2C\x1b[3A[Pasted text #2]\x1b[K', 'a'.repeat(900))).toBe(true)
  })

  it('rejects a placeholder that shares its line with other text', () => {
    expect(composerShowsOnlyPaste('\r\x1b[2Cdraft [Pasted text #1 +4 lines]\x1b[K', 'a\nb\nc\nd\ne')).toBe(false)
    // A diff render that only rewrote the cells after an existing fragment.
    expect(composerShowsOnlyPaste('\r\x1b[15C[Pasted text #1 +4 lines]\x1b[K', 'a\nb\nc\nd\ne')).toBe(false)
  })
})

// 230 (QA-2): run r_muijkpb7_dvkz, node review — the brief was typed ~2 s after Claude launched and dropped during its
// boot: never drawn, never in the transcript. It was reported "unconfirmed" and left alone; nothing re-sent it.
describe('230 · a brief the agent never showed is re-sent once', () => {
  const BOOT = '\x1b[?2004h\x1b[?1049h\x1b[2J\x1b[H\x1b[38;2;215;119;87m✻\x1b[39m Welcome to \x1b[1mClaude Code\x1b[22m\r\n\r\n❯ \x1b[K'
  beforeEach(() => { BRIEF_DELIVERY.confirmTimeoutMs = 5; BRIEF_DELIVERY.lastLookMs = 5; BRIEF_DELIVERY.clearSettleMs = 1 })
  it('dropped at boot (only the boot screen drawn, no receipt): typed again, confirmed on the second attempt, no clear', async () => {
    const pty = new FakePty()
    pty.onType = [(p) => { p.emit(BOOT); return { typed: true, submitted: true } }]
    const t = transcript([unconfirmed, unconfirmed, confirmed])
    const d = deliverBrief(pty, { sessionId: 's', text: BRIEF, transcript: target, watch: t.watch })
    await expect(d.outcome).resolves.toMatchObject({ status: 'confirmed', attempts: 2, detail: expect.stringMatching(/never showed the brief/) })
    expect(pty.typed).toEqual([BRIEF, BRIEF])
    expect(pty.cleared).toEqual([])
  })
  it('never a third time: still no receipt after the re-send is unconfirmed (the runner raises it)', async () => {
    const pty = new FakePty()
    const d = deliverBrief(pty, { sessionId: 's', text: BRIEF, transcript: target, watch: transcript([]).watch })
    await expect(d.outcome).resolves.toMatchObject({ status: 'unconfirmed', attempts: 2 })
    expect(pty.typed).toHaveLength(2)
  })
  it('a brief the agent DID draw (its text, or a placeholder) is not re-sent blind', async () => {
    const pty = new FakePty()
    pty.onType = [(p) => { p.emit('\r\x1b[2C> You are Zoe.\x1b[K\r\n✻ Thinking…'); return { typed: true, submitted: true } }]
    const d = deliverBrief(pty, { sessionId: 's', text: BRIEF, transcript: target, watch: transcript([]).watch })
    await expect(d.outcome).resolves.toMatchObject({ status: 'unconfirmed', attempts: 1 })
    expect(pty.typed).toHaveLength(1)
  })
  it('briefNeverShown: text, wrapped text and placeholders all count as shown; too short a brief proves nothing', () => {
    expect(briefNeverShown('\x1b[2C> You are Zoe.', BRIEF)).toBe(false)
    expect(briefNeverShown('│ > You are\x1b[K\r\n│   Zoe.', BRIEF)).toBe(false)
    expect(briefNeverShown(composerPaste(1), BRIEF)).toBe(false)
    expect(briefNeverShown('✻ Welcome to Claude Code', BRIEF)).toBe(true)
    expect(briefNeverShown('', 'ok')).toBe(false)
  })
})

it('258: Codex owns Enter recovery; the graph must never retype an unaccepted or busy brief', async () => {
  for (const extra of [{reason:'brief not taken' as const}, {queuedForAgent:true}]) {
    const pty = new FakePty()
    pty.onType = [() => ({typed:true,submitted:false,...extra})]
    const t = transcript([unconfirmed, unconfirmed, confirmed])
    const d = deliverBrief(pty, {sessionId:'s',text:BRIEF,transcript:{codexSessionId:'conv'},watch:t.watch})
    expect(await d.outcome).toMatchObject({status:'unconfirmed',attempts:1})
    expect(pty.typed).toEqual([BRIEF])
    expect(pty.cleared).toEqual([])
  }
})

describe('518 · a brief the inbox handed over through the agent hook', () => {
  // BirdBite 28 Oct 02:48Z / 02:49Z: a verifier's re-brief and a producer's retry reached busy agents as hook context
  // (nothing typed). The receipt read "the agent did not read the brief; its bytes may still be queued", and the run
  // raised two false "brief not confirmed" issues.
  it('counts as delivered and confirmed by the hook, never as an unread paste', async () => {
    const pty = new FakePty()
    pty.onType = [() => ({ typed: false, submitted: false, method: 'hook', boundary: 'PostToolUse' }) as never]
    const t = transcript([])
    const d = deliverBrief(pty, { sessionId: 's', text: BRIEF, transcript: target, watch: t.watch })
    await expect(d.typed).resolves.toEqual({ kind: 'typed', submitted: true })
    await expect(d.outcome).resolves.toMatchObject({ status: 'confirmed', attempts: 1, detail: expect.stringMatching(/hook \(PostToolUse\)/) })
    expect(t.confirms).toBe(0)
  })
})


describe('561a budget admission', () => {
  it('waits on AgentQueuedError and types once when a slot opens', async () => {
    vi.useFakeTimers()
    try {
      const pty = new FakePty()
      pty.onType = [() => { throw Object.assign(new Error('live-agent budget full'), { name: 'AgentQueuedError' }) }]
      const parked = vi.fn()
      const d = deliverBrief(pty, { sessionId: 's', text: BRIEF, watch: transcript([]).watch, onParked: parked, slotWaitMs: BRIEF_DELIVERY.slotWaitMs })
      const outcome = d.outcome.catch(e => e)
      await vi.advanceTimersByTimeAsync(1)
      expect(parked).toHaveBeenCalled()
      expect(pty.typed).toEqual([])
      await vi.advanceTimersByTimeAsync(5_000)
      expect(await d.typed).toEqual({ kind: 'typed', submitted: true })
      expect(await outcome).toMatchObject({ status: 'unverifiable' })
      expect(pty.typed).toEqual([BRIEF])
    } finally { vi.useRealTimers() }
  })
})

it.each([undefined, 60_000])('561a: budget deadline fails plainly (%s)', async slotWaitMs => {
  vi.useFakeTimers()
  try {
    const pty = new FakePty()
    vi.spyOn(pty, 'typeSubmitWithResult').mockRejectedValue(Object.assign(new Error('budget full'), { name: 'AgentQueuedError' }))
    const d = deliverBrief(pty, { sessionId: 's', text: BRIEF, watch: transcript([]).watch, slotWaitMs: slotWaitMs ?? BRIEF_DELIVERY.slotWaitMs })
    const error = d.outcome.catch(e => e)
    const ms = slotWaitMs ?? 30 * 60_000
    await vi.advanceTimersByTimeAsync(ms - 1)
    let ended = false
    void d.typed.then(() => { ended = true })
    await Promise.resolve()
    expect(ended).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect((await error).message).toBe(`no agent slot for ${ms / 60_000} min`)
    expect(await d.typed).toMatchObject({ kind: 'error' })
    expect(pty.typed).toEqual([])
  } finally { vi.useRealTimers() }
})

it('571: a held pane parks the brief in its inbox: the slot deadline runs from that park and withdraws it there', async () => {
  vi.useFakeTimers()
  try {
    const pty = new FakePty()
    type Inbox = { stillWanted?: () => boolean; onParked?: (reason: string) => void }
    vi.spyOn(pty, 'typeSubmitWithResult').mockImplementation(((_id: string, _text: string, _from: unknown, inbox?: Inbox) => {
      inbox?.onParked?.(QUEUED_FOR_SLOT)
      return new Promise((resolve) => {
        const poll = setInterval(() => {
          if (inbox?.stillWanted?.() === false) { clearInterval(poll); resolve({ typed: false, submitted: false, method: 'raw', withdrawn: true }) }
        }, 1_000)
      })
    }) as never)
    const parked = vi.fn()
    const d = deliverBrief(pty, { sessionId: 's', text: BRIEF, watch: transcript([]).watch, onParked: parked, slotWaitMs: 60_000 })
    const error = d.outcome.catch(e => e)
    await vi.advanceTimersByTimeAsync(1)
    expect(parked).toHaveBeenCalledWith('waiting for an agent slot')
    await vi.advanceTimersByTimeAsync(61_000)
    expect((await error).message).toBe('no agent slot for 1 min')
    expect(pty.typed).toEqual([])
  } finally { vi.useRealTimers() }
})

it('561a: cancelling a budget wait never types the stale brief', async () => {
  vi.useFakeTimers()
  try {
    const pty = new FakePty()
    pty.onType = [() => { throw Object.assign(new Error('budget full'), { name: 'AgentQueuedError' }) }]
    let wanted = true
    const d = deliverBrief(pty, { sessionId: 's', text: BRIEF, watch: transcript([]).watch, stillWanted: () => wanted, slotWaitMs: BRIEF_DELIVERY.slotWaitMs })
    await vi.advanceTimersByTimeAsync(1)
    wanted = false
    await vi.advanceTimersByTimeAsync(5_000)
    expect(await d.typed).toMatchObject({ kind: 'withdrawn' })
    await d.outcome
    expect(pty.typed).toEqual([])
  } finally { vi.useRealTimers() }
})

it('561a: expiry withdraws a retry still waiting in the inbox', async () => {
  vi.useFakeTimers()
  try {
    const pty = new FakePty()
    let guard: (() => boolean) | undefined
    vi.spyOn(pty, 'typeSubmitWithResult')
      .mockRejectedValueOnce(Object.assign(new Error('budget full'), { name: 'AgentQueuedError' }))
      .mockImplementation((...args) => {
        guard = (args as unknown as Parameters<BriefDeliveryPty['typeSubmitWithResult']>)[3]?.stillWanted
        return new Promise(resolve => {
          setTimeout(() => resolve({ typed: false, submitted: false, withdrawn: !guard?.() }), 55_000)
        })
      })
    const d = deliverBrief(pty, { sessionId: 's', text: BRIEF, watch: transcript([]).watch, slotWaitMs: 60_000 })
    const error = d.outcome.catch(e => e)
    await vi.advanceTimersByTimeAsync(5_001)
    expect(guard?.()).toBe(true)
    await vi.advanceTimersByTimeAsync(55_000)
    expect((await error).message).toBe('no agent slot for 1 min')
    expect(guard?.()).toBe(false)
  } finally { vi.useRealTimers() }
})

it('561a: callers without a slot deadline keep their own queue-error policy', async () => {
  const pty = new FakePty()
  const error = Object.assign(new Error('budget full'), { name: 'AgentQueuedError' })
  const submit = vi.spyOn(pty, 'typeSubmitWithResult').mockRejectedValue(error)
  const d = deliverBrief(pty, { sessionId: 's', text: BRIEF, watch: transcript([]).watch })
  await expect(d.outcome).rejects.toBe(error)
  expect(await d.typed).toEqual({ kind: 'error', error })
  expect(submit).toHaveBeenCalledTimes(1)
})
