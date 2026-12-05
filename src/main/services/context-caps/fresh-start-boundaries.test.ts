import { describe, expect, it } from 'vitest'
import { DEFAULT_CONTEXT_CAPS, type ContextCaps } from '../../../shared/context-caps'
import { FreshStartHost, type FreshStartDeps, type FreshStartState, type TypeOutcome } from './fresh-start'
import type { PaneFacts } from './host'

// 725 review r1 and r2: the boundaries Codex injected, on the SessionStart-context design.
const pane = (over: Partial<PaneFacts> = {}): PaneFacts => ({
  paneId: 'pm', sessionId: 's-pm', tabId: 't', name: 'PM — Agent', roleLabel: 'Lead', group: 'Lead', lead: true, projectId: 'p', projectPath: '/p', cwd: '/p',
  conversationId: 'c-old', account: 'a', state: 'idle', lastAgentOutputAt: 0, protectedPane: true, ...over,
})
const due = [{ paneId: 'pm', conversationId: 'c-old', contextPerTurn: 964_000, contextWindow: 1_000_000, tokensPerHour: 0 }]
const caps = (autoLeads: boolean): ContextCaps => ({ ...DEFAULT_CONTEXT_CAPS, freshStart: { ...DEFAULT_CONTEXT_CAPS.freshStart, autoLeads } })

function rig() {
  let uuids = 0
  const h = {
    now: 1_000_000_000, pane: pane(), caps: caps(false), typed: [] as string[], pointed: [] as string[], note: null as null | { path: string; mtimeMs: number; size: number },
    saved: null as FreshStartState | null, type: async (_line: string): Promise<TypeOutcome> => 'typed',
    live: undefined as string | null | undefined,
    // Conversations whose transcript is born after the attempt; any other id is an older thread.
    fresh: new Set(['c-new', 'c-human']),
  }
  const deps: FreshStartDeps = {
    now: () => h.now, uuid: () => `uuid-${++uuids}`, caps: () => h.caps, panes: () => [h.pane], paneExists: () => true, lanes: () => [],
    transcriptPath: async (p) => `/t/${p.conversationId}.jsonl`, fileSize: () => 1, handoffPath: (p, attempt) => `/p/tmp/handoff/${p.paneId}-${attempt}.md`, noteStat: () => h.note,
    type: async (_p, line, stillWanted) => { if (!stillWanted()) return 'withdrawn'; h.typed.push(line); return h.type(line) },
    point: async (_p, text, stillWanted) => { if (!stillWanted()) return false; h.pointed.push(text); return true },
    adopt: (_p, id) => { h.pane = { ...h.pane, conversationId: id } },
    // The live process agrees with the pane's record unless a case says otherwise.
    liveConversation: async () => h.live === undefined ? h.pane.conversationId : h.live,
    bornSince: async (_p, id) => h.fresh.has(id),
    paneBound: async () => [], rolePackPath: () => null, needsYou: () => {}, telemetry: () => {},
    loadState: () => h.saved && structuredClone(h.saved), saveState: (s) => { h.saved = structuredClone(s) },
  }
  return { h, deps, host: new FreshStartHost(deps) }
}
const settle = () => new Promise((r) => setTimeout(r, 0))
/** Up to and including the note being written: the next step sends /clear. */
async function toWritten(t: ReturnType<typeof rig>, by: 'human' | 'auto' = 'human') {
  await t.host.evaluate(due)
  if (by === 'human') t.host.request('pm')
  await t.host.step()
  t.h.note = { path: 'n', mtimeMs: 1, size: 1 }
}
const clears = (t: ReturnType<typeof rig>) => t.h.typed.filter((l) => l === '/clear').length

describe('725 · the record and SessionStart', () => {
  it('SessionStart before the command promise resolves: handed off, /clear typed once', async () => {
    const t = rig()
    await toWritten(t)
    let release!: (v: TypeOutcome) => void
    t.h.type = () => new Promise((r) => { release = r })
    const stepping = t.host.step()
    await settle()
    expect(t.h.saved!.records.pm).toMatchObject({ oldConversation: 'c-old', successor: null }) // on disk before dispatch
    expect(t.host.handoff('s-pm', 'c-new')).toContain('hand-off note')
    release('typed')
    await stepping
    expect(t.h.saved!.requests).toEqual({})
    expect(clears(t)).toBe(1)
  })
  it('a failed save before /clear types nothing', async () => {
    const t = rig()
    await toWritten(t)
    const save = t.deps.saveState
    t.deps.saveState = () => { throw new Error('storage unavailable') }
    await t.host.step()
    expect(clears(t)).toBe(0)
    t.deps.saveState = save
  })
  it('a restart between the record save and /clear: failed, nothing typed by itself or by the click', async () => {
    const t = rig()
    await toWritten(t)
    t.h.type = () => new Promise(() => {})
    void t.host.step()
    await settle()
    t.h.type = async () => 'typed'
    const restarted = new FreshStartHost(t.deps)
    await restarted.step()
    expect(restarted.rows()[0]!.phase).toBe('failed')
    expect(restarted.request('pm')).toMatchObject({ ok: false })
    await restarted.step()
    expect(clears(t)).toBe(1)
  })
  it('two panes whose ids share eight characters, one clock tick: separate note files', async () => {
    const t = rig()
    const panes = [pane({ paneId: 'aaaaaaaa-1111', sessionId: '1' }), pane({ paneId: 'aaaaaaaa-2222', sessionId: '2' })]
    t.deps.panes = () => panes
    const host = new FreshStartHost(t.deps)
    for (const p of panes) host.request(p.paneId)
    await host.step()
    expect(new Set(Object.values(t.h.saved!.requests).map((r) => r.notePath)).size).toBe(2)
  })
})

describe('725 · a revoked automatic permission', () => {
  it('global off after the request: no note request, no /clear', async () => {
    const t = rig()
    t.h.caps = caps(true)
    t.h.pane = pane({ state: 'working' })
    await t.host.evaluate(due)
    t.h.caps = caps(false)
    await t.host.evaluate(due)
    t.h.pane = pane()
    await t.host.step()
    await t.host.step()
    expect(t.h.typed).toEqual([])
  })
  it('switched off between the request and /clear: no /clear', async () => {
    for (const how of ['global', 'pane'] as const) {
      const t = rig()
      t.h.caps = caps(true)
      await toWritten(t, 'auto')
      expect(t.h.typed).toHaveLength(1)
      if (how === 'global') t.h.caps = caps(false)
      else t.host.setAuto('pm', false)
      await t.host.step()
      expect(clears(t)).toBe(0)
      expect(t.host.pending('pm')).toBe(false)
    }
  })
  it('switched off while /clear is being typed: withdrawn, and the late SessionStart of nothing gets nothing', async () => {
    const t = rig()
    t.h.caps = caps(true)
    await toWritten(t, 'auto')
    let ask!: () => boolean
    t.deps.type = async (_p, _line, stillWanted) => { ask = stillWanted; t.h.caps = caps(false); return stillWanted() ? 'typed' : 'withdrawn' }
    await t.host.step()
    expect(ask()).toBe(false)
    expect(t.h.saved!.requests).toEqual({})
    expect(t.host.handoff('s-pm', 'c-new')).toBeNull()
  })
  it('the human\'s own click is not revoked by the setting', async () => {
    const t = rig()
    await toWritten(t, 'human')
    await t.host.step()
    expect(clears(t)).toBe(1)
  })
})

// 725 r4: the reviewer's three faults against the at-least-once guarantee.
describe('725 r4 · at least once, never the old conversation, never a second clear', () => {
  const cleared = async () => { const t = rig(); await toWritten(t); await t.host.step(); return t }
  it('a lost hook reply: the same pointer follows as a queued message, once', async () => {
    const t = await cleared()
    const lost = t.host.handoff('s-pm', 'c-new')! // the reply never arrives
    expect(t.h.pointed).toEqual([])
    await t.host.step()
    await settle()
    await t.host.step()
    expect(t.h.pointed).toEqual([lost])
    expect(t.host.rows()).toEqual([]) // complete: the chip is back to normal
  })
  it('the hook never reaches Workspace: the pane shows the successor and is pointed, no second /clear', async () => {
    const t = await cleared()
    t.h.pane = { ...t.h.pane, conversationId: 'c-new' }
    await t.host.step()
    await settle()
    expect(t.h.pointed).toHaveLength(1)
    expect(clears(t)).toBe(1)
  })
  it('never into the old conversation', async () => {
    const t = await cleared()
    await t.host.step()
    await settle()
    expect(t.h.pointed).toEqual([])
  })
  it('a failed completion save is harmless: re-injected only for the same successor', async () => {
    const t = await cleared()
    const save = t.deps.saveState
    t.deps.saveState = () => { throw new Error('storage unavailable') }
    const text = t.host.handoff('s-pm', 'c-new')
    t.deps.saveState = save
    const restarted = new FreshStartHost(t.deps)
    expect(restarted.handoff('s-pm', 'c-new')).toBe(text)
    expect(restarted.handoff('s-pm', 'c-later')).toBeNull()
    expect(clears(t)).toBe(1)
  })
  it('a retry during a delayed hook: no second /clear, and the delayed hook still gets it', async () => {
    const t = await cleared()
    const restarted = new FreshStartHost(t.deps)
    expect(restarted.request('pm')).toMatchObject({ ok: false })
    await restarted.step()
    expect(clears(t)).toBe(1)
    expect(restarted.handoff('s-pm', 'c-new')).toContain('hand-off note')
  })
  it('a human /clear after the successor is bound gets nothing', async () => {
    const t = await cleared()
    t.host.handoff('s-pm', 'c-new')
    expect(t.host.handoff('s-pm', 'c-human')).toBeNull()
  })
  it('cleared by someone else after the note was asked: no /clear from Workspace, that conversation is pointed', async () => {
    const t = rig()
    await toWritten(t)
    t.h.pane = { ...t.h.pane, conversationId: 'c-human' }
    await t.host.step()
    await t.host.step()
    await settle()
    expect(clears(t)).toBe(0)
    expect(t.h.pointed).toHaveLength(1)
  })
})

// 725 r5 (Opus review of r4): a caps tick reads its metrics tens of seconds before it hands them over.
describe('725 r5 · a tick measured before the clear', () => {
  const cleared = async (by: 'human' | 'auto') => {
    const t = rig()
    if (by === 'auto') t.h.caps = caps(true)
    await toWritten(t, by)
    await t.host.step()
    return t
  }
  it('Auto on: it neither replaces the bound record nor loses the queued pointer', async () => {
    const t = await cleared('auto')
    expect(t.host.handoff('s-pm', 'c-new')).toContain('hand-off note')
    await t.host.evaluate(due)
    await t.host.step()
    await settle()
    expect(t.h.saved!.records.pm?.successor).toBe('c-new')
    expect(t.h.pointed).toHaveLength(1)
    expect(t.h.saved!.requests).toEqual({})
  })
  it('Auto off: no "Fresh start suggested" again for the pane that just completed', async () => {
    const t = await cleared('human')
    const items: string[] = []
    t.deps.needsYou = (item) => { if (item) items.push(item.title) }
    t.host.handoff('s-pm', 'c-new')
    await t.host.evaluate(due)
    expect(items).toEqual([])
    expect(t.host.rows()).toEqual([])
  })
  it('a bind that lands while the tick is still measuring counts too', async () => {
    const t = await cleared('auto')
    t.deps.transcriptPath = async () => { t.host.handoff('s-pm', 'c-new'); return '/t/x.jsonl' }
    await t.host.evaluate(due)
    expect(t.h.saved!.records.pm?.successor).toBe('c-new')
    expect(t.h.saved!.requests).toEqual({})
  })
  it('a queued automatic request is dropped once its pane is no longer due; the human\'s stays', async () => {
    for (const by of ['auto', 'human'] as const) {
      const t = rig()
      t.h.caps = caps(by === 'auto')
      t.h.pane = pane({ state: 'working' })
      await t.host.evaluate(due)
      if (by === 'human') t.host.request('pm')
      await t.host.evaluate([{ ...due[0], contextPerTurn: 20_000 }])
      expect(t.host.pending('pm')).toBe(by === 'human')
    }
  })
})

it('a detection sweep correcting the launch id cannot point into the conversation that wrote the note', async () => {
  const t = rig()
  const runningConversation = 'actual-note-writer'
  // One process throughout. Its stored resume/launch id is stale at the ask.
  t.h.live = runningConversation
  const pointerRecipients: string[] = []
  t.deps.point = async (_pane, _text, wanted) => {
    if (wanted()) pointerRecipients.push(runningConversation)
    return wanted()
  }
  t.host.request('pm')
  await t.host.step()
  expect(t.h.typed[0]).toContain('Write your hand-off note')
  t.h.note = { path: 'n', mtimeMs: 1, size: 1 }
  // Detection learns the live process's id, without a clear, a hook or a new PTY.
  t.h.pane = { ...t.h.pane, conversationId: runningConversation }
  await t.host.step()
  await t.host.step()
  await settle()
  // A verified fresh start may now send /clear, but this fixture has still seen no successor.
  expect(pointerRecipients).toEqual([])
})

// 725 r6: the live process decides who wrote the note and whether it was cleared.
it('a live identity that cannot be told defers: nothing asked, and no /clear or pointer after the note', async () => {
  const t = rig()
  t.h.live = null
  t.host.request('pm')
  await t.host.step()
  expect(t.h.typed).toEqual([])
  t.h.live = 'c-old'
  await t.host.step()
  expect(t.h.typed).toHaveLength(1)
  t.h.note = { path: 'n', mtimeMs: 1, size: 1 }
  t.h.live = null
  await t.host.step()
  await settle()
  expect(clears(t)).toBe(0)
  expect(t.h.pointed).toEqual([])
})

it('a human /clear after the ask (a live-identity change) gets the pointer and no second /clear', async () => {
  const t = rig()
  t.host.request('pm')
  await t.host.step()
  t.h.note = { path: 'n', mtimeMs: 1, size: 1 }
  t.h.live = 'c-human' // the record has not caught up
  await t.host.step()
  await t.host.step()
  await settle()
  expect(clears(t)).toBe(0)
  expect(t.h.pointed).toHaveLength(1)
  expect(t.h.pane.conversationId).toBe('c-human')
})

it('an automatic /clear left unsent and erased after Auto goes off is dropped, with nothing armed', async () => {
  const t = rig()
  t.h.caps = caps(true)
  let enter: (() => boolean) | undefined
  const type = t.deps.type
  t.deps.type = async (p, line, wanted) => {
    if (line !== '/clear') return type(p, line, wanted)
    enter = wanted
    return 'unsubmitted'
  }
  await toWritten(t, 'auto')
  await t.host.step()
  t.host.setAuto('pm', false)
  expect(enter!()).toBe(false)
  expect(t.h.saved!.records).toEqual({})
  expect(t.h.saved!.requests).toEqual({})
})

it('a pointer left in the composer is not pasted there again, and is queued again in a new terminal', async () => {
  const t = rig()
  let sends = 0
  t.deps.point = async () => { sends++; return 'composer' }
  await toWritten(t)
  await t.host.step()
  t.host.handoff('s-pm', 'c-new')
  await t.host.step(); await settle()
  t.h.now += 10 * 60_000
  await t.host.step(); await settle()
  expect(sends).toBe(1)
  t.h.pane = { ...t.h.pane, sessionId: 's-restored' }
  await t.host.step(); await settle()
  expect(sends).toBe(2)
})

it('keeps the pointer outstanding while a restored terminal is actually on the writer', async () => {
  const t = rig()
  await toWritten(t)
  await t.host.step()
  expect(t.host.handoff('s-pm', 'c-new')).toContain('hand-off note')
  const recipients: string[] = []
  t.deps.point = async (_pane, _text, wanted) => {
    if (!wanted()) return false
    recipients.push(t.h.live!)
    return true
  }
  // Restored PTY, cached successor, but the operator resumed the note writer.
  t.h.pane = { ...t.h.pane, sessionId: 'replacement' }
  t.h.live = 'c-old'
  const restored = new FreshStartHost(t.deps)
  await restored.step()
  await settle()
  expect.soft(recipients).toEqual([])
  expect(t.h.saved!.records.pm.messaged).toBeFalsy()
})

// 725 r7: uncertain or different = defer, say so, and Retry keeps the record.
it('an unconfirmed recipient shows "waiting to confirm"; Retry keeps the record and sends once confirmed', async () => {
  const t = rig()
  await toWritten(t)
  await t.host.step()
  t.h.live = null
  t.host.handoff('s-pm', 'c-new')
  await t.host.step(); await settle()
  expect(t.h.pointed).toEqual([])
  expect(t.host.rows()[0]).toMatchObject({ phase: 'unconfirmed', chip: 'Fresh start: waiting to confirm' })
  expect(t.host.request('pm')).toEqual({ ok: true })
  expect(t.h.saved!.records.pm).toMatchObject({ successor: 'c-new' })
  t.h.live = 'c-new'
  await t.host.step(); await settle()
  expect(t.h.pointed).toHaveLength(1)
  expect(t.h.saved!.records.pm.messaged).toBe(true)
  expect(t.host.rows().some((r) => r.phase === 'unconfirmed')).toBe(false)
  expect(clears(t)).toBe(1)
})

it('r8: after a timeout nothing is bound by polling until Retry, which binds only a fresh conversation', async () => {
  const t = rig()
  await toWritten(t)
  t.h.type = async () => 'unsubmitted'
  await t.host.step()
  t.h.now += 4 * 60_000
  await t.host.step()
  t.h.live = 'c-new'
  await t.host.step(); await settle()
  expect(t.h.saved!.records.pm.successor).toBeNull()
  expect(t.host.request('pm')).toMatchObject({ ok: false })
  await t.host.step(); await settle()
  expect(t.h.saved!.records.pm.successor).toBe('c-new')
  expect(t.h.pointed).toHaveLength(1)
  expect(clears(t)).toBe(1)
})

it('leaves a timed-out handoff unbound when a different existing conversation is resumed', async () => {
  const t = rig()
  await toWritten(t)
  t.h.type = async () => 'unsubmitted'
  await t.host.step()
  t.h.now += 4 * 60_000
  await t.host.step()
  expect(t.host.rows()[0].phase).toBe('failed')
  // The writer never accepted the /clear. The operator later resumes an existing thread in this pane.
  t.h.live = 'preexisting-unrelated'
  t.h.pane = { ...t.h.pane, conversationId: 'preexisting-unrelated' }
  const recipients: string[] = []
  t.deps.point = async (_pane, _text, wanted) => {
    if (!wanted()) return false
    recipients.push(t.h.live!)
    return true
  }
  await t.host.step()
  await settle()
  expect.soft(recipients).toEqual([])
  expect.soft(t.h.saved!.records.pm.successor).toBeNull()
  expect(t.h.saved!.records.pm.messaged).toBeFalsy()
})

it('does not treat resuming an existing thread after the note was written as a human clear', async () => {
  const t = rig()
  await toWritten(t)
  t.h.live = 'preexisting-unrelated'
  t.h.pane = { ...t.h.pane, conversationId: 'preexisting-unrelated' }
  await t.host.step()
  await t.host.step()
  await settle()
  expect.soft(clears(t)).toBe(0)
  expect.soft(t.h.pointed).toEqual([])
  expect(t.h.saved!.records.pm?.successor).toBeFalsy()
})
