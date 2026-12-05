import { describe, expect, it } from 'vitest'
import { DEFAULT_CONTEXT_CAPS } from '../../../shared/context-caps'
import { ContextCapsHost, HANDOFF_WAIT_MS, type AccountFacts, type CapsState, type ContextCapsDeps, type LaneFacts, type PaneFacts, type RotationCardInput, type RotationPick, type WallCardInput, type WallPick } from './host'

const T0 = 1_700_000_000_000
const pane = (over: Partial<PaneFacts> = {}): PaneFacts => ({
  paneId: 'p1', sessionId: 's1', tabId: 't1', name: 'Norah Z. — Accounts', roleLabel: 'Accounts', group: 'Backend', lead: false,
  projectId: 'proj', projectPath: '/w', cwd: '/w', conversationId: 'c1', account: 'acct', state: 'idle', lastAgentOutputAt: T0 - 15 * 60_000, protectedPane: false, ...over,
})

interface Fake { deps: ContextCapsDeps; notices: string[]; lines: string[]; rotated: string[]; compacts: string[]; cards: WallCardInput[]; rotationCards: RotationCardInput[]; ticker: string[]; withdrawn: string[]; pauses: Array<[string, boolean, string[]]>; holds: Array<[string, boolean]>; events: string[]; state: CapsState | null; decide: (d: WallPick | 'expired' | 'answered') => void; decideRotation: (d: RotationPick | 'expired' | 'answered') => void; requests: Array<{ dies: string[] }> }
/** Default: a 1M window reported by the harness, 700k/turn (70 %: over the 60 % share). */
function fake(opts: { panes?: PaneFacts[]; lanes?: Record<string, LaneFacts[]>; lastInput?: number; hourInput?: number; now?: () => number; rotate?: boolean; account?: Partial<AccountFacts> | null; handoff?: string | null; rotateOk?: boolean; window?: number | null; openWork?: Map<string, Array<{ code: string; detail: string }>> | null; dies?: string[]; compact?: 'typed' | 'withdrawn' | 'failed' } = {}): Fake {
  const f: Fake = { notices: [], lines: [], rotated: [], compacts: [], cards: [], rotationCards: [], ticker: [], withdrawn: [], pauses: [], holds: [], events: [], state: null, decide: () => {}, decideRotation: () => {}, requests: [], deps: null! }
  const acct = (): AccountFacts | null => opts.account === null ? null : { id: 'acct', label: 'Default Claude', tokensLeft: null, tokensPerHour: null, hoursToReset: null, wallAt: null, weekLeftPercent: 50, ...(opts.account ?? {}) }
  let now = opts.now ?? (() => T0)
  f.deps = {
    now: () => now(),
    // 236 made the A/B the default; these tests are the `handoff` mode's (the A/B has its own: handoff-compact.test.ts).
    caps: () => ({ ...DEFAULT_CONTEXT_CAPS, atCap: 'handoff' }),
    setCaps: () => {},
    usage: async () => new Map([['c1', { lastAt: T0 - 60_000, lastInput: opts.lastInput ?? 700_000, lastFresh: 5_000, hourInput: opts.hourInput ?? 5_000_000, hourFresh: 100_000, hourOut: 20_000, hourMessages: 20 }]]),
    panes: () => opts.panes ?? [pane()],
    contextWindow: () => opts.window === null ? null : { size: opts.window ?? 1_000_000, source: 'claude-statusline' },
    openWork: async () => opts.openWork === undefined ? new Map() : opts.openWork,
    compact: async (p, cmd) => { f.compacts.push(`${p.paneId}: ${cmd}`); return opts.compact ?? 'typed' },
    ask: async (p, text) => { f.notices.push(`${p.paneId}: ${text}`); return 'typed' },
    handoffPath: () => '/w/tmp/handoff/Norah Z..md',
    noteStat: () => null,
    paneBound: async () => opts.dies ?? [],
    rotationCard: async (input) => { f.rotationCards.push(input); return { id: `rcard${f.rotationCards.length}`, decided: new Promise((res) => { f.decideRotation = res }) } },
    lanes: (id) => opts.lanes?.[id] ?? [],
    account: () => acct(),
    accounts: () => { const a = acct(); return a ? [a] : [] },
    printInPane: (p, line) => { f.lines.push(`${p.paneId}: ${line}`) },
    ticker: (n) => { f.ticker.push('text' in n ? n.text : `${n.account.label} ${n.level.level} (was ${n.previous}): ${n.actions.join(' · ')}`) },
    withdrawCard: (id) => { f.withdrawn.push(id) },
    setPause: (id, on, except) => { f.pauses.push([id, on, except]) },
    setLaneHold: (id, on) => { f.holds.push([id, on]) },
    notify: async (p, text) => { f.notices.push(`${p.paneId}: ${text}`); return 'delivered' },
    readHandoff: () => opts.handoff === undefined || opts.handoff === null ? null : { path: '/w/tmp/handoff/Norah Z..md', text: opts.handoff },
    transcriptPath: async () => '/t/c1.jsonl',
    rotate: async (req) => { f.rotated.push(req.pane.paneId); f.requests.push({ dies: req.dies }); return opts.rotateOk === false ? { ok: false, error: 'boom' } : { ok: true, recordPath: '/r/p1.json', successor: { paneId: 'p2', sessionId: 's2', name: req.pane.name }, lanesMoved: ['165/x'] } },
    wallCard: async (input) => { f.cards.push(input); return { id: `card${f.cards.length}`, decided: new Promise((res) => { f.decide = res }) } },
    rolePackPath: () => '/skill/SKILL.md',
    telemetry: (e) => f.events.push(String(e.event)),
    loadState: () => f.state,
    saveState: (s) => { f.state = JSON.parse(JSON.stringify(s)) },
    inbox: () => {},
    liveRotation: () => opts.rotate !== false,
  }
  void now
  return f
}

describe('context caps host', () => {
  it('measures per agent from the ledger and evaluates caps per role', async () => {
    const f = fake({ lastInput: 120_000 })
    const snap = await new ContextCapsHost(f.deps).snapshot()
    expect(snap.agents[0].contextPerTurn).toBe(120_000)
    expect(snap.agents[0].contextWindow).toBe(1_000_000)
    expect(snap.agents[0].cacheHitShare).toBeCloseTo(0.98)
    expect(snap.agents[0].verdict.level).toBe('ok')
    expect(snap.proposals).toEqual([])
    expect(snap.top[0].name).toBe('Norah Z. — Accounts')
  })

  it('tells the agent first, with the numbers; never tells and rotates in one tick', async () => {
    const f = fake({ lastInput: 700_000 })
    const h = new ContextCapsHost(f.deps)
    const r = await h.tick()
    expect(r.told).toEqual(['p1']); expect(r.rotated).toEqual([])
    expect(f.notices[0]).toMatch(/context 700k\/turn is 70 % of its 1\.0M window \(compacts at 60 % = 600k\)/)
    expect(f.notices[0]).toMatch(/tmp\/handoff\/<your name>\.md/)
    expect(f.state?.told.p1).toBe(T0)
    expect(f.events).toContain('told')
  })

  it('never rotates mid-work: a working agent or one mid-lane is told, then waits', async () => {
    const f = fake({ lastInput: 700_000, panes: [pane({ state: 'working' })] })
    const h = new ContextCapsHost(f.deps)
    await h.tick(); const r = await h.tick()
    expect(r.rotated).toEqual([]); expect(f.rotated).toEqual([])
    const rows = await h.dryRun()
    expect(rows[0].action).toBe('wait'); expect(rows[0].why).toMatch(/working now/)
    const g = fake({ lastInput: 700_000, lanes: { p1: [{ id: '165/x', state: 'delivered', role: 'owner', pointer: null }] } })
    const h2 = new ContextCapsHost(g.deps)
    await h2.tick(); await h2.tick()
    expect(g.rotated).toEqual([])
    expect((await h2.dryRun())[0].why).toMatch(/165\/x is delivered; waits until/)
  })

  it('a review in progress blocks rotation', async () => {
    const f = fake({ lastInput: 700_000, lanes: { p1: [{ id: '165/x', state: 'reviewing', role: 'reviewer', pointer: null }] } })
    const h = new ContextCapsHost(f.deps)
    await h.tick(); await h.tick()
    expect(f.rotated).toEqual([])
    expect((await h.dryRun())[0].why).toMatch(/review is in progress/)
  })

  it('rotates at the boundary: idle ≥ 10 min with no open lane, after asking for the hand-off note', async () => {
    let now = T0
    const f = fake({ lastInput: 700_000, now: () => now })
    const h = new ContextCapsHost(f.deps)
    await h.tick() // told
    let r = await h.tick() // asks for the note
    expect(r.rotated).toEqual([]); expect(f.notices[1]).toMatch(/Rotating now/)
    now += HANDOFF_WAIT_MS + 1
    r = await h.tick()
    expect(r.rotated).toEqual(['p1']); expect(f.rotated).toEqual(['p1'])
    expect(f.state?.lastRotationAt['Norah Z.']).toBe(now)
    expect(f.state?.rotations[0]).toMatchObject({ from: 'p1', to: 'p2', lanes: ['165/x'] })
    expect(f.events).toContain('rotated')
  })

  it('rotates immediately when the hand-off note is already written; the brief is pointers only', async () => {
    const f = fake({ lastInput: 700_000, handoff: 'lane 165/x delivered; next: wait for review; files: a.ts' })
    let brief = ''
    const rotate = f.deps.rotate
    f.deps.rotate = async (req) => { brief = req.brief('/r/p1.json'); expect(req.handoff).toBe('lane 165/x delivered; next: wait for review; files: a.ts'); return rotate(req) }
    const h = new ContextCapsHost(f.deps)
    await h.tick(); const r = await h.tick()
    expect(r.rotated).toEqual(['p1'])
    expect(brief.startsWith('You are Norah Z. — Accounts.')).toBe(true)
    expect(brief).toMatch(/Hand-off note: \/w\/tmp\/handoff/); expect(brief).toMatch(/Retirement record: \/r\/p1.json/)
    expect(brief.length).toBeLessThanOrEqual(2_000)
  })

  it('the agent can defer once; a second deferral is refused; a deferral holds the rotation', async () => {
    const f = fake({ lastInput: 700_000, handoff: 'note' })
    const h = new ContextCapsHost(f.deps)
    expect(h.defer('p1', 'x').ok).toBe(false)
    await h.tick()
    expect(h.defer('p1', 'need this context for the fix round')).toEqual({ ok: true })
    expect(h.defer('p1', 'again').ok).toBe(false)
    await h.tick()
    expect(f.rotated).toEqual([])
    expect((await h.dryRun())[0]).toMatchObject({ action: 'deferred' })
    expect(f.events).toContain('deferred')
  })

  it('protected panes (founder, perma) are proposals only — nothing typed, nothing rotated; one rotation per hour', async () => {
    const f = fake({ lastInput: 700_000, handoff: 'note', panes: [pane({ protectedPane: true })] })
    const h = new ContextCapsHost(f.deps)
    await h.tick(); await h.tick()
    expect(f.rotated).toEqual([]); expect(f.notices).toEqual([])
    expect((await h.dryRun())[0].action).toBe('protected')
    const g = fake({ lastInput: 700_000, handoff: 'note' })
    g.state = { told: {}, deferred: {}, lastRotationAt: { 'Norah Z.': T0 - 20 * 60_000 }, accounts: {}, rotations: [], compactions: {}, approved: {}, declined: {}, rotationCards: {}, arms: {}, episodes: {}, pendingHandoff: {} }
    const h2 = new ContextCapsHost(g.deps)
    await h2.tick(); await h2.tick()
    expect(g.rotated).toEqual([])
    expect((await h2.dryRun())[0].why).toMatch(/rotated 20 min ago/)
  })

  it('rotation off (default): proposals and notices only', async () => {
    const f = fake({ lastInput: 700_000, handoff: 'note', rotate: false })
    const h = new ContextCapsHost(f.deps)
    await h.tick(); await h.tick()
    expect(f.rotated).toEqual([]); expect(f.notices.length).toBe(1)
  })

  it('a failed rotation is reported and retried next boundary, not hidden', async () => {
    const f = fake({ lastInput: 700_000, handoff: 'note', rotateOk: false })
    const h = new ContextCapsHost(f.deps)
    await h.tick(); const r = await h.tick()
    expect(r.rotated).toEqual([]); expect(f.events).toContain('rotation-failed')
  })

  it('at most three notices per tick, largest context first; the rest are told on later ticks', async () => {
    const panes = ['a', 'b', 'c', 'd', 'e'].map((id) => pane({ paneId: id, sessionId: `s-${id}`, conversationId: `c-${id}`, name: `${id.toUpperCase()} — Agent` }))
    const f = fake({ panes })
    f.deps.usage = async () => new Map(panes.map((p, i) => [p.conversationId!, { lastAt: T0 - 60_000, lastInput: 700_000 + i * 10_000, lastFresh: 0, hourInput: 1_000_000, hourFresh: 0, hourOut: 0, hourMessages: 1 }]))
    const h = new ContextCapsHost(f.deps)
    expect((await h.tick()).told).toEqual(['e', 'd', 'c'])
    expect((await h.tick()).told).toEqual(['b', 'a'])
  })

  it('the shares can be changed one at a time', () => {
    let caps = DEFAULT_CONTEXT_CAPS
    const f = fake(); f.deps.caps = () => caps; f.deps.setCaps = (c) => { caps = c }
    const h = new ContextCapsHost(f.deps)
    expect(h.setCaps({ compactShare: { ...caps.compactShare, normal: 0.5 } }).compactShare).toEqual({ normal: 0.5, watch: 0.35 })
  })
})


describe('capacity levels (PLAN-CAPACITY-ALERTS): the harness acts, the human sees the state', () => {
  const H = 3600_000
  const two = [pane({ paneId: 'p1', conversationId: 'c1', name: 'Isaac A. — Agent' }), pane({ paneId: 'p2', sessionId: 's2', conversationId: 'c2', name: 'Nils Y. — Agent', state: 'working' })]
  const usage = (ids: string[], perTurn = 400_000) => async () => new Map(ids.map((c) => [c, { lastAt: T0 - 60_000, lastInput: perTurn, lastFresh: 0, hourInput: 10_000_000, hourFresh: 0, hourOut: 0, hourMessages: 5 }]))
  const settle = () => new Promise((r) => setTimeout(r, 0))

  it('normal: nothing — no ticker, no card, no pause; rotation follows Settings (off)', async () => {
    const f = fake({ panes: two, account: { tokensLeft: 100_000_000, tokensPerHour: 1_000_000, hoursToReset: 20 }, handoff: 'note', rotate: false })
    f.deps.usage = usage(['c1', 'c2'])
    const h = new ContextCapsHost(f.deps)
    await h.tick(); await h.tick(); await h.tick()
    expect(f.ticker).toEqual([]); expect(f.cards).toEqual([]); expect(f.rotated).toEqual([])
    expect(f.pauses.every(([, on]) => !on)).toBe(true); expect(f.holds.every(([, on]) => !on)).toBe(true)
    expect(h.accountLevels()[0]).toMatchObject({ level: 'normal', rotated: 0, paused: false, laneHold: false })
  })

  it('watch with Rotate live OFF: the setting wins — nothing rotates; ONE card per account asks; the human\'s OK rotates at the next boundary (191)', async () => {
    const f = fake({ panes: two, account: { tokensLeft: 100_000_000, tokensPerHour: 4_600_000, hoursToReset: 20 }, handoff: 'note', rotate: false, dies: ['2× background shell (npm run dev)'] })
    f.deps.usage = usage(['c1', 'c2'])
    const h = new ContextCapsHost(f.deps)
    await h.tick() // level; the notices of this tick used the normal share (the level is new)
    expect(f.ticker[0]).toMatch(/^Default Claude watch \(was normal\): .*agents compact at 35 % of their window at their next boundary · rotation only on your OK \(card\)/)
    await h.tick() // told at the watch share
    expect(f.notices[0]).toMatch(/Stops with this pane if it rotates: 2× background shell \(npm run dev\)\./)
    let r = await h.tick()
    expect(r.rotated).toEqual([]); expect(f.rotated).toEqual([])
    expect(r.cards).toEqual(['acct'])
    expect(f.rotationCards).toHaveLength(1)
    expect(f.rotationCards[0].agents.map((a) => a.paneId)).toEqual(['p1']) // p2 is working: not at a boundary
    expect(f.rotationCards[0].agents[0].dies).toEqual(['2× background shell (npm run dev)'])
    expect((await h.dryRun()).find((x) => x.paneId === 'p1')?.action).toBe('propose')
    await h.tick(); expect(f.rotationCards).toHaveLength(1) // one open card per account
    f.decideRotation('rotate'); await settle()
    r = await h.tick()
    expect(r.rotated).toEqual(['p1'])
    expect(f.requests[0].dies).toEqual(['2× background shell (npm run dev)'])
    expect(f.ticker.at(-1)).toMatch(/^Isaac A\. rotated · context 400k → fresh · lane 165\/x continues · stopped with it: 2× background shell \(npm run dev\)$/)
    expect(h.accountLevels()[0]).toMatchObject({ level: 'watch', rotated: 1 })
  })

  it('watch with Rotate live OFF: "leave them" (or no answer) means nothing happens, and the pane is not asked about again', async () => {
    const f = fake({ panes: two, account: { tokensLeft: 100_000_000, tokensPerHour: 4_600_000, hoursToReset: 20 }, handoff: 'note', rotate: false })
    f.deps.usage = usage(['c1', 'c2'])
    const h = new ContextCapsHost(f.deps)
    await h.tick(); await h.tick(); await h.tick()
    expect(f.rotationCards).toHaveLength(1)
    f.decideRotation('expired'); await settle()
    await h.tick(); await h.tick()
    expect(f.rotated).toEqual([]); expect(f.rotationCards).toHaveLength(1)
    expect(f.state?.declined.p1).toBe(T0)
  })

  it('343: a text-only answer to the rotation card is a decision, never the OK: nothing rotates and the pane is not asked again', async () => {
    const f = fake({ panes: two, account: { tokensLeft: 100_000_000, tokensPerHour: 4_600_000, hoursToReset: 20 }, handoff: 'note', rotate: false })
    f.deps.usage = usage(['c1', 'c2'])
    const h = new ContextCapsHost(f.deps)
    await h.tick(); await h.tick(); await h.tick()
    expect(f.rotationCards).toHaveLength(1)
    f.decideRotation('answered'); await settle()
    await h.tick(); await h.tick()
    expect(f.rotated).toEqual([]); expect(f.rotationCards).toHaveLength(1)
    expect(f.state?.declined.p1).toBe(T0)
  })

  it('343: a text-only answer to the wall card takes the default (let finish), never the pause, and posts no second card', async () => {
    const f = fake({ panes: two, handoff: 'note', rotate: false })
    f.deps.account = () => ({ id: 'acct', label: 'Default Claude', weekLeftPercent: 5, tokensLeft: 5_000_000, tokensPerHour: 5_000_000, hoursToReset: 3, wallAt: T0 + 1.5 * H } as AccountFacts)
    f.deps.accounts = () => [f.deps.account(null)!]
    f.deps.usage = usage(['c1', 'c2'], 100_000)
    const h = new ContextCapsHost(f.deps)
    await h.tick(); expect(f.cards).toHaveLength(1)
    f.decide('answered'); await settle()
    expect(h.accountLevels()[0]).toMatchObject({ level: 'wall', decision: 'finish', cardId: 'card1' })
    expect(f.notices.filter((n) => /paused this account/.test(n))).toEqual([])
    await h.tick(); await h.tick(); expect(f.cards).toHaveLength(1)
  })

  it('tight: WIP hold on the account, a deferral is overridden, still no card', async () => {
    const f = fake({ panes: two, account: { tokensLeft: 100_000_000, tokensPerHour: 5_500_000, hoursToReset: 20 }, handoff: 'note', rotate: false })
    f.deps.usage = usage(['c1', 'c2'])
    const h = new ContextCapsHost(f.deps)
    await h.tick(); await h.tick() // the level lands after the first tick's snapshot; told at the watch share on the second
    expect(f.holds.at(-1)).toEqual(['acct', true])
    expect(h.defer('p1', 'need it')).toEqual({ ok: true })
    await h.tick()
    expect(f.state?.deferred.p1).toBeUndefined(); expect(f.events).toContain('deferral-overridden')
    expect(f.cards).toEqual([]); expect(f.ticker[0]).toMatch(/^Default Claude tight/)
  })

  it('wall: new turns paused except the lead and the running lanes; ONE card per account; the default (let finish) applies on expiry; back below wall withdraws an open card', async () => {
    let account: Partial<AccountFacts> = { tokensLeft: 5_000_000, tokensPerHour: 5_000_000, hoursToReset: 3, wallAt: T0 + 1.5 * H }
    const lead = pane({ paneId: 'lead', sessionId: 's-lead', conversationId: 'c-lead', name: 'Sam — Lead', lead: true })
    const f = fake({ panes: [...two, lead], handoff: 'note', rotate: false, lanes: { p2: [{ id: '170/x', state: 'working', role: 'owner', pointer: null }] } })
    f.deps.account = () => ({ id: 'acct', label: 'Default Claude', weekLeftPercent: 5, ...account } as AccountFacts)
    f.deps.accounts = () => [f.deps.account(null)!]
    f.deps.usage = usage(['c1', 'c2', 'c-lead'], 100_000)
    const h = new ContextCapsHost(f.deps)
    const r = await h.tick()
    expect(r.cards).toEqual(['acct']); expect(f.cards.length).toBe(1)
    expect(f.cards[0]).toMatchObject({ attention: 'next-sitting', running: [{ paneId: 'p2', lanes: ['170/x'] }], idle: [{ paneId: 'p1' }] })
    expect(f.pauses.at(-1)).toEqual(['acct', true, ['lead', 'p2']])
    await h.tick(); await h.tick(); expect(f.cards.length).toBe(1) // one card, ever, per episode
    f.decide('expired'); await settle()
    expect(h.accountLevels()[0]).toMatchObject({ level: 'wall', decision: 'finish', cardId: 'card1' })
    expect(f.ticker[0]).toMatch(/^Default Claude wall/)
    // under 30 min to the wall the card would be `now`
    account = { ...account, wallAt: T0 + 20 * 60_000 }
    const g = fake({ panes: two, handoff: 'note', rotate: false }); g.deps.account = f.deps.account; g.deps.accounts = f.deps.accounts; g.deps.usage = usage(['c1', 'c2'], 100_000)
    await new ContextCapsHost(g.deps).tick()
    expect(g.cards[0].attention).toBe('now')
    // pause now: every non-lead agent is told to stop
    g.decide('pause'); await settle()
    expect(g.notices.filter((n) => /paused this account/.test(n)).map((n) => n.split(':')[0])).toEqual(['p1', 'p2'])
    // the wall passes (reset): pause lifted, the open card of a fresh episode withdrawn
    const k = fake({ panes: two, handoff: 'note', rotate: false }); k.deps.usage = usage(['c1', 'c2'], 100_000)
    let a: Partial<AccountFacts> = { tokensLeft: 5_000_000, tokensPerHour: 5_000_000, hoursToReset: 3, wallAt: T0 + H }
    k.deps.account = () => ({ id: 'acct', label: 'Default Claude', weekLeftPercent: 5, ...a } as AccountFacts); k.deps.accounts = () => [k.deps.account(null)!]
    const hk = new ContextCapsHost(k.deps)
    await hk.tick(); expect(k.cards.length).toBe(1)
    a = { tokensLeft: 100_000_000, tokensPerHour: 1_000_000, hoursToReset: 60, wallAt: null }
    await hk.tick()
    expect(k.withdrawn).toEqual(['card1']); expect(k.pauses.at(-1)).toEqual(['acct', false, []])
    expect(hk.accountLevels()[0]).toMatchObject({ level: 'normal', cardId: null })
  })

  it('acceptance replay 1 — yesterday 07:00–08:00: 9 agents, 151 M tokens in 25 min → no wall card, 1 Health line, ≤ 3 ticker lines; with Rotate live off nothing rotates, one rotation card asks (191)', async () => {
    // 151 M weighted tokens in 25 min ≈ 362 M/h against ~2.1 G left with 2.5 days to the reset: 100 %+ projected, > 2 h → tight.
    const agents = Array.from({ length: 9 }, (_, i) => pane({ paneId: `a${i}`, sessionId: `s${i}`, conversationId: `c${i}`, name: `Agent ${i} — Agent`, state: i < 6 ? 'working' : 'idle' }))
    const f = fake({ panes: agents, account: { tokensLeft: 2_100_000_000, tokensPerHour: 362_000_000, hoursToReset: 60, wallAt: T0 + 5.8 * H }, handoff: 'note', rotate: false })
    f.deps.usage = async () => new Map(agents.map((p, i) => [p.conversationId!, { lastAt: T0 - 60_000, lastInput: 1_400_000 - i * 100_000, lastFresh: 20_000, hourInput: 40_000_000, hourFresh: 500_000, hourOut: 80_000, hourMessages: 8 }]))
    const h = new ContextCapsHost(f.deps)
    for (let i = 0; i < 25; i++) await h.tick()
    expect(f.cards).toEqual([])
    expect(f.rotationCards).toHaveLength(1)
    expect(f.rotationCards[0].agents.map((a) => a.paneId).sort()).toEqual(['a6', 'a7', 'a8']) // only the idle ones: never mid-work
    expect(f.ticker.filter((t) => !/rotated · context/.test(t)).length).toBeLessThanOrEqual(3)
    expect(h.accountLevels().filter((a) => a.level !== 'normal').length).toBe(1) // one Health line
    const rows = await h.dryRun()
    expect(rows.filter((r) => r.state === 'working').every((r) => r.action === 'wait')).toBe(true) // never mid-work
    expect(f.rotated).toEqual([]) // 165 rotated them here with Rotate live off: the setting now wins
    expect(rows.filter((r) => r.state === 'working').length).toBe(6)
  })

  it('acceptance replay 2 — the 82 %-at-Thursday state: no card unless < 2 h to a projected wall', async () => {
    const f = fake({ panes: two, account: { tokensLeft: 180_000_000, tokensPerHour: 3_000_000, hoursToReset: 100, wallAt: T0 + 60 * H, weekLeftPercent: 18 }, handoff: 'note', rotate: false })
    f.deps.usage = usage(['c1', 'c2'])
    const h = new ContextCapsHost(f.deps)
    await h.tick(); await h.tick()
    expect(f.cards).toEqual([]); expect(h.accountLevels()[0].level).toBe('tight')
    const g = fake({ panes: two, account: { tokensLeft: 5_000_000, tokensPerHour: 3_000_000, hoursToReset: 100, wallAt: T0 + 1.6 * H, weekLeftPercent: 1 }, handoff: 'note', rotate: false })
    g.deps.usage = usage(['c1', 'c2'])
    await new ContextCapsHost(g.deps).tick()
    expect(g.cards.length).toBe(1); expect(g.cards[0].account.id).toBe('acct')
  })

  it('legacy per-pane emergency state from 169 is dropped on load', () => {
    const f = fake()
    f.state = { told: {}, deferred: {}, lastRotationAt: {}, emergencies: { p1: { cardId: 'old' } }, rotations: [] } as unknown as CapsState
    const h = new ContextCapsHost(f.deps)
    ;(h as unknown as { save(): void }).save()
    expect((f.state as unknown as { emergencies?: unknown }).emergencies).toBeUndefined()
    expect(f.state?.accounts).toEqual({})
  })
})

describe('191: the threshold is a share of the REPORTED window; open work is never idle; the action is a setting', () => {
  it('no reported window: no context threshold at all — 900k/turn proposes nothing (nothing is estimated)', async () => {
    const f = fake({ lastInput: 900_000, window: null, handoff: 'note' })
    const h = new ContextCapsHost(f.deps)
    const snap = await h.snapshot()
    expect(snap.agents[0]).toMatchObject({ contextWindow: null, verdict: { level: 'ok', perTurnCap: null } })
    await h.tick(); await h.tick()
    expect(f.notices).toEqual([]); expect(f.rotated).toEqual([]); expect(f.compacts).toEqual([])
  })

  it('the 165 worker cap is gone: 255k on a 1M window is 26 % — nothing proposed', async () => {
    const f = fake({ lastInput: 255_000 })
    const snap = await new ContextCapsHost(f.deps).snapshot()
    expect(snap.proposals).toEqual([])
  })

  it('waiting on a peer is open work, never idle: a pending handoff prevents rotation', async () => {
    const f = fake({ handoff: 'note', openWork: new Map([['p1', [{ code: 'waiting-on-others', detail: 'Waiting on a sample review' }]]]) })
    const h = new ContextCapsHost(f.deps)
    await h.tick(); await h.tick(); await h.tick()
    expect(f.rotated).toEqual([])
    const row = (await h.dryRun())[0]
    expect(row).toMatchObject({ action: 'wait' }); expect(row.why).toMatch(/open work: Waiting on a sample review/)
  })

  it('unreadable open-work evidence is not a boundary (fail closed)', async () => {
    const f = fake({ handoff: 'note', openWork: null })
    const h = new ContextCapsHost(f.deps)
    await h.tick(); await h.tick()
    expect(f.rotated).toEqual([])
    expect((await h.dryRun())[0].why).toMatch(/could not be read; not a boundary/)
  })

  it('atCap = handoff: nothing is ever compacted; the agent is told to write its note and a fresh session continues', async () => {
    const f = fake({ handoff: 'note' })
    const h = new ContextCapsHost(f.deps)
    await h.tick(); const r = await h.tick()
    expect(f.compacts).toEqual([]); expect(r.rotated).toEqual(['p1'])
    expect(f.notices[0]).toMatch(/hand-off note you write/)
  })

  describe('atCap = compact', () => {
    const compactCaps = { ...DEFAULT_CONTEXT_CAPS, atCap: 'compact' as const }
    it('types /compact at the boundary (no notice), waits for the next turn to measure, retries once, then falls back to the rotation proposal', async () => {
      let now = T0, lastAt = T0 - 60_000, lastInput = 700_000
      const f = fake({ handoff: 'note', now: () => now })
      f.deps.caps = () => compactCaps
      f.deps.usage = async () => new Map([['c1', { lastAt, lastInput, lastFresh: 0, hourInput: 5_000_000, hourFresh: 0, hourOut: 0, hourMessages: 5 }]])
      const h = new ContextCapsHost(f.deps)
      let r = await h.tick()
      expect(r.compacted).toEqual(['p1']); expect(f.notices).toEqual([])
      expect(f.compacts).toEqual(['p1: /compact keep: the task and its state, every open hand-off (who you wait on, who waits on you), files touched, report paths, the next step'])
      expect(f.lines.at(-1)).toMatch(/compacting in place \(1 of 2\)/)
      now += 60_000; r = await h.tick()
      expect(r.compacted).toEqual([]) // no turn since: its effect is not measured yet
      expect((await h.dryRun())[0].why).toMatch(/compacted, its next turn shows whether that was enough/)
      now += 60_000; lastAt = now - 1_000; r = await h.tick() // a turn after the compaction, still over → second compaction
      expect(r.compacted).toEqual(['p1'])
      now += 60_000; lastAt = now - 1_000; r = await h.tick() // still over after 2 → rotation proposed: told, never compacted a third time
      expect(r.compacted).toEqual([]); expect(r.told).toEqual(['p1'])
      expect(f.notices[0]).toMatch(/2 compactions left it over/)
    })
    it('a compaction that worked resets the count', async () => {
      let now = T0, lastAt = T0 - 60_000, lastInput = 700_000
      const f = fake({ now: () => now }); f.deps.caps = () => compactCaps
      f.deps.usage = async () => new Map([['c1', { lastAt, lastInput, lastFresh: 0, hourInput: 5_000_000, hourFresh: 0, hourOut: 0, hourMessages: 5 }]])
      const h = new ContextCapsHost(f.deps)
      await h.tick()
      lastAt = now; lastInput = 45_000; now += 60_000
      await h.tick()
      expect(f.state?.compactions).toEqual({}); expect(f.events).toContain('compaction-worked')
    })
    it('a human at the pane: the command parks and is withdrawn — counted as nothing', async () => {
      const f = fake({ compact: 'withdrawn' }); f.deps.caps = () => compactCaps
      const h = new ContextCapsHost(f.deps)
      const r = await h.tick()
      expect(r.compacted).toEqual([]); expect(f.state?.compactions).toEqual({}); expect(f.events).toContain('compact-not-typed')
    })
    it('working or waiting on others: never compacted', async () => {
      const f = fake({ panes: [pane({ state: 'working' })] }); f.deps.caps = () => compactCaps
      await new ContextCapsHost(f.deps).tick()
      const g = fake({ openWork: new Map([['p1', [{ code: 'unanswered-handoff', detail: 'review r1 from Priya Z. is still open' }]]]) }); g.deps.caps = () => compactCaps
      await new ContextCapsHost(g.deps).tick()
      expect(f.compacts).toEqual([]); expect(g.compacts).toEqual([])
    })
  })
})

/**
 * 450 (founder, 20 Oct, release307): "I keep getting this although I see no agents using it, why?" — fixture-inbox at
 * 0 % with no agent and no lane on it raised a wall card 12 times in two days (telemetry: every one `running: 0, idle: 0`).
 * Why it repeated: a failed idle usage read (every 30 min) nulls the % left, the level fell to normal ("no burn reading yet"),
 * the card was cleared, and the next good read (still 0 %, same reset) was a new wall with a new card. A card is a decision:
 * none without agents or lanes the choice affects; otherwise at most one quiet line per reset window.
 */
describe('450: a wall card only when there is a choice; otherwise one quiet line per reset window', () => {
  const H = 3600_000
  const at = (iso: string) => Date.parse(iso)
  const RESET = 1792522800075 // the account's weekly reset, 20 Oct 19:00 UTC (accounts.capacity gauge.weekResetsAt)
  const EMPTY = 'acct_k3v9p2wd'
  const settle = () => new Promise((r) => setTimeout(r, 0))
  // The idle poll failed from 12:30 until 15:29 (telemetry: normal at 12:30:26, wall again at 15:30:04).
  const readFailed = (t: number) => t >= at('2026-10-20T12:30:00Z') && t < at('2026-10-20T15:29:15Z')
  const busy = (): AccountFacts => ({ id: 'acct_q7m2k9xz', label: 'Default Claude (previous account)', tokensLeft: 658_740_161, tokensPerHour: 0, hoursToReset: 83, wallAt: null, weekLeftPercent: 60, pctPerHour: 0 })
  const empty = (t: number, over: Partial<AccountFacts> = {}): AccountFacts => ({ id: EMPTY, label: 'fixture-inbox', tokensLeft: null, tokensPerHour: null, wallAt: null, weekLeftPercent: readFailed(t) ? null : 0, pctPerHour: null, resetsAt: RESET, hoursToReset: Math.max(0, (RESET - t) / H), ...over } as AccountFacts)
  /** The founder's fleet: every agent on the busy account; nothing on fixture-inbox. */
  const fleet = [pane({ paneId: 'pm', sessionId: 's-pm', conversationId: 'c-pm', name: 'Lena T. — Lead', lead: true, account: 'acct_q7m2k9xz' }), pane({ paneId: 'w1', sessionId: 's-w1', conversationId: 'c-w1', name: 'Amira D. — Agent', account: 'acct_q7m2k9xz' })]
  function rig(opts: { now: () => number; panes?: () => PaneFacts[]; lanes?: () => Record<string, LaneFacts[]>; emptyOver?: () => Partial<AccountFacts> }) {
    const f = fake({ rotate: false, window: null })
    f.deps.now = opts.now
    f.deps.panes = opts.panes ?? (() => fleet)
    f.deps.lanes = (id) => opts.lanes?.()[id] ?? []
    f.deps.usage = async () => new Map()
    const facts = () => [busy(), empty(opts.now(), opts.emptyOver?.() ?? {})]
    f.deps.accounts = facts
    f.deps.account = (profileId) => facts().find((a) => a.id === profileId) ?? null
    return f
  }

  it('replay 20 Oct 11:35–17:24 local: 0 % left, no agent, no lane, the read failing for three hours → no card, nothing red, one quiet line, the pause holds through the failed read', async () => {
    let now = at('2026-10-20T11:35:51Z')
    const f = rig({ now: () => now })
    const h = new ContextCapsHost(f.deps)
    const levels: string[] = []
    for (; now <= at('2026-10-20T16:24:00Z'); now += 5 * 60_000) {
      await h.tick(); await settle()
      levels.push(h.accountLevels().find((a) => a.id === EMPTY)!.level)
    }
    expect(f.cards).toEqual([])
    expect(f.withdrawn).toEqual([])
    expect(f.ticker).toHaveLength(1)
    expect(f.ticker[0]).toMatch(/^fixture-inbox at its wall: the week is used up \(0 % left\)/)
    expect(f.ticker[0]).toMatch(/nothing runs on it, nothing to decide/)
    expect(f.ticker.join('\n')).not.toMatch(/budget unknown|\(was wall\)|fixture-inbox wall/)
    // A failed read is not a recovery: the account stays at its wall (and paused) until the reset it named.
    expect(new Set(levels)).toEqual(new Set(['wall']))
    expect(f.pauses.filter(([id]) => id === EMPTY).every(([, on]) => on)).toBe(true)
    now = at('2026-10-20T13:00:00Z')
    expect(h.accountLevels().find((a) => a.id === EMPTY)).toMatchObject({ level: 'wall', why: expect.stringMatching(/0 % left at the last reading/), nothingToDecide: true })
    // Health and the chips still see the state; telemetry records the quiet line once.
    expect(f.events.filter((e) => e === 'wall-quiet')).toHaveLength(1)
    expect(f.events).not.toContain('wall-card')
  })

  it('the release307 state at upgrade: an undecided card from 15:30 for an empty account is withdrawn, no new card, one quiet line; a restart repeats nothing', async () => {
    let now = at('2026-10-20T16:24:00Z')
    const f = rig({ now: () => now })
    f.state = { told: {}, deferred: {}, lastRotationAt: {}, rotations: [], compactions: {}, approved: {}, declined: {}, rotationCards: {}, arms: {}, episodes: {}, pendingHandoff: {},
      accounts: { [EMPTY]: { level: 'wall', since: 1792510203553, cardId: 'ae9242f5-c55f-4228-af55-46504523373e', cardAt: 1792510203553, decision: null, rotated: 2 } } } as CapsState
    await new ContextCapsHost(f.deps).tick()
    expect(f.withdrawn).toEqual(['ae9242f5-c55f-4228-af55-46504523373e'])
    expect(f.cards).toEqual([]); expect(f.ticker).toHaveLength(1)
    now += 10 * 60_000
    const again = new ContextCapsHost(f.deps) // restart: state from disk
    await again.tick(); await again.tick()
    expect(f.cards).toEqual([]); expect(f.ticker).toHaveLength(1); expect(f.withdrawn).toHaveLength(1)
  })

  it('a lead alone on the account is no choice (the lead runs under both picks): no card', async () => {
    const now = at('2026-10-20T16:24:00Z')
    const f = rig({ now: () => now, panes: () => [...fleet, pane({ paneId: 'lead2', sessionId: 's-l2', conversationId: 'c-l2', name: 'Sam — Lead', lead: true, account: EMPTY })] })
    const h = new ContextCapsHost(f.deps)
    await h.tick(); await h.tick()
    expect(f.cards).toEqual([]); expect(f.ticker).toHaveLength(1)
    expect(f.pauses.filter(([id]) => id === EMPTY).at(-1)).toEqual([EMPTY, true, ['lead2']])
  })

  it.each(['finish', 'pause', 'expired'] as const)('536: %s applies to newcomers across restart and empty periods until reset', async (pick) => {
    let now = at('2026-10-20T16:00:00Z')
    let onIt = [pane({ paneId: 'n1', account: EMPTY })]
    let over: Partial<AccountFacts> = {}
    const f = rig({ now: () => now, panes: () => [...fleet, ...onIt],
      lanes: () => Object.fromEntries(onIt.map(p => [p.paneId, [{ id: `lane/${p.paneId}`, state: 'working', role: 'owner', pointer: null }]])),
      emptyOver: () => over })
    let h = new ContextCapsHost(f.deps)
    await h.tick(); expect(f.cards).toHaveLength(1)
    f.decide(pick); await settle()
    onIt.push(pane({ paneId: 'n2', account: EMPTY }))
    now += 60_000; await h.tick()
    expect(f.cards).toHaveLength(1)
    expect(f.pauses.filter(([id]) => id === EMPTY).at(-1)).toEqual([EMPTY, true, pick === 'pause' ? [] : ['n1', 'n2']])
    onIt = []; now += 60_000; await h.tick()
    h = new ContextCapsHost(f.deps)
    onIt = [pane({ paneId: 'n3', account: EMPTY })]
    now += 60_000; await h.tick()
    expect(f.cards).toHaveLength(1)
    expect(h.accountLevels().find(a => a.id === EMPTY)?.decision).toBe(pick === 'pause' ? 'pause' : 'finish')
    over = { resetsAt: RESET + 7 * 24 * H, hoursToReset: 100 }
    now = RESET + H; await h.tick()
    expect(f.cards).toHaveLength(2)
  })

  it('536: withdrawing an unanswered card does not ask again when another agent arrives', async () => {
    let onIt = [pane({ paneId: 'n1', account: EMPTY })]
    const f = rig({ now: () => at('2026-10-20T16:00:00Z'), panes: () => [...fleet, ...onIt] })
    const h = new ContextCapsHost(f.deps)
    await h.tick()
    onIt = []; await h.tick()
    onIt = [pane({ paneId: 'n2', account: EMPTY })]; await new ContextCapsHost(f.deps).tick()
    expect(f.cards).toHaveLength(1)
    expect(f.withdrawn).toEqual(['card1'])
  })

  it('under a standing "Pause now" a newcomer is paused with the rest, no new card; a new reset window starts over with one quiet line', async () => {
    let now = at('2026-10-20T16:00:00Z')
    let onIt = [pane({ paneId: 'n1', sessionId: 's-n1', conversationId: 'c-n1', name: 'Nils X. — Agent', account: EMPTY })]
    let over: Partial<AccountFacts> = {}
    const f = rig({ now: () => now, panes: () => [...fleet, ...onIt], emptyOver: () => over })
    const h = new ContextCapsHost(f.deps)
    await h.tick(); expect(f.cards).toHaveLength(1)
    f.decide('pause'); await settle()
    onIt = [...onIt, pane({ paneId: 'n2', sessionId: 's-n2', conversationId: 'c-n2', name: 'Ava V. — Agent', account: EMPTY })]
    now += 60_000; await h.tick()
    expect(f.cards).toHaveLength(1)
    expect(f.pauses.filter(([id]) => id === EMPTY).at(-1)).toEqual([EMPTY, true, []])
    // The next week, used up again with nothing on it: the window is new, so one quiet line (and the decision is not carried over).
    onIt = []; over = { resetsAt: RESET + 7 * 24 * H, hoursToReset: 100 }
    now = RESET + H; await h.tick(); await h.tick()
    expect(f.ticker.filter((t) => /nothing to decide/.test(t))).toHaveLength(1)
    expect(h.accountLevels().find((a) => a.id === EMPTY)).toMatchObject({ level: 'wall', decision: null })
  })
})

describe('450: a pick made while the app restarted is read back from the card, never guessed', () => {
  const H = 3600_000
  it('the 15:30 card was picked at 15:47 but its await died with a restart: the recorded pick applies at the next tick ("Pause now" pauses and tells the agents)', async () => {
    const now = T0
    const two = [pane({ paneId: 'p1' }), pane({ paneId: 'p2', sessionId: 's2', conversationId: 'c2', name: 'Nils Y. — Agent' })]
    const f = fake({ panes: two, rotate: false, window: null, account: { weekLeftPercent: 0, hoursToReset: 3 } })
    f.deps.now = () => now
    const outcomes: Record<string, 'pause' | 'finish' | 'pending'> = { 'card-old': 'pause' }
    f.deps.wallCardOutcome = (id) => outcomes[id] ?? null
    f.state = { told: {}, deferred: {}, lastRotationAt: {}, rotations: [], compactions: {}, approved: {}, declined: {}, rotationCards: {}, arms: {}, episodes: {}, pendingHandoff: {},
      accounts: { acct: { level: 'wall', since: now - H, cardId: 'card-old', cardAt: now - 17 * 60_000, decision: null, rotated: 0 } } } as CapsState
    const h = new ContextCapsHost(f.deps)
    await h.tick()
    expect(h.accountLevels()[0]).toMatchObject({ level: 'wall', decision: 'pause', cardId: 'card-old' })
    expect(f.notices.filter((n) => /paused this account/.test(n)).map((n) => n.split(':')[0])).toEqual(['p1', 'p2'])
    await h.tick()
    expect(f.pauses.at(-1)).toEqual(['acct', true, []]); expect(f.cards).toEqual([])
    // Still pending in the store: it stays the open card (no second card, no guess).
    const g = fake({ panes: two, rotate: false, window: null, account: { weekLeftPercent: 0, hoursToReset: 3 } })
    g.deps.now = () => now; g.deps.wallCardOutcome = () => 'pending'
    g.state = { ...f.state!, accounts: { acct: { level: 'wall', since: now - H, cardId: 'card-open', cardAt: now - 40 * 60_000, decision: null, rotated: 0 } } }
    const hg = new ContextCapsHost(g.deps)
    await hg.tick(); await hg.tick()
    expect(hg.accountLevels()[0]).toMatchObject({ decision: null, cardId: 'card-open' }); expect(g.cards).toEqual([])
  })
})

describe('725: a fresh start owns its pane', () => {
  it('nothing else is typed into it, and the tick hands its metrics to the suggestion', async () => {
    const f = fake({ lastInput: 700_000 })
    const seen: string[] = []
    f.deps.caps = () => ({ ...DEFAULT_CONTEXT_CAPS, atCap: 'compact' })
    f.deps.measured = async (agents) => { seen.push(...agents.map((a) => a.paneId)) }
    f.deps.freshStartPending = (id) => id === 'p1'
    await new ContextCapsHost(f.deps).tick()
    expect(f.compacts).toEqual([])
    expect(seen).toEqual(['p1'])
  })
})
