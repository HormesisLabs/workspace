import { describe, expect, it, vi } from 'vitest'
import { deliverJudgeReply, judgeReplySource, type InboxHandleLike, type ReplyPort } from './judge-reply'
import { formatJudgeLine, type JudgeCard } from '../../shared/judge'
import { DraftInbox, type InboxDeliveryResult, type InboxPort, type QuickHold } from './draft-inbox'

/**
 * The reply path's one rule (R1): a `[judge]` line goes through the pane's
 * draft-safe inbox and nowhere else, exactly once per card. The decision is
 * already stored before any of this runs.
 *
 * The second half runs the REAL DraftInbox with a fake port, so the "draft
 * appears between the check and the write" case is the inbox's own guard,
 * not a re-implementation here.
 */

const card = (over: Partial<JudgeCard> = {}): JudgeCard => ({
  id: 'c1', key: 'export-menu', version: 2, supersedes: 'c0', supersededBy: null,
  title: 'Export menu', question: 'Approve?', artifacts: [], choices: { approve: true, reject: true, pick: [] },
  commentRequired: false, blocking: false, expiresAt: null, createdAt: 't0',
  provenance: { paneId: 'pane-1', sessionId: 's1', tabId: 't1', agentName: 'Ada', provider: 'claude', group: null, projectId: 'p', projectName: 'P', runId: null, nodeId: null, cwd: null, git: null },
  state: 'rejected', decision: { choice: 'reject', comment: 'old one looks better', decidedAt: 't1', source: 'viewer' },
  delivery: { state: 'none' }, viewedAt: null, audit: [], ...over,
})

function handle(parked: boolean, result: Promise<InboxHandleLike['delivery'] extends Promise<infer R> ? R : never>): InboxHandleLike {
  return { itemId: 'inbox-1', decided: Promise.resolve({ parked, reason: parked ? 'someone has typed in this pane' : undefined, waiting: 0 }), delivery: result }
}

function port(over: Partial<ReplyPort> = {}): ReplyPort & { marks: Array<[string, string, string | undefined]> } {
  const marks: Array<[string, string, string | undefined]> = []
  return {
    paneFor: () => ({ sessionId: 's1', kind: 'claude' }),
    queue: vi.fn(() => handle(false, Promise.resolve({ typed: true, submitted: true, method: 'bracketed-paste' as const }))),
    mark: (id, state, detail) => { marks.push([id, state, detail]) },
    inflight: new Set(),
    marks,
    ...over,
  }
}

describe('formatJudgeLine', () => {
  it('is one structured line that names the ack call and the verify call', () => {
    const line = formatJudgeLine(card())
    expect(line).toBe('[judge] card=c1 key=export-menu v=2 decision=reject comment="old one looks better" title="Export menu" — decided by the human in the Workspace judge viewer; verify with workspace.judge.get and acknowledge with workspace.judge.ack({cardId: "c1"})')
    expect(line.includes('\n')).toBe(false)
  })
  it('quotes a pick label, and spells expired and superseded', () => {
    expect(formatJudgeLine(card({ state: 'picked', decision: { choice: 'pick', pick: 'B with spaces', decidedAt: 't', source: 'viewer' } }))).toContain('decision=pick pick="B with spaces"')
    expect(formatJudgeLine(card({ state: 'expired', decision: null }))).toContain('decision=expired')
    expect(formatJudgeLine(card({ state: 'superseded', decision: null }))).toContain('decision=superseded')
  })
  it('the sender names the server-side check', () => {
    expect(judgeReplySource(card())).toContain('workspace.judge.get')
  })
})

describe('deliverJudgeReply: a permission card (193)', () => {
  // The asking pane is sitting on a native permission dialog. Typing the
  // [judge] line into it would answer the DIALOG ("1"/"3"/Enter), not the agent.
  it('never queues anything into the pane: the decision went back through the hook', async () => {
    const p = port()
    const out = await deliverJudgeReply(card({ answerChannel: 'permission-hook', state: 'approved', decision: { choice: 'approve', decidedAt: 't', source: 'viewer' } }), p)
    expect(out).toEqual({ state: 'hook' })
    expect(p.queue).not.toHaveBeenCalled()
    expect(p.marks).toEqual([['c1', 'hook', 'answered through the permission hook']])
  })
  it('an expired permission card is not typed either', async () => {
    const p = port()
    await deliverJudgeReply(card({ answerChannel: 'permission-hook', state: 'expired', decision: null }), p)
    expect(p.queue).not.toHaveBeenCalled()
    expect(p.marks[0][2]).toContain("the prompt stays in the agent's pane")
  })
})

describe('deliverJudgeReply (inbox contract)', () => {
  it('submits the line to the pane inbox once and records inbox → typed', async () => {
    const p = port()
    const out = await deliverJudgeReply(card(), p)
    expect(out).toEqual({ state: 'typed' })
    expect(p.queue).toHaveBeenCalledTimes(1)
    expect((p.queue as ReturnType<typeof vi.fn>).mock.calls[0][0]).toBe('s1')
    expect((p.queue as ReturnType<typeof vi.fn>).mock.calls[0][1]).toBe(formatJudgeLine(card()))
    await new Promise(r => setTimeout(r, 0))
    expect(p.marks.map(m => m[1])).toEqual(['inbox', 'typed'])
    expect(p.inflight.size).toBe(0)
  })
  it('a touched composer parks in the inbox: nothing typed, the card says so, and the hook hand-over marks hook', async () => {
    let settle!: (r: InboxDeliveryResult) => void
    const p = port({ queue: vi.fn(() => handle(true, new Promise<InboxDeliveryResult>(r => { settle = r }))) })
    const out = await deliverJudgeReply(card(), p)
    expect(out).toEqual({ state: 'inbox', reason: 'someone has typed in this pane' })
    expect(p.marks.at(-1)?.[1]).toBe('inbox')
    expect(p.marks.at(-1)?.[2]).toContain('hook boundary')
    expect(p.inflight.has('c1')).toBe(true)
    settle({ typed: false, submitted: false, method: 'hook' })
    await new Promise(r => setTimeout(r, 0))
    expect(p.marks.at(-1)?.[1]).toBe('hook')
    expect(p.inflight.size).toBe(0)
  })
  it('never submits twice: in-flight and delivered cards are skipped', async () => {
    const p = port()
    p.inflight.add('c1')
    expect(await deliverJudgeReply(card(), p)).toEqual({ state: 'skipped', reason: 'in-flight' })
    p.inflight.clear()
    expect(await deliverJudgeReply(card({ delivery: { state: 'typed' } }), p)).toEqual({ state: 'skipped', reason: 'delivered' })
    expect(await deliverJudgeReply(card({ delivery: { state: 'hook' } }), p)).toEqual({ state: 'skipped', reason: 'delivered' })
    expect(p.queue).not.toHaveBeenCalled()
  })
  it('a pane that is gone parks on the card without touching the inbox', async () => {
    const p = port({ paneFor: () => null })
    expect(await deliverJudgeReply(card(), p)).toEqual({ state: 'parked', reason: 'pane-gone' })
    expect(p.queue).not.toHaveBeenCalled()
    expect(p.marks[0][1]).toBe('parked')
  })
  it('an undeliverable item (pane closed while waiting) parks with the inbox\'s reason', async () => {
    const p = port({ queue: vi.fn((_s: string, _t: string, meta: { onUndeliverable: (r: string) => Promise<void> }) => {
      const h = handle(true, Promise.reject(new Error('pane closed — not delivered')))
      h.delivery.catch(() => {})
      void meta.onUndeliverable('pane closed before the message could be delivered')
      return h
    }) })
    await deliverJudgeReply(card(), p)
    await new Promise(r => setTimeout(r, 0))
    expect(p.marks.some(m => m[1] === 'parked' && m[2]?.includes('pane closed'))).toBe(true)
    expect(p.inflight.size).toBe(0)
  })
  it('a Codex pane says there is no hook channel', async () => {
    const p = port({ paneFor: () => ({ sessionId: 's1', kind: 'codex' }), queue: vi.fn(() => handle(true, new Promise(() => {}))) })
    await deliverJudgeReply(card(), p)
    expect(p.marks.at(-1)?.[2]).toContain('Codex has no hook channel')
  })
})

describe('deliverJudgeReply through the real DraftInbox', () => {
  function realInbox(opts: { touched: () => boolean }) {
    const typed: string[] = []
    const port: InboxPort = {
      exists: () => true,
      quickHold: (): QuickHold => opts.touched() ? { hold: true, reason: 'someone has typed in this pane', draft: true } : { hold: false },
      deliver: async (_id, text, guard) => {
        // The readiness wait, then pty-manager's last-moment guard: a key
        // after requestedAt types nothing.
        await new Promise(r => setTimeout(r, 1))
        if (opts.touched()) return { typed: false, submitted: false, method: 'raw', heldForHuman: true }
        void guard
        typed.push(text)
        return { typed: true, submitted: true, method: 'bracketed-paste', typedAt: Date.now() }
      },
    }
    const inbox = new DraftInbox(port)
    return { inbox, typed }
  }

  it('types into an untouched composer', async () => {
    const { inbox, typed } = realInbox({ touched: () => false })
    const p = port({ queue: (s, t, meta) => inbox.submit(s, t, meta) })
    const out = await deliverJudgeReply(card(), p)
    expect(out).toEqual({ state: 'typed' })
    await new Promise(r => setTimeout(r, 5))
    expect(typed).toEqual([formatJudgeLine(card())])
    inbox.dispose()
  })
  it('a draft that appears after the check and before the write types NOTHING; the hook takes it later, once', async () => {
    let touched = false
    const { inbox, typed } = realInbox({ touched: () => touched })
    const p = port({ queue: (s, t, meta) => inbox.submit(s, t, meta) })
    // Clear at submit time…
    const pending = deliverJudgeReply(card(), p)
    // …and the founder presses a key before the bytes go out.
    touched = true
    const out = await pending
    expect(out.state).toBe('typed') // the inbox decided "clear" at submit time
    await new Promise(r => setTimeout(r, 5))
    expect(typed).toEqual([]) // the last-moment guard held it
    expect(p.marks.at(-1)?.[1]).toBe('inbox')
    expect(inbox.waiting('s1').length).toBe(1)
    // The agent's own top-level hook takes it; a subagent's would not (pty-manager gates that).
    const taken = inbox.takeForHook('s1', 'PostToolUse', 'h1')
    expect(taken.map(i => i.text)).toEqual([formatJudgeLine(card())])
    inbox.settleHook('s1', 'h1', true) // 327: the hook handover landed (its transcript receipt)
    await new Promise(r => setTimeout(r, 0))
    expect(p.marks.at(-1)?.[1]).toBe('hook')
    expect(typed).toEqual([])
    // A retry tick now sees a delivered card and submits nothing.
    expect(await deliverJudgeReply(card({ delivery: { state: 'hook' } }), p)).toEqual({ state: 'skipped', reason: 'delivered' })
    expect(inbox.waiting('s1')).toEqual([])
    inbox.dispose()
  })
})

describe('524 R2: Workspace quits with the reply parked', () => {
  it('kept for the restart: the card stays `inbox` (never marked typed), and the restarted inbox delivers it', async () => {
    const p = port({ queue: vi.fn(() => handle(true, Promise.resolve({ typed: false, submitted: false, method: 'raw' as const, retained: true }))) })
    await deliverJudgeReply(card(), p)
    await new Promise((r) => setTimeout(r, 0))
    const states = p.marks.map(([, state]) => state)
    expect(states).not.toContain('typed')
    expect(states.at(-1)).toBe('inbox')
    expect(p.inflight.has('c1')).toBe(false)
  })
})
