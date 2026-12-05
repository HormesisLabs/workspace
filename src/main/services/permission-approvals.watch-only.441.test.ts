import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PermissionApprovals, NOTICE_ABSORB_GRACE_MS, OPEN_APPROVAL_CAPACITY, TRANSCRIPT_POLL_MS, type ApprovalDeps, type ApprovalPane } from './permission-approvals'

// 441 · a Claude prompt that gets no episode (the founder's own pane, Follow, approvals off, at capacity, a hook later
// than the absorb grace) is a plain, pane-wide row. Its own call's tool_result retires that row, never a sibling's, and
// only while the row still stands for it. Over fake deps; the route end to end is approval-plain-row.441.test.ts.

const PANE: ApprovalPane = { sessionId: 'pty-me', leafId: 'leaf-me', tabId: 'tab-1', name: 'Alexis', paneTitle: 'Main', projectId: 'p1', projectName: 'HW', kind: 'claude' }
const NPM = { command: 'npm test', description: 'Run the tests' }
const LS = { command: 'ls', description: 'List' }
const ROW = '["pane:leaf-me"]'
/** Well after any grace: what was open then is old now. */
const LATER_MS = 10_000

function harness(opts: { rel?: string | null; enabled?: boolean } = {}) {
  let transcript: string[] = []
  let alive = true
  let rel = opts.rel === undefined ? 'user' : opts.rel
  let enabled = opts.enabled ?? true
  const calls = { cards: 0, fallback: [] as string[], retired: [] as { key: string; reason: string }[] }
  const deps: ApprovalDeps = {
    now: () => Date.now(), prefs: () => ({ enabled, leadMayAllow: true, leadWindowMin: 3, cardDeadlineMin: 10 }),
    pane: (s) => (alive && s === PANE.sessionId ? PANE : null), relationship: () => rel, owner: async () => null, blocked: () => false,
    wakeLead: () => true, postCard: async () => { calls.cards++; return `card-${calls.cards}` },
    withdrawCard: () => {}, record: () => {}, clearRecord: () => {},
    fallbackNotice: (_ep, why) => { calls.fallback.push(why) },
    retirePlain: (key, _ep, reason) => { calls.retired.push({ key, reason }) },
    readTranscript: () => transcript, log: () => {}, leadPolicy: () => ({ rules: [], roots: [], cwd: '/w' }),
  }
  const a = new PermissionApprovals(deps)
  return {
    a, calls,
    use: (id: string, input: unknown, name = 'Bash') => { transcript = [...transcript, JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } })] },
    result: (id: string, isError = false) => { transcript = [...transcript, JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'x', is_error: isError }] } })] },
    close: () => { alive = false },
    setRel: (r: string | null) => { rel = r },
    setEnabled: (e: boolean) => { enabled = e },
  }
}
type H = ReturnType<typeof harness>
const hook = (h: H, input: unknown, tool = 'Bash') => h.a.request({ paneId: PANE.sessionId, tool, input, cwd: '/w', transcriptPath: '/t/me.jsonl' })
const tick = () => vi.advanceTimersByTimeAsync(TRANSCRIPT_POLL_MS)

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

describe("the founder's own pane (relationship 'user' / Follow): no episode, watched by its call", () => {
  it('a Yes in the pane retires the plain row within one poll; nothing before it, however long the turn runs', async () => {
    const h = harness()
    h.use('toolu_1', NPM)
    expect(await hook(h, NPM)).toEqual({ ok: false, skip: 'human-pane' }) // the hook still prints nothing
    h.a.notePlain(PANE.sessionId, ROW)
    expect(h.a.list()).toEqual([]) // no card, no lead
    expect(h.calls.cards).toBe(0)
    await vi.advanceTimersByTimeAsync(20 * 60_000) // the agent works on; the dialog is still up
    expect(h.calls.retired).toEqual([])
    h.result('toolu_1')
    await tick()
    expect(h.calls.retired).toEqual([{ key: ROW, reason: 'answered in the pane' }])
    await vi.advanceTimersByTimeAsync(10 * TRANSCRIPT_POLL_MS)
    expect(h.calls.retired).toHaveLength(1) // once
  })

  it('a No in the pane retires it too (dismissed there)', async () => {
    const h = harness({ rel: 'follow' })
    h.use('toolu_1', NPM)
    await hook(h, NPM)
    h.a.notePlain(PANE.sessionId, ROW)
    h.result('toolu_1', true)
    await tick()
    expect(h.calls.retired).toEqual([{ key: ROW, reason: 'dismissed in the pane' }])
  })

  it("a sibling tool's result retires nothing (R2-C): another command, or an older identical call", async () => {
    const h = harness()
    h.use('toolu_old', NPM)
    h.result('toolu_old') // an earlier `npm test`, long done
    h.use('toolu_ls', LS)
    h.use('toolu_1', NPM)
    await hook(h, NPM)
    h.a.notePlain(PANE.sessionId, ROW)
    h.result('toolu_ls')
    await tick(); await tick()
    expect(h.calls.retired).toEqual([])
    h.result('toolu_1')
    await tick()
    expect(h.calls.retired).toHaveLength(1)
  })

  it("an older identical call that is the newest in the transcript when the hook runs is never this prompt's", async () => {
    const h = harness()
    h.use('toolu_old', NPM)
    h.result('toolu_old')
    await hook(h, NPM) // this call's own tool_use is not written yet
    h.a.notePlain(PANE.sessionId, ROW)
    await tick(); await tick()
    expect(h.calls.retired).toEqual([])
    h.use('toolu_1', NPM)
    await tick()
    expect(h.calls.retired).toEqual([])
    h.result('toolu_1')
    await tick()
    expect(h.calls.retired).toEqual([{ key: ROW, reason: 'answered in the pane' }])
  })

  it('r2: the notice may come first: the call pending in the transcript proves it, and its hook takes that call', async () => {
    const h = harness()
    h.use('toolu_1', NPM)
    h.a.notePlain(PANE.sessionId, ROW, '/t/me.jsonl')
    await vi.advanceTimersByTimeAsync(3_000)
    await hook(h, NPM)
    await tick()
    expect(h.calls.retired).toEqual([])
    h.result('toolu_1')
    await tick()
    expect(h.calls.retired).toEqual([{ key: ROW, reason: 'answered in the pane' }])
  })

  it('r2: a notice that beats its hook with nothing pending to prove it stays unowned: the hook that follows never takes it', async () => {
    const h = harness()
    h.a.notePlain(PANE.sessionId, ROW, '/t/me.jsonl') // the call is not on disk yet
    h.use('toolu_1', NPM)
    await hook(h, NPM)
    h.result('toolu_1')
    await tick(); await tick()
    expect(h.calls.retired).toEqual([]) // only the sweep retires it
  })

  it("prompt 1's answer never retires the row once prompt 2's notice re-bound it; prompt 2's does", async () => {
    const h = harness()
    h.use('toolu_1', NPM)
    await hook(h, NPM)
    h.a.notePlain(PANE.sessionId, ROW)
    await vi.advanceTimersByTimeAsync(1_000)
    h.use('toolu_2', LS)
    await hook(h, LS)
    h.a.notePlain(PANE.sessionId, ROW) // pane-wide key: the same row now shows prompt 2
    h.result('toolu_1')
    await tick()
    expect(h.calls.retired).toEqual([])
    h.result('toolu_2')
    await tick()
    expect(h.calls.retired).toEqual([{ key: ROW, reason: 'answered in the pane' }])
  })

  it('unsure means the row stays: a notice with no prompt near it binds nothing', async () => {
    const h = harness()
    h.a.notePlain(PANE.sessionId, ROW)
    await vi.advanceTimersByTimeAsync(LATER_MS + 1_000)
    h.use('toolu_1', NPM)
    await hook(h, NPM)
    h.result('toolu_1')
    await tick()
    expect(h.calls.retired).toEqual([])
  })

  it('its pane closing retires the row as well', async () => {
    const h = harness()
    h.use('toolu_1', NPM)
    await hook(h, NPM)
    h.a.notePlain(PANE.sessionId, ROW)
    h.close()
    await tick()
    expect(h.calls.retired).toEqual([{ key: ROW, reason: "the agent's pane closed" }])
  })

  it('an AskUserQuestion on such a pane keeps its own path: nothing is watched here', async () => {
    const h = harness()
    h.use('toolu_q', { question: 'A?' }, 'AskUserQuestion')
    expect(await hook(h, { question: 'A?' }, 'AskUserQuestion')).toEqual({ ok: false, skip: 'human-pane' })
    h.a.notePlain(PANE.sessionId, ROW)
    h.result('toolu_q')
    await tick()
    expect(h.calls.retired).toEqual([])
  })
})

describe('approvals off, or at capacity: the same watch', () => {
  it('approvals disabled', async () => {
    const h = harness({ rel: null, enabled: false })
    h.use('toolu_1', NPM)
    expect(await hook(h, NPM)).toEqual({ ok: false, skip: 'disabled' })
    h.a.notePlain(PANE.sessionId, ROW)
    h.result('toolu_1')
    await tick()
    expect(h.calls.retired).toEqual([{ key: ROW, reason: 'answered in the pane' }])
  })

  it(`at capacity (${OPEN_APPROVAL_CAPACITY} open)`, async () => {
    const h = harness({ rel: null })
    for (let i = 0; i < OPEN_APPROVAL_CAPACITY; i++) expect((await hook(h, { command: `echo ${i}` })).ok).toBe(true)
    await vi.advanceTimersByTimeAsync(LATER_MS + 1) // the episodes are old: none takes the new row over
    h.use('toolu_1', NPM)
    expect(await hook(h, NPM)).toEqual({ ok: false, skip: 'capacity' })
    h.a.notePlain(PANE.sessionId, ROW)
    expect(h.calls.retired).toEqual([])
    h.result('toolu_1')
    await tick()
    expect(h.calls.retired).toEqual([{ key: ROW, reason: 'answered in the pane' }])
  })

  it('a malformed or unknown-pane hook is not watched', async () => {
    const h = harness({ enabled: false })
    expect(await h.a.request({ paneId: 'nobody', tool: 'Bash', input: NPM })).toEqual({ ok: false, skip: 'disabled' })
    expect(await h.a.request({ tool: 'Bash', input: NPM })).toEqual({ ok: false, skip: 'disabled' })
    h.a.notePlain(PANE.sessionId, ROW)
    h.close()
    await tick()
    expect(h.calls.retired).toEqual([])
  })
})

describe('a hook later than the absorb grace: one item, not two', () => {
  it('the episode takes the plain row over at once (its card is the one item); its fallback re-emits as today', async () => {
    const h = harness({ rel: null })
    h.use('toolu_1', NPM) // r2: the pending call is the proof the episode adopts by
    const absorbed = h.a.absorbNotice(PANE.sessionId, () => {})
    await vi.advanceTimersByTimeAsync(NOTICE_ABSORB_GRACE_MS)
    expect(await absorbed).toBe(false) // the routing pushes it plain
    h.a.notePlain(PANE.sessionId, ROW, '/t/me.jsonl')
    await vi.advanceTimersByTimeAsync(100) // the hook lands 1.6 s after the Notification
    const r = await hook(h, NPM)
    expect(r.ok).toBe(true)
    expect(h.calls.cards).toBe(1)
    expect(h.calls.retired).toEqual([{ key: ROW, reason: 'taken over by its approval episode' }])
    await vi.advanceTimersByTimeAsync(10 * 60_000) // nobody answers the card
    expect(h.calls.fallback).toHaveLength(1)
    expect(h.calls.retired).toHaveLength(1)
  })

  it('r2: an episode that opened in the meantime takes the row over only when it proves the row\'s call (its first tick)', async () => {
    const h = harness({ rel: null })
    h.use('toolu_1', NPM)
    await hook(h, NPM)
    h.a.notePlain(PANE.sessionId, ROW, '/t/me.jsonl')
    expect(h.calls.retired).toEqual([]) // never "the most recent episode"
    await tick()
    expect(h.calls.retired).toEqual([{ key: ROW, reason: 'taken over by its approval episode' }])
  })

  it('r2: a late episode with no call the row holds adopts nothing (two items: the sweep keeps the backstop)', async () => {
    const h = harness({ rel: null })
    h.a.notePlain(PANE.sessionId, ROW, '/t/me.jsonl')
    h.use('toolu_1', NPM)
    await hook(h, NPM)
    await tick()
    expect(h.calls.retired).toEqual([])
  })

  it('a hook far past the bind grace takes nothing over (the row ages out as before)', async () => {
    const h = harness({ rel: null })
    h.a.notePlain(PANE.sessionId, ROW)
    await vi.advanceTimersByTimeAsync(LATER_MS + 1)
    await hook(h, NPM)
    expect(h.calls.retired).toEqual([])
  })
})
