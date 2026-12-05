import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PermissionApprovals, NOTICE_ABSORB_GRACE_MS, HOOK_GONE_GRACE_MS, COLLECT_GRACE_MS, type ApprovalDeps, type ApprovalPane, type ApprovalLead } from './permission-approvals'
import { parseAllowRules, tmpRoots, type LeadPolicy } from './approval-allowlist'
import { FOUNDER_ALLOW_FIXTURE } from './approval-allowlist.fixture'
import type { ApprovalPrefs } from './settings'

// 193 · approve from map — the episode logic, over fake deps.

const MAYA: ApprovalPane = { sessionId: 'pty-maya', leafId: 'leaf-maya', tabId: 'tab-1', name: 'Maya A.', paneTitle: 'Frontend 2', projectId: 'p1', projectName: 'Roboshop', kind: 'claude' }
const lena: ApprovalLead = { paneId: 'leaf-lena', sessionId: 'pty-lena', name: 'Lena T.' }
// r4: a lead may allow only allowlisted commands (`npm run build` is not a founder rule; typecheck is).
const CHAIN = 'cd web && npm run typecheck && npm test'
const POLICY: LeadPolicy = { rules: parseAllowRules(FOUNDER_ALLOW_FIXTURE), roots: ['/w', ...tmpRoots(parseAllowRules(FOUNDER_ALLOW_FIXTURE))], cwd: '/w' }

function harness(opts: Omit<Partial<ApprovalDeps>, 'prefs'> & { prefs?: Partial<ApprovalPrefs>; transcript?: string[]; panes?: Record<string, ApprovalPane | null> } = {}) {
  const { prefs: prefsOver, transcript: transcriptOver, panes: panesOver, ...over } = opts
  const calls = {
    wake: [] as string[], cards: [] as { title: string; question: string; body: string; expiresAt: number }[], withdrawn: [] as string[], orphaned: [] as string[],
    records: [] as { title: string; detail: string; waiting: boolean }[], cleared: 0, fallback: [] as string[],
  }
  let transcript = transcriptOver ?? []
  const panes: Record<string, ApprovalPane | null> = { 'pty-maya': MAYA, 'pty-codex': { ...MAYA, sessionId: 'pty-codex', leafId: 'leaf-codex', kind: 'codex' }, ...panesOver }
  const prefs: ApprovalPrefs = { enabled: true, leadMayAllow: true, leadWindowMin: 3, cardDeadlineMin: 10, ...prefsOver }
  const deps: ApprovalDeps = {
    now: () => Date.now(),
    prefs: () => prefs,
    pane: (s) => panes[s] ?? null,
    relationship: () => null,
    owner: async () => lena,
    blocked: () => false,
    wakeLead: (_ep, text) => { calls.wake.push(text); return true },
    postCard: async (_ep, text, expiresAt) => { calls.cards.push({ ...text, expiresAt }); return `card-${calls.cards.length}` },
    withdrawCard: (id) => { calls.withdrawn.push(id) },
    orphanCard: (id) => { calls.orphaned.push(id) },
    record: (_ep, title, detail, waiting) => { calls.records.push({ title, detail, waiting }) },
    clearRecord: () => { calls.cleared++ },
    fallbackNotice: (_ep, why) => { calls.fallback.push(why) },
    readTranscript: () => transcript,
    log: () => {},
    leadPolicy: () => POLICY,
    ...over,
  }
  const a = new PermissionApprovals(deps)
  return { a, calls, prefs, setTranscript: (t: string[]) => { transcript = t } }
}

const req = (command: string, paneId = 'pty-maya') => ({ paneId, tool: 'Bash', input: { command, description: 'x' }, cwd: '/w', transcriptPath: '/t/s.jsonl' })
const toolUse = (id: string, command: string) => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'Bash', input: { command, description: 'x' } }] } })
const toolResult = (id: string, isError = false) => JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'ok', is_error: isError }] } })

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

describe('routing', () => {
  it('safe proxy allowance needs no lead wake and remains an exact hook decision', async () => {
    const { a, calls } = harness({ ownHook: async () => true,
      triage: async () => ({ outcome: 'allow', tier: 1, rule: 'npm-test', reason: 'own-tree test' }) })
    const r = await a.request(req('npm test'))
    expect(r.ok && r.ep.decision?.behavior).toBe('allow')
    expect(calls.wake).toEqual([])
    expect(calls.cards).toEqual([])
  })
  it.each(['unproven hook', 'classifier veto', 'lead allowances disabled'])('proxy cannot bypass %s', async kind => {
    const triage = vi.fn(async () => ({ outcome: 'allow' as const, tier: 1 as const, rule: 'test', reason: 'safe' }))
    const { a } = harness({ triage, ownHook: async () => kind !== 'unproven hook', prefs: { leadMayAllow: kind !== 'lead allowances disabled' } })
    const r = await a.request(req(kind === 'classifier veto' ? 'git push origin main' : 'npm test'))
    expect(r.ok && r.ep.decision?.behavior).not.toBe('allow')
    expect(triage).not.toHaveBeenCalled()
  })
  it.each(['revoked', 'permission disabled'])('rechecks %s after the model resolves', async change => {
    const h = harness({ ownHook: async () => true,
      triageCurrent: () => change !== 'revoked',
      triage: async () => {
        if (change === 'permission disabled') h.prefs.leadMayAllow = false
        return { outcome: 'allow', tier: 2, rule: 'lane-test', reason: 'test' }
      },
    })
    const r = await h.a.request(req('npm test'))
    expect(r.ok && r.ep.decision?.behavior).not.toBe('allow')
    expect(h.calls.wake).toHaveLength(1)
  })
  it('an ordinary chained command goes to the lead first, who is woken with the exact command and how to answer', async () => {
    const { a, calls } = harness()
    const r = await a.request(req(CHAIN))
    expect(r.ok && r.ep.stage).toBe('lead')
    expect(calls.cards).toHaveLength(0)
    expect(calls.wake[0]).toContain(CHAIN)
    expect(calls.wake[0]).toContain('workspace.approvals.decide')
    expect(calls.wake[0]).toContain('Then it goes to the founder')
    expect(calls.records[0]).toMatchObject({ title: 'Maya A. is waiting on Lena T. to approve', waiting: true })
  })

  it('a founder-only command skips the lead: the card is posted at once, naming agent, pane, project and command', async () => {
    const owner = vi.fn(async () => lena)
    const { a, calls } = harness({ owner })
    const r = await a.request(req('git push origin main'))
    expect(r.ok && r.ep.stage).toBe('founder')
    expect(owner).not.toHaveBeenCalled()
    expect(calls.wake).toHaveLength(0)
    // 238: the headline is one short question; the body names the agent, pane, project and the whole command.
    expect(calls.cards[0].question).toBe('Allow Maya A. to run git?')
    for (const s of ['Maya A.', 'Frontend 2', 'Roboshop', 'git push origin main']) expect(calls.cards[0].body).toContain(s)
    expect(calls.cards[0].body).toContain('outbound')
    expect(calls.cards[0].body).toContain('Claude agents only in v1')
  })

  it('no lead → the founder, with the reason on the card', async () => {
    const { a, calls } = harness({ owner: async () => null })
    await a.request(req(CHAIN))
    expect(calls.cards[0].body).toContain('This agent has no lead to decide it.')
  })

  it('a lead stuck on its own prompt is skipped', async () => {
    const { a, calls } = harness({ blocked: (s) => s === lena.sessionId })
    const r = await a.request(req(CHAIN))
    expect(r.ok && r.ep.stage).toBe('founder')
    expect(calls.wake).toHaveLength(0)
  })

  it('a lead whose inbox refuses goes straight to the founder, not after the window', async () => {
    const { a, calls } = harness({ wakeLead: () => false })
    const r = await a.request(req(CHAIN))
    expect(r.ok && r.ep.stage).toBe('founder')
    expect(calls.cards[0].body).toContain('Lena T. (its lead) could not be reached.')
  })

  it('the lead window (3 min) expires → the founder card says the lead did not answer', async () => {
    const { a, calls } = harness()
    await a.request(req(CHAIN))
    await vi.advanceTimersByTimeAsync(3 * 60_000 - 1)
    expect(calls.cards).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(calls.cards[0].body).toContain('Lena T. did not answer in 3 min.')
    expect(calls.cleared).toBeGreaterThan(0) // the "waiting on Lena" record goes
  })

  it('the same prompt reported twice is one episode', async () => {
    const { a, calls } = harness()
    const r1 = await a.request(req(CHAIN)); const r2 = await a.request(req(CHAIN))
    expect(r1.ok && r2.ok && r1.ep.id === r2.ep.id).toBe(true)
    expect(calls.wake).toHaveLength(1)
  })
})

describe('Codex and human panes keep today\'s path', () => {
  it('a Codex pane is skipped: no episode, no card, no hold on its notice', async () => {
    const { a, calls } = harness()
    expect(await a.request(req(CHAIN, 'pty-codex'))).toEqual({ ok: false, skip: 'not-claude' })
    expect(calls.cards).toHaveLength(0)
    expect(await a.absorbNotice('pty-codex', () => {})).toBe(false)
  })
  it('a pane the human works in directly is skipped', async () => {
    const { a } = harness({ relationship: () => 'user' })
    expect(await a.request(req(CHAIN))).toEqual({ ok: false, skip: 'human-pane' })
  })
  it('turned off → skipped', async () => {
    const { a } = harness({ prefs: { enabled: false } })
    expect(await a.request(req(CHAIN))).toEqual({ ok: false, skip: 'disabled' })
  })
})

describe('the lead decides', () => {
  it('allow → the waiting hook gets allow, and the founder sees a line with the exact command', async () => {
    const { a, calls } = harness()
    const r = await a.request(req(CHAIN)); if (!r.ok) throw new Error()
    const w = a.wait(r.ep.id, 60_000)
    expect(await a.leadDecide(r.ep.id, lena.sessionId, 'allow', 'part of the build task')).toEqual({ ok: true, stage: 'decided' })
    expect(await w.result).toEqual({ status: 'decided', behavior: 'allow', message: undefined })
    expect(calls.records.at(-1)).toEqual({ title: 'Lena T. allowed Maya A.', detail: `${CHAIN} — part of the build task`, waiting: false })
    expect(calls.cards).toHaveLength(0)
  })

  it('deny needs a reason, which the worker reads', async () => {
    const { a } = harness()
    const r = await a.request(req(CHAIN)); if (!r.ok) throw new Error()
    expect(await a.leadDecide(r.ep.id, lena.sessionId, 'deny', '')).toMatchObject({ ok: false, status: 400 })
    const w = a.wait(r.ep.id, 60_000)
    await a.leadDecide(r.ep.id, lena.sessionId, 'deny', 'run the tests only, not the build')
    expect(await w.result).toEqual({ status: 'decided', behavior: 'deny', message: 'Denied by Lena T. (your lead) from Workspace: run the tests only, not the build' })
  })

  it('only the recorded lead may decide; a caller with no pane never can', async () => {
    const { a } = harness()
    const r = await a.request(req(CHAIN)); if (!r.ok) throw new Error()
    expect(await a.leadDecide(r.ep.id, 'pty-maya', 'allow', '')).toMatchObject({ ok: false, status: 403 })
    expect(await a.leadDecide(r.ep.id, null, 'allow', '')).toMatchObject({ ok: false, status: 403 })
  })

  it('leadMayAllow off: allow refused, deny still works', async () => {
    const { a } = harness({ prefs: { leadMayAllow: false } })
    const r = await a.request(req(CHAIN)); if (!r.ok) throw new Error()
    expect(await a.leadDecide(r.ep.id, lena.sessionId, 'allow', '')).toMatchObject({ ok: false, status: 403 })
    expect(await a.leadDecide(r.ep.id, lena.sessionId, 'deny', 'no')).toMatchObject({ ok: true })
  })

  it('to-human hands it up now, with the lead\'s reason on the card', async () => {
    const { a, calls } = harness()
    const r = await a.request(req(CHAIN)); if (!r.ok) throw new Error()
    expect(await a.leadDecide(r.ep.id, lena.sessionId, 'to-human', 'touches the release branch')).toEqual({ ok: true, stage: 'founder' })
    expect(calls.cards[0].body).toContain('Lena T. handed it up: touches the release branch')
    expect(await a.leadDecide(r.ep.id, lena.sessionId, 'allow', '')).toMatchObject({ ok: false, status: 409 })
  })
})

describe('r2 (verifier B): founder-only requests never reach a lead who can allow them', () => {
  it.each([
    ['Bash', { command: 'rm customer-export.csv' }],
    ['Bash', { command: 'git -C /work/repo push origin main' }],
    ['mcp__crm__update_customer', { id: 'customer-1', email: 'new@example.test' }],
  ])('%s %j → founder, and a lead allow is refused', async (tool, input) => {
    const { a } = harness()
    const r = await a.request({ paneId: 'pty-maya', tool, input }); if (!r.ok) throw new Error(r.skip)
    expect(r.ep.stage).toBe('founder')
    expect((await a.leadDecide(r.ep.id, lena.sessionId, 'allow', 'routine task')).ok).toBe(false)
  })
})

describe('r2 (verifier B): an outcome reached BETWEEN hook polls is kept for the next poll', () => {
  it('a lead allow made while no poll is attached is delivered on the next await', async () => {
    const { a, calls } = harness()
    const r = await a.request(req(CHAIN)); if (!r.ok) throw new Error()
    const first = a.wait(r.ep.id, 1000)
    await vi.advanceTimersByTimeAsync(1000)
    expect(await first.result).toEqual({ status: 'pending' })
    expect(await a.leadDecide(r.ep.id, lena.sessionId, 'allow', 'run tests')).toMatchObject({ ok: true })
    expect(await a.wait(r.ep.id, 1000).result).toMatchObject({ status: 'decided', behavior: 'allow' })
    expect(calls.fallback).toHaveLength(0)
  })
  it('a founder reject made between polls is delivered too', async () => {
    const { a } = harness({ owner: async () => null })
    const r = await a.request(req('git push origin main')); if (!r.ok) throw new Error()
    a.cardDecided(r.ep.cardId!, 'rejected', 'not today')
    expect(await a.wait(r.ep.id, 1000).result).toEqual({ status: 'decided', behavior: 'deny', message: 'Denied by the founder from Workspace: not today' })
  })
  it('343: a founder TEXT answer on a command card does not allow it: the hook gets a deny carrying the text', async () => {
    const { a } = harness({ owner: async () => null })
    const r = await a.request(req('git push origin main')); if (!r.ok) throw new Error()
    a.cardDecided(r.ep.cardId!, 'answered', 'push to a branch first, then open a PR')
    expect(await a.wait(r.ep.id, 1000).result).toEqual({ status: 'decided', behavior: 'deny', message: 'Not run: the founder answered in text from Workspace: push to a branch first, then open a PR' })
  })
  it('a decision the hook never collects is NOT silently dropped: today\'s notice is emitted', async () => {
    const { a, calls } = harness()
    const r = await a.request(req(CHAIN)); if (!r.ok) throw new Error()
    const held = vi.fn()
    expect(await a.absorbNotice('pty-maya', held)).toBe(true)
    await a.leadDecide(r.ep.id, lena.sessionId, 'allow', 'ok')
    await vi.advanceTimersByTimeAsync(COLLECT_GRACE_MS)
    expect(held).toHaveBeenCalledTimes(1)
    void calls
  })
  it('a decision whose response never reached the hook (connection dropped) is re-offered, then falls back', async () => {
    const { a } = harness()
    const r = await a.request(req(CHAIN)); if (!r.ok) throw new Error()
    const held = vi.fn()
    await a.absorbNotice('pty-maya', held)
    const w = a.wait(r.ep.id, 60_000)
    await a.leadDecide(r.ep.id, lena.sessionId, 'allow', 'ok')
    expect(await w.result).toMatchObject({ status: 'decided' })
    a.undelivered(r.ep.id)
    expect(await a.wait(r.ep.id, 1000).result).toMatchObject({ status: 'decided', behavior: 'allow' }) // re-offered
    a.undelivered(r.ep.id)
    await vi.advanceTimersByTimeAsync(COLLECT_GRACE_MS)
    expect(held).toHaveBeenCalledTimes(1)
  })
  it('the hook collects in time → no fallback', async () => {
    const { a } = harness()
    const r = await a.request(req(CHAIN)); if (!r.ok) throw new Error()
    const held = vi.fn()
    await a.absorbNotice('pty-maya', held)
    await a.leadDecide(r.ep.id, lena.sessionId, 'allow', 'ok')
    expect(await a.wait(r.ep.id, 1000).result).toMatchObject({ status: 'decided', behavior: 'allow' })
    await vi.advanceTimersByTimeAsync(COLLECT_GRACE_MS * 2)
    expect(held).not.toHaveBeenCalled()
  })
  it('uncollected but answered in the pane meanwhile → silent', async () => {
    const h = harness()
    const r = await h.a.request(req(CHAIN)); if (!r.ok) throw new Error()
    const held = vi.fn()
    await h.a.absorbNotice('pty-maya', held)
    await h.a.leadDecide(r.ep.id, lena.sessionId, 'allow', 'ok')
    h.setTranscript([toolUse('toolu_1', CHAIN), toolResult('toolu_1')])
    await vi.advanceTimersByTimeAsync(COLLECT_GRACE_MS)
    expect(held).not.toHaveBeenCalled()
  })
  it('a CLOSED outcome is also kept: the next poll hears closed, with the reason', async () => {
    const { a } = harness({ owner: async () => null })
    const r = await a.request(req('git push origin main')); if (!r.ok) throw new Error()
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(await a.wait(r.ep.id, 1).result).toMatchObject({ status: 'closed', reason: expect.stringContaining('not answered in 10 min') })
  })
})

describe('the founder decides on the card', () => {
  it('approve → allow; reject → deny with his comment', async () => {
    const { a } = harness({ owner: async () => null })
    const r1 = await a.request(req('git push origin main')); if (!r1.ok) throw new Error()
    const w1 = a.wait(r1.ep.id, 60_000)
    a.cardDecided(r1.ep.cardId!, 'approved', undefined)
    expect(await w1.result).toMatchObject({ status: 'decided', behavior: 'allow' })
    const r2 = await a.request(req('npm publish')); if (!r2.ok) throw new Error()
    const w2 = a.wait(r2.ep.id, 60_000)
    a.cardDecided(r2.ep.cardId!, 'rejected', 'not before Friday')
    expect(await w2.result).toEqual({ status: 'decided', behavior: 'deny', message: 'Denied by the founder from Workspace: not before Friday' })
  })

  it('card deadline (10 min) → FAIL OPEN: the hook is released silent, the card closes, the held-back notice is emitted', async () => {
    const { a, calls } = harness({ owner: async () => null })
    const r = await a.request(req('git push origin main')); if (!r.ok) throw new Error()
    const held = vi.fn()
    expect(await a.absorbNotice('pty-maya', held)).toBe(true)
    await vi.advanceTimersByTimeAsync(9 * 60_000) // the hook re-polls every ≤240 s; take its last poll
    const w = a.wait(r.ep.id, 240_000)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(await w.result).toMatchObject({ status: 'closed' })
    expect(calls.withdrawn).toEqual(['card-1'])
    expect(held).toHaveBeenCalledTimes(1)
  })

  it('card deadline with nothing held back → today\'s notice is emitted anyway', async () => {
    const { a, calls } = harness({ owner: async () => null })
    await a.request(req('git push origin main'))
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(calls.fallback[0]).toContain('not answered in 10 min')
  })

  it('the card cannot be posted → today\'s notice at once', async () => {
    const { a, calls } = harness({ owner: async () => null, postCard: async () => null })
    const r = await a.request(req('git push origin main'))
    expect(r.ok && r.ep.closed).toBeTruthy()
    expect(calls.fallback).toHaveLength(1)
  })
})

describe('answered in the pane, or the hook is gone', () => {
  it('the tool_result in the transcript closes it silently and withdraws the card', async () => {
    const h = harness({ owner: async () => null })
    const r = await h.a.request(req('git push origin main')); if (!r.ok) throw new Error()
    const w = h.a.wait(r.ep.id, 240_000)
    h.setTranscript([toolUse('toolu_1', 'git push origin main')])
    h.a.pollTranscripts()
    expect(h.a.get(r.ep.id)).not.toBeNull()
    h.setTranscript([toolUse('toolu_1', 'git push origin main'), toolResult('toolu_1', true)])
    h.a.pollTranscripts()
    expect(await w.result).toEqual({ status: 'closed', reason: 'answered in the pane (declined there)' })
    expect(h.calls.withdrawn).toEqual(['card-1'])
    expect(h.calls.fallback).toHaveLength(0)
  })

  it('a SIBLING tool finishing does not settle it', async () => {
    const h = harness()
    const r = await h.a.request(req(CHAIN)); if (!r.ok) throw new Error()
    h.setTranscript([toolUse('toolu_1', CHAIN), toolUse('toolu_2', 'ls'), toolResult('toolu_2')])
    h.a.pollTranscripts()
    expect(h.a.get(r.ep.id)).not.toBeNull()
  })

  it('hook killed (in-pane No/Esc) and the transcript shows the answer → silent', async () => {
    const h = harness()
    const r = await h.a.request(req(CHAIN)); if (!r.ok) throw new Error()
    const w = h.a.wait(r.ep.id, 240_000)
    h.setTranscript([toolUse('toolu_1', CHAIN), toolResult('toolu_1', true)])
    w.gone()
    await vi.advanceTimersByTimeAsync(HOOK_GONE_GRACE_MS)
    expect(h.a.get(r.ep.id)).toBeNull()
    expect(h.calls.fallback).toHaveLength(0)
  })

  it('hook gone and the prompt NOT answered → fail open: today\'s notice', async () => {
    const h = harness()
    const r = await h.a.request(req(CHAIN)); if (!r.ok) throw new Error()
    h.a.wait(r.ep.id, 240_000).gone()
    await vi.advanceTimersByTimeAsync(HOOK_GONE_GRACE_MS)
    expect(h.a.get(r.ep.id)).toBeNull()
    expect(h.calls.fallback).toHaveLength(1)
  })

  it('a re-poll inside the grace keeps it open (a normal long-poll cycle)', async () => {
    const h = harness()
    const r = await h.a.request(req(CHAIN)); if (!r.ok) throw new Error()
    h.a.wait(r.ep.id, 240_000).gone()
    h.a.wait(r.ep.id, 240_000)
    await vi.advanceTimersByTimeAsync(HOOK_GONE_GRACE_MS * 2)
    expect(h.a.get(r.ep.id)).not.toBeNull()
  })

  it('hook gone because the pane closed → silent', async () => {
    const panes: Record<string, ApprovalPane | null> = { 'pty-maya': MAYA }
    const h = harness({ pane: (s) => panes[s] ?? null })
    const r = await h.a.request(req(CHAIN)); if (!r.ok) throw new Error()
    panes['pty-maya'] = null
    h.a.wait(r.ep.id, 240_000).gone()
    await vi.advanceTimersByTimeAsync(HOOK_GONE_GRACE_MS)
    expect(h.calls.fallback).toHaveLength(0)
  })

})

describe('the native notice is held back only while the card path owns the prompt', () => {
  it('an open episode takes the notice', async () => {
    const h = harness()
    await h.a.request(req(CHAIN))
    expect(await h.a.absorbNotice('pty-maya', () => {})).toBe(true)
  })
  it('the notice arriving FIRST waits for its hook within the grace', async () => {
    const h = harness()
    const p = h.a.absorbNotice('pty-maya', () => {})
    await vi.advanceTimersByTimeAsync(200)
    await h.a.request(req(CHAIN))
    expect(await p).toBe(true)
  })
  it('no hook within the grace (hook missing, Workspace path skipped) → delivered as today', async () => {
    const h = harness()
    const p = h.a.absorbNotice('pty-maya', () => {})
    await vi.advanceTimersByTimeAsync(NOTICE_ABSORB_GRACE_MS)
    expect(await p).toBe(false)
  })
})

it('T-4N8KFY a founder publishing judge card remains visible when its pane and hook are gone',async () => {
  vi.useFakeTimers()
  try {
    const panes:Record<string,ApprovalPane|null>={'pty-maya':MAYA}
    const h=harness({pane:s=>panes[s]??null})
    const r=await h.a.request(req('git push origin main'))
    if (!r.ok) throw new Error('fixture failed to open')
    expect(r.ep.stage).toBe('founder')
    expect(r.ep.cardId).toBe('card-1')
    panes['pty-maya']=null
    h.a.wait(r.ep.id,240_000).gone()
    await vi.advanceTimersByTimeAsync(HOOK_GONE_GRACE_MS)
    expect(h.calls.withdrawn).not.toContain('card-1')
    expect(h.calls.orphaned).toEqual(['card-1'])
  } finally {vi.useRealTimers()}
})
