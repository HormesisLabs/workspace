import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'fs'
import { readFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { computeLedgerForRun, measuresForProject, orgMeasures, judgeSpansFrom, readMeasuresConfig, type LedgerHostDeps } from './run-ledger-host'

/** F1 host, end to end over files on disk: run file + attempt log + transcript + judge card + measures.json. */

const T0 = Date.parse('2026-09-25T09:00:00.000Z')
const MIN = 60_000
let dir = ''
let runs = ''
let root = ''
let transcript = ''

const iso = (ms: number) => new Date(ms).toISOString()
const msg = (id: string, at: number) =>
  JSON.stringify({ type: 'assistant', timestamp: iso(at), message: { id, model: 'claude-opus-5-5', usage: { input_tokens: 1_000_000, output_tokens: 0 } } })

function deps(): LedgerHostDeps {
  return {
    runsDir: () => runs,
    readText: async (p) => { try { return await readFile(p, 'utf8') } catch { return null } },
    claudePath: async (s) => (s.claudeSessionId === 'c1' ? transcript : null),
    codexPath: async () => null,
    judgeForRun: (runId) => judgeSpansFrom([
      { id: 'j1', createdAt: iso(T0 + 10 * MIN), viewedAt: iso(T0 + 11 * MIN), decision: { decidedAt: iso(T0 + 12 * MIN) }, provenance: { runId: 'run-a', nodeId: 'desk' } },
      { id: 'other', createdAt: iso(T0), provenance: { runId: 'someone-else' } },
    ], runId),
    now: () => T0 + 60 * MIN,
  }
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'hw-f1-'))
  runs = join(dir, 'graph-runs')
  root = join(dir, 'project')
  mkdirSync(runs)
  mkdirSync(join(root, '.hormesis'), { recursive: true })
  transcript = join(dir, 'c1.jsonl')
  // attempt 1 [T0, T0+5): one message; attempt 2 [T0+5, T0+8): one message. $4 each (1M input on Opus 5.5).
  writeFileSync(transcript, [msg('m1', T0 + MIN), msg('m2', T0 + 6 * MIN)].join('\n'))
  writeFileSync(join(root, '.hormesis', 'measures.json'), JSON.stringify({
    currency: 'EUR', usdPerUnit: 1.1, peopleRatePerHour: 60, toolsPerRun: [{ label: 'screening calls', cost: 0.5 }],
    baseline: { label: 'today', costPerResult: 18, minutesPerResult: 42, source: 'demo figures' },
  }))
  writeFileSync(join(runs, 'run-a.json'), JSON.stringify({
    runId: 'run-a', root, startedAt: T0, finished: { ok: true, at: T0 + 15 * MIN },
    nodes: { analyst: { state: 'passed', attempts: 1, reviewAttempts: 0, reportAt: T0 + 8 * MIN } },
    attemptLog: { analyst: [
      { attemptId: 'analyst#0', at: T0, agent: 'claude', claudeSessionId: 'c1' },
      { attemptId: 'analyst#1', at: T0 + 5 * MIN, agent: 'claude', claudeSessionId: 'c1' },
    ] },
  }))
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))

describe('run ledger host', () => {
  it('costs each attempt from its own transcript window and writes <runId>.ledger.json', async () => {
    const l = (await computeLedgerForRun('run-a', deps()))!
    expect(l.entries.map((e) => [e.attemptId, e.outcome, e.usd])).toEqual([
      ['analyst#0', 'sent-back', 4],
      ['analyst#1', 'passed', 4],
    ])
    expect(l.measures).toMatchObject({ approved: true, attempts: 2, reworkAttempts: 1, timeToApprovalMs: 15 * MIN })
    // people: 1 min at €60/h = €1 = $1.10; tools €0.50 = $0.55
    expect(l.totals.peopleUsd).toBeCloseTo(1.1, 9)
    expect(l.totals.toolsUsd).toBeCloseTo(0.55, 9)
    expect(l.judge.map((j) => j.cardId)).toEqual(['j1']) // another run's card is not charged here
    expect(JSON.parse(readFileSync(join(runs, 'run-a.ledger.json'), 'utf8')).totals.totalUsd).toBeCloseTo(8 + 1.1 + 0.55, 9)
  })

  it('refuses a run id that could escape the runs dir', async () => {
    expect(await computeLedgerForRun('../x', deps())).toBeNull()
  })

  it('project measures: cost per approved result in USD, with the currency, rate and baseline to show it in', async () => {
    const m = await measuresForProject(root, T0 - MIN, T0 + 60 * MIN, deps())
    expect(m).toMatchObject({ runs: 1, approvedResults: 1, currency: 'EUR', usdPerUnit: 1.1, baseline: { label: 'today', costPerResult: 18 } })
    expect(m.costPerApprovedResultUsd).toBeCloseTo(9.65, 9)
    expect((await measuresForProject(join(dir, 'elsewhere'), 0, Infinity, deps())).runs).toBe(0)
  })

  it('a non-USD project without a rate converts nothing rather than guessing', () => {
    const r = join(dir, 'nofx')
    mkdirSync(join(r, '.hormesis'), { recursive: true })
    writeFileSync(join(r, '.hormesis', 'measures.json'), JSON.stringify({ currency: 'EUR', peopleRatePerHour: 60 }))
    expect(readMeasuresConfig(r).usdPerUnit).toBeNull()
    expect(existsSync(join(r, '.hormesis', 'measures.json'))).toBe(true)
  })

  it('F1c: supportGraphs runs are costed but not counted as results; a needs-a-person baseline passes through', async () => {
    const r = join(dir, 'f1c')
    mkdirSync(join(r, '.hormesis', 'graphs'), { recursive: true })
    writeFileSync(join(r, '.hormesis', 'measures.json'), JSON.stringify({
      currency: 'USD', toolsPerRun: [{ label: 'screening calls', cost: 0.5 }], supportGraphs: ['monitors'],
      baseline: { label: 'today', costPerResult: 18, needsPerson: { runs: 6, of: 6 } },
    }))
    const run = (id: string, graph: string) => writeFileSync(join(runs, `${id}.json`), JSON.stringify({
      runId: id, root: r, graphId: join(r, '.hormesis', 'graphs', `${graph}.json`), startedAt: T0, finished: { ok: true, at: T0 + 15 * MIN },
      nodes: { n: { state: 'passed', attempts: 0, reviewAttempts: 0 } }, attemptLog: {},
    }))
    run('f1c-work', 'kyc-onboarding')
    run('f1c-monitor', 'monitors')
    const m = await measuresForProject(r, T0 - MIN, T0 + 60 * MIN, deps())
    expect(m.runs).toBe(1)
    expect(m.approvedResults).toBe(1)
    expect(m.supportRuns).toBe(1)
    expect(m.supportUsd).toBeCloseTo(0.5, 9)
    expect(m.totalUsd).toBeCloseTo(1, 9)
    expect(m.costPerApprovedResultUsd).toBeCloseTo(1, 9)
    expect(m.baseline).toMatchObject({ needsPerson: { runs: 6, of: 6 } })
  })

  it('F1c: a malformed needs-a-person baseline or supportGraphs entry is dropped, not guessed', () => {
    const r = join(dir, 'f1c-bad')
    mkdirSync(join(r, '.hormesis'), { recursive: true })
    writeFileSync(join(r, '.hormesis', 'measures.json'), JSON.stringify({ supportGraphs: ['monitors', 3, '../x', ''], baseline: { label: 'today', needsPerson: { runs: 7, of: 6 } } }))
    const c = readMeasuresConfig(r)
    expect(c.baseline?.needsPerson).toBeUndefined()
    expect(c.supportGraphs).toEqual(['monitors'])
  })

  it('F1b: org measures read every active project\'s runs once, split each project\'s support runs, and ignore runs outside the projects', async () => {
    const mk = (name: string, cfg: object) => { const r = join(dir, `org-${name}`); mkdirSync(join(r, '.hormesis'), { recursive: true }); writeFileSync(join(r, '.hormesis', 'measures.json'), JSON.stringify(cfg)); return r }
    const risk = mk('risk', { toolsPerRun: [{ label: 'checks', cost: 1 }], baseline: { label: 'today', needsPerson: { runs: 2, of: 2 } } })
    const over = mk('oversight', { toolsPerRun: [{ label: 'checks', cost: 1 }], supportGraphs: ['monitors'] })
    const stray = mk('stray', { toolsPerRun: [{ label: 'checks', cost: 1 }] })
    const run = (id: string, r: string, graph: string) => writeFileSync(join(runs, `${id}.json`), JSON.stringify({
      runId: id, root: r, graphId: join(r, '.hormesis', 'graphs', `${graph}.json`), startedAt: T0, finished: { ok: true, at: T0 + 15 * MIN },
      nodes: { n: { state: 'passed', attempts: 0, reviewAttempts: 0 } }, attemptLog: {},
    }))
    run('org-risk-1', risk, 'holds')
    run('org-risk-2', risk, 'holds')
    run('org-over-mon', over, 'monitors')
    run('org-stray', stray, 'holds')
    const v = await orgMeasures([
      { domainId: 'd1', name: 'Risk', root: risk },
      { domainId: 'd2', name: 'Oversight', root: over },
      { domainId: 'd3', name: 'Risk again', root: risk },
    ], T0 - MIN, T0 + 60 * MIN, deps())
    expect(v.projects.map((p) => [p.name, p.measures.runs, p.measures.supportRuns])).toEqual([['Risk', 2, 0], ['Oversight', 0, 1]])
    expect(v.org).toMatchObject({ runs: 2, approvedResults: 2, supportRuns: 1, projects: 2, needsPerson: { runs: 0, of: 2 } })
    expect(v.org.totalUsd).toBeCloseTo(3, 9) // two results and one monitor run at $1 each; the stray project's run is not counted
    expect(v.org.baseline).toMatchObject({ needsPerson: { runs: 2, of: 2 } })
  })
})
