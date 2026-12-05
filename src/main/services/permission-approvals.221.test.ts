import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PermissionApprovals, NOTICE_ABSORB_GRACE_MS, QUESTION_REPEAT_GRACE_MS, TRANSCRIPT_POLL_MS, WATCH_TTL_MS, heldIncident, askUserQuestionText, type ApprovalDeps, type ApprovalPane, type HeldNotice } from './permission-approvals'

// 221 · the episode logic for prompts handed back to the pane, over fake deps.

const PANE: ApprovalPane = { sessionId: 'pty-pm', leafId: 'leaf-pm', tabId: 'tab-1', name: 'PM', paneTitle: 'PM', projectId: 'p1', projectName: 'HW', kind: 'claude' }
const Q = { questions: [{ question: 'Real names?', header: 'Names', multiSelect: false, options: [{ label: 'Yes', description: '' }, { label: 'No', description: '' }] }] }
const BASH = { command: 'git push origin main', description: 'x' }

function harness() {
  let transcript: string[] = []
  let alive = true
  const calls = { cards: 0, wake: 0, fallback: [] as string[], gone: [] as { id: string; tool: string; reason: string }[] }
  const deps: ApprovalDeps = {
    now: () => Date.now(), prefs: () => ({ enabled: true, leadMayAllow: true, leadWindowMin: 3, cardDeadlineMin: 10 }),
    pane: (s) => (alive && s === PANE.sessionId ? PANE : null), relationship: () => null, owner: async () => null, blocked: () => false,
    wakeLead: () => { calls.wake++; return true }, postCard: async () => { calls.cards++; return `card-${calls.cards}` },
    withdrawCard: () => {}, record: () => {}, clearRecord: () => {},
    fallbackNotice: (_ep, why) => { calls.fallback.push(why) },
    promptGone: (ep, reason) => { calls.gone.push({ id: ep.id, tool: ep.tool, reason }) },
    readTranscript: () => transcript, log: () => {}, leadPolicy: () => ({ rules: [], roots: [], cwd: '/w' }),
  }
  const a = new PermissionApprovals(deps)
  return {
    a, calls,
    use: (id: string, name: string, input: unknown) => { transcript = [...transcript, JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } })] },
    result: (id: string, isError = false) => { transcript = [...transcript, JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'x', is_error: isError }] } })] },
    close: () => { alive = false },
  }
}
const ask = (a: PermissionApprovals, tool: string, input: unknown) => a.request({ paneId: PANE.sessionId, tool, input, cwd: '/w', transcriptPath: '/t/pm.jsonl' })

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

describe('an AskUserQuestion is a question, not an approval', () => {
  it('opens no episode, no card, wakes no lead; the hook prints nothing', async () => {
    const h = harness()
    expect(await ask(h.a, 'AskUserQuestion', Q)).toEqual({ ok: false, skip: 'question' })
    expect(h.a.list()).toEqual([])
    expect(h.calls.cards + h.calls.wake).toBe(0)
  })

  it('its Notification is handed back at once as a question under its own incident; a repeat hook adds no second one', async () => {
    const h = harness()
    await ask(h.a, 'AskUserQuestion', Q)
    await ask(h.a, 'AskUserQuestion', Q)
    const back: HeldNotice[] = []
    expect(await h.a.absorbNotice(PANE.sessionId, (b) => back.push(b))).toBe(true)
    expect(back).toHaveLength(1)
    expect(back[0]).toMatchObject({ question: true, incidentId: expect.stringMatching(/^approval:.+:in-pane$/) })
    // 341 (4): the question itself rides along, so the card shows it (not a routing reason).
    expect(back[0].ask).toBe('Real names?')
    expect(askUserQuestionText({ questions: [{ question: 'A?' }, { question: 'B?' }] })).toBe('A? (+1 more)')
    // r2 (P5): a second Notification for the same, already shown question is swallowed — no second item.
    expect(await h.a.absorbNotice(PANE.sessionId, (b) => back.push(b))).toBe(true)
    expect(back).toHaveLength(1)
  })

  it('a Notification that beats its hook waits the grace, then is handed back as a question', async () => {
    const h = harness()
    const back: HeldNotice[] = []
    const p = h.a.absorbNotice(PANE.sessionId, (b) => back.push(b))
    await vi.advanceTimersByTimeAsync(NOTICE_ABSORB_GRACE_MS / 2)
    await ask(h.a, 'AskUserQuestion', Q)
    expect(await p).toBe(true)
    expect(back[0].question).toBe(true)
  })

  it('never falls back at the card deadline: there is no card', async () => {
    const h = harness()
    await ask(h.a, 'AskUserQuestion', Q)
    await h.a.absorbNotice(PANE.sessionId, () => {})
    await vi.advanceTimersByTimeAsync(30 * 60_000)
    expect(h.calls.fallback).toEqual([])
  })

  it('answered in the pane → promptGone within one tick; unanswered → nothing', async () => {
    const h = harness()
    h.use('toolu_q', 'AskUserQuestion', Q)
    await ask(h.a, 'AskUserQuestion', Q)
    await h.a.absorbNotice(PANE.sessionId, () => {})
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(h.calls.gone).toEqual([])
    h.result('toolu_q')
    await vi.advanceTimersByTimeAsync(TRANSCRIPT_POLL_MS)
    expect(h.calls.gone).toEqual([{ id: expect.any(String), tool: 'AskUserQuestion', reason: 'answered in the pane' }])
  })
})

describe('r2 · P5: a repeat Notification for a question', () => {
  it('within the grace after its answer it is swallowed; after the grace it goes today\'s path', async () => {
    const h = harness()
    h.use('toolu_q', 'AskUserQuestion', Q)
    await ask(h.a, 'AskUserQuestion', Q)
    await h.a.absorbNotice(PANE.sessionId, () => {})
    h.result('toolu_q')
    await vi.advanceTimersByTimeAsync(TRANSCRIPT_POLL_MS)
    expect(h.calls.gone).toHaveLength(1)
    const back: HeldNotice[] = []
    expect(await h.a.absorbNotice(PANE.sessionId, (b) => back.push(b))).toBe(true) // the same question, moments later
    expect(back).toEqual([])
    await vi.advanceTimersByTimeAsync(QUESTION_REPEAT_GRACE_MS + 1)
    const later = h.a.absorbNotice(PANE.sessionId, (b) => back.push(b))
    await vi.advanceTimersByTimeAsync(NOTICE_ABSORB_GRACE_MS)
    expect(await later).toBe(false)
  })

  it('a real permission episode in the same pane still wins over a shown question', async () => {
    const h = harness()
    await ask(h.a, 'AskUserQuestion', Q)
    await h.a.absorbNotice(PANE.sessionId, () => {})
    await ask(h.a, 'Bash', BASH)
    const back: HeldNotice[] = []
    expect(await h.a.absorbNotice(PANE.sessionId, (b) => back.push(b))).toBe(true)
    await vi.advanceTimersByTimeAsync(10 * 60_000 + TRANSCRIPT_POLL_MS)
    expect(back).toEqual([expect.objectContaining({ question: false })]) // held for the card, handed back at its deadline
  })
})

describe('a permission handed back to the pane', () => {
  it('the deadline falls back ONCE under its incident, and the answer after it retires the item', async () => {
    const h = harness()
    h.use('toolu_b', 'Bash', BASH)
    const r = await ask(h.a, 'Bash', BASH)
    const back: HeldNotice[] = []
    await h.a.absorbNotice(PANE.sessionId, (b) => back.push(b))
    await vi.advanceTimersByTimeAsync(10 * 60_000 + TRANSCRIPT_POLL_MS)
    expect(r.ok && back).toEqual([{ incidentId: r.ok ? heldIncident(r.ep) : '', question: false, detail: 'git push origin main' }]) // 296: the hand-back names its command
    h.result('toolu_b', true)
    await vi.advanceTimersByTimeAsync(TRANSCRIPT_POLL_MS)
    expect(h.calls.gone.map((g) => g.reason)).toEqual(['dismissed in the pane'])
    await vi.advanceTimersByTimeAsync(60 * 60_000)
    expect(back).toHaveLength(1)
    expect(h.calls.gone).toHaveLength(1)
  })

  it('a card DECIDED from Workspace is not watched: its item is the card, and deciding already retired it', async () => {
    const h = harness()
    h.use('toolu_b', 'Bash', BASH)
    await ask(h.a, 'Bash', BASH)
    h.a.cardDecided('card-1', 'approved', undefined)
    h.result('toolu_b')
    await vi.advanceTimersByTimeAsync(TRANSCRIPT_POLL_MS * 2)
    expect(h.calls.gone).toEqual([])
  })

  it('the watch ends after WATCH_TTL_MS: the item is never cleared on a guess', async () => {
    const h = harness()
    h.use('toolu_b', 'Bash', BASH)
    await ask(h.a, 'Bash', BASH)
    await vi.advanceTimersByTimeAsync(10 * 60_000 + TRANSCRIPT_POLL_MS)
    expect(h.calls.fallback).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(WATCH_TTL_MS + TRANSCRIPT_POLL_MS)
    h.result('toolu_b')
    await vi.advanceTimersByTimeAsync(TRANSCRIPT_POLL_MS)
    expect(h.calls.gone).toEqual([])
  })

  it('the pane closing retires it', async () => {
    const h = harness()
    await ask(h.a, 'Bash', BASH)
    await vi.advanceTimersByTimeAsync(10 * 60_000 + TRANSCRIPT_POLL_MS)
    h.close()
    await vi.advanceTimersByTimeAsync(TRANSCRIPT_POLL_MS)
    expect(h.calls.gone.map((g) => g.reason)).toEqual(["the agent's pane closed"])
  })
})
