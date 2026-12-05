import { describe, expect, it } from 'vitest'
import { DEFAULT_CONTEXT_CAPS, FRESH_START_ACTION, type ContextCaps } from '../../../shared/context-caps'
import { freshStartDue, freshStartChip, freshStartReopens } from './fresh-start-model'
import { FreshStartHost, FRESH_CLEAR_WAIT_MS, FRESH_NOTE_WAIT_MS, type FreshStartDeps, type FreshStartState } from './fresh-start'
import type { PaneFacts } from './host'

const pane = (paneId: string, over: Partial<PaneFacts> = {}): PaneFacts => ({
  paneId, sessionId: `s-${paneId}`, tabId: `t-${paneId}`, name: `${paneId} — Agent`, roleLabel: 'Lead', group: 'Lead', lead: true,
  projectId: 'p', projectPath: '/p', cwd: '/p', conversationId: `c-${paneId}`, account: 'a', state: 'idle', lastAgentOutputAt: 0, protectedPane: true, ...over,
})
const m = (paneId: string, ctx: number | null, perHour: number | null = 0) => ({ paneId, conversationId: `c-${paneId}`, contextPerTurn: ctx, contextWindow: 1_000_000, tokensPerHour: perHour })

function harness(panes: PaneFacts[], opts: { caps?: ContextCaps; sizes?: Record<string, number>; state?: FreshStartState | null } = {}) {
  const h = {
    now: 1_000_000_000, panes, typed: [] as Array<[string, string]>, uuids: 0, pointed: [] as string[], items: [] as Array<Parameters<FreshStartDeps['needsYou']>[0]>,
    note: null as null | { path: string; mtimeMs: number; size: number }, typeResult: 'typed' as 'typed' | 'withdrawn' | 'failed', adopted: [] as string[], saved: opts.state ?? null as FreshStartState | null,
  }
  const deps: FreshStartDeps = {
    now: () => h.now, uuid: () => `attempt-${++h.uuids}`, caps: () => opts.caps ?? DEFAULT_CONTEXT_CAPS, panes: () => h.panes, lanes: () => [],
    transcriptPath: async (p) => `/t/${p.conversationId}.jsonl`,
    fileSize: (path) => opts.sizes?.[path.slice(3, -6)] ?? 1_000_000,
    handoffPath: (p) => `/p/tmp/handoff/${p.paneId}.md`, noteStat: () => h.note,
    type: async (p, line) => { if (h.typeResult === 'typed') h.typed.push([p.paneId, line]); return h.typeResult },
    paneExists: (id) => h.panes.some((p) => p.paneId === id),
    point: async (_p, text) => { h.pointed.push(text); return true },
    liveConversation: async (p) => p.conversationId,
    bornSince: async () => true,
    adopt: (_p, id) => { h.adopted.push(id) },
    paneBound: async () => ['background shell: npm run dev'], rolePackPath: () => null,
    needsYou: (item) => { h.items.push(item) }, telemetry: () => {},
    loadState: () => h.saved, saveState: (s) => { h.saved = structuredClone(s) },
  }
  return { h, host: new FreshStartHost(deps), deps }
}

describe('725 who is due (calibrated on 28 Nov)', () => {
  const due = (ctx: number, perHour: number, mb: number) => freshStartDue({ contextPerTurn: ctx, contextWindow: 1_000_000, tokensPerHour: perHour, transcriptBytes: mb * 1e6 }, DEFAULT_CONTEXT_CAPS)
  it('the PM (964k), a repeat-reader (800k) and BigLead (429k, but 1.6 GB) are due; a modest one is not', () => {
    expect(due(964_000, 46_700_000, 900)).toBe(true)
    expect(due(799_000, 0, 77)).toBe(true)
    expect(due(429_000, 29_000_000, 1600)).toBe(true)
    expect(due(300_000, 12_000_000, 150)).toBe(false)
  })
  it('unknown numbers never make it due', () => {
    expect(freshStartDue({ contextPerTurn: 964_000, contextWindow: null, tokensPerHour: null, transcriptBytes: null }, DEFAULT_CONTEXT_CAPS)).toBe(false)
  })
  it('the chip says what each reply re-reads', () => {
    expect(freshStartChip('suggested', { contextPerTurn: 964_000, contextWindow: 1_000_000, tokensPerHour: 0, transcriptBytes: 0 }, null)).toBe('Fresh start suggested · each reply re-reads 964k tokens')
  })
})

describe('725 the grouped Needs-you item', () => {
  it('lists leads and the founder\'s own panes, never workers, each with its own button; updates in place', async () => {
    const t = harness([pane('pm'), pane('big'), pane('worker', { lead: false, protectedPane: false })])
    await t.host.evaluate([m('pm', 964_000), m('worker', 900_000)])
    await t.host.evaluate([m('pm', 970_000), m('worker', 900_000)])
    expect(t.h.items).toHaveLength(1)
    expect(t.h.items[0]!.actions.map((a) => a.action)).toEqual([`${FRESH_START_ACTION}pm`])
    await t.host.evaluate([m('pm', 970_000), m('big', 700_000)])
    expect(t.h.items).toHaveLength(2)
    expect(t.h.items[1]).toMatchObject({ update: true, title: 'Fresh start suggested for 2 agents' })
    await t.host.evaluate([m('pm', 100_000), m('big', 100_000)])
    expect(t.h.items.at(-1)).toBeNull()
  })
  it('a dismissed set stays quiet until someone new is due', async () => {
    const t = harness([pane('pm'), pane('big')])
    await t.host.evaluate([m('pm', 964_000)])
    t.host.dismiss()
    await t.host.evaluate([m('pm', 964_000)])
    expect(t.h.items).toHaveLength(1)
    await t.host.evaluate([m('pm', 964_000), m('big', 964_000)])
    expect(t.h.items.at(-1)!.actions.map((a) => a.action)).toEqual([`${FRESH_START_ACTION}big`])
  })
})

describe('725 one click, nothing lost', () => {
  const start = async (over: Partial<PaneFacts> = {}) => {
    const t = harness([pane('pm', over)])
    await t.host.evaluate([m('pm', 964_000)])
    expect(t.host.request('pm')).toEqual({ ok: true })
    return t
  }
  it('never types into a working agent', async () => {
    const t = await start({ state: 'working' })
    await t.host.step()
    expect(t.h.typed).toEqual([])
    expect(t.host.rows()[0]!.chip).toBe('Fresh start: waiting for its turn to end')
  })
  it('asks for the note, clears only after it is written, and hands it to the NEW conversation once', async () => {
    const t = await start()
    t.h.note = { path: '/p/tmp/handoff/pm.md', mtimeMs: 5, size: 10 }
    await t.host.step()
    expect(t.h.typed[0]![1]).toContain('/p/tmp/handoff/pm.md')
    await t.host.step()
    expect(t.h.typed).toHaveLength(1) // the old note is not this hand-off's
    expect(t.host.handoff('s-pm', 'c-new')).toBeNull() // nothing cleared yet: the human's own /clear gets nothing
    t.h.note = { path: '/p/tmp/handoff/pm.md', mtimeMs: 6, size: 10 }
    await t.host.step()
    expect(t.h.typed[1]).toEqual(['pm', '/clear'])
    expect(t.host.handoff('s-pm', 'c-pm')).toBeNull() // not a new conversation
    const context = t.host.handoff('s-pm', 'c-new')!
    expect(context).toContain('You are pm, Lead. Your conversation was cleared for a fresh start.')
    expect(context).toContain('Read your hand-off note at /p/tmp/handoff/pm.md before anything else, then re-arm any jobs it lists.')
    expect(context).toContain('/t/c-pm.jsonl')
    expect(context).toContain('npm run dev')
    expect(t.host.handoff('s-pm', 'c-new')).toBe(context) // the same successor asking again: harmless
    expect(t.host.handoff('s-pm', 'c-newer')).toBeNull() // a later clear gets nothing
    // The pane records the new conversation, so a restart, wake or move resumes it, never the old one.
    expect(t.h.adopted).toEqual(['c-new'])
    expect(t.h.saved!.done[0]).toMatchObject({ paneId: 'pm', oldConversation: 'c-pm', newConversation: 'c-new', transcriptPath: '/t/c-pm.jsonl' })
    expect(t.host.pending('pm')).toBe(false)
  })
  it('a /clear the human typed with nothing pending injects nothing', async () => {
    const t = harness([pane('pm')])
    expect(t.host.handoff('s-pm', 'c-new')).toBeNull()
    expect(t.h.adopted).toEqual([])
  })
  it('a human at the composer: nothing typed, nothing held, tried again later', async () => {
    const t = await start()
    t.h.typeResult = 'withdrawn'
    await t.host.step()
    expect(t.h.typed).toEqual([])
        expect(t.host.rows()[0]!.phase).toBe('queued')
  })
  it('the note must list background jobs, loops and wake-ups to re-arm', async () => {
    const t = await start()
    await t.host.step()
    expect(t.h.typed[0]![1]).toMatch(/background shell, loop, Monitor, cron and wake-up.*re-arm/)
  })
  it('no note: fails, clears nothing, and says so on the item', async () => {
    const t = await start()
    await t.host.step()
    t.h.now += FRESH_NOTE_WAIT_MS
    await t.host.step()
    expect(t.h.typed).toHaveLength(1)
    expect(t.host.rows()[0]).toMatchObject({ phase: 'failed', chip: 'Fresh start failed: no hand-off note was written' })
    expect(t.h.items.at(-1)!.detail).toContain('no hand-off note')
  })
  it('no new conversation: fails; a retry sends no second /clear while the first may still land', async () => {
    const t = await start()
    await t.host.step()
    t.h.note = { path: 'n', mtimeMs: 1, size: 1 }
    await t.host.step()
    t.h.now += FRESH_CLEAR_WAIT_MS
    await t.host.step()
    expect(t.host.rows()[0]!.phase).toBe('failed')
    expect(t.host.request('pm')).toMatchObject({ ok: false })
    await t.host.step()
    expect(t.h.typed.map((x) => x[1]).filter((l) => l === '/clear')).toHaveLength(1)
    // The terminal that got it is gone (the app or pane restarted): a new /clear is safe.
    t.h.panes = [pane('pm', { sessionId: 's-pm-2' })]
    expect(t.host.request('pm')).toEqual({ ok: true })
    await t.host.step()
    expect(t.h.typed.map((x) => x[1]).filter((l) => l === '/clear')).toHaveLength(2)
    expect(t.host.handoff('s-pm-2', 'c-new')).toContain('/p/tmp/handoff/pm.md')
  })
  it('a restart between the saved record and the new conversation shows failed; a late SessionStart still gets it', async () => {
    const t = await start()
    await t.host.step()
    t.h.note = { path: 'n', mtimeMs: 1, size: 1 }
    await t.host.step()
    const restarted = new FreshStartHost(t.deps)
    expect(restarted.rows()[0]).toMatchObject({ phase: 'failed' })
    expect(restarted.pending('pm')).toBe(false)
    await restarted.step()
    expect(t.h.typed).toHaveLength(2)
    expect(restarted.handoff('s-pm', 'c-new')).toContain('hand-off note')
  })
})

describe('725 the automatic setting', () => {
  it('is off by default', () => expect(DEFAULT_CONTEXT_CAPS.freshStart.autoLeads).toBe(false))
  it('global: leads only, at an idle boundary; the founder\'s other panes are still only suggested', async () => {
    const caps = { ...DEFAULT_CONTEXT_CAPS, freshStart: { ...DEFAULT_CONTEXT_CAPS.freshStart, autoLeads: true } }
    const t = harness([pane('pm'), pane('own', { lead: false })], { caps })
    t.h.panes[0]!.lastAgentOutputAt = t.h.now - 1000
    await t.host.evaluate([m('pm', 964_000), m('own', 964_000)])
    await t.host.step()
    expect(t.h.typed).toEqual([])
    t.h.now += caps.idleBoundaryMs
    await t.host.step()
    expect(t.h.typed.map((x) => x[0])).toEqual(['pm'])
    expect(t.h.items.at(-1)!.actions.map((a) => a.action)).toEqual([`${FRESH_START_ACTION}own`])
  })
  it('per agent beats global, and turning it off drops a queued automatic start', async () => {
    const t = harness([pane('own', { lead: false, state: 'working' })])
    t.host.setAuto('own', true)
    await t.host.evaluate([m('own', 964_000)])
    expect(t.host.pending('own')).toBe(true)
    t.host.setAuto('own', false)
    expect(t.host.pending('own')).toBe(false)
  })
})

describe('N4 (359) the suggestion\'s × (founder on founder.358: "this suggestion should be closable")', () => {
  const caps = DEFAULT_CONTEXT_CAPS
  it('a step is the caps\' own soft → hard factor, from the cost at the close or from its due line when it was below it', () => {
    const at = { contextPerTurn: 252_000, contextWindow: 1_000_000, tokensPerHour: 0, transcriptBytes: 210e6 }
    expect(caps.hardFactor).toBe(1.5)
    expect(freshStartReopens(at, { ...at, transcriptBytes: 314e6 }, caps)).toBe(false)
    expect(freshStartReopens(at, { ...at, transcriptBytes: 315e6 }, caps)).toBe(true)
    // Re-reads below the 600k line at the close: they step from the line (900k), not from 252k (378k).
    expect(freshStartReopens(at, { ...at, contextPerTurn: 899_000 }, caps)).toBe(false)
    expect(freshStartReopens(at, { ...at, contextPerTurn: 900_000 }, caps)).toBe(true)
    // 0 tokens/h at the close: the hourly line's step (60M), never the first token.
    expect(freshStartReopens(at, { ...at, tokensPerHour: 59_000_000 }, caps)).toBe(false)
    expect(freshStartReopens(at, { ...at, tokensPerHour: 60_000_000 }, caps)).toBe(true)
    expect(freshStartReopens(at, { contextPerTurn: null, contextWindow: null, tokensPerHour: null, transcriptBytes: null }, caps)).toBe(false)
  })
  it('hides the band and clears its Needs-you item; the same costs, a restart and less than a step keep it closed', async () => {
    const sizes = { 'c-pm': 210e6 }
    const t = harness([pane('pm')], { sizes })
    await t.host.evaluate([m('pm', 252_000)])
    expect(t.host.rows().map((r) => r.phase)).toEqual(['suggested'])
    expect(t.h.items).toHaveLength(1)
    expect(t.host.close('pm', 'c-pm')).toEqual({ ok: true })
    expect(t.host.rows()).toEqual([])
    expect(t.h.items.at(-1)).toBeNull()
    sizes['c-pm'] = 300e6
    await t.host.evaluate([m('pm', 252_000)])
    expect(t.host.rows()).toEqual([])
    expect(t.h.items).toHaveLength(2)
    // A restart: the close is in fresh-start.json.
    const again = harness([pane('pm')], { sizes, state: t.h.saved })
    await again.host.evaluate([m('pm', 252_000)])
    expect(again.host.rows()).toEqual([])
    expect(again.h.items).toEqual([])
    // One step past the close (210 MB × 1.5): suggested again, on the pane and in Needs you.
    sizes['c-pm'] = 316e6
    await again.host.evaluate([m('pm', 252_000)])
    expect(again.host.rows().map((r) => r.phase)).toEqual(['suggested'])
    expect(again.h.items.at(-1)).toMatchObject({ title: 'Fresh start suggested for pm' })
  })
  it('a new conversation in the pane brings it back', async () => {
    const t = harness([pane('pm')])
    await t.host.evaluate([m('pm', 964_000)])
    t.host.close('pm', 'c-pm')
    await t.host.evaluate([m('pm', 964_000)])
    expect(t.host.rows()).toEqual([])
    t.h.panes = [pane('pm', { conversationId: 'c-pm-2' })]
    await t.host.evaluate([{ ...m('pm', 964_000), conversationId: 'c-pm-2' }])
    expect(t.host.rows().map((r) => r.phase)).toEqual(['suggested'])
  })
  // Review round 1 (tmp/reviews/N4-359-round1-817d3352f.md), required 1: the × is bound to the conversation shown.
  it('r2: a stale × (shown for conversation A, the pane now on B) closes nothing; B is measured and suggested on its own', async () => {
    const t = harness([pane('pm')])
    await t.host.evaluate([m('pm', 950_000)])
    t.h.panes = [pane('pm', { conversationId: 'c-pm-B' })]
    expect(t.host.close('pm', 'c-pm')).toEqual({ ok: false, reason: 'that agent is on a new conversation: its suggestion is measured again' })
    expect(t.h.saved?.closed ?? {}).not.toHaveProperty('pm')
    await t.host.evaluate([{ ...m('pm', 950_000), conversationId: 'c-pm-B' }])
    expect(t.host.rows().map((r) => r.phase)).toEqual(['suggested'])
  })
  it('r2: A → unknown → A keeps it closed: an unknown conversation id decides nothing', async () => {
    const t = harness([pane('pm')])
    await t.host.evaluate([m('pm', 950_000)])
    expect(t.host.close('pm', 'c-pm')).toEqual({ ok: true })
    t.h.panes = [pane('pm', { conversationId: null })]
    await t.host.evaluate([{ ...m('pm', 950_000), conversationId: null }])
    expect(t.host.rows()).toEqual([])
    expect(t.h.saved!.closed).toHaveProperty('pm')
    t.h.panes = [pane('pm')]
    await t.host.evaluate([m('pm', 950_000)])
    expect(t.host.rows()).toEqual([])
    expect(t.h.saved!.closed!.pm.conversation).toBe('c-pm')
  })
  // Review round 2 (tmp/reviews/N4-359-round2-0114c81b5.md): the clicked row names its conversation.
  it('r3: A\'s cached row clicked after B is measured closes nothing; B\'s chip and Needs-you line stay', async () => {
    const t = harness([pane('pm')])
    await t.host.evaluate([m('pm', 950_000)])
    const rowA = t.host.rows()[0]
    expect(rowA.conversationId).toBe('c-pm')
    t.h.panes = [pane('pm', { conversationId: 'c-pm-B' })]
    await t.host.evaluate([{ ...m('pm', 950_000), conversationId: 'c-pm-B' }])
    expect(t.host.rows().map((r) => [r.phase, r.conversationId])).toEqual([['suggested', 'c-pm-B']])
    const items = t.h.items.length
    expect(t.host.close(rowA.paneId, rowA.conversationId ?? null)).toEqual({ ok: false, reason: 'that suggestion is out of date: the agent is on a new conversation' })
    expect(t.host.rows().map((r) => [r.phase, r.conversationId])).toEqual([['suggested', 'c-pm-B']])
    expect(t.h.items).toHaveLength(items)
    expect(t.h.items.at(-1)).toMatchObject({ title: 'Fresh start suggested for pm' })
    expect(t.h.saved?.closed ?? {}).not.toHaveProperty('pm')
    // B's own row closes B.
    expect(t.host.close('pm', 'c-pm-B')).toEqual({ ok: true })
    expect(t.host.rows()).toEqual([])
  })
  // Required 2: saved before anything is hidden.
  it('r2: a close that cannot be saved fails, hides nothing, survives a restart as not closed, and can be retried', async () => {
    const t = harness([pane('pm')])
    await t.host.evaluate([m('pm', 950_000)])
    const items = t.h.items.length, lastSaved = structuredClone(t.h.saved)
    const save = t.deps.saveState
    t.deps.saveState = () => { throw new Error('ENOSPC: no space left on device') }
    expect(t.host.close('pm', 'c-pm')).toEqual({ ok: false, reason: 'the close could not be saved: the suggestion stays, try again' })
    expect(t.host.rows().map((r) => r.phase)).toEqual(['suggested'])
    expect(t.h.items).toHaveLength(items)
    expect(t.h.items.at(-1)).not.toBeNull()
    // Restart from the last save that worked: still suggested, not closed.
    const again = harness([pane('pm')], { state: lastSaved })
    await again.host.evaluate([m('pm', 950_000)])
    expect(again.host.rows().map((r) => r.phase)).toEqual(['suggested'])
    // The disk is back: the same × closes it.
    t.deps.saveState = save
    expect(t.host.close('pm', 'c-pm')).toEqual({ ok: true })
    expect(t.host.rows()).toEqual([])
    expect(t.h.saved!.closed).toHaveProperty('pm')
  })
  it('only a suggestion closes: a start on its way keeps its chip; a closed pane takes its close with it', async () => {
    const t = harness([pane('pm'), pane('big')])
    await t.host.evaluate([m('pm', 964_000), m('big', 964_000)])
    t.host.request('pm')
    expect(t.host.close('pm', 'c-pm')).toEqual({ ok: false, reason: 'a fresh start is already on its way for that agent' })
    expect(t.host.close('nobody', null)).toMatchObject({ ok: false })
    expect(t.host.close('big', 'c-big')).toEqual({ ok: true })
    expect(t.host.rows().map((r) => r.paneId)).toEqual(['pm'])
    expect(t.h.saved!.closed).toHaveProperty('big')
    t.h.panes = [pane('pm')]
    await t.host.evaluate([m('pm', 964_000)])
    expect(t.h.saved!.closed).not.toHaveProperty('big')
  })
})
