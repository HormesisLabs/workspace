import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import * as streamsModel from './pulse-streams'
import { firstAnswer } from './answer-line'
import { closesForAssigneeWords } from './delegation-close'
import type { AgentInteraction } from './agent-interactions'
import { briefRefs, buildStreams, STREAM_LIMITS, STREAM_WINDOWS, taskMembership, type AskFact, type HeavyFact, type LaneFact, type PaneFact, type PulseStream, type PulseStreamBoard, type StreamFacts, type TaskFact } from './pulse-streams'
import { FIXTURE_DAY_TASKS, FIXTURE_LABELS, FIXTURE_MUST_SEPARATE, FIXTURE_NOW, FIXTURE_PROJECTS, FIXTURE_THREADS, FIXTURE_TASKS, fixtureFacts } from './__fixtures__/pulse-streams.fixture'

const board = (project: string = FIXTURE_PROJECTS.NORTH) => buildStreams(fixtureFacts(project), FIXTURE_NOW)
const streamOf = (b: PulseStreamBoard, taskId: string) => b.streams.find((s) => s.members.some((m) => m.kind === 'task' && m.id === taskId))
const unlinkedOf = (b: PulseStreamBoard, taskId: string) => b.unlinked.flatMap((g) => g.items).find((i) => i.taskId === taskId)
const rootOf = (id: string) => id.slice(id.indexOf(':') + 1)

describe('today\'s board (pulse-model.ts) on the fixture: the defect', () => {
  it('shows 0 rows for the day\'s tasks: it reads only the agents\' own threads', async () => {
    // Imported by path so the node typecheck does not pull renderer files in; the model is pure.
    const { boardModel } = await import('../renderer/components/pulse/' + 'pulse-model')
    const m = boardModel(FIXTURE_THREADS, new Set<string>(), 'area', null, FIXTURE_NOW) as { groups: Array<{ rows: unknown[] }>; quiet: unknown[] }
    const rows = [...m.groups.flatMap((g) => g.rows), ...m.quiet]
    const forToday = rows.filter((r) => FIXTURE_DAY_TASKS.some((id) => JSON.stringify(r).includes(id)))
    expect(FIXTURE_DAY_TASKS.length).toBeGreaterThan(20)
    expect(forToday).toHaveLength(0)
  })
})

describe('identity: a stream is a project plus a root task, never a pane', () => {
  it('RED vs a pane-keyed model: the same lead and pane with two unrelated jobs are two streams', () => {
    const b = board()
    expect(streamOf(b, 'T-N00001')?.id).toBe(`${FIXTURE_PROJECTS.NORTH}:T-N00001`)
    expect(streamOf(b, 'T-N00002')).toBeDefined()
    expect(streamOf(b, 'T-N00002')?.id).not.toBe(streamOf(b, 'T-N00001')?.id)
  })
  it('every must-separate pair is apart', () => {
    const b = board()
    for (const [a, c] of FIXTURE_MUST_SEPARATE) {
      const sa = streamOf(b, a)?.id, sc = streamOf(b, c)?.id
      expect(sa === undefined || sa !== sc, `${a} and ${c} share ${sa}`).toBe(true)
    }
  })
  it('the fix round twin without about is a provisional root with exactly two candidates; with about: new it is a plain root', () => {
    const b = board()
    const twin = streamOf(b, 'T-N00004')
    expect(twin?.root.id).toBe('T-N00004')
    expect(twin?.provisional).toBe(true)
    expect(twin?.candidates.map(rootOf)).toEqual(['T-N00001', 'T-N00002'])
    const fresh = streamOf(b, 'T-N00005')
    expect(fresh?.root.id).toBe('T-N00005')
    expect(fresh?.provisional).toBe(false)
  })
  it('every task lands where its label says', () => {
    const b = board()
    for (const [taskId, label] of Object.entries(FIXTURE_LABELS)) {
      const s = streamOf(b, taskId), u = unlinkedOf(b, taskId)
      if ('root' in label) {
        expect(s?.root.id, taskId).toBe(taskId)
        expect(s?.provisional, taskId).toBe(false)
        if (label.references) expect(s?.references.map(rootOf).sort(), taskId).toEqual([...label.references].sort())
        expect(s?.members.find((m) => m.id === taskId)?.follows, taskId).toBe(label.follows)
      } else if ('provisional' in label) {
        expect(s?.root.id, taskId).toBe(taskId)
        expect(s?.provisional, taskId).toBe(true)
        expect(s?.candidates.map(rootOf), taskId).toEqual(label.provisional)
      } else if ('join' in label) {
        expect(s && rootOf(s.id), taskId).toBe(label.join)
        expect(s?.members.find((m) => m.id === taskId)?.rule, taskId).toBe(label.rule)
      } else if ('unlinked' in label) {
        expect(s, taskId).toBeUndefined()
        expect(u?.why, taskId).toBe(label.unlinked)
      } else if ('follows' in label) {
        expect(s, taskId).toBeUndefined()
        expect(u, taskId).toBeUndefined()
        expect(unlinkedOf(b, label.follows)?.with, taskId).toContain(taskId)
      } else {
        expect(s, taskId).toBeUndefined()
        expect(b.crossProject.map((c) => c.taskId), taskId).toContain(taskId)
        expect(streamOf(board(label.elsewhere), taskId)?.root.id, taskId).toBe(taskId)
      }
    }
  })
})

describe('the fixture, beyond membership', () => {
  const b = board()
  it('a retry is one task with both receipts; a shared reviewer is never a stream of its own', () => {
    expect(streamOf(b, 'T-N00010')?.members.filter((m) => m.id === 'T-N00010')).toHaveLength(1)
    expect(b.streams.some((s) => s.people.some((p) => p.paneId === 'pane-review-1' && p.role !== 'reviewer'))).toBe(false)
    expect(streamOf(b, 'T-N00006')?.id).not.toBe(streamOf(b, 'T-N00007')?.id)
  })
  it('keeps the distinct facts: pending, pane-closed, closed-failed, replied, delivered', () => {
    const state = (id: string) => streamOf(b, id)?.members.find((m) => m.id === id)?.state
    expect(state('T-N00019')).toBe('pending')
    expect(state('T-N00020')).toBe('pane-closed')
    expect(state('T-N00007')).toBe('closed-failed')
    expect(state('T-N00008')).toBe('replied')
    expect(state('T-N00010')).toBe('closed')
    expect(state('T-N00003')).toBe('delivered')
  })
  it('a pending brief, a pane-closed task and a failed close are never shown as delivered', () => {
    const pending = streamOf(b, 'T-N00019')!, closed = streamOf(b, 'T-N00020')!, failed = streamOf(b, 'T-N00002')!
    expect(pending.status.key).toBe('pending')
    expect(closed.stall?.kind).toBe('owner-gone')
    expect(closed.status.key).toBe('owner-closed')
    expect(closed.stage).not.toBe('delivered')
    expect(failed.status.key).not.toMatch(/delivered|ready|shipped/)
  })
  it('the owner hand-off moves the owner and keeps the first pane as a helper', () => {
    const s = streamOf(b, 'T-N00014')!
    expect(s.people).toEqual(expect.arrayContaining([{ paneId: 'pane-build-4', role: 'owner' }, { paneId: 'pane-build-3', role: 'helper' }, { paneId: 'pane-lead-b', role: 'lead' }]))
  })
  it('a release references its children and changes neither child', () => {
    const rel = streamOf(b, 'T-N00021')!
    expect(rel.references.map(rootOf).sort()).toEqual(['T-N00001', 'lane:auto/lane-07'])
    const child = streamOf(b, 'T-N00001')!
    expect(child.referencedBy).toEqual([rel.id])
    const alone = buildStreams({ ...fixtureFacts(), tasks: FIXTURE_TASKS.filter((t) => t.taskId !== 'T-N00021') }, FIXTURE_NOW)
    expect(streamOf(alone, 'T-N00001')?.stage).toBe(child.stage)
  })
  it('asks and runs join only by an explicit id; the rest are listed, not attached', () => {
    expect(b.unparentedAsks.map((a) => a.id)).toEqual(['ask-01'])
    expect(streamOf(b, 'T-N00005')?.openAsks).toEqual(['ask-02'])
    expect(streamOf(b, 'T-N00005')?.section).toBe('you')
    expect(b.unboundHeavy.map((h) => h.id)).toEqual(['heavy-01'])
    expect(streamOf(b, 'T-N00003')?.slot).toEqual({ state: 'granted', position: null, since: FIXTURE_NOW - 30 * 60_000 })
    expect(b.streams.flatMap((s) => s.openAsks)).not.toContain('ask-03')
  })
  it('lane-only work is a stream rooted at its lane; dropped lanes are not work; an old shipped lane folds', () => {
    const lane7 = b.streams.find((s) => s.id === `${FIXTURE_PROJECTS.NORTH}:lane:auto/lane-07`)!
    expect(lane7.root).toEqual({ kind: 'lane', id: 'auto/lane-07', at: FIXTURE_NOW - 30 * 3_600_000 })
    expect(b.streams.some((s) => s.root.id === 'auto/lane-04')).toBe(false)
    expect(b.streams.find((s) => s.root.id === 'auto/lane-03')?.section).toBe('folded')
  })
  it('section and stage are separate: an unstarted review, a delivered study and a proven deployment differ', () => {
    const lane7 = b.streams.find((s) => s.root.id === 'auto/lane-07')!
    expect(lane7.stall?.kind).toBe('review-not-started')
    const study = buildStreams({ ...fixtureFacts(), tasks: FIXTURE_TASKS.filter((t) => t.taskId !== 'T-N00009') }, FIXTURE_NOW)
    const s8 = streamOf(study, 'T-N00008')!
    expect([s8.code, s8.stage]).toEqual([false, 'delivered'])
    const shipped = b.streams.find((s) => s.root.id === 'auto/lane-03')!
    expect(shipped.stage).toBe('live')
    expect(new Set([lane7.stage, s8.stage, shipped.stage]).size).toBe(3)
  })
  it('the open root older than the window is still on the board; provisional cards never fold', () => {
    expect(streamOf(b, 'T-N00018')?.section).toBe('moving')
    const later = buildStreams(fixtureFacts(), FIXTURE_NOW + 30 * 86_400_000)
    for (const s of later.streams.filter((x) => x.provisional)) expect(s.section).not.toBe('folded')
  })
  it('counts every task once: in a stream, provisional, unlinked or in another project; plain messages stay unknown', () => {
    const d = b.denominator
    expect(d.tasks).toBe(d.inStreams + d.provisional + d.unlinked)
    expect([d.provisional, d.unlinked, d.crossProject, d.messagesUnknown]).toEqual([2, 6, 1, 12])
    const m = taskMembership(b).rows
    expect(new Set(m.map((x) => x.taskId)).size).toBe(new Set(FIXTURE_TASKS.map((t) => t.taskId)).size)
    expect(m.find((x) => x.taskId === 'T-N00004')).toMatchObject({ root: 'T-N00004', rule: 'provisional', provisional: true })
    expect(m.find((x) => x.taskId === 'T-N00012')).toMatchObject({ stream: null, rule: 'unlinked', evidence: 'several-streams' })
  })
  it('a delivery naming its lane folds the lane-only stream in; a shipped revision is the base, not evidence; the pane doubts a join', () => {
    const s25 = streamOf(b, 'T-N00025')!
    expect(s25.members.find((m) => m.kind === 'lane')).toEqual({ kind: 'lane', id: 'auto/lane-08', rule: 'ref-lane', evidence: 'close of T-N00025 names lane auto/lane-08 and delivers its head f6f6f6f6f6' })
    expect(b.streams.some((s) => s.root.id === 'auto/lane-08')).toBe(false)
    expect(unlinkedOf(b, 'T-N00024')?.why).toBe('no-reference')
    expect(unlinkedOf(b, 'T-N00029')?.candidates.map(rootOf)).toEqual(['T-N00028', 'lane:auto/lane-07'])
  })
  it('a placeholder needs two or more tasks naming the absent id; a lone mention or an ended task is followed, never joined', () => {
    expect(b.streams.some((s) => s.root.id === 'T-N08888')).toBe(false)
    expect(taskMembership(b).rows.find((m) => m.taskId === 'T-N00034')).toMatchObject({ root: 'T-N00034', rule: 'root', follows: 'T-N08888' })
    expect(streamOf(b, 'T-N00036')?.id).not.toBe(streamOf(b, 'T-N00035')?.id)
    expect(streamOf(b, 'T-N00038')?.id).not.toBe(streamOf(b, 'T-N00037')?.id)
    expect(streamOf(b, 'T-N00023')?.root.id).toBe('T-N00010')
  })
  it('a missing parent is a placeholder root; a follower travels with the unlinked task it names', () => {
    const ph = streamOf(b, 'T-N00016')!
    expect([ph.id, ph.rootMissing, ph.provisional]).toEqual([`${FIXTURE_PROJECTS.NORTH}:T-N09999`, true, false])
    expect(ph.members.map((m) => [m.id, m.rule, m.evidence])).toEqual([['T-N00032', 'ref-task', 'names T-N09999 (not in view)'], ['T-N00016', 'about', 'about T-N09999 (not in view)'], ['T-N00030', 'ref-task', 'names T-N09999 (not in view)']])
    const lead = unlinkedOf(b, 'T-N00012')!
    expect(lead.with).toEqual(['T-N00031'])
    expect(taskMembership(b).rows.find((m) => m.taskId === 'T-N00031')).toMatchObject({ rule: 'unlinked', evidence: 'follows T-N00012', candidates: lead.candidates })
  })
  it('an owner\'s linkless task lists the streams it owns on the board then; a lead with more than 3 lists none, only the count', () => {
    const owner = unlinkedOf(b, 'T-N00022')!
    expect([owner.candidates.map(rootOf), owner.candidateCount]).toEqual([['T-N00001', 'T-N00002'], 2])
    const lead = unlinkedOf(b, 'T-N00013')!
    expect(lead.candidates).toEqual([])
    expect(lead.candidateCount).toBeGreaterThan(3)
  })
  it('unlinked items sit once under their sender with candidates', () => {
    const lead = b.unlinked.find((g) => g.sender === 'pane-lead-a')!
    expect(lead.items.find((i) => i.taskId === 'T-N00012')?.candidates.map(rootOf)).toEqual(['T-N00010', 'T-N00011'])
    const owner = b.unlinked.find((g) => g.sender === 'pane-build-1')!
    expect(owner.items.map((i) => i.taskId)).toEqual(['T-N00022'])
    expect(owner.items[0]!.candidates.length).toBeGreaterThan(0)
    const all = b.unlinked.flatMap((g) => g.items.map((i) => i.taskId))
    expect(all.length).toBe(new Set(all).size)
  })
})

describe('determinism, disclosure, purity, caps, speed', () => {
  const shuffle = <X>(xs: readonly X[], seed: number): X[] => { const a = [...xs]; let s = seed; for (let i = a.length - 1; i > 0; i--) { s = (s * 1103515245 + 12345) % 2147483648; const j = s % (i + 1); [a[i], a[j]] = [a[j]!, a[i]!] } return a }
  it('the same facts in any order give the same board', () => {
    const f = fixtureFacts(), want = buildStreams(f, FIXTURE_NOW)
    for (const seed of [1, 7, 42, 99, 2024]) {
      const g: StreamFacts = { ...f, tasks: shuffle(f.tasks, seed), replies: shuffle(f.replies!, seed), lanes: shuffle(f.lanes!, seed), panes: shuffle(f.panes!, seed), asks: shuffle(f.asks!, seed), heavy: shuffle(f.heavy!, seed), threads: shuffle(f.threads!, seed) }
      expect(buildStreams(g, FIXTURE_NOW)).toEqual(want)
    }
  })
  it('no brief text, pane title, thread words or agent line in the output: ids, enums and generated words only', () => {
    const out = JSON.stringify(board())
    expect(out).not.toMatch(/"(title|name|text|line|next|note)":"(?!(Delivered|In|Due|The|No|Review|Waiting|Not|A |Fixing|Building|Shipped|Merged|Closed|Tests|\d|Answered|Nothing))/)
    expect(out).not.toContain('Thread 0')
    expect(out).not.toContain('Lead A')
    const strings: string[] = []
    const walk = (v: unknown, k = '') => { if (typeof v === 'string') { if (k !== 'text') strings.push(v) } else if (Array.isArray(v)) v.forEach((x) => walk(x)); else if (v && typeof v === 'object') for (const [kk, x] of Object.entries(v)) walk(x, kk) }
    walk(board())
    for (const s of strings) expect(s, s).toMatch(/^(?:[a-z][a-z-]*|[a-z0-9-]+:[A-Za-z0-9:/_-]+|T-N\d{5}|auto\/lane-\d\d|pane-[a-z]+-[a-z0-9]+|rc-\d\d[a-z]?|ask-\d\d|heavy-\d\d|thread-\d\d|(?:about|replaces) (?:new|T-N\d{5}(?: \(not in view\))?)|(?:first|repeat) brief from pane-[a-z0-9-]+ to pane-[a-z0-9-]+|names (?:T-N\d{5}(?: \(not in view\))?|lane auto\/lane-\d\d|[0-9a-f]{9,40}, delivered in (?:T-N\d{5}|lane auto\/lane-\d\d))(?:; .*)?|replyTo [a-z0-9 →-]+ \(T-N\d{5}\)|(?:task|lane) (?:T-N\d{5}|auto\/lane-\d\d)|close of T-N\d{5} names lane auto\/lane-\d\d and delivers its head [0-9a-f]{9,40}|proj-[a-z]+)$/)
  })
  it('is pure: no clock, no I/O, no import from main or renderer', () => {
    const src = readFileSync(resolve('src/shared/pulse-streams.ts'), 'utf8')
    expect(src).not.toMatch(/Date\.now|new Date\(|performance\.|process\.|require\(|from 'node:|from 'electron'|\.\.\/main\/|\.\.\/renderer\//)
    expect(readFileSync(resolve('src/shared/pulse-status-words.ts'), 'utf8')).not.toMatch(/Date\.now|new Date\(|from 'node:|\.\.\/main\/|\.\.\/renderer\//)
  })
  it('caps inputs and outputs and says so', () => {
    const many: TaskFact[] = Array.from({ length: STREAM_LIMITS.tasks + 5 }, (_, i) => ({ receiptId: `r${i}`, taskId: `T-${String(i).padStart(6, '0')}`, kind: 'delegation', at: FIXTURE_NOW - i, source: { paneId: `lead-${i % 7}`, project: 'p' }, target: { paneId: `w${i}`, project: 'p' }, status: 'delivered', refs: { tasks: Array.from({ length: 80 }, (_, k) => `T-${String(k).padStart(6, '0')}`) } }))
    const b = buildStreams({ project: 'p', tasks: many }, FIXTURE_NOW)
    expect(b.truncated).toBe(true)
    expect(b.streams.length).toBeLessThanOrEqual(STREAM_LIMITS.streams)
    for (const s of b.streams) { expect(s.members.length).toBeLessThanOrEqual(STREAM_LIMITS.members); expect(s.people.length).toBeLessThanOrEqual(STREAM_LIMITS.people); expect(s.candidates.length).toBeLessThanOrEqual(STREAM_LIMITS.candidates) }
    expect(b.unlinked.length).toBeLessThanOrEqual(STREAM_LIMITS.unlinkedSenders)
    const long = buildStreams({ project: 'p', tasks: [{ ...many[0]!, taskId: 'x'.repeat(500) }] }, FIXTURE_NOW)
    expect(long.streams).toHaveLength(0)
  })
  it('1,000 tasks, 600 lanes, 800 panes: median well under the budget', () => {
    const P = 'p', t0 = FIXTURE_NOW - 27 * 3_600_000
    const tasks: TaskFact[] = Array.from({ length: 1_000 }, (_, i) => ({
      receiptId: `r${i}`, taskId: `T-${String(i).padStart(6, '0')}`, kind: i % 4 === 3 ? 'review' : 'delegation', at: t0 + i * 90_000,
      source: { paneId: `pane-${i % 40}`, project: P }, target: { paneId: `pane-${40 + (i % 760)}`, project: P }, status: 'delivered', deliveredAt: t0 + i * 90_000,
      ...(i % 5 === 0 && i > 0 ? { about: `T-${String(i - 5).padStart(6, '0')}` } : {}),
      refs: { tasks: i % 7 === 0 && i > 0 ? [`T-${String(i - 1).padStart(6, '0')}`] : [], lanes: i % 3 === 0 ? [`auto/lane-${i % 600}`] : [], revisions: i % 4 === 3 ? [`${(0xa00000000 + i - 1).toString(16)}`] : [] },
      ...(i % 2 === 0 ? { closed: { at: t0 + i * 90_000 + 600_000, by: 'delivered' as const, answer: 'delivered' as const, revisions: [`${(0xa00000000 + i).toString(16)}`] } } : {}),
    }))
    const lanes: LaneFact[] = Array.from({ length: 600 }, (_, i) => ({ id: `auto/lane-${i}`, project: P, ownerPaneId: `pane-${40 + i}`, leadPaneId: `pane-${i % 40}`, reviewerPaneId: null, state: ['working', 'reviewing', 'passed', 'shipped', 'dropped'][i % 5]!, round: 1, createdAt: t0 - 86_400_000 + i, updatedAt: t0 + i * 1000, stateSince: t0 + i * 1000, revision: null, merged: i % 5 === 3 ? { at: t0, revision: null } : null }))
    const panes: PaneFact[] = Array.from({ length: 800 }, (_, i) => ({ paneId: `pane-${i}`, project: P, state: i % 3 === 0 ? 'working' : 'idle', progressAt: FIXTURE_NOW - i * 60_000, turnStartedAt: FIXTURE_NOW - i * 120_000 }))
    const facts: StreamFacts = { project: P, tasks, lanes, panes }
    const times: number[] = []
    for (let r = 0; r < 15; r++) { const a = performance.now(); buildStreams(facts, FIXTURE_NOW); times.push(performance.now() - a) }
    times.sort((x, y) => x - y)
    const median = times[7]!
    console.log(`[perf] buildStreams 1000 tasks / 600 lanes / 800 panes: median ${median.toFixed(2)} ms (min ${times[0]!.toFixed(2)}, max ${times[14]!.toFixed(2)})`)
    // The brief's budget, 20 ms median, is checked on a quiet machine (PULSE_PERF_STRICT=1; DELIVERY states the
    // machine). Inside a parallel suite on a loaded host the bound only catches an algorithmic regression.
    expect(median).toBeLessThan(process.env.PULSE_PERF_STRICT === '1' ? 20 : 250)
  })
})

describe('briefRefs: the tokens main extracts from a brief (the text itself never enters the facts)', () => {
  it('task ids, lane ids and 9+ hex revisions; never a short hex, a path part, a UUID or a number', () => {
    const r = briefRefs('Round 2 of T-4F2A9K on lane auto/lane-12-x. New head 9b8c7d6e5 (was 4a4a4a4), base in /tmp/a1b2c3d4-5e6f/x, run 20310312123, see c3c3c3c3c3.')
    expect(r).toEqual({ tasks: ['T-4F2A9K'], lanes: ['auto/lane-12-x'], revisions: ['9b8c7d6e5', 'c3c3c3c3c3'] })
  })
})

// ── stall table: one row per rule and per "not a stall" line, at the exact boundaries ──

const P = 'p'
const T0 = Date.UTC(2031, 0, 10, 8, 0, 0)
const MIN = 60_000, HR = 60 * MIN
const tk = (o: Partial<TaskFact> & { taskId: string; at: number }): TaskFact => ({ receiptId: `r-${o.taskId}`, kind: 'delegation', source: { paneId: 'lead', project: P }, target: { paneId: 'worker', project: P }, status: 'delivered', deliveredAt: o.at, ...o })
const pn = (o: Partial<PaneFact> & { paneId: string }): PaneFact => ({ project: P, state: 'idle', progressAt: null, ...o })
const one = (facts: Partial<StreamFacts> & { tasks: TaskFact[] }, now: number, root = 'T-000001'): PulseStream => {
  const b = buildStreams({ project: P, ...facts }, now)
  const s = b.streams.find((x) => x.root.id === root)
  if (!s) throw new Error(`no stream ${root}`)
  return s
}
const kind = (s: PulseStream) => s.stall?.kind ?? null
const W = STREAM_WINDOWS

describe('stalls: clock and anchor per rule (BRIEF-2-r2)', () => {
  const open = [tk({ taskId: 'T-000001', at: T0 })]
  it('owner cannot run: pane gone, stopped at a usage limit, asleep past 10 min, closed before delivering', () => {
    expect(one({ tasks: open, panes: [pn({ paneId: 'worker', exists: false })] }, T0 + MIN).stall).toMatchObject({ kind: 'owner-gone', tone: 'red', anchor: { kind: 'task', id: 'T-000001' } })
    expect(one({ tasks: open, panes: [pn({ paneId: 'worker', stopped: 'usage-limit' })] }, T0 + MIN).status.key).toBe('owner-stopped')
    const asleep = [pn({ paneId: 'worker', state: 'asleep', progressAt: T0 })]
    expect(kind(one({ tasks: open, panes: asleep }, T0 + W.archivedGoneMs))).toBeNull()
    expect(kind(one({ tasks: open, panes: asleep }, T0 + W.archivedGoneMs + 1))).toBe('owner-gone')
    expect(kind(one({ tasks: open, panes: [pn({ paneId: 'worker', state: 'asleep', progressAt: T0, waking: true })] }, T0 + HR))).toBeNull()
    const closed = [tk({ taskId: 'T-000001', at: T0, closed: { at: T0 + HR, by: 'pane-closed' } })]
    expect(one({ tasks: closed }, T0 + HR).stall).toMatchObject({ kind: 'owner-gone', since: T0 + HR })
  })
  it('hung turn: working, no progress for more than 20 awake minutes, not monitoring', () => {
    const working = (o: Partial<PaneFact> = {}) => [pn({ paneId: 'worker', state: 'working', progressAt: T0, turnStartedAt: T0, ...o })]
    expect(kind(one({ tasks: open, panes: working() }, T0 + W.hungMs))).toBeNull()
    expect(one({ tasks: open, panes: working() }, T0 + W.hungMs + 1).stall).toMatchObject({ kind: 'hung-turn', tone: 'red', since: T0 + W.hungMs })
    expect(kind(one({ tasks: open, panes: working({ monitoring: true }) }, T0 + HR))).toBeNull()
    expect(kind(one({ tasks: open, panes: working(), asleep: (a, b) => Math.max(0, Math.min(b, T0 + HR) - Math.max(a, T0)) }, T0 + HR + W.hungMs))).toBeNull()
  })
  it('failed and unaddressed: red at 2 awake hours after the failed close, cleared by a new brief', () => {
    const failed = [tk({ taskId: 'T-000001', at: T0, closed: { at: T0 + HR, by: 'delivered', answer: 'not-delivered', failed: true } })]
    expect(kind(one({ tasks: failed }, T0 + HR + W.failedMs - 1))).toBeNull()
    expect(one({ tasks: failed }, T0 + HR + W.failedMs).stall).toMatchObject({ kind: 'failed', tone: 'red', since: T0 + HR + W.failedMs, anchor: { id: 'T-000001' } })
    expect(one({ tasks: failed }, T0 + HR + W.failedMs).status.key).toBe('not-delivered')
    const fixed = [...failed, tk({ taskId: 'T-000002', at: T0 + 2 * HR, about: 'T-000001' })]
    expect(kind(one({ tasks: fixed }, T0 + 5 * HR))).toBeNull()
  })
  it('waiting on its lead: anchored at the delivery; amber at 2 h, red at 8 h; a later brief or a release answers it', () => {
    const done = [tk({ taskId: 'T-000001', at: T0, closed: { at: T0 + HR, by: 'delivered', answer: 'delivered' } })]
    expect(kind(one({ tasks: done }, T0 + HR + W.leadAmberMs - 1))).toBeNull()
    expect(one({ tasks: done }, T0 + HR + W.leadAmberMs).stall).toMatchObject({ kind: 'waiting-lead', tone: 'amber', since: T0 + HR + W.leadAmberMs, anchor: { kind: 'task', id: 'T-000001' } })
    expect(one({ tasks: done }, T0 + HR + W.leadRedMs - 1).stall?.tone).toBe('amber')
    expect(one({ tasks: done }, T0 + HR + W.leadRedMs).stall?.tone).toBe('red')
    const rel = [...done, tk({ taskId: 'T-000002', at: T0 + 2 * HR, target: { paneId: 'integ', project: P }, refs: { tasks: ['T-000001'] } })]
    expect(kind(one({ tasks: rel, panes: [pn({ paneId: 'integ', integrator: true })] }, T0 + 9 * HR))).toBeNull()
  })
  it('waiting on its lead: a question with the lead as expected responder, from its own time', () => {
    const q: AskFact = { id: 'q1', project: P, kind: 'question', paneId: 'worker', at: T0 + HR, toHuman: false, toLead: true, resolvedAt: null, taskId: 'T-000001' }
    expect(kind(one({ tasks: open, asks: [q] }, T0 + HR + W.leadAmberMs - 1))).toBeNull()
    expect(one({ tasks: open, asks: [q] }, T0 + HR + W.leadAmberMs).stall).toMatchObject({ kind: 'waiting-lead', anchor: { kind: 'ask', id: 'q1' } })
    expect(kind(one({ tasks: open, asks: [{ ...q, resolvedAt: T0 + 2 * HR }] }, T0 + 9 * HR))).toBeNull()
  })
  it('review not started: the brief arrived and no reviewer turn began, 45 awake minutes', () => {
    const rev = [tk({ taskId: 'T-000001', at: T0, kind: 'review', target: { paneId: 'rev', project: P } })]
    const idle = [pn({ paneId: 'rev', state: 'idle', progressAt: T0 - HR, turnStartedAt: T0 - HR })]
    // A review that names nothing is unlinked (no stream to stall); give it one to belong to.
    expect(buildStreams({ project: P, tasks: rev, panes: idle }, T0 + HR).unlinked[0]?.items[0]).toMatchObject({ taskId: 'T-000001', why: 'no-reference' })
    const withRoot = [tk({ taskId: 'T-000000', at: T0 - HR, closed: { at: T0 - 30 * MIN, by: 'delivered', answer: 'delivered', revisions: ['abcabc1234'] } }), { ...rev[0]!, refs: { revisions: ['abcabc1234'] } }]
    expect(kind(one({ tasks: withRoot, panes: idle }, T0 + W.reviewStartMs - 1, 'T-000000'))).toBeNull()
    expect(one({ tasks: withRoot, panes: idle }, T0 + W.reviewStartMs, 'T-000000').stall).toMatchObject({ kind: 'review-not-started', tone: 'amber', anchor: { id: 'T-000001' } })
    expect(kind(one({ tasks: withRoot, panes: [pn({ paneId: 'rev', state: 'working', progressAt: T0 + HR - MIN })] }, T0 + HR, 'T-000000'))).toBeNull()
    expect(kind(one({ tasks: withRoot, panes: [pn({ paneId: 'rev', state: 'unknown' })] }, T0 + HR, 'T-000000'))).toBeNull()
  })
  it('late: a real commitment passed by more than 15 min, on the wall clock; an agent thread date never makes it late', () => {
    const due = [tk({ taskId: 'T-000001', at: T0, due: T0 + HR })]
    const busy = [pn({ paneId: 'worker', state: 'working', progressAt: T0 + HR + W.lateGraceMs, turnStartedAt: T0 + HR + W.lateGraceMs })]
    expect(kind(one({ tasks: due, panes: busy }, T0 + HR + W.lateGraceMs))).toBeNull()
    expect(one({ tasks: due, panes: busy }, T0 + HR + W.lateGraceMs + 1).stall).toMatchObject({ kind: 'late', since: T0 + HR + W.lateGraceMs })
    const sleptThrough = (a: number, b: number) => b - a
    expect(kind(one({ tasks: due, panes: busy, asleep: sleptThrough }, T0 + HR + W.lateGraceMs + 1))).toBe('late')
    const lane: LaneFact = { id: 'auto/l1', project: P, ownerPaneId: 'worker', leadPaneId: 'lead', reviewerPaneId: null, state: 'working', round: 1, createdAt: T0 - HR, updatedAt: T0, stateSince: T0, revision: null, merged: null }
    const thread = { ...FIXTURE_THREADS[0]!, projectId: P, lanes: ['auto/l1'], etaAt: T0 }
    const s = buildStreams({ project: P, tasks: [], lanes: [lane], threads: [thread] }, T0 + 5 * HR).streams[0]!
    expect(s.eta).toEqual({ at: T0, source: 'thread' })
    expect(kind(s)).toBeNull()
    expect(buildStreams({ project: P, tasks: [], lanes: [{ ...lane, release: 'rel-9' }], trains: [{ release: 'rel-9', at: T0 + HR }] }, T0 + 2 * HR).streams[0]!.stall?.kind).toBe('late')
  })
  it('queue wait: only past 2 awake hours and only with a named blocker', () => {
    const h = (o: Partial<HeavyFact> = {}): HeavyFact => ({ id: 'h1', project: P, paneId: 'worker', kind: 'test', state: 'queued', position: 3, since: T0, taskId: 'T-000001', blocker: 'memory', ...o })
    const idle = [pn({ paneId: 'worker', state: 'idle', progressAt: T0 + 2 * HR, turnStartedAt: T0 })]
    expect(kind(one({ tasks: open, heavy: [h()], panes: idle }, T0 + W.queueMs - 1))).toBeNull()
    expect(one({ tasks: open, heavy: [h()], panes: idle }, T0 + W.queueMs).stall).toMatchObject({ kind: 'queue', anchor: { kind: 'heavy', id: 'h1' } })
    expect(kind(one({ tasks: open, heavy: [h({ blocker: null })], panes: idle }, T0 + 5 * HR))).toBeNull()
    expect(one({ tasks: open, heavy: [h({ blocker: null })], panes: idle }, T0 + HR).slot).toEqual({ state: 'queued', position: 3, since: T0 })
  })
  it('fold: 48 awake hours with nothing open; never with an open ask', () => {
    const done = [tk({ taskId: 'T-000001', at: T0, closed: { at: T0 + HR, by: 'delivered', answer: 'delivered' } })]
    expect(one({ tasks: done }, T0 + HR + W.foldMs - 1).section).toBe('stuck')
    expect(one({ tasks: done }, T0 + HR + W.foldMs).section).toBe('folded')
    const ask: AskFact = { id: 'a1', project: P, kind: 'card', paneId: 'lead', at: T0 + HR, toHuman: true, resolvedAt: null, taskId: 'T-000001' }
    expect(one({ tasks: done, asks: [ask] }, T0 + 30 * 86_400_000).section).toBe('you')
  })
})

describe('stalls: precedence, one step at a time', () => {
  const hungPane = pn({ paneId: 'worker', state: 'working', progressAt: T0, turnStartedAt: T0 })
  const card: AskFact = { id: 'a1', project: P, kind: 'card', paneId: 'lead', at: T0, toHuman: true, resolvedAt: null, taskId: 'T-000001' }
  it('owner cannot run beats an open human ask (the ask stays on the stream)', () => {
    const s = one({ tasks: [tk({ taskId: 'T-000001', at: T0 })], panes: [pn({ paneId: 'worker', exists: false })], asks: [card] }, T0 + HR)
    expect([kind(s), s.section, s.openAsks]).toEqual(['owner-gone', 'stuck', ['a1']])
  })
  it('an open human ask suppresses a hung turn, a failure, the lead, a review, late and the queue', () => {
    const s = one({ tasks: [tk({ taskId: 'T-000001', at: T0, due: T0 })], panes: [hungPane], asks: [card] }, T0 + 9 * HR)
    expect([kind(s), s.section, s.status.key]).toEqual([null, 'you', 'waiting-you'])
    const f = one({ tasks: [tk({ taskId: 'T-000001', at: T0, closed: { at: T0, by: 'delivered', answer: 'not-delivered', failed: true } })], asks: [card] }, T0 + 9 * HR)
    expect([kind(f), f.section]).toEqual([null, 'you'])
  })
  it('with the store of asks unknown, nothing is suppressed and nothing reads "waiting on you"', () => {
    const s = buildStreams({ project: P, tasks: [tk({ taskId: 'T-000001', at: T0 })], panes: [hungPane], asks: null }, T0 + HR)
    expect([s.asksKnown, kind(s.streams[0]!)]).toEqual([false, 'hung-turn'])
  })
  it('a hung turn beats a review not started and a late date', () => {
    const tasks = [tk({ taskId: 'T-000001', at: T0, due: T0, closed: null }), tk({ taskId: 'T-000002', at: T0, kind: 'review', target: { paneId: 'rev', project: P }, refs: { tasks: ['T-000001'] } })]
    expect(kind(one({ tasks, panes: [hungPane, pn({ paneId: 'rev', state: 'idle', progressAt: T0 - HR })] }, T0 + HR))).toBe('hung-turn')
  })
  it('failed beats waiting on the lead (a question to the lead also open)', () => {
    const q: AskFact = { id: 'q1', project: P, kind: 'question', paneId: 'worker', at: T0, toHuman: false, toLead: true, resolvedAt: null, taskId: 'T-000001' }
    expect(kind(one({ tasks: [tk({ taskId: 'T-000001', at: T0, closed: { at: T0, by: 'delivered', answer: 'not-delivered', failed: true } })], asks: [q] }, T0 + 3 * HR))).toBe('failed')
  })
  it('waiting on the lead beats a review not started', () => {
    const q: AskFact = { id: 'q1', project: P, kind: 'question', paneId: 'worker', at: T0, toHuman: false, toLead: true, resolvedAt: null, taskId: 'T-000001' }
    const tasks = [tk({ taskId: 'T-000001', at: T0 }), tk({ taskId: 'T-000002', at: T0, kind: 'review', target: { paneId: 'rev', project: P }, refs: { tasks: ['T-000001'] } })]
    expect(kind(one({ tasks, asks: [q], panes: [pn({ paneId: 'rev', state: 'idle', progressAt: T0 - HR })] }, T0 + 3 * HR))).toBe('waiting-lead')
  })
  it('a review not started beats late; late beats the queue', () => {
    const tasks = [tk({ taskId: 'T-000001', at: T0, due: T0 }), tk({ taskId: 'T-000002', at: T0, kind: 'review', target: { paneId: 'rev', project: P }, refs: { tasks: ['T-000001'] } })]
    expect(kind(one({ tasks, panes: [pn({ paneId: 'rev', state: 'idle', progressAt: T0 - HR })] }, T0 + 3 * HR))).toBe('review-not-started')
    const h: HeavyFact = { id: 'h1', project: P, paneId: 'worker', kind: 'test', state: 'queued', position: 1, since: T0, taskId: 'T-000001', blocker: 'slots' }
    expect(kind(one({ tasks: [tk({ taskId: 'T-000001', at: T0, due: T0 })], heavy: [h] }, T0 + 3 * HR))).toBe('late')
  })
})

// ── review R1 (REVIEW-2-CODEX-R1.md): each finding as a probe, with its controls ──

describe('R1 #1: a lane is absorbed only by a successful delivery of that lane\'s own head', () => {
  const lane: LaneFact = { id: 'auto/l-b', project: P, ownerPaneId: 'builder-b', leadPaneId: 'lead', reviewerPaneId: null, state: 'working', round: 1, createdAt: T0 - HR, updatedAt: T0, stateSince: T0, revision: 'abc123def4', merged: null }
  const withClose = (closed: TaskFact['closed']) => buildStreams({ project: P, tasks: [tk({ taskId: 'T-000001', at: T0, target: { paneId: 'worker-a', project: P }, closed })], lanes: [lane] }, T0 + 2 * HR)
  const laneStream = (b: PulseStreamBoard) => b.streams.find((s) => s.root.kind === 'lane' && s.root.id === 'auto/l-b')
  it('positive control: DELIVERED with the lane\'s head revision folds the lane in', () => {
    const b = withClose({ at: T0 + HR, by: 'delivered', answer: 'delivered', revisions: ['abc123def4'], lanes: ['auto/l-b'] })
    expect(laneStream(b)).toBeUndefined()
    expect(b.streams.find((s) => s.root.id === 'T-000001')?.members.some((m) => m.kind === 'lane' && m.id === 'auto/l-b')).toBe(true)
  })
  it('a review that joined the lane before the delivering close travels with the lane (no unmarked split)', () => {
    const review = tk({ taskId: 'T-000002', at: T0 + 30 * MIN, kind: 'review', target: { paneId: 'rev', project: P }, refs: { lanes: ['auto/l-b'] } })
    const b = buildStreams({ project: P, tasks: [tk({ taskId: 'T-000001', at: T0, target: { paneId: 'worker-a', project: P }, closed: { at: T0 + HR, by: 'delivered', answer: 'delivered', revisions: ['abc123def4'], lanes: ['auto/l-b'] } }), review], lanes: [lane] }, T0 + 2 * HR)
    expect(b.streams.map((x) => x.root.id)).toEqual(['T-000001'])
    expect(b.streams[0]!.members.map((m) => [m.id, m.rule])).toEqual([['T-000001', 'root'], ['auto/l-b', 'ref-lane'], ['T-000002', 'ref-lane']])
    expect(taskMembership(b).rows.find((r) => r.taskId === 'T-000002')?.root).toBe('T-000001')
  })
  it('NOT DELIVERED, VERDICT FAIL, pane-closed, or a delivery of another revision: the lane stays its own stream', () => {
    for (const closed of [
      { at: T0 + HR, by: 'delivered' as const, answer: 'not-delivered' as const, failed: true, revisions: ['abc123def4'], lanes: ['auto/l-b'] },
      { at: T0 + HR, by: 'delivered' as const, answer: 'verdict' as const, failed: true, verdict: 'fail' as const, revisions: ['abc123def4'], lanes: ['auto/l-b'] },
      { at: T0 + HR, by: 'pane-closed' as const, revisions: ['abc123def4'], lanes: ['auto/l-b'] },
      { at: T0 + HR, by: 'delivered' as const, answer: 'delivered' as const, revisions: ['fff000aaa1'], lanes: ['auto/l-b'] },
      { at: T0 + HR, by: 'delivered' as const, answer: 'delivered' as const, lanes: ['auto/l-b'] },
    ]) {
      const b = withClose(closed)
      expect(laneStream(b), JSON.stringify(closed)).toBeDefined()
      expect(b.streams.find((s) => s.root.id === 'T-000001')?.members.some((m) => m.kind === 'lane'), JSON.stringify(closed)).toBe(false)
    }
  })
})

describe('R1 #2: a revision counts only if delivered by the time the brief was sent, and never a shared base', () => {
  const root = (closeAt: number, revisions: string[]) => tk({ taskId: 'T-000001', at: T0, closed: { at: closeAt, by: 'delivered', answer: 'delivered', revisions } })
  const review = (at: number, rev: string) => tk({ taskId: 'T-000002', at, kind: 'review', target: { paneId: 'rev', project: P }, refs: { revisions: [rev] } })
  it('a review sent before the delivery does not join; one sent after it does (positive control)', () => {
    const early = buildStreams({ project: P, tasks: [root(T0 + 30 * MIN, ['abcd1234ef']), review(T0 + 20 * MIN, 'abcd1234ef')] }, T0 + HR)
    expect(early.unlinked.flatMap((g) => g.items).map((i) => i.taskId)).toContain('T-000002')
    const late = buildStreams({ project: P, tasks: [root(T0 + 10 * MIN, ['abcd1234ef']), review(T0 + 20 * MIN, 'abcd1234ef')] }, T0 + HR)
    expect(late.streams.find((s) => s.root.id === 'T-000001')?.members.find((m) => m.id === 'T-000002')?.rule).toBe('ref-revision')
  })
  it('a lane head counts from when it was delivered (revisionAt), else from the lane\'s last update', () => {
    const lane: LaneFact = { id: 'auto/l1', project: P, ownerPaneId: 'w', leadPaneId: 'lead', reviewerPaneId: null, state: 'delivered', round: 1, createdAt: T0 - HR, updatedAt: T0 + HR, stateSince: T0 + HR, revision: 'beef1234ca', revisionAt: T0 + 30 * MIN, merged: null }
    const b = (o: Partial<LaneFact>) => buildStreams({ project: P, tasks: [review(T0 + 20 * MIN, 'beef1234ca')], lanes: [{ ...lane, ...o }] }, T0 + 2 * HR)
    expect(b({}).unlinked.length).toBe(1)
    expect(b({ revisionAt: T0 + 10 * MIN }).streams[0]!.members.some((m) => m.id === 'T-000002')).toBe(true)
    expect(b({ revisionAt: null }).unlinked.length).toBe(1)
  })
  it('an abbreviation of a recorded base is excluded the same way a delivered head is matched (prefix, 9+)', () => {
    const base = 'abcd1234ef00112233445566778899aabbccddee'
    const lane: LaneFact = { id: 'auto/l2', project: P, ownerPaneId: 'x', leadPaneId: 'lead', reviewerPaneId: null, state: 'working', round: 1, createdAt: T0 - HR, updatedAt: T0 - HR, stateSince: T0 - HR, revision: null, baseRevision: base, merged: null }
    const delivered = buildStreams({ project: P, tasks: [root(T0 + 10 * MIN, ['abcd1234e']), review(T0 + 20 * MIN, 'abcd1234e')], lanes: [lane] }, T0 + HR)
    expect(delivered.unlinked.flatMap((g) => g.items).map((i) => i.taskId)).toEqual(['T-000002'])
    const named = buildStreams({ project: P, tasks: [root(T0 + 10 * MIN, [base]), review(T0 + 20 * MIN, 'abcd1234ef0')], lanes: [lane] }, T0 + HR)
    expect(named.unlinked.flatMap((g) => g.items).map((i) => i.taskId)).toEqual(['T-000002'])
  })
})

describe('R1 #3: a merge into the base is Release; only deployment proof is Live (through the real replay adapter)', () => {
  const raw = (o: Record<string, unknown> = {}) => ({
    id: 'auto/l-merge', project: P, owner: { paneId: 'w' }, lead: { paneId: 'lead' }, reviewer: { paneId: 'pending:reviewer' }, state: 'shipped', round: 2,
    createdAt: T0 - 2 * HR, updatedAt: T0, stateSince: T0, deliveries: 2, artifacts: { sha: 'aa11bb22cc33dd44', merged: null }, events: [{ kind: 'delivered', at: T0 - HR }],
    shippedIn: { release: null, sha: 'ff00ee11dd22cc33', at: T0, how: 'commit' }, ...o,
  })
  const viaAdapter = async (o?: Record<string, unknown>) => {
    const { laneFact } = await import('../../scripts/' + 'pulse-streams-replay.mjs') as { laneFact: (l: unknown) => LaneFact }
    return buildStreams({ project: P, tasks: [], lanes: [laneFact(raw(o))] }, T0 + HR).streams[0]!
  }
  it('an ordinary merge (shippedIn with no release name): Release, "Merged into the base", never Live', async () => {
    const s = await viaAdapter()
    expect([s.stage, s.status.key, s.section]).toEqual(['release', 'merged', 'landed'])
  })
  it('a named release commit: still Release, and reads differently from a deployment', async () => {
    const s = await viaAdapter({ shippedIn: { release: 'release347', sha: 'ff00ee11dd22cc33', at: T0, how: 'commit' } })
    expect([s.stage, s.status.key]).toEqual(['release', 'released'])
  })
  it('positive control: affirmative deployment proof is Live', async () => {
    const s = await viaAdapter({ shippedIn: { release: 'release347', sha: 'ff00ee11dd22cc33', at: T0, how: 'commit' }, deployed: { at: T0 + 10 * MIN, artifact: 'founder.347' } })
    expect([s.stage, s.status.key, s.status.text]).toEqual(['live', 'shipped', 'Deployed.'])
  })
})

describe('R1 #4: open lanes stay visible; a failed review stalls unless someone took it up', () => {
  const lane = (o: Partial<LaneFact> = {}): LaneFact => ({ id: 'auto/l3', project: P, ownerPaneId: 'w', leadPaneId: 'lead', reviewerPaneId: null, state: 'working', round: 1, createdAt: T0 - 5 * 86_400_000, updatedAt: T0 - 3 * 86_400_000, stateSince: T0 - 3 * 86_400_000, revision: null, merged: null, ...o })
  const one3 = (l: LaneFact, panes: PaneFact[] = []) => buildStreams({ project: P, tasks: [], lanes: [l], panes }, T0).streams[0]!
  it('a working lane whose owner is making progress is not folded', () => {
    const s = one3(lane(), [pn({ paneId: 'w', state: 'working', progressAt: T0 - 10 * MIN, turnStartedAt: T0 - 15 * MIN })])
    expect(s.section).not.toBe('folded')
    expect(s.status.key).not.toBe('folded')
  })
  it('controls: an old terminal lane folds; an open lane nobody touched for 48 h folds', () => {
    expect(one3(lane({ state: 'shipped', merged: { at: T0 - 3 * 86_400_000, revision: null } })).section).toBe('folded')
    expect(one3(lane(), [pn({ paneId: 'w', state: 'idle', progressAt: T0 - 3 * 86_400_000 })]).section).toBe('folded')
  })
  const rootOpen = tk({ taskId: 'T-000001', at: T0 })
  const failedReview = tk({ taskId: 'T-000002', at: T0 + 30 * MIN, kind: 'review', target: { paneId: 'rev', project: P }, refs: { tasks: ['T-000001'] }, closed: { at: T0 + HR, by: 'delivered', answer: 'verdict', failed: true, verdict: 'fail' } })
  it('a review failed 3 h ago, root still open, no later brief, progress or release: failed (red)', () => {
    const s = one({ tasks: [rootOpen, failedReview] }, T0 + 4 * HR)
    expect(s.stall).toMatchObject({ kind: 'failed', tone: 'red', since: T0 + HR + W.failedMs, anchor: { id: 'T-000002' } })
    expect(s.status.key).toBe('failed-review')
  })
  it('controls: a new fix brief after the failure, or the owner\'s progress since, means it was taken up', () => {
    const fix = tk({ taskId: 'T-000003', at: T0 + 2 * HR, about: 'T-000001' })
    expect(kind(one({ tasks: [rootOpen, failedReview, fix] }, T0 + 4 * HR))).toBeNull()
    expect(kind(one({ tasks: [rootOpen, failedReview], panes: [pn({ paneId: 'worker', state: 'idle', progressAt: T0 + 90 * MIN })] }, T0 + 4 * HR))).toBeNull()
  })
})

describe('R1 #5: clipped output says so; unresolved human asks are never clipped', () => {
  const ask = (i: number, human: boolean): AskFact => ({ id: `a${String(i).padStart(3, '0')}`, project: P, kind: human ? 'permission' : 'other', paneId: 'w', at: T0 + i, toHuman: human, resolvedAt: null })
  it('101 unresolved human asks, no tasks: all 101 listed, nothing omitted', () => {
    const b = buildStreams({ project: P, tasks: [], asks: Array.from({ length: 101 }, (_, i) => ask(i, true)) }, T0 + HR)
    expect([b.unparentedAsks.length, b.omitted.unparentedAsks, b.truncated]).toEqual([101, 0, false])
  })
  it('101 other unparented asks: 100 listed, 1 omitted, truncated', () => {
    const b = buildStreams({ project: P, tasks: [], asks: Array.from({ length: 101 }, (_, i) => ask(i, false)) }, T0 + HR)
    expect([b.unparentedAsks.length, b.omitted.unparentedAsks, b.truncated]).toEqual([100, 1, true])
  })
  it('a stream with 30 human asks and 5 others lists every human ask; the others it drops are counted', () => {
    const asks = [...Array.from({ length: 30 }, (_, i) => ({ ...ask(i, true), taskId: 'T-000001' })), ...Array.from({ length: 5 }, (_, i) => ({ ...ask(100 + i, false), taskId: 'T-000001' }))]
    const s = buildStreams({ project: P, tasks: [tk({ taskId: 'T-000001', at: T0 })], asks }, T0 + HR)
    expect([s.streams[0]!.openAsks.length, s.streams[0]!.omitted.openAsks, s.truncated]).toEqual([30, 5, true])
  })
  it('a root and 200 attached tasks: the stream reports the clipped member, and the membership report is not complete', () => {
    const tasks = [tk({ taskId: 'T-000000', at: T0 }), ...Array.from({ length: 200 }, (_, i) => tk({ taskId: `T-${String(i + 1).padStart(6, '0')}`, at: T0 + i + 1, target: { paneId: `h${i}`, project: P }, refs: { tasks: ['T-000000'] } }))]
    const b = buildStreams({ project: P, tasks }, T0 + HR)
    expect(b.denominator.inStreams).toBe(201)
    expect([b.streams[0]!.members.length, b.streams[0]!.omitted.members, b.truncated]).toEqual([200, 1, true])
    expect(taskMembership(b)).toMatchObject({ complete: false, omittedTasks: 1 })
    expect(taskMembership(board()).complete).toBe(true)
  })
})

// ── review R2 (REVIEW-2-CODEX-R2.md): each finding as a probe, with its controls ──

describe('R2 #1: only the ledger\'s DELIVERED/DONE answer delivers work (through the real close rule and adapter)', () => {
  type Adapter = { factsFrom: (m: unknown, raw: unknown) => StreamFacts[] }
  const end = (paneId: string) => ({ sessionId: paneId, paneId, title: '', projectId: P })
  const brief: AgentInteraction = { id: 'r-1', at: T0, updatedAt: T0, source: end('lead'), target: end('auditor'), kind: 'delegation', status: 'delivered', text: 'Audit the change.', truncated: false, taskId: 'T-000001' }
  const builderLane = { id: 'auto/l-b', project: P, owner: { paneId: 'builder-b' }, lead: { paneId: 'lead' }, reviewer: { paneId: 'pending:reviewer' }, state: 'delivered', round: 1, createdAt: T0 - 2 * HR, updatedAt: T0 - 30 * MIN, stateSince: T0 - 30 * MIN, deliveries: 1, artifacts: { sha: 'abc123def4', merged: null }, events: [{ kind: 'delivered', at: T0 - 30 * MIN }], shippedIn: null }
  const boardFor = async (line: string) => {
    const [d] = closesForAssigneeWords([brief], { from: { paneId: 'auditor' }, text: line, at: T0 + HR, via: 'turn' })
    expect(d, line).toBeDefined()
    const { factsFrom } = await import('../../scripts/' + 'pulse-streams-replay.mjs') as Adapter
    const [facts] = factsFrom({ ...streamsModel, firstAnswer }, { interactions: [{ ...brief, closed: d!.closed }], lanes: [builderLane], threads: [] })
    return buildStreams(facts!, T0 + 2 * HR)
  }
  it('a VERDICT naming another builder\'s lane and head, in either case, absorbs nothing: two roots stay', async () => {
    for (const line of ['VERDICT T-000001: PASS on lane auto/l-b at abc123def4', 'VERDICT T-000001: pass on lane auto/l-b at abc123def4']) {
      const b = await boardFor(line)
      expect(b.streams.map((x) => x.root.id).sort(), line).toEqual(['T-000001', 'auto/l-b'])
    }
  })
  it('positive control: a DELIVERED line delivering that head folds the lane in', async () => {
    const b = await boardFor('DELIVERED T-000001: done on lane auto/l-b at abc123def4')
    expect(b.streams.map((x) => x.root.id)).toEqual(['T-000001'])
  })
  it('a close whose answer kind is unknown neither absorbs a lane nor makes its revisions evidence', () => {
    const lane: LaneFact = { id: 'auto/l-b', project: P, ownerPaneId: 'builder-b', leadPaneId: 'lead', reviewerPaneId: null, state: 'working', round: 1, createdAt: T0 - HR, updatedAt: T0, stateSince: T0, revision: 'abc123def4', merged: null }
    const tasks = [tk({ taskId: 'T-000001', at: T0, target: { paneId: 'a', project: P }, closed: { at: T0 + HR, by: 'delivered', answer: null, revisions: ['abc123def4', 'feed1234ab'], lanes: ['auto/l-b'] } }), tk({ taskId: 'T-000002', at: T0 + 2 * HR, kind: 'review', target: { paneId: 'rev', project: P }, refs: { revisions: ['feed1234ab'] } })]
    const b = buildStreams({ project: P, tasks, lanes: [lane] }, T0 + 3 * HR)
    expect(b.streams.map((x) => x.root.id).sort()).toEqual(['T-000001', 'auto/l-b'])
    expect(b.unlinked.flatMap((g) => g.items).map((i) => i.taskId)).toEqual(['T-000002'])
  })
})

describe('R2 #2: pane progress counts for a stream only when its owner has no other open stream', () => {
  const rootA = tk({ taskId: 'T-000001', at: T0 })
  const failedReview = tk({ taskId: 'T-000002', at: T0 + 30 * MIN, kind: 'review', target: { paneId: 'rev', project: P }, refs: { tasks: ['T-000001'] }, closed: { at: T0 + HR, by: 'delivered', answer: 'verdict', failed: true, verdict: 'fail' } })
  const jobB = tk({ taskId: 'T-000003', at: T0 + 2 * HR, about: 'new' })
  const busy = pn({ paneId: 'worker', state: 'idle', progressAt: T0 + 150 * MIN })
  it('the same owner working on a separate job B does not take up A\'s failed review', () => {
    const s = one({ tasks: [rootA, failedReview, jobB], panes: [busy] }, T0 + 4 * HR)
    expect([kind(s), s.status.key]).toEqual(['failed', 'failed-review'])
  })
  it('control: with A its only open stream, the owner\'s progress since does take it up', () => {
    expect(kind(one({ tasks: [rootA, failedReview], panes: [busy] }, T0 + 4 * HR))).toBeNull()
  })
  it('R3: an owner with NO open stream: one progress timestamp clears neither of two closed, failed-review streams', () => {
    const root = (id: string) => tk({ taskId: id, at: T0, about: 'new', closed: { at: T0 + 30 * MIN, by: 'delivered', answer: 'delivered' } })
    const fail = (id: string, of: string) => tk({ taskId: id, at: T0 + 40 * MIN, kind: 'review', target: { paneId: `rev-${of}`, project: P }, refs: { tasks: [of] }, closed: { at: T0 + HR, by: 'delivered', answer: 'verdict', failed: true, verdict: 'fail' } })
    const tasks = [root('T-000001'), fail('T-000002', 'T-000001'), root('T-000003'), fail('T-000004', 'T-000003')]
    const quiet = buildStreams({ project: P, tasks }, T0 + 4 * HR)
    expect(quiet.streams.map((x) => x.stall?.kind)).toEqual(['failed', 'failed'])
    const progressed = buildStreams({ project: P, tasks, panes: [pn({ paneId: 'worker', state: 'idle', progressAt: T0 + 3 * HR })] }, T0 + 4 * HR)
    expect(progressed.streams.map((x) => [x.stall?.kind, x.status.key])).toEqual([['failed', 'failed-review'], ['failed', 'failed-review']])
  })
  it('two lanes, one owner: the owner\'s progress revives neither; the one updated recently stays, the untouched one folds', () => {
    const l = (id: string, updatedAt: number): LaneFact => ({ id, project: P, ownerPaneId: 'w', leadPaneId: 'lead', reviewerPaneId: null, state: 'working', round: 1, createdAt: T0 - 5 * 86_400_000, updatedAt, stateSince: updatedAt, revision: null, merged: null })
    const b = buildStreams({ project: P, tasks: [], lanes: [l('auto/fresh', T0 - HR), l('auto/stale', T0 - 73 * HR)], panes: [pn({ paneId: 'w', state: 'working', progressAt: T0 - 10 * MIN, turnStartedAt: T0 - 15 * MIN })] }, T0)
    expect(b.streams.find((x) => x.root.id === 'auto/fresh')?.section).not.toBe('folded')
    expect(b.streams.find((x) => x.root.id === 'auto/stale')?.section).toBe('folded')
  })
})

describe('R2 #3: no ask is lost at the stream cap; candidate counts reach the scorer', () => {
  it('501 roots, each with a human ask: the clipped card\'s ask stays reachable and Needs you counts all 501', () => {
    const tasks = Array.from({ length: 501 }, (_, i) => tk({ taskId: `T-${String(i + 1).padStart(6, '0')}`, at: T0 + i, target: { paneId: `w${i}`, project: P } }))
    const asks: AskFact[] = tasks.map((t, i) => ({ id: `a${i}`, project: P, kind: 'permission', paneId: t.target.paneId, at: T0 + i, toHuman: true, resolvedAt: null, taskId: t.taskId }))
    const b = buildStreams({ project: P, tasks, asks }, T0 + HR)
    expect([b.streams.length, b.omitted.streams, b.counts.you, b.truncated]).toEqual([500, 1, 501, true])
    const reachable = new Set([...b.streams.flatMap((x) => x.openAsks), ...b.clippedStreamAsks.map((a) => a.id), ...b.unparentedAsks.map((a) => a.id)])
    expect(reachable.size).toBe(501)
    expect(b.clippedStreamAsks).toHaveLength(1)
    expect(b.clippedStreamAsks[0]!.stream).toMatch(/^p:T-/)
  })
  it('14 linkless briefs from one lead to one pane: the last card has 13 candidates, lists 12, and says so', () => {
    const tasks = Array.from({ length: 14 }, (_, i) => tk({ taskId: `T-${String(i + 1).padStart(6, '0')}`, at: T0 + i * MIN }))
    const b = buildStreams({ project: P, tasks }, T0 + HR)
    const last = b.streams.find((x) => x.root.id === 'T-000014')!
    expect([last.candidates.length, last.candidateCount, last.omitted.candidates, b.truncated]).toEqual([12, 13, 1, true])
    const report = taskMembership(b)
    expect(report.rows.find((r) => r.taskId === 'T-000014')).toMatchObject({ candidateCount: 13, candidateList: 'partial' })
    expect([report.complete, report.partialCandidates]).toEqual([false, 1])
  })
})
