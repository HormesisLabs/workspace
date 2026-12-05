/** 453's status-bar fixtures: the founder's own bar, rendered once per variant and handed to Chromium as markup.
 *  - his accounts: 3 Claude + 1 Codex ("Claude MAX2" low), as in his screenshots;
 *  - 'his state' (founder-screenshot-2-alignment.png, Ruling 8): the host overloaded (16 GB free on disk, red), its
 *    "Workspace Health: Host overloaded: …" notice, a failing Roboshop monitor with its raw railway error, and one
 *    account at 0 %;
 *  - 'notice + strip': "Role filled" and an agent's report headline in the strip (r2's case);
 *  - 'long notice'; 'none'. */
import { act, fireEvent, render } from '@testing-library/react'
import { createElement } from 'react'
import { vi } from 'vitest'
import { StatusBar } from './StatusBar'
import { resetFoldAccounts } from './accounts-fold'
import { notificationCenter } from '../../stores/notificationCenter'
import { reportsStore } from '../../stores/reports'
import { workspaceHealthStore } from '../../stores/workspaceHealth'
import { EMPTY_HEALTH_REPORT } from '../../../shared/workspace-health'
import { localDay, type Report, type ReportRevision } from '../../../shared/reports'

export type Lead = 'his state' | 'notice + strip' | 'long notice' | 'none'
export const LEADS: Lead[] = ['his state', 'notice + strip', 'long notice', 'none']

const GB = 1024 ** 3
const now = Date.now(), reset = Math.floor(now / 1000), day = localDay(new Date(now))
const week = (left: number) => ({ kind: 'seven_day' as const, usedPercent: 100 - left, leftPercent: left, resetsAt: reset + 50 * 60, expired: false })
const claude = (id: string, label: string, email: string, left: number, live: number, extra: Record<string, unknown> = {}) => ({
  id, label, isDefault: false, identity: 'verified', fpShort: 'abcd', sameAs: null, email, plan: 'Claude Max',
  quota: { observedAt: now, stale: false, windows: [week(left)], binding: week(left) }, workers: { live, working: Math.min(2, live) }, ...extra,
})
const wall = { capacityLevel: { level: 'wall', why: 'wall in 50 min', rotated: 0, paused: false, laneHold: false } }
/** His set: "Claude MAX2" at `low` %, two more Claude accounts and Codex. */
const chips = (low: number) => [
  claude('acct_q7m2k9xz', 'Default Claude (previous account)', 'alexmo@mail.test', 100, 9, { isDefault: true, dirs: [{ id: 'acct_q7m2k9xz', label: 'Default Claude (previous account)' }, { id: 'acct_default_claude', label: 'Default Claude' }] }),
  claude('acct_max2', 'Claude MAX2', 'moss@example-labs.com', low, 14, wall),
  claude('acct_b88', 'fixture-inbox', 'fixture-inbox@sample.invalid', 80, 23),
]
const CODEX = { checkedAt: now, homes: [{ label: 'codex', dir: '~/.codex', agentsHere: true, login: { kind: 'email', email: 'moss@example-labs.com' }, reading: { ok: true, source: 'codex-rollout-undocumented', observedAt: now - 60_000, stale: false, planType: 'pro', limitId: 'codex',
  windows: [{ windowMinutes: 300, usedPercent: 3, resetsAt: reset + 3 * 3600, expired: false }, { windowMinutes: 10080, usedPercent: 4, resetsAt: reset + 4 * 86400, expired: false }] } }] }
/** The accounts as the bar names them, in order, for each variant's low %. */
export const accountsOf = (lead: Lead) => [{ name: 'alexmo', provider: 'claude', pct: 100 }, { name: 'Claude MAX2', provider: 'claude', pct: lead === 'his state' ? 0 : 2 }, { name: 'fixture-inbox', provider: 'claude', pct: 80 }, { name: 'moss', provider: 'codex', pct: 96 }]

export const HEADLINE = 'Nu pot citi conexiunea read-only (railway: Unauthorized. Please run `railway login` again.; cwd ~/Work/synthwavelab-site)'
export const MONITOR_ERROR = 'Nu pot citi conexiunea read-only (railway: 1: operation timed out; cwd ~/Work/synthwavelab/starchart/Starchart)'
export const HEALTH_NOTICE = 'Workspace Health: Host overloaded: 16 GB free on disk (red below 20 GB)'
export const LONG = 'Leo M. finished lane 449 s3 · the gate is green and the delivery report is ready for review (r3, 11 files)'
const report = (id: string, projectName: string, rev: ReportRevision): Report => ({ id, projectId: id, projectName, name: id, period: 'day', owner: 'pane:p1',
  buckets: [{ key: `day:${day}`, period: 'day', arrived: false, revisions: [rev] }], incidents: {}, seenRev: 0, lastRev: 1, createdAt: rev.at, updatedAt: rev.at })
const at = new Date(now - 60_000).toISOString()
/** An agent's report (no monitor): the strip shows it. */
export const AGENT_REPORT = report('db', 'Roboshop', { rev: 1, at, runId: null, title: 'DB', severity: 'bad', headline: { text: HEADLINE }, publisher: { paneId: 'p1', agentName: 'Ops' }, arrival: 'card' })
/** His failing monitor: the Monitors chip shows it, never the strip. */
export const MONITOR_REPORT = report('roboshop-db', 'Roboshop', { rev: 1, at, runId: 'run1', title: 'DB read-only', severity: 'bad', headline: { text: MONITOR_ERROR }, publisher: { paneId: null, agentName: null }, arrival: 'card',
  monitor: { status: 'FAIL', summary: null, kpis: [], anomalies: [], runId: 'run1', durationMs: 30_000, scheduledFor: at, runs: 1 } })

export const pane = (i: number, state: string, provider: string, acct: string | null) => ({ sessionId: `s${i}`, tabId: `t${i}`, paneId: `p${i}`, projectId: 'd1', projectName: 'HW', title: `a${i}`, state, provider, accountProfileId: acct })
const PANES = [pane(0, 'blocked', 'claude', 'acct_max2'), pane(1, 'awaiting', 'claude', 'acct_b88'), ...[2, 3, 4].map(i => pane(i, 'working', 'claude', 'acct_b88')), pane(5, 'monitoring', 'claude', 'acct_b88'),
  ...Array.from({ length: 20 }, (_, i) => pane(10 + i, 'idle', 'claude', 'acct_max2')), pane(40, 'working', 'codex', null), pane(41, 'idle', 'codex', null)]
const host = (red: boolean) => ({ level: red ? 'red' : 'amber', load1: 11.4, cores: 12, freeDisk: (red ? 16 : 21) * GB, availableMem: 5.1 * GB, reclaimableBytes: 0, deletableBytes: 0, preview: [], lastRun: null, incomplete: false, totalMem: 36 * GB, swapUsed: 0, swapTotal: 0, memPressure: 'ok', top: [] })

/** The bar for one variant, rendered in jsdom (the pane poll and every fetch settled); returns its markup. */
/** `openMonitors`: the Monitors chip clicked once (the real popover in the markup, Hani F.'s r3 review). */
/** 357 `opts`: the archived count the bar reads, and a step run on the settled bar before its markup is taken (publish hands, record a prompt). */
export async function barMarkup(lead: Lead, build: { founder: boolean }, founder: boolean, openMonitors = false, panes: unknown[] = PANES, opts: { archived?: number; settle?: () => void | Promise<void> } = {}): Promise<string> {
  build.founder = founder
  resetFoldAccounts(); reportsStore.reset()
  const reports = lead === 'his state' ? [MONITOR_REPORT] : lead === 'notice + strip' ? [AGENT_REPORT] : []
  ;(window as unknown as { workspace: unknown }).workspace = {
    agentPanes: vi.fn(async () => panes), accounts: { chips: vi.fn(async () => ({ planUsageEnabled: true, chips: chips(lead === 'his state' ? 0 : 2) })), capacity: vi.fn(async () => ({ accounts: [] })), onChanged: () => () => {} },
    codexUsage: vi.fn(async () => CODEX), archive: { counts: vi.fn(async () => ({ total: opts.archived ?? 955, pty: { level: 'ok', used: 10, limit: 100 } })) },
    judge: { list: vi.fn(async () => ({ cards: [] })), onUpdated: () => () => {} },
    reports: { list: vi.fn(async () => ({ reports, rules: {} })), onUpdated: () => () => {}, onRules: () => () => {}, onArrival: () => () => {}, seen: vi.fn(async () => ({ ok: true })) },
  }
  const red = lead === 'his state'
  const finding = { id: 'f1', invariant: 'host-load', code: 'x', severity: red ? 'red' : 'amber', title: red ? 'Host overloaded: 16 GB free on disk (red below 20 GB)' : 'Host amber', detail: '', evidence: [], subject: {}, since: now, firstSeenAt: now, lastSeenAt: now, actions: [] }
  workspaceHealthStore.set({ ...EMPTY_HEALTH_REPORT, evaluatedAt: now, status: red ? 'red' : 'amber', counts: { red: red ? 1 : 0, amber: red ? 0 : 1 }, findings: [finding], host: host(red) } as never)
  if (lead === 'his state') notificationCenter.record({ id: 'n-health', severity: 'error', title: HEALTH_NOTICE, pending: false, createdAt: now - 56_000 } as never)
  if (lead === 'notice + strip') notificationCenter.record({ id: 'n-role', severity: 'warn', title: 'Role filled', pending: false, createdAt: now - 2 * 60_000 } as never)
  if (lead === 'long notice') notificationCenter.record({ id: 'n-long', severity: 'info', title: LONG, pending: false, createdAt: now - 60_000 } as never)
  const bar = render(createElement(StatusBar))
  await act(async () => { await new Promise(r => setTimeout(r, 2600)) }) // the pane poll + the account, Codex, report, judge and archive fetches
  if (openMonitors) {
    const chip = bar.container.querySelector('.monitors-chip')
    if (!chip) throw new Error('no Monitors chip to open')
    await act(async () => { fireEvent.click(chip) })
  }
  if (opts.settle) await act(async () => { await opts.settle!() })
  const html = bar.container.innerHTML
  bar.unmount(); workspaceHealthStore.set(EMPTY_HEALTH_REPORT); notificationCenter.reset(); reportsStore.reset(); resetFoldAccounts()
  return html
}

/** The fold ladder (statusbar-fit.ts), from the forms measured in the page: [accounts step, monitors form, notice whole, counters form]. */
export function ladderStates(accounts: number[], monForms: number[], rights: number[], both: number, whole: number) {
  const states: number[][] = []
  for (let a = accounts.length - 1; a >= 0; a--) states.push([a, 1, 0, rights.length - 1])
  if (monForms[0] > monForms[1]) states.push([0, 0, 0, rights.length - 1])
  if (whole > both) states.push([0, 0, 1, rights.length - 1])
  for (let r = rights.length - 2; r >= 0; r--) states.push([0, 0, 1, r])
  const need = ([a, m, l, r]: number[]) => (l ? whole : both) + monForms[m] + accounts[a] + rights[r]
  return { states, need }
}
