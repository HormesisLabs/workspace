import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { DEFAULT_CONTEXT_CAPS } from '../../../shared/context-caps'
import type { AccountCapacity } from '../../../shared/accounts'
import type { AccountFacts, ContextCapsDeps, PaneFacts } from './host'

const f = vi.hoisted(() => ({ capacity: new Map<string, Partial<AccountCapacity>>(), real: false, root: '', accounts: new Map<string, unknown>(), profiles: [] as Array<{ id: string }>, panes: [] as PaneFacts[], lanes: [] as unknown[], tabs: [] as number[], factsReads: 0, tabVisits: 0, list: vi.fn(), now: 1_700_000_000_000 }))
vi.mock('electron', () => ({ app: { getPath: () => '/tmp/hw-456-unused' } }))
vi.mock('../database', () => ({ domains: {}, getDb: vi.fn() }))
vi.mock('../logger', () => ({ getLogger: () => ({ info: vi.fn(), warn: vi.fn() }) }))
vi.mock('../pty-manager', () => ({ ptyManager: {} }))
vi.mock('../tab-store', () => ({ tabStore: {} }))
vi.mock('../resources/ledger-live', () => ({ resourceLedger: vi.fn() }))
vi.mock('../lanes/host', () => ({ lanes: () => ({ list: f.list, openFactsKey: () => JSON.stringify(f.lanes) }), setCapacityHoldResolver: vi.fn() }))
vi.mock('../perma-agents/host', () => ({ permaBindingOf: () => null }))
vi.mock('../accounts/capacity-host', () => ({ capacityForProfile: (id: string) => f.capacity.get(id) ?? null }))
// The expensive boundary scans all tabs and produces all profile facts. Both APIs invoke it on the base.
vi.mock('../accounts/account-facts', async original => {
  const actual = await original<typeof import('../accounts/account-facts')>()
  const allAccountFacts = (prepared?: ReturnType<typeof actual.prepareAccountFacts>) => { f.factsReads++; if (f.real) return actual.allAccountFacts(prepared); for (const _tab of f.tabs) f.tabVisits++; return new Map(f.accounts) }
  return { prepareAccountFacts: () => f.real ? actual.prepareAccountFacts() : { key: JSON.stringify([f.profiles, [...f.accounts]]), inputs: { profiles: f.profiles } }, allAccountFacts, accountFacts: (id: string) => allAccountFacts().get(id) ?? null }
})
vi.mock('../retire-host', () => ({ buildRecord: vi.fn(), liveRetireDeps: {}, writeRecord: vi.fn() }))
vi.mock('../pane-archive-host', () => ({ logArchiveEvent: vi.fn() }))
vi.mock('../judge-service', () => ({ awaitJudge: vi.fn(), getJudge: vi.fn(), listJudge: () => [], postJudgeCard: vi.fn(), withdrawJudge: vi.fn() }))
vi.mock('../toast', () => ({ pushToast: vi.fn() }))
vi.mock('../settings', () => ({ getContextCapsPrefsSync: vi.fn(), setContextCapsPrefs: vi.fn() }))
vi.mock('../agent-gc-host', () => ({ liveGcSnapshot: vi.fn() }))
vi.mock('../accounts/profiles', () => ({ accountStore: () => ({ snapshot: () => ({ profiles: f.profiles }) }) }))
vi.mock('../accounts/identity-host', () => ({
  claudeJsonFor: (p: { id: string }) => join(f.root, `${p.id}.json`),
  identityReader: () => ({ read: (path: string) => ({ state: 'signed-in', fp: path }) }),
}))
vi.mock('../accounts/chips-host', () => ({ setCapacityLevelsProvider: vi.fn(), quotaInputs: () => ({
  profiles: f.profiles.map(p => ({ ...p, label: p.id })),
  // The real reader/aggregator sees five synthetic files and 92 live panes among 2,000 tab rows.
  panes: f.tabs.flatMap(i => { f.tabVisits++; const p = f.panes[i]; return p ? [{ accountProfileId: p.account, claudeSessionId: p.conversationId, state: p.state }] : [] }),
  identity: (p: { id: string }) => ({ state: 'signed-in', fp: p.id }), observe: () => 'verified', planUsageEnabled: true,
  quotaFor: (sid: string) => { const a = f.accounts.get(`a${Number(sid.slice(1)) % 5}`) as AccountFacts; return { observedAt: f.now, stale: false, windows: [{ kind: 'seven_day', usedPercent: 100 - a.weekLeftPercent!, resetsAt: a.resetsAt! / 1000, expired: false }] } },
}) }))
import { liveDeps } from './live'
import { ContextCapsHost } from './host'

function fixture(count: number) {
  f.capacity.clear()
  f.now = 1_700_000_000_000
  vi.spyOn(Date, 'now').mockImplementation(() => f.now)
  f.factsReads = f.tabVisits = 0
  f.tabs = Array.from({ length: 2000 }, (_, i) => i)
  f.profiles = Array.from({ length: 5 }, (_, i) => ({ id: `a${i}` }))
  f.accounts = new Map(f.profiles.map(p => [p.id, { id: p.id, label: p.id, weekLeftPercent: 75, resetsAt: f.now + 24 * 3600_000 }]))
  f.panes = Array.from({ length: count }, (_, i) => ({ paneId: `p${i}`, sessionId: `s${i}`, tabId: `t${i}`, name: `Agent ${i}`, roleLabel: 'Builder', group: 'Backend', lead: i === 0, projectId: 'proj', projectPath: '/synthetic', cwd: '/synthetic', conversationId: `c${i}`, account: `a${i % 5}`, state: 'working', lastAgentOutputAt: f.now, protectedPane: false }))
  f.lanes = Array.from({ length: 35 }, (_, i) => ({ id: `lane${i}`, state: 'working', owner: { paneId: `p${i % count}` }, reviewer: { paneId: `p${(i + 1) % count}` }, integrator: i % 2 ? { paneId: `p${(i + 2) % count}` } : null, artifacts: { report: null }, brief: '/synthetic/brief' }))
  f.list.mockImplementation(() => f.lanes)
  const effects: unknown[] = []
  let saved: unknown
  const d: ContextCapsDeps = { ...liveDeps(), now: () => f.now, caps: () => ({ ...DEFAULT_CONTEXT_CAPS, enabled: true }), panes: () => f.panes,
    usage: async () => new Map(), contextWindow: () => null, openWork: async () => new Map(),
    loadState: () => null, saveState: s => { saved = structuredClone(s) }, telemetry: e => effects.push(['telemetry', e]), ticker: n => effects.push(['ticker', n]),
    setPause: (...args) => effects.push(['pause', ...args]), setLaneHold: (...args) => effects.push(['hold', ...args]),
    wallCard: async input => { effects.push(['card', input]); return { id: 'wall-card', decided: new Promise(() => {}) } }, wallCardOutcome: () => 'pending', withdrawCard: (...args) => effects.push(['withdraw', ...args]), liveRotation: () => false,
  }
  return { host: new ContextCapsHost(d), d, effects, saved: () => saved }
}
afterEach(() => { vi.restoreAllMocks(); f.list.mockReset(); f.real = false; if (f.root) { rmSync(f.root, { recursive: true, force: true }); f.root = '' } })

it('preserves tick levels, wall cards, exceptions and recovery on the same inputs', async () => {
  const { host, effects, saved } = fixture(6)
  const results = [await host.tick()]
  f.now += 60_000
  ;(f.accounts.get('a0') as AccountFacts).weekLeftPercent = 0
  results.push(await host.tick())
  results.push(await host.tick()) // same wall: no duplicate card
  f.now += 60_000
  ;(f.accounts.get('a0') as AccountFacts).weekLeftPercent = 75
  results.push(await host.tick())
  expect({ results, effects, state: saved(), snapshot: host.last() }).toMatchSnapshot()
})

it('2,000 tabs × 92 panes × 5 accounts at a wall: one facts pass and one open-lanes list per tick', async () => {
  const { host } = fixture(92)
  ;(f.accounts.get('a0') as AccountFacts).weekLeftPercent = 0
  const started = performance.now()
  await host.tick()
  const elapsed = performance.now() - started
  expect(f.factsReads).toBeLessThanOrEqual(1)
  expect(f.tabVisits).toBe(2000)
  expect(f.list).toHaveBeenCalledTimes(1)
  // Timing is opt-in: only in the quiet-host HEAVY slot, never inside a build window.
  if (process.env.HW_456_TIMING === '1') { console.info(`456 tick: ${elapsed.toFixed(3)} ms`); expect(elapsed).toBeLessThanOrEqual(100) }
  f.now += 60_000
  ;(f.accounts.get('a0') as AccountFacts).weekLeftPercent = 75
  f.factsReads = f.tabVisits = 0; f.list.mockClear()
  await host.tick()
  expect(f.factsReads).toBe(1)
  expect(f.list).toHaveBeenCalledTimes(1)
  expect(host.accountLevels().find(a => a.id === 'a0')?.level).toBe('normal')
})

it('real account facts: one cold file pass for a 2,000-tab wall tick, fresh quota on the next tick', async () => {
  const { host } = fixture(92)
  f.real = true
  f.root = mkdtempSync(join(tmpdir(), 'hw-456-facts-'))
  for (const p of f.profiles) writeFileSync(join(f.root, `${p.id}.json`), JSON.stringify({ oauthAccount: { emailAddress: `${p.id}@example.test`, billingType: 'stripe_subscription' }, padding: 'x'.repeat(132_000) }))
  ;(f.accounts.get('a0') as AccountFacts).weekLeftPercent = 0
  const start = performance.now()
  await host.tick()
  const elapsed = performance.now() - start
  if (process.env.HW_456_TIMING === '1') { process.stdout.write(`456 real-facts cold tick: ${elapsed.toFixed(3)} ms\n`); expect(elapsed).toBeLessThanOrEqual(100) }
  expect(f.factsReads).toBe(1)
  expect(f.tabVisits).toBeGreaterThanOrEqual(2000)
  expect(f.tabVisits).toBeLessThanOrEqual(4 * 2000)
  expect(f.list).toHaveBeenCalledTimes(1)
  expect(host.last()).not.toBeNull()
  ;(f.accounts.get('a0') as AccountFacts).weekLeftPercent = 75
  f.factsReads = f.tabVisits = 0; f.list.mockClear()
  await host.tick()
  expect(f.factsReads).toBe(1)
  expect(host.accountLevels().find(a => a.id === 'a0')?.level).toBe('normal')
})

// Reviewer regressions retained verbatim below; fixture now exposes the real revalidation boundary.
it('review: quota replacement during awaited open-work is reflected by wall policy', async () => {
  const { host, d, effects } = fixture(6)
  d.usage = async () => new Map([['c0', {lastInput: 900000, lastAt:f.now, hourInput:900000,hourFresh:900000,hourOut:0,hourMessages:1}]]) as any
  d.contextWindow = () => ({size:1000000,source:'test'}) as any
  d.openWork = async () => {
    f.accounts.set('a0', {...f.accounts.get('a0') as object, weekLeftPercent:0})
    return new Map()
  }
  await host.tick()
  expect(effects.some((x:any) => x[0] === 'pause' && x[1] === 'a0' && x[2] === true)).toBe(true)
})
it('review: lane projection equals the original for duplicate roles, missing integrators and ordering', () => {
  fixture(6)
  f.lanes = [
    {id:'same',state:'working',owner:{paneId:'p0'},reviewer:{paneId:'p0'},integrator:{paneId:'p0'},artifacts:{report:'report'},brief:'brief'},
    {id:'review-integrate',state:'reviewing',owner:{paneId:'p1'},reviewer:{paneId:'p0'},integrator:{paneId:'p0'},artifacts:{report:null},brief:'brief'},
    {id:'integrate',state:'passed',owner:{paneId:'p1'},reviewer:{paneId:'p2'},integrator:{paneId:'p0'},artifacts:{},brief:null},
    {id:'missing',state:'working',owner:{paneId:'p1'},reviewer:{paneId:'p2'},integrator:null,artifacts:{},brief:'brief'},
  ]
  const d=liveDeps(); const facts=d.readFacts?.() ?? d
  for (const id of ['p0','p1','p2','absent']) {
    const expected=(f.lanes as any[]).filter(l=>l.owner.paneId===id||l.reviewer.paneId===id||l.integrator?.paneId===id).map(l=>({id:l.id,state:l.state,role:l.owner.paneId===id?'owner':l.reviewer.paneId===id?'reviewer':'integrator',pointer:l.artifacts.report??l.brief??null}))
    expect(facts.lanes(id)).toEqual(expected)
  }
})

it('review: lane completion during an awaited wall card removes the next account exception', async () => {
  const {host,d,effects}=fixture(6)
  for(const id of ['a0','a1']) f.accounts.set(id,{...f.accounts.get(id) as object,weekLeftPercent:0})
  d.wallCard=async input=>{effects.push(['card',input]); f.lanes=[]; return {id:'wall-'+input.account.id,decided:new Promise(()=>{})}}
  await host.tick()
  const pause=effects.find((x:any)=>x[0]==='pause'&&x[1]==='a1') as any[]
  expect(pause[3]).toEqual([])
})

it('r2: a later account sees quota changed while the first wall card was awaited', async () => {
  const { host, d, effects } = fixture(6)
  f.accounts.set('a0', { ...f.accounts.get('a0') as object, weekLeftPercent: 0 })
  d.wallCard = async input => {
    f.accounts.set('a1', { ...f.accounts.get('a1') as object, weekLeftPercent: 0 })
    return { id: `wall-${input.account.id}`, decided: new Promise(() => {}) }
  }
  await host.tick()
  expect(effects).toContainEqual(['pause', 'a1', true, ['p1']])
})

it('r2: rejected open-work still revalidates a quota change before wall policy', async () => {
  const { host, d, effects } = fixture(6)
  d.usage = async () => new Map([['c0', { lastInput: 900000, lastFresh: 900000, lastAt: f.now, hourInput: 900000, hourFresh: 900000, hourOut: 0, hourMessages: 1 }]])
  d.contextWindow = () => ({ size: 1000000, source: 'claude-statusline' })
  d.openWork = async () => {
    f.accounts.set('a0', { ...f.accounts.get('a0') as object, weekLeftPercent: 0 })
    throw new Error('open-work failed after the quota update')
  }
  await host.tick()
  expect(effects.some(x => Array.isArray(x) && x[0] === 'pause' && x[1] === 'a0' && x[2] === true)).toBe(true)
})

function reportedContext(d: ContextCapsDeps) {
  d.usage = async () => new Map([['c0', { lastInput: 900000, lastFresh: 900000, lastAt: f.now, hourInput: 900000, hourFresh: 900000, hourOut: 0, hourMessages: 1 }]])
  d.contextWindow = () => ({ size: 1000000, source: 'claude-statusline' })
}

it('r2: real prepared quota inputs detect a replacement after open-work, without relying on mock invalidation', async () => {
  const { host, d, effects } = fixture(6)
  f.real = true
  f.root = mkdtempSync(join(tmpdir(), 'hw-456-real-freshness-'))
  for (const p of f.profiles) writeFileSync(join(f.root, `${p.id}.json`), JSON.stringify({ oauthAccount: { emailAddress: `${p.id}@example.test` } }))
  reportedContext(d)
  d.openWork = async () => {
    f.accounts.set('a0', { ...f.accounts.get('a0') as object, weekLeftPercent: 0 })
    return new Map()
  }
  await host.tick()
  expect(effects.some(x => Array.isArray(x) && x[0] === 'pause' && x[1] === 'a0' && x[2] === true)).toBe(true)
  expect(f.factsReads).toBe(2) // initial batch, then the changed quota; unchanged later awaits reuse it
})

it('r2: capacity changes across open-work refresh projections even when raw quota inputs are unchanged', async () => {
  const { host, d, effects } = fixture(6)
  reportedContext(d)
  d.openWork = async () => {
    f.capacity.set('a0', { id: 'a0', label: 'A0', weekLeftPercent: 0, burn: { tokensPerMinute60: null, pctPerHour60: null } as AccountCapacity['burn'] })
    return new Map()
  }
  await host.tick()
  expect(effects.some(x => Array.isArray(x) && x[0] === 'pause' && x[1] === 'a0' && x[2] === true)).toBe(true)
  expect(f.factsReads).toBe(1)
})
