import { describe, expect, it } from 'vitest'
import {
  STALL_DEFAULTS, ThreadInputError, ageWords, aliveAt, paneLivenessState, buildDigest, detectThreadStall, digestRunId, founderDeadline, founderDue, lastDigestSlot,
  parseDuration, parseEta, parseThreadUpdate, readThreadStall, threadSlug, type PaneLiveness, type StallEpisode, type ThreadRecord,
} from './pulse'

const MIN = 60_000, H = 60 * MIN
const at = (y: number, mo: number, d: number, h: number, mi = 0) => new Date(y, mo - 1, d, h, mi, 0, 0).getTime()
// Tue 7 Oct 2026, 14:20 local (the mockup's "now").
const NOW = at(2026, 10, 7, 14, 20)

const live = (o: Partial<PaneLiveness> = {}): PaneLiveness => ({ exists: true, archived: false, exited: false, state: 'idle', lastOutputAt: NOW - MIN, transcriptAt: NOW - MIN, turnStartedAt: null, progressAt: null, parked: null, ...o })
const thread = (o: Partial<ThreadRecord> = {}): ThreadRecord => ({
  id: 't', projectId: 'p', title: 'T', area: 'bug', state: 'working', next: '', blockedOn: '', note: '', eta: '', etaAt: null, links: [],
  owner: { paneId: 'o', name: 'Owner' }, helpers: [], lanes: [], laneStates: {}, asks: [], expectEveryMs: null, createdAt: NOW - 24 * H, saidAt: NOW - 10 * MIN,
  saidBy: 'Owner', stateSince: NOW - 10 * MIN, events: [], stall: null, seenAt: null, ownerState: null, parked: 0, ...o,
})

describe('parseThreadUpdate', () => {
  it('slugs the thread and keeps known fields', () => {
    const u = parseThreadUpdate({ thread: '#591 Outlook refresh', title: '#591 Outlook token refresh loop', area: 'bug', state: 'working', next: 'reproduce', eta: 'today 12:00' })
    expect(u).toMatchObject({ thread: '591-outlook-refresh', area: 'bug', state: 'working', next: 'reproduce', eta: 'today 12:00' })
  })
  it('refuses a missing thread, an unknown state or area, and a bad link, with words an agent can act on', () => {
    expect(() => parseThreadUpdate({})).toThrow(/thread is required/)
    expect(() => parseThreadUpdate({ thread: 'x', state: 'stuck' })).toThrow(/state must be one of/)
    expect(() => parseThreadUpdate({ thread: 'x', area: 'sales' })).toThrow(/area must be one of/)
    expect(() => parseThreadUpdate({ thread: 'x', link: { url: 'javascript:alert(1)' } })).toThrow(ThreadInputError)
    expect(() => parseThreadUpdate({ thread: 'x', link: { file: 'relative/path' } })).toThrow(/absolute path/)
    expect(parseThreadUpdate({ thread: 'x', link: { file: 'C:\\work\\bb\\REPORT.md' } }).link).toEqual({ label: 'REPORT.md', file: 'C:\\work\\bb\\REPORT.md' })
    expect(parseThreadUpdate({ thread: 'x', link: { file: '/Users/x/bb/notes.md' } }).link?.label).toBe('notes.md')
    expect(() => parseThreadUpdate({ thread: 'x', expectEvery: 'often' })).toThrow(/duration/)
  })
  it('clips text and strips control characters (no HTML is ever rendered from it, but it stays one line)', () => {
    const u = parseThreadUpdate({ thread: 'x', next: `a\u0007b\n${'c'.repeat(300)}` })
    expect(u.next!.length).toBe(140)
    expect(u.next!.startsWith('a b ')).toBe(true)
    expect(u.next!.endsWith('…')).toBe(true)
  })
  it('accepts the waiting synonyms and duration words', () => {
    expect(parseThreadUpdate({ thread: 'x', state: 'waiting' }).state).toBe('waiting-you')
    expect(parseDuration('6h')).toBe(6 * H)
    expect(parseDuration('90m')).toBe(90 * MIN)
    expect(parseDuration('40d')).toBeNull()
  })
  it('threadSlug is stable', () => { expect(threadSlug('  SEO · invoice OCR  ')).toBe('seo-invoice-ocr') })
})

describe('parseEta', () => {
  it('reads times, days and dates in local time', () => {
    expect(parseEta('today 17:00', NOW)).toBe(at(2026, 10, 7, 17))
    expect(parseEta('17:00', NOW)).toBe(at(2026, 10, 7, 17))
    expect(parseEta('09:00', NOW)).toBe(at(2026, 10, 8, 9)) // past by more than an hour: tomorrow morning
    expect(parseEta('13:45', NOW)).toBe(at(2026, 10, 7, 13, 45)) // a little late, still today
    expect(parseEta('tomorrow', NOW)).toBe(at(2026, 10, 8, 23, 59))
    expect(parseEta('fri', NOW)).toBe(at(2026, 10, 9, 23, 59))
    expect(parseEta('Friday 10:30', NOW)).toBe(at(2026, 10, 9, 10, 30))
    expect(parseEta('2026-10-12', NOW)).toBe(at(2026, 10, 12, 23, 59))
    expect(parseEta('2026-10-12T08:00', NOW)).toBe(at(2026, 10, 12, 8))
  })
  it('words that are not a time are never late', () => {
    expect(parseEta('soon', NOW)).toBeNull()
    expect(parseEta('after review', NOW)).toBeNull()
    expect(parseEta('25:00', NOW)).toBeNull()
  })
})

describe('detectThreadStall (design §4)', () => {
  it('hung turn: mid-turn with neither output nor transcript growth for 20 min (the 12 h case)', () => {
    const owner = live({ state: 'working', turnStartedAt: at(2026, 10, 7, 2, 14), lastOutputAt: at(2026, 10, 7, 2, 31), transcriptAt: at(2026, 10, 7, 2, 31), parked: { count: 7, oldestAt: at(2026, 10, 7, 4, 30), draft: false } })
    const s = detectThreadStall(thread({ saidAt: at(2026, 10, 7, 2, 31) }), { owner, helpersAliveAt: null, laneStall: null }, NOW)
    expect(s).toMatchObject({ kind: 'hung-turn', tone: 'red', text: 'Hung turn 12 h · 7 parked' })
    expect(s!.since).toBe(at(2026, 10, 7, 2, 51))
  })
  it('a busy turn is never hung: a tool boundary 2 min ago keeps it working even if it said nothing for 5 h', () => {
    const owner = live({ state: 'working', turnStartedAt: NOW - 5 * H, progressAt: NOW - 2 * MIN, lastOutputAt: NOW - 2 * MIN })
    expect(detectThreadStall(thread({ saidAt: NOW - 5 * H }), { owner, helpersAliveAt: null, laneStall: null }, NOW)).toBeNull()
  })
  it('spinner repaints are not progress: PTY output every second with no hook and no transcript write for 20 min is hung', () => {
    const owner = live({ state: 'working', turnStartedAt: NOW - 25 * MIN, progressAt: NOW - 25 * MIN, transcriptAt: NOW - 25 * MIN, lastOutputAt: NOW - 1_000 })
    expect(detectThreadStall(thread(), { owner, helpersAliveAt: null, laneStall: null }, NOW)?.kind).toBe('hung-turn')
  })
  it('579: a pane reading `hung` is still a hung turn here: the new state must not blind this check', () => {
    const owner = live({ state: paneLivenessState('hung'), turnStartedAt: NOW - 25 * MIN, progressAt: NOW - 25 * MIN, transcriptAt: NOW - 25 * MIN, lastOutputAt: NOW - 25 * MIN })
    expect(detectThreadStall(thread(), { owner, helpersAliveAt: null, laneStall: null }, NOW)?.kind).toBe('hung-turn')
  })
  it('paneLivenessState keeps what it always read', () => {
    for (const s of ['working', 'idle', 'awaiting', 'blocked'] as const) expect(paneLivenessState(s)).toBe(s)
    expect(paneLivenessState('monitoring')).toBe('idle')
    for (const s of ['starting', 'gone', undefined]) expect(paneLivenessState(s)).toBe('unknown')
  })
  it('the seen-alive clock of a hung pane is its last progress, not its spinner output', () => {
    expect(aliveAt({ owner: live({ state: 'working', progressAt: NOW - 12 * H, transcriptAt: NOW - 12 * H, lastOutputAt: NOW - 1_000 }), helpersAliveAt: null, laneStall: null })).toBe(NOW - 12 * H)
    expect(aliveAt({ owner: live({ progressAt: null, transcriptAt: null, lastOutputAt: NOW - 5 * MIN }), helpersAliveAt: null, laneStall: null })).toBe(NOW - 5 * MIN)
  })
  it('no progress evidence at all never judges a turn hung (a Codex pane with no rollout read yet)', () => {
    const owner = live({ state: 'working', turnStartedAt: null, progressAt: null, transcriptAt: null, lastOutputAt: NOW - 3 * H })
    expect(detectThreadStall(thread({ saidAt: NOW - 10 * MIN }), { owner, helpersAliveAt: null, laneStall: null }, NOW)).toBeNull()
  })
  it('a transcript that grows counts as progress even when the PTY is quiet', () => {
    const owner = live({ state: 'working', turnStartedAt: NOW - H, lastOutputAt: NOW - 40 * MIN, transcriptAt: NOW - 5 * MIN })
    expect(detectThreadStall(thread(), { owner, helpersAliveAt: null, laneStall: null }, NOW)).toBeNull()
  })
  it('owner gone: closed or exited at once, archived after 10 min quiet', () => {
    expect(detectThreadStall(thread(), { owner: live({ exists: false }), helpersAliveAt: null, laneStall: null }, NOW)?.kind).toBe('owner-gone')
    expect(detectThreadStall(thread(), { owner: live({ exited: true }), helpersAliveAt: null, laneStall: null }, NOW)?.text).toBe('Owner exited')
    expect(detectThreadStall(thread({ saidAt: NOW - 5 * MIN }), { owner: live({ archived: true, lastOutputAt: NOW - 5 * MIN, transcriptAt: null }), helpersAliveAt: null, laneStall: null }, NOW)).toBeNull()
    expect(detectThreadStall(thread({ saidAt: NOW - 30 * MIN }), { owner: live({ archived: true, lastOutputAt: NOW - 30 * MIN, transcriptAt: null }), helpersAliveAt: null, laneStall: null }, NOW)?.kind).toBe('owner-gone')
  })
  it('parked pile (694 rule 3): nothing before the oldest is 30 min old; then amber, red at 6 or 2 h', () => {
    const f = (count: number, age: number) => detectThreadStall(thread(), { owner: live({ parked: { count, oldestAt: NOW - age, draft: true } }), helpersAliveAt: null, laneStall: null }, NOW)
    expect(f(2, 10 * MIN)).toBeNull()
    expect(f(3, 10 * MIN)).toBeNull() // was amber: a count alone never stalls
    expect(f(3, 31 * MIN)).toMatchObject({ kind: 'parked', tone: 'amber', text: '3 parked · oldest 31 min' })
    expect(f(1, 31 * MIN)?.tone).toBe('amber')
    expect(f(6, 10 * MIN)).toBeNull() // was red: same
    expect(f(6, 31 * MIN)?.tone).toBe('red')
    expect(f(1, 121 * MIN)?.tone).toBe('red')
  })
  it('silent: 3 h working, 24 h blocked, expectEvery replaces it; a helper\'s output counts as alive', () => {
    const quiet = live({ lastOutputAt: NOW - 5 * H, transcriptAt: NOW - 5 * H })
    expect(detectThreadStall(thread({ saidAt: NOW - 5 * H }), { owner: quiet, helpersAliveAt: null, laneStall: null }, NOW)).toMatchObject({ kind: 'silent', text: 'Silent 5 h' })
    expect(detectThreadStall(thread({ saidAt: NOW - 5 * H }), { owner: quiet, helpersAliveAt: NOW - 10 * MIN, laneStall: null }, NOW)).toBeNull()
    expect(detectThreadStall(thread({ state: 'blocked', blockedOn: 'DNS', saidAt: NOW - 5 * H }), { owner: quiet, helpersAliveAt: null, laneStall: null }, NOW)).toBeNull()
    expect(detectThreadStall(thread({ saidAt: NOW - 5 * H, expectEveryMs: 6 * H }), { owner: quiet, helpersAliveAt: null, laneStall: null }, NOW)).toBeNull()
  })
  it('late: ETA passed by 15 min, never for words that are not a time', () => {
    expect(detectThreadStall(thread({ etaAt: NOW - 10 * MIN }), { owner: live(), helpersAliveAt: null, laneStall: null }, NOW)).toBeNull()
    expect(detectThreadStall(thread({ etaAt: NOW - 2 * H - 20 * MIN }), { owner: live(), helpersAliveAt: null, laneStall: null }, NOW)).toMatchObject({ kind: 'late', text: 'Late 2 h 20 min' })
  })
  it('lane stall is relayed; paused and done threads never stall; precedence puts owner gone first', () => {
    expect(detectThreadStall(thread(), { owner: live(), helpersAliveAt: null, laneStall: 'reviewing for 50 min without a verdict' }, NOW)?.kind).toBe('lane')
    expect(detectThreadStall(thread({ state: 'paused', saidAt: NOW - 50 * H }), { owner: live({ exists: false }), helpersAliveAt: null, laneStall: null }, NOW)).toBeNull()
    expect(detectThreadStall(thread({ state: 'done' }), { owner: live({ exists: false }), helpersAliveAt: null, laneStall: null }, NOW)).toBeNull()
    expect(detectThreadStall(thread({ etaAt: NOW - 5 * H }), { owner: live({ exists: false }), helpersAliveAt: null, laneStall: 'x' }, NOW)?.kind).toBe('owner-gone')
  })
})

// 694 lane 1 (tmp/next191/694-pulse-review/BRIEF-1.md): the replays of FOLLOWUPS l.121, l.127, l.389 and the 26-day case.
describe('694 · stall rules v2', () => {
  const D = 24 * H
  const facts = (owner: PaneLiveness | null, o: { openAsk?: boolean | 'unknown'; ownerShared?: boolean; helpersAliveAt?: number | null } = {}) => ({ owner, helpersAliveAt: o.helpersAliveAt ?? null, laneStall: null, openAsk: o.openAsk ?? false, ownerShared: o.ownerShared ?? false })
  const judgeAsk = [{ kind: 'judge' as const, id: 'card-1', at: NOW - 4 * H }]

  it('l.121 replay: waiting on the founder\'s open card, ETA 3 h ago, is not late', () => {
    const t = thread({ state: 'waiting-you', etaAt: NOW - 3 * H, asks: judgeAsk })
    expect(detectThreadStall(t, facts(live(), { openAsk: true }), NOW)).toBeNull()
  })
  it('l.127 replay: waiting on the founder, owner mid-turn with its last progress 80 min ago, is not a hung turn', () => {
    const owner = live({ state: 'working', turnStartedAt: NOW - 2 * H, progressAt: NOW - 80 * MIN, transcriptAt: NOW - 80 * MIN, lastOutputAt: NOW - 1_000 })
    expect(detectThreadStall(thread({ state: 'waiting-you', asks: judgeAsk }), facts(owner, { openAsk: true }), NOW)).toBeNull()
  })
  it('l.389 replay: a working owner with 3 parked, the oldest 10 s old, is not a stall', () => {
    const owner = live({ state: 'working', turnStartedAt: NOW - 5 * MIN, progressAt: NOW - MIN, transcriptAt: NOW - MIN, parked: { count: 3, oldestAt: NOW - 10_000, draft: false } })
    expect(detectThreadStall(thread(), facts(owner), NOW)).toBeNull()
  })
  it('CONTROL (passes on the base too): an idle owner with 3 parked, the oldest 31 min old, is still an amber parked stall', () => {
    const owner = live({ parked: { count: 3, oldestAt: NOW - 31 * MIN, draft: false } })
    expect(detectThreadStall(thread(), facts(owner), NOW)).toMatchObject({ kind: 'parked', tone: 'amber', text: '3 parked · oldest 31 min' })
  })
  it('26-day case: working, ETA 26 days ago, its owner (a lead on other threads) idle: not late, it folds', () => {
    const t = thread({ state: 'working', etaAt: NOW - 26 * D, saidAt: NOW - 26 * D, stateSince: NOW - 27 * D })
    const lead = live({ state: 'idle', progressAt: NOW - 28 * MIN, transcriptAt: NOW - 28 * MIN, lastOutputAt: NOW - 28 * MIN })
    expect(detectThreadStall(t, facts(lead, { ownerShared: true }), NOW)).toBeNull()
    expect(readThreadStall(t, facts(lead, { ownerShared: true }), NOW)).toMatchObject({ fold: true, stall: { kind: 'late' } })
  })
  it('CONTROL (passes on the base too): owner pane closed while waiting on the founder: owner gone, red', () => {
    const t = thread({ state: 'waiting-you', asks: judgeAsk })
    expect(detectThreadStall(t, facts(live({ exists: false }), { openAsk: true }), NOW)).toMatchObject({ kind: 'owner-gone', tone: 'red', text: 'Owner pane closed' })
  })

  // Further rule-1 and rule-3 cases (each also differs on the base).
  it('rule 1: an open ask alone (state working) holds off late, silent and lane; an asleep owner is still owner gone', () => {
    const quiet = live({ lastOutputAt: NOW - 5 * H, transcriptAt: NOW - 5 * H })
    expect(detectThreadStall(thread({ etaAt: NOW - 3 * H, saidAt: NOW - 5 * H }), facts(quiet, { openAsk: true }), NOW)).toBeNull()
    expect(detectThreadStall(thread(), { ...facts(live(), { openAsk: true }), laneStall: 'reviewing for 50 min without a verdict' }, NOW)).toBeNull()
    expect(detectThreadStall(thread({ state: 'waiting-you', saidAt: NOW - 30 * MIN }), facts(live({ archived: true, lastOutputAt: NOW - 30 * MIN, transcriptAt: null }), { openAsk: true }), NOW)?.kind).toBe('owner-gone')
  })
  it('rule 3: a count alone never stalls; a working owner never has a parked stall; a parked stall never reaches the founder', () => {
    const pile = (count: number, age: number, state: PaneLiveness['state'] = 'idle') => detectThreadStall(thread(), facts(live({ state, progressAt: NOW - MIN, parked: { count, oldestAt: NOW - age, draft: false } })), NOW)
    expect(pile(3, 10 * MIN)).toBeNull()
    expect(pile(6, 10 * MIN)).toBeNull()
    expect(pile(1, 3 * H, 'working')).toBeNull()
    expect(pile(6, 31 * MIN)).toMatchObject({ kind: 'parked', tone: 'red' })
    expect(pile(1, 121 * MIN)).toMatchObject({ kind: 'parked', tone: 'red' })
    expect(founderDeadline('parked', 'red', NOW, null, true)).toBe(Number.POSITIVE_INFINITY)
    expect(founderDeadline('parked', 'red', NOW, null, false)).toBe(Number.POSITIVE_INFINITY)
  })

  // BRIEF-1-r2 (Codex plan review, Required 3): waiting-you alone is the agent's word; parked needs an owner idle or at a prompt.
  it('r2: an owner starting (read as unknown) with a 40 min parked message has no parked stall', () => {
    const owner = live({ state: paneLivenessState('starting'), parked: { count: 1, oldestAt: NOW - 40 * MIN, draft: false } })
    expect(detectThreadStall(thread(), facts(owner), NOW)).toBeNull()
  })
  it('r2: "waiting-you" with no open ask, 3 h old, is judged as working: silent once quiet past 3 h', () => {
    const quiet = live({ lastOutputAt: NOW - 5 * H, transcriptAt: NOW - 5 * H })
    expect(detectThreadStall(thread({ state: 'waiting-you', stateSince: NOW - 3 * H, saidAt: NOW - 5 * H }), facts(quiet), NOW)).toMatchObject({ kind: 'silent', text: 'Silent 5 h' })
  })
  it('r2: a fresh "waiting-you" (1 h, no open ask) holds late and hung off for its first 2 h', () => {
    expect(detectThreadStall(thread({ state: 'waiting-you', stateSince: NOW - H, etaAt: NOW - 3 * H }), facts(live()), NOW)).toBeNull()
    const owner = live({ state: 'working', turnStartedAt: NOW - 2 * H, progressAt: NOW - 80 * MIN, transcriptAt: NOW - 80 * MIN })
    expect(detectThreadStall(thread({ state: 'waiting-you', stateSince: NOW - H }), facts(owner), NOW)).toBeNull()
  })
  it('CONTROL (r2 lists it as RED; the base already returns late): "waiting-you", no open ask, 3 h old, ETA passed → late', () => {
    expect(detectThreadStall(thread({ state: 'waiting-you', stateSince: NOW - 3 * H, etaAt: NOW - 3 * H }), facts(live()), NOW)?.kind).toBe('late')
    const owner = live({ state: 'working', turnStartedAt: NOW - 2 * H, progressAt: NOW - 80 * MIN, transcriptAt: NOW - 80 * MIN })
    expect(detectThreadStall(thread({ state: 'waiting-you', stateSince: NOW - 3 * H }), facts(owner), NOW)?.kind).toBe('hung-turn')
  })
  it('r2: a parked pile needs an owner idle or at a prompt; working, starting, blocked, asleep or monitoring never stall; parked beats lane', () => {
    const pile = (o: Partial<PaneLiveness>) => detectThreadStall(thread(), facts(live({ progressAt: NOW - MIN, ...o, parked: { count: 3, oldestAt: NOW - 40 * MIN, draft: false } })), NOW)
    for (const state of ['unknown', 'blocked', 'working'] as const) expect(pile({ state })).toBeNull()
    expect(pile({ state: 'idle', monitoring: true })).toBeNull()
    expect(pile({ state: 'unknown', archived: true })).toBeNull()
    expect(pile({ state: 'idle' })).toMatchObject({ kind: 'parked', tone: 'amber' })
    expect(pile({ state: 'awaiting' })).toMatchObject({ kind: 'parked', tone: 'amber' })
    const both = detectThreadStall(thread(), { ...facts(live({ parked: { count: 1, oldestAt: NOW - 40 * MIN, draft: false } })), laneStall: 'reviewing for 50 min without a verdict' }, NOW)
    expect(both?.kind).toBe('parked')
  })
  it('r2: an unknown ask store suppresses nothing and never folds', () => {
    const t = thread({ state: 'working', etaAt: NOW - 26 * D, saidAt: NOW - 26 * D, stateSince: NOW - 26 * D })
    const lead = live({ progressAt: NOW - 28 * MIN })
    expect(readThreadStall(t, { ...facts(lead, { ownerShared: true }), openAsk: 'unknown' }, NOW)).toMatchObject({ fold: false, stall: { kind: 'late' } })
    expect(detectThreadStall(t, { ...facts(lead, { ownerShared: true }), openAsk: 'unknown' }, NOW)?.kind).toBe('late')
  })

  // Rule 4 guards: what keeps a stalled thread open (these need the new API, so they cannot run on the base).
  it('rule 4: a live helper, a recent word, the owner on its one thread, a monitoring owner or a slow-on-purpose thread never fold', () => {
    const t = thread({ state: 'working', etaAt: NOW - 26 * D, saidAt: NOW - 26 * D, stateSince: NOW - 26 * D })
    const idleLead = live({ state: 'idle', progressAt: NOW - 28 * MIN, transcriptAt: NOW - 28 * MIN })
    expect(readThreadStall(t, facts(idleLead, { ownerShared: true, helpersAliveAt: NOW - 10 * MIN }), NOW)).toMatchObject({ fold: false, stall: { kind: 'late' } })
    expect(readThreadStall({ ...t, saidAt: NOW - 47 * H }, facts(idleLead, { ownerShared: true }), NOW).fold).toBe(false)
    expect(readThreadStall({ ...t, stateSince: NOW - H }, facts(idleLead, { ownerShared: true }), NOW).fold).toBe(false) // resumed an hour ago
    expect(readThreadStall(t, facts(idleLead, { ownerShared: false }), NOW)).toMatchObject({ fold: false, stall: { kind: 'late' } })
    const waiting = live({ state: 'working', monitoring: true, progressAt: NOW - 3 * D, transcriptAt: NOW - 3 * D, lastOutputAt: NOW - 3 * D })
    expect(readThreadStall(t, facts(waiting), NOW).fold).toBe(false)
    expect(readThreadStall({ ...t, saidAt: NOW - 3 * D, expectEveryMs: 4 * D }, facts(idleLead, { ownerShared: true }), NOW).fold).toBe(false)
  })
  it('rule 4: no stall, no fold; an owner gone 26 days folds too; the window counts hours awake', () => {
    expect(readThreadStall(thread({ saidAt: NOW - 26 * D }), facts(live(), { ownerShared: true }), NOW)).toEqual({ stall: null, fold: false })
    const gone = readThreadStall(thread({ saidAt: NOW - 26 * D, stateSince: NOW - 26 * D, etaAt: NOW - 26 * D }), facts(live({ archived: true, lastOutputAt: NOW - 26 * D, transcriptAt: NOW - 26 * D })), NOW)
    expect(gone).toMatchObject({ fold: true, stall: { kind: 'owner-gone' } })
    // 3 days on the wall clock, 2 of them asleep: 24 h awake, not folded.
    const asleep = (from: number, to: number) => Math.max(0, Math.min(to, NOW - H) - Math.max(from, NOW - 2 * D - H))
    const t = thread({ saidAt: NOW - 3 * D, stateSince: NOW - 3 * D, etaAt: NOW - 3 * D })
    expect(readThreadStall(t, facts(live({ progressAt: NOW - MIN }), { ownerShared: true }), NOW).fold).toBe(true)
    expect(readThreadStall(t, facts(live({ progressAt: NOW - MIN }), { ownerShared: true }), NOW, STALL_DEFAULTS, asleep).fold).toBe(false)
    expect(STALL_DEFAULTS.foldMs).toBe(48 * H)
  })
})

// 694 r1 review: parked never reaches the founder (a saved pre-694 deadline included); a fold leaves "Due today".
describe('694 · r1 review (pure)', () => {
  const ep = (o: Partial<StallEpisode>): StallEpisode => ({ id: 'e', threadKey: 't', kind: 'parked', tone: 'red', openedAt: 0, founderAt: 0, leadToldAt: 0, founderToldAt: null, attentionKey: null, ackedUntil: null, ackedBy: null, ...o })
  it('a parked episode never comes due, even with a finite deadline saved before 694', () => {
    expect(founderDue(ep({ founderAt: NOW - 31 * MIN, openedAt: NOW - H }), NOW)).toBe(false)
    expect(founderDue(ep({ kind: 'owner-gone', founderAt: NOW - 31 * MIN, openedAt: NOW - H }), NOW)).toBe(true)
  })
  it('the digest: a red parked pile is not "Stuck" and makes nothing bad; a folded thread is not "Due today"', () => {
    const slot = at(2026, 10, 7, 9), since = at(2026, 10, 6, 17, 30)
    const pile = thread({ id: 'p', title: 'Pile', stall: { kind: 'parked', tone: 'red', text: '7 parked · oldest 45 min', since: slot - 45 * MIN } })
    const folded = thread({ id: 'f', title: 'Folded', state: 'paused', etaAt: at(2026, 10, 4, 8), foldedAt: slot - H, foldedFrom: 'working' })
    const d = buildDigest({ projectId: 'p', projectName: 'B', slotAt: slot, sinceAt: since, threads: [pile, folded], asks: [] })!
    expect(d.severity).toBe('info')
    expect(d.lines.map((l) => l[0])).not.toContain('Stuck')
    expect(d.lines.find((l) => l[0] === 'Watch')?.[1]).toContain('Pile')
    expect(d.lines.map((l) => l[0])).not.toContain('Due today')
    expect(d.incident).toBeUndefined()
  })
  it('an open ask holds a fold off even when the owner is gone (owner gone stays on the board)', () => {
    const t = thread({ state: 'waiting-you', saidAt: NOW - 49 * H, stateSince: NOW - 49 * H })
    expect(readThreadStall(t, { owner: live({ exists: false }), helpersAliveAt: null, laneStall: null, openAsk: true }, NOW)).toMatchObject({ fold: false, stall: { kind: 'owner-gone' } })
  })
  it('an unknown ask reading cancels the waiting-you grace (nothing is suppressed); an archived owner idle on paper has no parked stall', () => {
    expect(detectThreadStall(thread({ state: 'waiting-you', stateSince: NOW - 45 * MIN, etaAt: NOW - 2 * H }), { owner: live(), helpersAliveAt: null, laneStall: null, openAsk: 'unknown' }, NOW)?.kind).toBe('late')
    expect(detectThreadStall(thread(), { owner: live({ archived: true, state: 'idle', parked: { count: 2, oldestAt: NOW - 45 * MIN, draft: false } }), helpersAliveAt: null, laneStall: null }, NOW)?.kind).not.toBe('parked')
  })
})

describe('routing deadlines (lead first, founder only if nobody takes it)', () => {
  const ep = (o: Partial<StallEpisode>): StallEpisode => ({ id: 'e', threadKey: 't', kind: 'hung-turn', tone: 'red', openedAt: 0, founderAt: 0, leadToldAt: 0, founderToldAt: null, attentionKey: null, ackedUntil: null, ackedBy: null, ...o })
  it('amber never reaches the founder; red after 30 min with a live lead, at once without one', () => {
    expect(founderDeadline('silent', 'amber', NOW, null, true)).toBe(Number.POSITIVE_INFINITY)
    expect(founderDeadline('owner-gone', 'red', NOW, null, true)).toBe(NOW + 30 * MIN)
    expect(founderDeadline('owner-gone', 'red', NOW, null, false)).toBe(NOW)
  })
  it('a hung turn reaches the founder at 2 h of turn even when the lead was told later', () => {
    const turn = at(2026, 10, 7, 2, 14)
    expect(founderDeadline('hung-turn', 'red', at(2026, 10, 7, 2, 51), turn, true)).toBe(at(2026, 10, 7, 3, 21))
    expect(founderDeadline('hung-turn', 'red', at(2026, 10, 7, 4, 0), turn, true)).toBe(at(2026, 10, 7, 4, 14))
  })
  it('an ack lease holds the founder off; it is due again when the lease ends; never twice', () => {
    expect(founderDue(ep({ founderAt: NOW - MIN, ackedUntil: NOW + H }), NOW)).toBe(false)
    expect(founderDue(ep({ founderAt: NOW - MIN, ackedUntil: NOW - 1 }), NOW)).toBe(true)
    expect(founderDue(ep({ founderAt: NOW - MIN, founderToldAt: NOW - 1 }), NOW)).toBe(false)
    expect(founderDue(ep({ founderAt: NOW + MIN }), NOW)).toBe(false)
  })
})

describe('digest (design §6)', () => {
  it('slots: the latest 09:00 / 17:30 at or before now, yesterday\'s 17:30 before 09:00', () => {
    expect(lastDigestSlot(NOW)).toBe(at(2026, 10, 7, 9))
    expect(lastDigestSlot(at(2026, 10, 7, 18))).toBe(at(2026, 10, 7, 17, 30))
    expect(lastDigestSlot(at(2026, 10, 7, 8))).toBe(at(2026, 10, 6, 17, 30))
    expect(digestRunId(at(2026, 10, 7, 9))).toBe('pulse-2026-10-07-0900')
  })
  it('builds lines from the records alone: stuck first; bad when red or an ask older than 12 h', () => {
    const slot = at(2026, 10, 7, 9), since = at(2026, 10, 6, 17, 30)
    const threads = [
      thread({ id: '591', title: '#591', stall: { kind: 'hung-turn', tone: 'red', text: 'Hung turn 7 h · 7 parked', since: at(2026, 10, 7, 2, 51) } }),
      thread({ id: 'ef', title: 'e-Factura scans', state: 'done', stateSince: at(2026, 10, 7, 8) }),
      thread({ id: 'mc', title: 'Morning card', state: 'blocked', blockedOn: 'DKIM', stateSince: at(2026, 10, 6, 20) }),
      thread({ id: 'v41', title: 'v41 release', eta: 'today 17:00', etaAt: at(2026, 10, 7, 17) }),
    ]
    const d = buildDigest({ projectId: 'p', projectName: 'BirdBite', slotAt: slot, sinceAt: since, threads, asks: [{ title: 'Pilot pricing', at: at(2026, 10, 6, 19) }] })!
    expect(d.severity).toBe('bad')
    expect(d.runId).toBe('pulse-2026-10-07-0900')
    expect(d.lines.map((l) => l[0])).toEqual(['Stuck', 'For you', 'Done', 'New block', 'Due today'])
    expect(d.headline).toBe('1 for you · 1 stuck · 1 done')
    expect(d.incident).toBe('pulse:591:hung-turn')
    expect(d.markdown).toContain('# BirdBite · Pulse · 09:00')
  })
  it('info when nothing is red and asks are young; null when nothing happened', () => {
    const slot = at(2026, 10, 7, 17, 30), since = at(2026, 10, 7, 9)
    const t = thread({ events: [{ at: at(2026, 10, 7, 12), source: 'agent', text: 'Page 7 of 12' }] })
    expect(buildDigest({ projectId: 'p', projectName: 'B', slotAt: slot, sinceAt: since, threads: [t], asks: [{ title: 'x', at: slot - H }] })!.severity).toBe('info')
    expect(buildDigest({ projectId: 'p', projectName: 'B', slotAt: slot, sinceAt: since, threads: [thread({ events: [] })], asks: [] })).toBeNull()
  })
  it('ageWords', () => {
    expect(ageWords(0)).toBe('now'); expect(ageWords(18 * MIN)).toBe('18 min'); expect(ageWords(130 * MIN)).toBe('2 h 10 min')
    expect(ageWords(709 * MIN)).toBe('12 h'); expect(ageWords(STALL_DEFAULTS.silentBlockedMs * 3)).toBe('3 d')
  })
})
