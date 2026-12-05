import { describe, expect, it } from 'vitest'
import { NEVER_BRIEFED_ACT_MS, NEVER_BRIEFED_MS, NEVER_BRIEFED_UNHEARD_MS, NeverBriefedTeller, neverBriefedNote, neverBriefedProof, neverBriefedRow, spawnerReach, type NeverBriefedFacts } from './never-briefed'

const run = 1_000_000
const blank: NeverBriefedFacts = {
  kind: 'claude', state: 'idle', suspended: false, composerDraft: false, dialog: undefined, run, untouched: true, inboxPending: 0,
  spawnedBy: 'p-lead', earlierLife: false, noSession: true, addressed: false,
}

describe('C1: neverBriefedProof needs every fact', () => {
  it('the BirdBite shape is proven at the 10-minute mark, not before', () => {
    expect(neverBriefedProof(blank, run + NEVER_BRIEFED_MS - 1)).toBeNull()
    expect(neverBriefedProof(blank, run + NEVER_BRIEFED_MS)).toEqual({ run, since: run + NEVER_BRIEFED_MS, upMs: NEVER_BRIEFED_MS })
    expect(neverBriefedProof({ ...blank, state: 'unknown' }, run + NEVER_BRIEFED_MS)).not.toBeNull()
  })

  const now = run + 16 * 3_600_000
  it.each<[string, Partial<NeverBriefedFacts>]>([
    ['a Codex pane', { kind: 'codex' }],
    ['an Antigravity pane', { kind: 'antigravity' }],
    ['a pane the human opened', { spawnedBy: undefined }],
    ['a restored or earlier pane (a conversation, then a fresh start)', { earlierLife: true }],
    ['briefed, turned, keyed or resumed in this PTY', { untouched: false }],
    ['human typing (a draft)', { composerDraft: true }],
    ['a composer not proven empty', { composerDraft: undefined }],
    ['a CLI screen up', { dialog: 'trust' }],
    ['a message waiting', { inboxPending: 1 }],
    ['briefed, as the ledger says', { addressed: true }],
    ['the ledger unread', { addressed: null }],
    ['asleep or queued', { suspended: true }],
    ['working', { state: 'working' }],
    ['at a prompt only a human can answer', { state: 'blocked' }],
    ['a turn that ended on a question', { state: 'awaiting' }],
    ['its own background work', { state: 'monitoring' }],
    ['never painted', { state: 'starting' }],
    ['a conversation file exists', { noSession: false }],
    ['no known start', { run: 0 }],
  ])('not taken: %s', (_why, change) => {
    expect(neverBriefedProof({ ...blank, ...change }, now)).toBeNull()
  })
})

describe('C1: what the spawner and the human read', () => {
  const pane = { paneId: 'p-blank', tabId: 't-1', name: 'Builder @x\nY', upMs: 12.5 * 60_000 }
  it('the line names the pane, how long, and both ways out; one line, no mention', () => {
    const note = neverBriefedNote(pane)
    expect(note).toBe("[workspace] Builder (at)x Y (pane p-blank), which you started, has been up 12 min and never got its brief: no message reached it and it has no conversation. It no longer holds a live-agent slot (nothing was closed or typed). Send its brief: workspace.agents.queueInput({ paneId: 'p-blank', prompt: '<its brief>' }). If it is not needed, close it: workspace.layout.closePane({ tabId: 't-1', paneId: 'p-blank' }). Told once.")
    expect(note).not.toMatch(/[\n@]/)
  })
  it('r2 (Fable §3.3): the line names its role and start, and the failed message the ledger holds', () => {
    const at = Date.UTC(2026, 11, 2, 21, 4)
    const note = neverBriefedNote({ ...pane, role: 'Builder', startedAt: at, failed: { at: at + 60_000, error: 'agent is queued\nfor a slot' } })
    expect(note).toContain('(pane p-blank; Builder; started 21:04Z), which you started')
    expect(note).toContain('no conversation. A message to it at 21:05Z failed (agent is queued for a slot). It no longer holds')
    expect(note).not.toMatch(/\n/)
  })
  it('the row says who started it and why that one cannot be told', () => {
    expect(neverBriefedRow(pane, 'Orchard Lead', 'limit')).toEqual({
      title: 'has had no brief for 12 min',
      detail: 'It was started by Orchard Lead, which is stopped at its usage limit, so it cannot be told. It no longer holds a live-agent slot. Open it and give it its task, or close it.',
    })
    expect(neverBriefedRow(pane, 'pane 1a2b3c4d', 'closed').detail).toMatch(/^It was started by pane 1a2b3c4d, which is closed, so it cannot be told\./)
    expect(neverBriefedRow(pane, 'Lead', 'sign-in').detail).toContain('which is waiting at a sign-in, so it cannot be told.')
    expect(neverBriefedRow(pane, 'Lead', 'unbriefed').detail).toContain('which never got its own brief either.')
    expect(neverBriefedRow(pane, 'Lead', 'exited').detail).toContain('which is no longer running, so it cannot be told.')
    expect(neverBriefedRow(pane, 'Lead', 'unreached').detail).toContain('which was woken and told, but the message never arrived.')
  })
  it('r2 (founder, card 802123df): an awake, asleep or archived spawner is woken and told; only one that cannot act gets the row', () => {
    const f = { live: true, archived: false, capacityStop: null, exited: false, unbriefed: false } as const
    expect(spawnerReach(f)).toBe('wake') // awake, or asleep in place: queueInput wakes it
    expect(spawnerReach({ ...f, live: false, archived: true })).toBe('wake') // archived: queueInput's archivedWaker
    expect(spawnerReach({ ...f, capacityStop: 'usage' })).toBe('limit')
    expect(spawnerReach({ ...f, capacityStop: 'model' })).toBe('limit')
    expect(spawnerReach({ ...f, capacityStop: 'login' })).toBe('sign-in')
    expect(spawnerReach({ ...f, unbriefed: true })).toBe('unbriefed')
    expect(spawnerReach({ ...f, exited: true })).toBe('exited')
    expect(spawnerReach({ ...f, live: false })).toBe('exited') // listed, not archived, no PTY: nothing to wake
  })
  it('the teller tells once per pane per run, and again only for a new run', () => {
    const t = new NeverBriefedTeller()
    expect(t.due('p', 1)).toBe(true)
    t.noteTold('p', 1)
    expect(t.due('p', 1)).toBe(false)
    // Still up (whether or not it is released this sweep): not told again.
    t.retain(new Set(['p']))
    expect(t.due('p', 1)).toBe(false)
    expect(t.due('p', 2)).toBe(true)
    // Closed or archived: forgotten.
    t.retain(new Set())
    expect(t.toldPanes()).toEqual([])
  })
})

describe('C1: the host tells once per pane per run, even if the pane counts again for a while', () => {
  it('released → a message waits (counts again) → it expires (released again, same run): still one line', async () => {
    const { NeverBriefedHost } = await import('./never-briefed-host')
    const now = run + NEVER_BRIEFED_MS
    let pty = { kind: 'claude', state: 'idle', suspended: false, composerDraft: false as boolean | undefined, dialog: undefined, run, untouched: true, inboxPending: 0 }
    let releasedRun: number | null = null
    const told: string[] = []
    const host = new NeverBriefedHost({
      panes: () => [{ sessionId: 's-blank', paneId: 'p-blank', tabId: 't', kind: 'claude', displayName: 'Blank' }, { sessionId: 's-lead', paneId: 'p-lead', tabId: 't', kind: 'claude', displayName: 'Lead' }],
      leaf: (paneId) => paneId === 'p-blank' ? { spawnedByPaneId: 'p-lead' } : {},
      verdict: (id) => id === 's-blank' ? { liveness: 'stuck', cause: 'no-session', transcript: 'absent', observedAt: now } : { liveness: 'alive', cause: null },
      ptyFacts: (id) => id === 's-blank' ? pty as never : null,
      addressed: async () => false,
      release: (_id, r) => { if (releasedRun === r) return false; releasedRun = r; return true },
      revoke: () => {},
      unbriefedSince: (id) => id === 's-blank' && releasedRun !== null && pty.inboxPending === 0 ? now : null,
      spawner: () => ({ sessionId: 's-lead', paneId: 'p-lead', name: 'Lead', reach: 'wake' }),
      tellSpawner: async (_s, line) => { told.push(line.text) },
      priorLine: async () => false,
      failedAttempt: async () => null,
      raiseRow: () => { throw new Error('the spawner is awake: no row') },
      resolveRow: () => {},
      now: () => now,
    })
    await host.pass()
    expect(told).toHaveLength(1)
    pty = { ...pty, inboxPending: 1 }
    await host.pass()
    pty = { ...pty, inboxPending: 0 }
    releasedRun = null
    await host.pass()
    await host.pass()
    expect(releasedRun).toBe(run)
    expect(told).toHaveLength(1)
  })
})

describe('C1 r2 (review r1, founder card 802123df): a line the spawner never got becomes the founder\'s row; one waiting or delivered is told nothing more', () => {
  async function setup() {
    const { NeverBriefedHost } = await import('./never-briefed-host')
    const now = run + NEVER_BRIEFED_MS
    const state = { spawner: 'awake' as 'awake' | 'gone', released: false }
    const told: Array<{ text: string; undelivered: () => void }> = []
    const rows: string[] = []
    const host = new NeverBriefedHost({
      panes: () => [{ sessionId: 's-blank', paneId: 'p-blank', tabId: 't', kind: 'claude', displayName: 'Blank' }],
      leaf: () => ({ spawnedByPaneId: 'p-lead' }),
      verdict: () => ({ liveness: 'stuck', cause: 'no-session', transcript: 'absent', observedAt: now }),
      ptyFacts: () => ({ kind: 'claude', state: 'idle', suspended: false, composerDraft: false, dialog: undefined, run, untouched: true, inboxPending: 0 }) as never,
      addressed: async () => false,
      release: () => { if (state.released) return false; state.released = true; return true },
      revoke: () => { state.released = false },
      unbriefedSince: () => (state.released ? now : null),
      spawner: () => (state.spawner === 'awake' ? { sessionId: 's-lead', paneId: 'p-lead', name: 'Lead', reach: 'wake' as const } : null),
      tellSpawner: async (_s, line, on) => { told.push({ text: line.text, undelivered: () => on.undelivered() }) },
      priorLine: async () => false,
      failedAttempt: async () => null,
      raiseRow: (_p, row) => { rows.push(row.title); return true },
      resolveRow: () => {},
      now: () => now,
    })
    return { host, state, told, rows, now }
  }

  it('still waiting or delivered: one line, however many sweeps', async () => {
    const { host, told, now } = await setup()
    for (let i = 0; i < 4; i++) await host.pass(now)
    expect(told).toHaveLength(1)
  })

  it('the inbox settles it undelivered: the next sweep raises the row once, and the spawner is not woken again', async () => {
    const { host, told, rows, now } = await setup()
    await host.pass(now)
    told[0].undelivered()
    await host.pass(now)
    await host.pass(now)
    expect(told).toHaveLength(1)
    expect(rows).toEqual(['has had no brief for 10 min'])
  })

  it('undelivered and the spawner is gone since: the human gets the row instead', async () => {
    const { host, state, told, rows, now } = await setup()
    await host.pass(now)
    told[0].undelivered()
    state.spawner = 'gone'
    await host.pass(now)
    expect(told).toHaveLength(1)
    expect(rows).toEqual(['has had no brief for 10 min'])
  })

  it('undelivered before the inbox even answered: not marked told; the next sweep raises the row', async () => {
    const { host, told, rows, now } = await setup()
    ;(host as any).ports.tellSpawner = async (_s: unknown, line: { text: string }, on: { undelivered(): void }) => { on.undelivered(); told.push({ text: line.text, undelivered: () => on.undelivered() }) }
    await host.pass(now)
    expect(rows).toEqual([])
    await host.pass(now)
    await host.pass(now)
    expect(told).toHaveLength(1)
    expect(rows).toEqual(['has had no brief for 10 min'])
  })

  it('a verdict from an earlier sweep is not fresh: nothing is released', async () => {
    const { host, state, told, now } = await setup()
    await host.pass(now + 60_000)
    expect(state.released).toBe(false)
    expect(told).toEqual([])
  })
})

describe('C1 r2 (Fable EVALUATION.md §3.1, PM): "told" is not "handled": the founder\'s row once, no second line or wake', () => {
  const T = Date.UTC(2026, 11, 3, 9, 0)
  async function told(spawner: Record<string, unknown> | null = {}, prior: { at: number; deliveredAt?: number; failed?: true } | false | null = false, wakeThrows: boolean | 'record' = false) {
    const { NeverBriefedHost, LineNotRecorded } = await import('./never-briefed-host')
    const state = { now: run + NEVER_BRIEFED_MS, spawner: (spawner && { sessionId: 's-lead', paneId: 'p-lead', name: 'Orchard Lead', reach: 'wake', ...spawner }) as Record<string, unknown> | null, released: false, lookup: 'absent' as 'absent' | 'unread' }
    const lines: Array<{ text: string; on: { delivered(at: number): void; undelivered(): void } }> = []
    const rows: Array<{ title: string; detail: string }> = []
    const resolved: number[] = []
    const host = new NeverBriefedHost({
      panes: () => [{ sessionId: 's-blank', paneId: 'p-blank', tabId: 't', kind: 'claude', displayName: 'Ada K.' }],
      leaf: () => ({ spawnedByPaneId: 'p-lead' }),
      verdict: () => ({ liveness: 'stuck', cause: 'no-session', transcript: state.lookup, observedAt: state.now }),
      ptyFacts: () => ({ kind: 'claude', state: 'idle', suspended: false, composerDraft: false, dialog: undefined, run, untouched: true, inboxPending: 0 }) as never,
      addressed: async () => false,
      release: () => { if (state.released) return false; state.released = true; return true },
      revoke: () => { state.released = false },
      unbriefedSince: () => (state.released ? run + NEVER_BRIEFED_MS : null),
      spawner: () => state.spawner as never,
      tellSpawner: async (_s, line, on) => { lines.push({ text: line.text, on }); if (wakeThrows === 'record') throw new LineNotRecorded('journal unavailable'); if (wakeThrows) throw new Error('asleep pane p-lead could not be woken') },
      priorLine: async () => prior,
      failedAttempt: async () => null,
      raiseRow: (_p, row) => { rows.push(row); return true },
      resolveRow: () => { resolved.push(state.now) },
      now: () => state.now,
    })
    const sweep = async (ms = 60_000) => { state.now += ms; await host.pass(state.now) }
    await host.pass(state.now)
    return { host, state, lines, rows, resolved, sweep }
  }
  const details = (rows: Array<{ detail: string }>) => rows.map((r) => r.detail.replace(/ It no longer holds.*$/, ''))

  it('its wake waits for a slot: the row at the next sweep, once', async () => {
    const t = await told()
    expect(t.lines).toHaveLength(1)
    t.state.spawner!.slotQueued = true
    for (let i = 0; i < 4; i++) await t.sweep()
    expect(t.lines).toHaveLength(1)
    expect(details(t.rows)).toEqual([expect.stringMatching(/^It was started by Orchard Lead, which was told at \d\d:\d\dZ but is still waiting for a free running-agent place to wake up\.$/)])
  })

  it('woken, but stopped at its usage limit: the row at once', async () => {
    const t = await told()
    t.state.spawner!.reach = 'limit'
    await t.sweep(); await t.sweep()
    expect(t.lines).toHaveLength(1)
    expect(details(t.rows)).toEqual([expect.stringMatching(/which was told at \d\d:\d\dZ but is stopped at its usage limit\.$/)])
  })

  it('its resume never armed its wake hook: the row at once', async () => {
    const t = await told()
    t.state.spawner!.resumeFailed = true
    await t.sweep()
    expect(details(t.rows)).toEqual([expect.stringMatching(/but did not come back up to read it\.$/)])
  })

  it('closed after it was told: the row', async () => {
    const t = await told()
    t.state.spawner = null
    await t.sweep()
    expect(details(t.rows)).toEqual([expect.stringMatching(/^It was started by pane p-lead, which was told at \d\d:\d\dZ but is closed\.$/)])
  })

  it('still undelivered with no state to show why: the row only after NEVER_BRIEFED_UNHEARD_MS', async () => {
    const t = await told()
    await t.sweep(NEVER_BRIEFED_UNHEARD_MS - 60_000)
    expect(t.rows).toEqual([])
    await t.sweep(60_000)
    expect(details(t.rows)).toEqual([expect.stringMatching(/but has not received the message in 15 min\.$/)])
    expect(t.lines).toHaveLength(1)
  })

  it('delivered and still unbriefed: the row only after NEVER_BRIEFED_ACT_MS from delivery, once', async () => {
    const t = await told()
    const deliveredAt = t.state.now + 30_000
    t.lines[0].on.delivered(deliveredAt)
    await t.sweep(NEVER_BRIEFED_ACT_MS - 60_000)
    expect(t.rows).toEqual([])
    await t.sweep(60_000)
    for (let i = 0; i < 3; i++) await t.sweep()
    expect(details(t.rows)).toEqual([expect.stringMatching(/which got the message at \d\d:\d\dZ and has not acted on it in 30 min\.$/)])
    expect(t.lines).toHaveLength(1)
  })

  it('briefed in time: no row (it counts again, so nothing follows it up)', async () => {
    const t = await told()
    t.lines[0].on.delivered(t.state.now)
    t.state.released = false
    ;(t.host as any).ports.release = () => false
    await t.sweep(NEVER_BRIEFED_ACT_MS + 60_000)
    expect(t.rows).toEqual([])
  })

  it('r2 (Fable §3.2): after a restart the ledger shows the line: no second line (no second wake); its follow-up still runs', async () => {
    const t = await told({}, { at: T, deliveredAt: T + 20_000 })
    expect(t.lines).toEqual([])
    t.state.now = T + 20_000 + NEVER_BRIEFED_ACT_MS
    await t.sweep()
    expect(details(t.rows)).toEqual(['It was started by Orchard Lead, which got the message at 09:00Z and has not acted on it in 30 min.'])
  })

  it('r2 (Fable §3.2): the ledger shows the earlier line failed: the row at once, no second line (no second wake)', async () => {
    const t = await told({}, { at: T, failed: true })
    expect(t.lines).toEqual([])
    expect(details(t.rows)).toEqual(['It was started by Orchard Lead, which was told at 09:00Z, but the message never arrived.'])
    await t.sweep(); await t.sweep()
    expect(t.lines).toEqual([])
    expect(t.rows).toHaveLength(1)
  })

  it('r3 (review r2 item 1): spawner closed → row; an unreadable sweep takes it down; proven again → the row again; no line ever', async () => {
    const t = await told(null)
    expect(t.rows).toHaveLength(1)
    t.state.lookup = 'unread'
    await t.sweep()
    expect(t.state.released).toBe(false)
    expect(t.resolved).toHaveLength(1)
    t.state.lookup = 'absent'
    await t.sweep(); await t.sweep()
    expect(t.state.released).toBe(true)
    expect(details(t.rows)).toEqual(['It was started by pane p-lead, which is closed, so it cannot be told.', 'It was started by pane p-lead, which is closed, so it cannot be told.'])
    expect(t.lines).toEqual([])
  })

  it('r3 (review r2 item 1): a follow-up row taken down by an unreadable sweep comes back when proven again; still one line, one wake', async () => {
    const t = await told()
    t.state.spawner!.slotQueued = true
    await t.sweep()
    expect(t.rows).toHaveLength(1)
    t.state.lookup = 'unread'
    await t.sweep()
    expect(t.resolved).toHaveLength(1)
    t.state.lookup = 'absent'
    await t.sweep(); await t.sweep()
    expect(t.rows).toHaveLength(2)
    expect(details(t.rows)[1]).toMatch(/but is still waiting for a free running-agent place to wake up\.$/)
    expect(t.lines).toHaveLength(1)
  })

  it('r3 (review r2 item 2): the line cannot be recorded → nobody woken, no row; the next sweep tries again', async () => {
    const t = await told({}, false, 'record')
    expect(t.lines).toHaveLength(1)
    expect(t.rows).toEqual([])
    ;(t.host as any).ports.tellSpawner = async (_s: unknown, line: { text: string }, on: unknown) => { t.lines.push({ text: line.text, on: on as never }) }
    await t.sweep()
    expect(t.lines).toHaveLength(2)
    expect(t.rows).toEqual([])
  })

  it('r2 (Fable §3.2): the ledger unread proves nothing: nobody is told or woken this sweep; the next reads it again', async () => {
    const t = await told({}, null)
    await t.sweep()
    expect(t.lines).toEqual([])
    expect(t.rows).toEqual([])
    ;(t.host as any).ports.priorLine = async () => false
    await t.sweep()
    expect(t.lines).toHaveLength(1)
  })

  it('a spawner whose pane cannot take the line (its wake threw): the row next sweep, never a second attempt', async () => {
    const t = await told({}, false, true)
    await t.sweep(); await t.sweep(); await t.sweep()
    expect(t.lines).toHaveLength(1)
    expect(details(t.rows)).toEqual([expect.stringMatching(/which was told at \d\d:\d\dZ, but the message never arrived\.$/)])
  })

})
