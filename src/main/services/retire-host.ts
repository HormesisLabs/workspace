/**
 * Auto-retire (tmp/next154/auto-retire/BRIEF.md): agents retire when their work is done, and are saved.
 *
 * The policy is pure (`shared/retire-policy.ts`). This host feeds it the archive snapshot (live state, monitors,
 * inbox), the lane store (owner / reviewer), the graph runs and the ledger, decides, and for each candidate:
 *   1. writes `userData/retired/<paneId>.json` — a ≤ 1 k-token retirement record (name, role, project, account,
 *      session + transcript path, lanes with verdicts and patch/SHA pointers, files it touched from its patches,
 *      the first brief pointer, its last inbox lines, retired-at + reason). Written by the harness, no LLM call.
 *   2. archives the pane through the existing path (PTY released, nothing deleted; Resume = unarchive).
 * Nothing is deleted, ever. `retire.enabled` is OFF by default; the dry run (`retireDryRun`) is what the Health
 * card shows first, with every keep reason, so the founder sees who would go before turning it on.
 */
import { app } from 'electron'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'fs'
import { join } from 'path'
import { getLogger } from './logger'
const logger = getLogger('retire')
import { handoffsFor, retireDecision, RETIRE_KEEP_GLYPH, type RetireDecision, type RetireInput, type RetireLaneRef, type RetireSettings } from '../../shared/retire-policy'
import type { LaneRecord } from '../../shared/lanes'
import type { RetireCandidate, RetireDryRun, RetireOutcome, RetirementRecord } from '../../shared/retire'
export type { RetireCandidate, RetireDryRun, RetireOutcome, RetirementRecord }
import type { GcSnapshot } from './agent-gc'
import { archiveSnapshotNow, gatherArchive, logArchiveEvent, type ArchiveHostDeps, liveArchiveDeps } from './pane-archive-host'
import type { ArchiveSnapshot } from './pane-archive'
import { getRetirePrefsSync, type RetirePrefs } from './settings'
import { tabStore } from './tab-store'
import { lanes as laneStore } from './lanes/host'
import { ptyManager } from './pty-manager'
import { orchestratorInboxPath } from './orchestrator-inbox'

// ── Record ─────────────────────────────────────────────────────────────────

/** ≤ 1 k tokens ≈ 4 k chars: the record is trimmed to this before it is written. */
export const RECORD_MAX_CHARS = 4000
const cap = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)

export function retiredDir(): string { return join(app.getPath('userData'), 'retired') }
export function recordPath(paneId: string): string { return join(retiredDir(), `${paneId.replace(/[^a-zA-Z0-9_-]/g, '_')}.json`) }

/** Files a patch touches (`+++ b/<path>`), read best-effort; a missing patch adds nothing. */
export function filesTouched(patchPaths: string[], readFile: (p: string) => string | null): string[] {
  const out = new Set<string>()
  for (const p of patchPaths) {
    const text = readFile(p); if (!text) continue
    for (const m of text.matchAll(/^\+\+\+ b\/(\S+)/gm)) { out.add(m[1]); if (out.size >= 40) return [...out] }
  }
  return [...out]
}

/** The pane's own lines in the orchestrator inbox: `## HH:MM <name> …` headers plus their first bullet, newest last. */
export function inboxLinesOf(inboxText: string | null, name: string, max = 3): string[] {
  if (!inboxText || !name) return []
  const stem = name.replace(/\s*[—-]\s*Agent$/, '').trim()
  if (!stem) return []
  const lines = inboxText.split('\n'), hits: string[] = []
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]
    if (l.startsWith('## ') && l.includes(stem)) hits.push(cap(l.replace(/^## /, ''), 240))
  }
  return hits.slice(-max)
}

/** Trim the record to the token budget: files, inbox lines and lane pointers shrink first; identity never does. */
export function fitRecord(r: RetirementRecord): RetirementRecord {
  const size = (x: RetirementRecord) => JSON.stringify(x).length
  let out = { ...r }
  if (size(out) <= RECORD_MAX_CHARS) return out
  out = { ...out, inboxLines: out.inboxLines.map(l => cap(l, 120)) }
  while (size(out) > RECORD_MAX_CHARS && out.files.length > 8) out = { ...out, files: out.files.slice(0, Math.floor(out.files.length / 2)) }
  while (size(out) > RECORD_MAX_CHARS && out.inboxLines.length > 1) out = { ...out, inboxLines: out.inboxLines.slice(1) }
  while (size(out) > RECORD_MAX_CHARS && out.lanes.length > 3) out = { ...out, lanes: out.lanes.slice(-Math.floor(out.lanes.length / 2)) }
  if (size(out) > RECORD_MAX_CHARS) out = { ...out, lanes: out.lanes.map(l => ({ id: l.id, role: l.role, state: l.state, title: cap(l.title, 60), verdict: l.verdict ?? null, sha: l.sha ?? null })) }
  if (size(out) > RECORD_MAX_CHARS && out.handoff) out = { ...out, handoff: cap(out.handoff, 300) }
  return out
}

export interface RecordSources {
  lanes: (paneId: string) => LaneRecord[]
  readFile: (p: string) => string | null
  inboxText: () => string | null
  transcriptPath: (pane: { paneId: string; conversationId: string | null; cwd: string | null }) => Promise<string | null>
}

export async function buildRecord(pane: { paneId: string; tabId: string; title: string; role: string | null; group: string | null; projectId: string | null; projectName: string | null; account: string | null; sessionId: string | null; conversationId: string | null; cwd: string | null }, decision: RetireDecision, src: RecordSources, now: number): Promise<RetirementRecord> {
  const lanes = src.lanes(pane.paneId)
  const laneRows = lanes.map(l => ({
    id: l.id, role: (l.owner.paneId === pane.paneId ? 'owner' : l.reviewer.paneId === pane.paneId ? 'reviewer' : 'integrator') as 'owner' | 'reviewer' | 'integrator',
    state: l.state, title: cap(l.title, 120), verdict: l.judge?.choice ?? (l.state === 'passed' || l.state === 'staged' || l.state === 'shipped' ? 'PASS' : l.state === 'failed' ? 'FAIL' : null),
    patch: l.artifacts.patch, sha: l.artifacts.sha, brief: l.brief || null, report: l.artifacts.report, review: l.artifacts.review,
  }))
  const record: RetirementRecord = {
    version: 1, paneId: pane.paneId, tabId: pane.tabId, name: pane.title, role: pane.role, group: pane.group, projectId: pane.projectId, projectName: pane.projectName, account: pane.account,
    sessionId: pane.sessionId, conversationId: pane.conversationId, transcriptPath: await src.transcriptPath(pane).catch(() => null), cwd: pane.cwd,
    lanes: laneRows, files: filesTouched(laneRows.map(l => l.patch).filter((p): p is string => !!p), src.readFile),
    firstBrief: laneRows.find(l => l.brief)?.brief ?? null, inboxLines: inboxLinesOf(src.inboxText(), pane.title),
    retiredAt: now, reason: decision.reason ?? 'retired', handoff: null,
  }
  return fitRecord(record)
}

/** `key` defaults to the pane id; a context rotation passes `<paneId>-<at>` so a pane rotated twice keeps both records (191). */
export function writeRecord(r: RetirementRecord, key: string = r.paneId): string {
  const dir = retiredDir(), target = recordPath(key), tmp = `${target}.tmp`
  mkdirSync(dir, { recursive: true })
  try { writeFileSync(tmp, JSON.stringify(r, null, 1), { mode: 0o600 }); renameSync(tmp, target) } catch (err) { try { unlinkSync(tmp) } catch { /* nothing */ } throw err }
  return target
}

export function listRecords(filter: { projectId?: string; query?: string } = {}): RetirementRecord[] {
  const dir = retiredDir(); if (!existsSync(dir)) return []
  const q = filter.query?.trim().toLowerCase()
  const out: RetirementRecord[] = []
  for (const f of readdirSync(dir)) {
    if (!f.endsWith('.json')) continue
    try {
      const r = JSON.parse(readFileSync(join(dir, f), 'utf8')) as RetirementRecord
      if (filter.projectId && r.projectId !== filter.projectId) continue
      if (q && !`${r.name} ${r.role ?? ''} ${r.group ?? ''} ${r.lanes.map(l => `${l.id} ${l.title}`).join(' ')} ${r.files.join(' ')}`.toLowerCase().includes(q)) continue
      out.push(r)
    } catch { /* a bad record is skipped, never deleted */ }
  }
  return out.sort((a, b) => b.retiredAt - a.retiredAt)
}

// ── Decision ───────────────────────────────────────────────────────────────

const laneRefs = (paneId: string, lanes: LaneRecord[]): RetireLaneRef[] => lanes.flatMap(l => {
  const roles: RetireLaneRef['role'][] = []
  if (l.owner.paneId === paneId) roles.push('owner'); if (l.reviewer.paneId === paneId) roles.push('reviewer'); if (l.integrator?.paneId === paneId) roles.push('integrator')
  return roles.map(role => ({ id: l.id, role, state: l.state, updatedAt: l.updatedAt }))
})

/** Pure: decisions for every live agent pane in an archive snapshot. `lanes` undefined = no lane store (ledger fallback). */
export function decideAll(snap: ArchiveSnapshot, opts: { settings: RetireSettings; lanes?: LaneRecord[]; parked: (paneId: string) => number; draft: (pane: { paneId: string; sessionId: string }) => boolean | undefined; callerSessionId?: string | null; mode: 'live' | 'dry-run' }): RetireCandidate[] {
  const gc: GcSnapshot = snap.gc, now = gc.now
  const scheduledNodes = new Set<string>()
  const openNodes = new Map<string, { run: string; node: string; state: string }>()
  for (const run of gc.runs) for (const n of run.nodes) {
    if (!n.paneId) continue
    if (run.active && n.state !== 'passed' && n.state !== 'failed') openNodes.set(n.paneId, { run: run.graph, node: n.nodeId, state: n.state })
  }
  const ledger = gc.interactions.map(i => ({ id: i.id, at: i.at, kind: i.kind, status: i.status, source: { paneId: i.source.paneId, title: i.source.title }, target: { paneId: i.target.paneId, title: i.target.title } }))
  const out: RetireCandidate[] = []
  for (const pane of gc.panes) {
    if (pane.archived) continue
    const sig = snap.signals.get(pane.paneId)
    const lead = sig?.fleetRole === 'chief' || /\b(lead|orchestrator)\b/i.test(pane.group ?? '') || /\b(lead|pm|product manager|orchestrator|chief)\b/i.test(sig?.role ?? '')
    const input: RetireInput = {
      paneId: pane.paneId, name: pane.title, group: pane.group, role: sig?.role ?? null, lead, state: pane.state,
      lastAgentOutputAt: pane.lastAgentOutputAt || null, lastHumanInputAt: pane.lastHumanInputAt || null,
      isCaller: !!opts.callerSessionId && pane.sessionId === opts.callerSessionId,
      pinned: pane.pinned || !!sig?.keepAlive, perma: sig?.perma?.lifecycle ?? null, scheduledGraphNode: scheduledNodes.has(pane.paneId),
      graphNode: openNodes.get(pane.paneId), monitor: sig?.monitor ? sig.monitor.active : undefined,
      // Draft: the host's word, else the composer latch on the gc pane (480), else agent-gc's old rule — the human typed
      // after the agent last spoke.
      draft: opts.draft(pane) ?? pane.draft ?? (pane.lastHumanInputAt > 0 && pane.lastHumanInputAt > pane.lastAgentOutputAt),
      parkedMessages: opts.parked(pane.paneId), lanes: opts.lanes ? laneRefs(pane.paneId, opts.lanes) : undefined, handoffs: handoffsFor(pane.paneId, ledger),
    }
    // Visible / focused panes are in use by the human right now: a keep in live mode, like archive.
    if (pane.visible || sig?.focusedTab) input.lastHumanInputAt = Math.max(input.lastHumanInputAt ?? 0, now)
    const decision = retireDecision(input, now, opts.settings, opts.mode)
    out.push({ paneId: pane.paneId, tabId: pane.tabId, title: pane.title, projectId: pane.projectId, group: pane.group, decision, glyphs: decision.keeps.map(k => RETIRE_KEEP_GLYPH[k.code]) })
  }
  return out
}

// ── Host ───────────────────────────────────────────────────────────────────

export interface RetireHostDeps {
  archive: ArchiveHostDeps
  lanes: () => LaneRecord[] | undefined
  prefs: () => RetirePrefs
  parked: (paneId: string) => number
  draft: (pane: { paneId: string; sessionId: string }) => boolean | undefined
  record: RecordSources
  now: () => number
}

function liveLanes(): LaneRecord[] | undefined {
  // Static import (bundle-safety): a runtime require() resolves nothing inside the packaged ASAR. The store may not be
  // initialised yet or may throw — either way that is "no lane store", and the ledger decides.
  try { return laneStore().list({}) } catch { return undefined }
}
function liveParked(): (paneId: string) => number {
  let snap: Record<string, { count: number }> = {}
  try { snap = ptyManager.getInboxSnapshot() as Record<string, { count: number }> } catch { /* none */ }
  return (paneId: string) => { const found = tabStore.findPaneById(paneId); const sid = found ? (found.leaf as { sessionId?: string }).sessionId ?? paneId : paneId; return snap[sid]?.count ?? snap[paneId]?.count ?? 0 }
}
export const liveRetireDeps: RetireHostDeps = {
  archive: liveArchiveDeps,
  lanes: liveLanes,
  prefs: getRetirePrefsSync,
  parked: (paneId) => liveParked()(paneId),
  // Draft evidence: decideAll reads the gc pane's composer latch (480), else agent-gc's rule (typed after the agent last spoke).
  draft: () => undefined,
  record: {
    lanes: (paneId) => (liveLanes() ?? []).filter(l => l.owner.paneId === paneId || l.reviewer.paneId === paneId || l.integrator?.paneId === paneId),
    readFile: (p) => { try { return readFileSync(p, 'utf8') } catch { return null } },
    // The Orchestrator's inbox of whichever registered project has one (orchestrator-inbox.ts); never a fixed checkout.
    inboxText: () => { try { const p = orchestratorInboxPath(); return p ? readFileSync(p, 'utf8').slice(-400_000) : null } catch { return null } },
    transcriptPath: async (pane) => { try { const { resolveConversationPath } = await import('./conversation-tail'); return pane.conversationId ? await resolveConversationPath({ sessionId: pane.conversationId, cwd: pane.cwd ?? process.cwd() }) : null } catch { return null } },
  },
  now: () => Date.now(),
}

/** Read-only: who would retire now and why the rest stay. */
export async function retireDryRun(deps: RetireHostDeps = liveRetireDeps, opts: { callerSessionId?: string | null; projectId?: string } = {}): Promise<RetireDryRun> {
  const prefs = deps.prefs()
  const g = await gatherArchive(deps.archive)
  const snap = archiveSnapshotNow(g)
  const settings: RetireSettings = { enabled: true, idleMin: prefs.idleMin, closedLaneIdleMin: 10, delegationHorizonMs: 24 * 3_600_000 }
  let candidates = decideAll(snap, { settings, lanes: deps.lanes(), parked: deps.parked, draft: deps.draft, callerSessionId: opts.callerSessionId, mode: 'dry-run' })
  if (opts.projectId) candidates = candidates.filter(c => c.projectId === opts.projectId)
  const keepCounts: Record<string, number> = {}
  for (const c of candidates) for (const k of c.decision.keeps) keepCounts[k.code] = (keepCounts[k.code] ?? 0) + 1
  return { at: deps.now(), enabled: prefs.enabled, idleMin: prefs.idleMin, candidates, retire: candidates.filter(c => c.decision.retire).length, stay: candidates.filter(c => !c.decision.retire && c.decision.keeps.length).length, unknown: candidates.filter(c => !c.decision.retire && !c.decision.keeps.length).length, keepCounts }
}

/** One pass: decide live (fail closed), write the record, archive. Only when `retire.enabled`; a manual `paneIds` list
 *  (the Health button / the sidebar's Retire) runs without the setting but still through the policy. */
export async function runRetirePass(deps: RetireHostDeps = liveRetireDeps, opts: { paneIds?: string[]; callerSessionId?: string | null; force?: boolean } = {}): Promise<{ ok: boolean; outcomes: RetireOutcome[]; skipped?: string }> {
  const prefs = deps.prefs()
  if (!prefs.enabled && !opts.paneIds) return { ok: true, outcomes: [], skipped: 'retire.enabled is off' }
  const g = await gatherArchive(deps.archive)
  const snap = archiveSnapshotNow(g)
  const settings: RetireSettings = { enabled: true, idleMin: prefs.idleMin, closedLaneIdleMin: 10, delegationHorizonMs: 24 * 3_600_000 }
  const all = decideAll(snap, { settings, lanes: deps.lanes(), parked: deps.parked, draft: deps.draft, callerSessionId: opts.callerSessionId, mode: 'live' })
  const wanted = opts.paneIds ? all.filter(c => opts.paneIds!.includes(c.paneId)) : all.filter(c => c.decision.retire)
  const outcomes: RetireOutcome[] = []
  for (const c of wanted.slice(0, 32)) {
    if (!c.decision.retire && !opts.force) { outcomes.push({ paneId: c.paneId, title: c.title, outcome: 'kept', detail: c.decision.keeps.map(k => `${k.code}: ${k.detail}`).join('; ') }); continue }
    const pane = snap.gc.panes.find(p => p.paneId === c.paneId)!, sig = snap.signals.get(c.paneId)
    const found = tabStore.findPaneById(c.paneId), tab = found ? tabStore.get(found.tabId) : undefined
    const leaf = found?.leaf as { cwd?: string; accountProfileId?: string; agentIdentity?: { role?: string } } | undefined
    try {
      const record = await buildRecord({ paneId: c.paneId, tabId: c.tabId, title: c.title, role: sig?.role ?? null, group: c.group, projectId: c.projectId, projectName: null, account: leaf?.accountProfileId ?? null, sessionId: pane.sessionId, conversationId: pane.conversationId, cwd: leaf?.cwd ?? tab?.cwd ?? null }, c.decision, deps.record, deps.now())
      const path = writeRecord(record)
      const res = tabStore.archiveLeaf(c.tabId, c.paneId, 'retire')
      if (!res.ok) { outcomes.push({ paneId: c.paneId, title: c.title, outcome: 'failed', detail: res.error ?? 'archive refused', record: path }); continue }
      logArchiveEvent({ event: 'retire', paneId: c.paneId, tabId: c.tabId, title: c.title, reason: c.decision.reason, record: path })
      outcomes.push({ paneId: c.paneId, title: c.title, outcome: 'retired', detail: c.decision.reason ?? 'retired', record: path })
    } catch (err) {
      outcomes.push({ paneId: c.paneId, title: c.title, outcome: 'failed', detail: String((err as Error)?.message ?? err) })
    }
  }
  if (outcomes.some(o => o.outcome === 'retired')) logger.info(`retire pass: ${outcomes.filter(o => o.outcome === 'retired').length} retired, ${outcomes.filter(o => o.outcome === 'kept').length} kept`)
  return { ok: true, outcomes }
}

// ── Health's view ──────────────────────────────────────────────────────────
// Workspace Health reads the LAST tick's dry run (never runs one: the archive
// gather walks every pane's evidence, once per tick is enough) plus how many
// records were written today.

export interface RetireReport {
  at: number
  enabled: boolean
  idleMin: number
  wouldRetire: number
  kept: number
  unknown: number
  keepCounts: Record<string, number>
  /** Titles of the panes that would retire now (first 8). */
  names: string[]
  retiredToday: number
}

let lastDryRun: RetireDryRun | null = null

/** Local midnight — "today" as the human reads it, not UTC. */
function startOfDay(now: number): number { const d = new Date(now); d.setHours(0, 0, 0, 0); return d.getTime() }

export function retiredTodayCount(now = Date.now()): number {
  const since = startOfDay(now)
  return listRecords().filter(r => r.retiredAt >= since).length
}

export function retireReport(now = Date.now()): RetireReport | null {
  const d = lastDryRun
  if (!d) return null
  const would = d.candidates.filter(c => c.decision.retire)
  return { at: d.at, enabled: d.enabled, idleMin: d.idleMin, wouldRetire: would.length, kept: d.stay, unknown: d.unknown, keepCounts: d.keepCounts,
    names: would.slice(0, 8).map(c => c.title), retiredToday: retiredTodayCount(now) }
}

/** Refresh the cached dry run (Health's "would retire" line). Also what the tick runs while retire is off. */
export async function refreshRetireReport(deps: RetireHostDeps = liveRetireDeps): Promise<RetireDryRun> {
  lastDryRun = await retireDryRun(deps)
  return lastDryRun
}

async function tick(deps: RetireHostDeps): Promise<void> {
  if (deps.prefs().enabled) await runRetirePass(deps)
  await refreshRetireReport(deps)
}

let timer: NodeJS.Timeout | undefined
export const RETIRE_TICK_MS = 5 * 60_000
export function startRetire(deps: RetireHostDeps = liveRetireDeps): void {
  if (timer) return
  timer = setInterval(() => { void tick(deps).catch(err => logger.warn(`retire tick failed: ${err}`)) }, RETIRE_TICK_MS)
  timer.unref?.()
  // First dry run a minute in, once panes have booted, so Health has a number before the first tick.
  const first = setTimeout(() => { void refreshRetireReport(deps).catch(err => logger.warn(`retire dry run failed: ${err}`)) }, 60_000)
  first.unref?.()
}
export function stopRetire(): void { if (timer) clearInterval(timer); timer = undefined; lastDryRun = null }
