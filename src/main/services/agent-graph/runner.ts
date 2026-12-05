import { supervisorStore, supervisorOwner, saveSupervisorOutcome } from './supervision/runtime'
import type { Owner } from './supervision/store'
import { createGraphAgentTab } from './agent-pane'
import { bindAgentPersona } from '../../../shared/agent-persona'
import { memoryRequest } from '../memory'
import type { ContextSnapshot } from '../../../shared/memory'
import { createHash } from 'crypto'
import { readdir, readFile, stat } from 'fs/promises'
import { execFile } from 'child_process'
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync, readdirSync } from 'fs'
import { fsyncDir, fsyncFile } from '../durable-fs'
import { isAbsolute, join, relative, resolve } from 'path'
import { app } from 'electron'
import { FEATURES } from '../../../shared/feature-flags'
import { finalMessageAsksQuestion } from '../../../shared/agent-question'
import { getLogger } from '../logger'
import { ptyManager } from '../pty-manager'
import { firstBriefs } from '../agent-handbook-host'
import { roleForSpawn } from '../../../shared/agent-handbook'
import { cwdWithin, ensureReadOnlyDir, ensureRunWorktree, nodeWorkdirMode, readOnlyBriefLine, readOnlyDirPath, runWorktreePath } from './node-workdir'
import { tabStore } from '../tab-store'
import { accountStore } from '../accounts/profiles'
import { effectiveDefaultId, placementOffExhausted, signInProblem } from '../accounts/identity-host'
import { placeSpread } from '../accounts/resolve'
import { reroutedPlacement, type AccountPlacement } from '../../../shared/accounts'
import { pushToast } from '../toast'
import { awakeNow, type Asleep } from '../../../shared/awake-age'
import { asleepMs, sleepSpans } from '../awake-clock'
import { readAgentLastMessage } from '../agent-last-message'
import { tellSender } from '../delivery-plumbing'
import { DEFAULT_MAX_ATTEMPTS, applyParams, effectiveNeeds, parseGraph, type AgentGraph } from './schema'
import { loadGraphText } from './library'
import { computeCandidate } from './candidate'
import { DELIVERY_PROTOCOL, freshOutputs, missingOutputs, readDelivery } from './delivery'
import { BRIEF_DELIVERY, deliverBrief, type BriefOutcome, type BriefTyped, type ComposerState } from './brief-delivery'
import { graphSender, type BriefSender } from '../brief-cover'
import { routingLeadMembership } from '../../../shared/lead-membership'
import type { TranscriptWatchTarget } from '../queue-input-confirm'
import { transcriptTargetForPane, watchAgentTranscript } from '../agent-receipt'
import { appendAttempt, restoredAttemptLog, type AttemptLog } from './attempt-log'
import {
  directionText,
  initialRunState,
  parseVerdict,
  requirementsRevision,
  step,
  type GraphAction,
  type GraphEvent,
  type RunState,
} from './engine'

/**
 * The impure half of agent graphs: turns the engine's ACTIONS into real panes,
 * real keystrokes and real gate commands, and feeds real events back.
 *
 * Everything that decides anything lives in engine.ts. This file is deliberately
 * dull — spawn, type, exec, persist — so that the interesting behaviour stays
 * testable without a terminal.
 *
 * Completion is observed, not awaited: nodes are CLI panes on the human's
 * subscription, so there is no promise to resolve. `onAgentStopped` is called
 * from the Stop-hook handler in api-server and is the ONLY thing that advances
 * a run past a working node.
 */

const logger = getLogger('agent-graph')

interface ActiveRun {
  graph: AgentGraph
  /** One start record per attempt per node (F1 run costing, attempt-log.ts). */
  attemptLog?: AttemptLog
  /** Explicit scheduler provenance; graph.schedule alone does not prove it. */
  scheduled?: boolean
  state: RunState
  /** Repo root the graph was loaded from; node cwds resolve against it. */
  root: string
  domainId: string | null
  supervisorOwner?: Owner
  parentRunId?: string
  parentNodeId?: string
  /** The agent pane that called graph.run, as resolved from the request —
   *  recorded provenance for Home's coordinator link. Absent when a human
   *  started the run or the caller could not be identified; never inferred. */
  launchedBy?: RunLauncher
  /** Claude account profile id every claude node runs on unless the node names
   *  its own (S4). Pinned at run start: explicit, else the parent run's, else
   *  the launching agent's pinned account, else the default at that moment. */
  account?: string
  /** 511: `account` was NAMED (the run's own arg, or a named parent's): its nodes stay on it. Otherwise, with spread
   *  on for the project, each claude node without its own account is placed by the spread placer (PM Q4, 26 Oct). */
  accountExplicit?: boolean
  /** Kept in the list on purpose (unarchived by someone): never auto-archived. */
  keep?: boolean
  requestKey?: string
  requestFingerprint?: string
  graphId?: string
  version?: string
  startedAt?: number
  params?: Record<string, string>
  interrupted?: boolean
  /** 269 (#134): when the stale-run reaper gave this run its one extension because a node was still working. */
  reapExtendedAt?: number
  /** 269 r2 (F4): the deadline that extension granted (its grant time + the limit). Never extended again. */
  reapDeadlineAt?: number
  /** Set with `interrupted` when boot recovery left nothing that will ever
   *  drive the run (no restart-cut node to continue, every in-flight node
   *  briefed by an earlier process and idle). It then stops holding its
   *  graph's schedule slot; recovery clears it. */
  orphanedAt?: number
  events?: Array<{ at: number; node?: string; kind: string; text: string }>
  /** Nodes whose brief did not verifiably start work (founder.139), by node. */
  startIssues?: Record<string, NodeStartIssue>
  /** What is known about each node's latest brief delivery, per attempt. */
  briefDelivery?: Record<string, BriefDeliveryRecord>
}

/** How far a brief got: `not-typed` (the gate never admitted it), `pending`
 *  (typed, receipt not settled), or the settled BriefOutcome status. */
/** 518: `parked`: nothing typed yet; the brief waits in the pane's inbox (a hold) and is typed, or withdrawn, later. */
export type BriefDeliveryStatus = 'not-typed' | 'parked' | 'pending' | BriefOutcome['status']

export interface BriefDeliveryRecord {
  attemptId?: string
  /** The briefedAt this record describes; absent when nothing was typed. */
  briefedAt?: number
  status: BriefDeliveryStatus
  composer: ComposerState
  at: number
}

/** A node whose brief did not verifiably start its agent. Kept per attempt:
 *  an issue for an older attempt is history, not the current state. */
export interface NodeStartIssue {
  kind: 'brief-unconfirmed' | 'node-not-started' | 'brief-parked'
  at: number
  reason: string
  attemptId?: string
  /** What the agent's composer may still hold. A re-brief on top of an
   *  unsubmitted brief would stack two, so resume only re-briefs automatically
   *  when this is known 'empty'. */
  composer: ComposerState
  /** How far this attempt's brief got. A brief that was confirmed, may have
   *  arrived, or has not settled is never re-briefed automatically. */
  delivery: BriefDeliveryStatus
  /** The engine's brief text for this attempt, so resume re-briefs exactly. */
  briefText: string
}

/** Liveness for a briefed node: working/reporting within `deadlineMs`, or a
 *  `node-not-started` event. Tunable for tests. */
export const NODE_START = { deadlineMs: 180_000, pollMs: 10_000 }
/** Agent states that show a brief started work (a permission prompt or a
 *  question both mean the turn ran). */
const STARTED_STATES = new Set(['working', 'blocked', 'awaiting'])
const MAX_ISSUE_BRIEF_CHARS = 64_000

const runs = new Map<string, ActiveRun>()
/** Live start watchers, keyed `${runId}:${nodeId}`. */
const startWatchers = new Map<string, ReturnType<typeof setInterval>>()
/** Nodes whose resume message is being typed right now (`${runId}:${nodeId}`).
 *  typeSubmit can park for up to a minute while the agent boots, and
 *  `resumedAt` is only stamped once the Enter went in — so a second caller in
 *  that window (the boot auto-recover and a supervisor's recover apply, D44)
 *  used to compute the same need and type the resume twice. resumeNeeds skips
 *  these; the set is cleared whether the typing succeeded or not. */
const resumeInFlight = new Set<string>()
/** How long resumeRun waits for the pane's inbox to type the resume before
 *  handing the wait over to the inbox (review F5): the real inbox leaves
 *  `delivery` pending when a key press re-parks the item, so no caller — the
 *  boot scan, a supervisor's recover, Health — may await it unbounded. */
export const RESUME_DELIVERY_BOUND_MS = 3_000
const RESUME_QUEUED = "its resume message is in the pane's inbox: typed once the agent is reading input, or held behind the pane's chip if someone typed — nothing to do but wait"

// ── Persistence ────────────────────────────────────────────────────────────

/** F1: a finished run's ledger is written once, while its transcripts are
 *  certainly still on disk (run-ledger-host.ts). Best-effort and off the
 *  scheduling path: a failure only means the ledger is computed on request. */
function settleLedger(run: ActiveRun): void {
  void import('./run-ledger-host')
    .then(async ({ computeLedgerForRun }) => {
      const { liveLedgerDeps } = await import('./run-ledger-live')
      await computeLedgerForRun(run.state.runId, liveLedgerDeps())
    })
    .catch((err) => logger.warn(`could not settle the ledger of run ${run.state.runId}: ${err}`))
}

/** 315: the node's working folder (node-workdir.ts). Synchronous and deterministic; `spawn` creates it. */
function nodeCwdOf(run: Pick<ActiveRun, 'root' | 'graph' | 'state'>, nodeId: string): string {
  const node = run.graph.nodes[nodeId]
  const mode = node ? nodeWorkdirMode(node) : 'shared'
  if (mode === 'read-only') return readOnlyDirPath(app.getPath('userData'), run.state.runId, nodeId)
  // A worktree exists once spawn made it; a project that is not a git repository has none (the project folder is used).
  const tree = runWorktreePath(app.getPath('userData'), run.state.runId)
  if (mode === 'worktree' && existsSync(tree)) return cwdWithin(run.root, tree, node?.cwd)
  return node?.cwd ? resolve(run.root, node.cwd) : run.root
}

function runsDir(): string {
  const dir = join(app.getPath('userData'), 'graph-runs')
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  return dir
}

/** Atomic write, same temp+rename shape as window-state and the journal. */
function persist(run: ActiveRun): boolean {
  // An archived run is gone from the map; a completion still in flight for it
  // must not resurrect its snapshot in the live directory.
  if (runs.get(run.state.runId) !== run) return false
  const target = join(runsDir(), `${run.state.runId}.json`)
  const tmp = `${target}.tmp`
  try {
    writeFileSync(tmp, JSON.stringify({ ...run.state, graph: run.graph, scheduled: run.scheduled, root: run.root, domainId: run.domainId, graphId: run.graphId, version: run.version, startedAt: run.startedAt, params: run.params, interrupted: run.interrupted, orphanedAt: run.orphanedAt, events: run.events, supervisorOwner: run.supervisorOwner, parentRunId: run.parentRunId, parentNodeId: run.parentNodeId, launchedBy: run.launchedBy, account: run.account, accountExplicit: run.accountExplicit, keep: run.keep, requestKey: run.requestKey, requestFingerprint: run.requestFingerprint, startIssues: run.startIssues, briefDelivery: run.briefDelivery, attemptLog: run.attemptLog, reapExtendedAt: run.reapExtendedAt, reapDeadlineAt: run.reapDeadlineAt }, null, 2), 'utf8')
    // durable-fs: Windows flushes a file only through a write handle and never a folder (549, #125).
    if (run.scheduled) fsyncFile(tmp)
    renameSync(tmp, target)
    if (run.scheduled) fsyncDir(runsDir())
    return true
  } catch (err) {
    try {
      unlinkSync(tmp)
    } catch {
      /* nothing to clean */
    }
    logger.warn(`could not persist run ${run.state.runId}: ${err}`)
    return false
  }
}

const unreadableRunHistory = new Set<string>()
let restoring: Promise<void> | undefined
/** Restore immutable execution snapshots. Never replay a prompt on startup. */
export function restoreRunHistory(): Promise<void> {
  wireCodexHookPinning()
  return restoring ??= (async () => {
    const dir = runsDir()
    for (const file of await readdir(dir)) {
      if (!/^r_[a-z0-9_]+\.json$/.test(file)) continue
      try {
        const path = join(dir, file)
        if ((await stat(path)).size > 8 * 1024 * 1024) throw new Error('snapshot exceeds 8 MiB')
        const saved = JSON.parse(await readFile(path, 'utf8'))
        if (saved.runId + '.json' !== file || typeof saved.root !== 'string' || !saved.graph?.nodes || !saved.nodes || typeof saved.nodes !== 'object') throw new Error('invalid snapshot')
        if (!Object.keys(saved.graph.nodes).every(id => saved.nodes[id] && typeof saved.nodes[id].state === 'string')) throw new Error('incomplete node state')
        if (!parseGraph(saved.graph).graph || !Object.values(saved.nodes).every((n: any) => n && ['pending', 'running', 'awaiting-verify', 'passed', 'failed'].includes(n.state) && Number.isFinite(n.attempts))) throw new Error('invalid graph or node state')
        // Older snapshots may lack identity. Keep them visible/recoverable,
        // but never infer their graph from a display name or permit dispatch.
        if (!isAbsolute(saved.root) || saved.root.includes('\0') || typeof saved.graphId !== 'string'
          || !isAbsolute(saved.graphId) || saved.graphId.includes('\0')
          || !saved.graphId.endsWith('.json')) unreadableRunHistory.add(file)
        // Truthiness is not terminal evidence. Legacy outcomes without a
        // reason remain valid when they carry an explicit boolean and time.
        if (saved.finished !== undefined) {
          const f = saved.finished
          if (!f || typeof f !== 'object' || Array.isArray(f)
            || typeof f.ok !== 'boolean' || !Number.isFinite(f.at) || f.at <= 0
            || (f.reason !== undefined && !['completed', 'failed', 'stopped', 'abandoned'].includes(f.reason))
            || (f.reason === 'completed' && !f.ok)
            || ((f.reason === 'failed' || f.reason === 'stopped' || f.reason === 'abandoned') && f.ok))
            throw new Error('invalid terminal outcome')
        }
        if (runs.has(saved.runId)) continue
        runs.set(saved.runId, {
          graph: saved.graph, scheduled: saved.scheduled === true, root: saved.root, domainId: saved.domainId ?? null,
          supervisorOwner: saved.supervisorOwner, parentRunId: saved.parentRunId, parentNodeId: saved.parentNodeId, launchedBy: saved.launchedBy && typeof saved.launchedBy.sessionId === 'string' ? saved.launchedBy : undefined, account: typeof saved.account === 'string' ? saved.account : undefined, accountExplicit: saved.accountExplicit === true, keep: saved.keep === true, requestKey: saved.requestKey, requestFingerprint: saved.requestFingerprint,
          graphId: typeof saved.graphId === 'string' && isAbsolute(saved.graphId) ? resolve(saved.graphId) : undefined, version: saved.version, startedAt: saved.startedAt,
          params: saved.params, events: Array.isArray(saved.events) ? saved.events.filter((e: any) => e && Number.isFinite(e.at) && typeof e.kind === 'string' && typeof e.text === 'string').slice(-200) : [],
          interrupted: !saved.finished || saved.interrupted === true,
          orphanedAt: !saved.finished && Number.isFinite(saved.orphanedAt) ? saved.orphanedAt : undefined,
          reapExtendedAt: Number.isFinite(saved.reapExtendedAt) ? saved.reapExtendedAt : undefined,
          reapDeadlineAt: Number.isFinite(saved.reapDeadlineAt) ? saved.reapDeadlineAt : undefined,
          startIssues: restoredStartIssues(saved.startIssues),
          briefDelivery: restoredBriefDelivery(saved.briefDelivery),
          attemptLog: restoredAttemptLog(saved.attemptLog),
          // Snapshots written before the reviewer budget existed have no
          // reviewAttempts. The engine defends with `?? 0`, but normalising at
          // the restore boundary keeps the status payload and the viewer from
          // rendering `undefined` retries for a restored run.
          state: {
            runId: saved.runId,
            graphName: saved.graph.name,
            group: saved.group,
            nodes: Object.fromEntries(
              Object.entries(saved.nodes as Record<string, Record<string, unknown>>).map(([id, n]) => [
                id,
                {
                  ...n,
                  attempts: Number.isFinite(n.attempts) ? n.attempts : 0,
                  reviewAttempts: Number.isFinite(n.reviewAttempts) ? n.reviewAttempts : 0,
                },
              ]),
            ) as RunState['nodes'],
            finished: saved.finished,
            requirements: saved.requirements && Number.isInteger(saved.requirements.revision) && Array.isArray(saved.requirements.decisions) ? saved.requirements : undefined,
          },
        })
      } catch (err) { unreadableRunHistory.add(file); logger.warn(`could not restore ${file}: ${err}`) }
    }
    // Reconcile terminal snapshots with the outbox after a crash between files.
    for (const run of runs.values()) publishSupervisorOutcome(run)
  })()
}

/** Current identity of the node that `verifierId` reviews, read from disk now. */
async function targetCandidateFor(run: ActiveRun, verifierId: string): Promise<string | undefined> {
  const targetId = run.graph.nodes[verifierId]?.verifies
  if (!targetId) return undefined
  const rel = run.graph.nodes[targetId]?.cwd
  return computeCandidate(rel ? resolve(run.root, rel) : run.root)
}


// ── Codex turn confirmation ──────────────────────────────────────────────────
//
// INCIDENT r_mtyq21x8_7tj1 / r_mtyq284l_cwqv (2026-09-12). Codex fired its
// `agent-turn-complete` notify ~5 s after each implementer was briefed, with a
// last-assistant-message of the form {"title":"…"}. The implementer's rollout
// shows its only turn still running, calling tools, with no task_complete, for
// minutes afterwards. The notify did not describe the assigned turn, and the
// graph moved the node to awaiting-verify on a baseline tree.
//
// What is confirmed is that the notify and the rollout disagreed. That the
// notify came from an out-of-band title request is inferred from its JSON shape
// and from the title strings appearing in no rollout.
//
// The rollout is Codex's durable record of its own turns, so a Codex stop only
// counts when the rollout records a task_complete for a turn that finished
// after this attempt's brief. The report then comes from that record's
// last_agent_message, never from the notify text. A turn id already consumed is
// not accepted twice.

interface RolloutTurn {
  turnId: string
  completedAt: number
  lastAgentMessage?: string
}

/** task_complete records from the tail of a rollout, oldest first. Bounded so a
 *  100 MB rollout does not become a 100 MB read on every stop. */
export async function readCompletedTurns(rolloutPath: string, tailBytes = 4 * 1024 * 1024): Promise<RolloutTurn[]> {
  const { open } = await import('fs/promises')
  const fh = await open(rolloutPath, 'r')
  try {
    const size = (await fh.stat()).size
    const start = Math.max(0, size - tailBytes)
    const buf = Buffer.alloc(size - start)
    await fh.read(buf, 0, buf.length, start)
    const lines = buf.toString('utf8').split('\n')
    if (start > 0) lines.shift() // first line is partial
    const out: RolloutTurn[] = []
    for (const line of lines) {
      if (!line.includes('task_complete')) continue
      try {
        const d = JSON.parse(line)
        const pl = d?.payload
        if (pl?.type !== 'task_complete' || typeof pl.turn_id !== 'string') continue
        const at = Date.parse(d.timestamp)
        if (!Number.isFinite(at)) continue
        out.push({ turnId: pl.turn_id, completedAt: at, lastAgentMessage: typeof pl.last_agent_message === 'string' ? pl.last_agent_message : undefined })
      } catch {
        /* partial or foreign line */
      }
    }
    return out
  } finally {
    await fh.close()
  }
}

/** The first completed turn after `since` not already consumed, or undefined. */
export function pickConfirmedTurn(turns: RolloutTurn[], since: number, consumed: string[] = []): RolloutTurn | undefined {
  return turns.find((t) => t.completedAt >= since && !consumed.includes(t.turnId))
}

async function rolloutPathForSession(sessionId: string): Promise<string | undefined> {
  return (await paneCodexRollout(sessionId))?.path
}

/** The pane's bound Codex conversation: id, rollout, and whether its own hook proved it (269). */
async function paneCodexRollout(sessionId: string): Promise<{ id: string; path?: string; hook: boolean } | undefined> {
  const leaf = tabStore.findPaneBySessionId(sessionId)?.leaf
  if (!leaf?.codexSessionId) return undefined
  const { resolveCodexRolloutPath } = await import('../codex-discovery')
  return { id: leaf.codexSessionId, path: resolveCodexRolloutPath(leaf.codexRolloutPath, leaf.codexSessionId) ?? undefined, hook: leaf.codexSessionSource === 'hook' }
}

// ── 269 (#133): whose brief a rollout carries ───────────────────────────────
//
// Every graph brief ends with "Workspace graph identity: runId=…; nodeId=…". A rollout's user messages that carry
// it say which node that conversation was briefed as. A turn is only this node's when the latest such brief before
// it names this run and node; a conversation briefed as a sibling (a pane bound to the wrong conversation) never
// completes this node. A rollout with no graph brief at all (older briefs, hand-typed work) keeps today's rule.

const IDENTITY_RE = /Workspace graph identity: runId=([A-Za-z0-9_]+); nodeId=([A-Za-z0-9_.-]+?)\.?(?=\s|$)/g
interface BriefIdentity { at: number; runId: string; nodeId: string }
const briefIdentityCache = new Map<string, { offset: number; carry: string; ids: BriefIdentity[] }>()

/** Graph identities briefed into a rollout (user messages only), oldest first. Read incrementally: a rollout
 *  only grows, so each call reads what was appended since the last one. */
export async function readBriefIdentities(rolloutPath: string): Promise<BriefIdentity[]> {
  const { open } = await import('fs/promises')
  const fh = await open(rolloutPath, 'r')
  try {
    const size = (await fh.stat()).size
    let entry = briefIdentityCache.get(rolloutPath)
    if (!entry || size < entry.offset) entry = { offset: 0, carry: '', ids: [] }
    const chunk = 4 * 1024 * 1024
    while (entry.offset < size) {
      const buf = Buffer.alloc(Math.min(chunk, size - entry.offset))
      const { bytesRead } = await fh.read(buf, 0, buf.length, entry.offset)
      if (!bytesRead) break
      entry.offset += bytesRead
      const lines = (entry.carry + buf.subarray(0, bytesRead).toString('utf8')).split('\n')
      entry.carry = lines.pop() ?? ''
      for (const line of lines) {
        if (!line.includes('Workspace graph identity: runId=')) continue
        try {
          const d = JSON.parse(line)
          const p = d?.payload
          const text = d?.type === 'event_msg' && p?.type === 'user_message' && typeof p.message === 'string' ? p.message
            : d?.type === 'response_item' && p?.type === 'message' && p.role === 'user' && Array.isArray(p.content)
              ? p.content.map((c: { text?: unknown }) => (typeof c?.text === 'string' ? c.text : '')).join('\n') : undefined
          const at = Date.parse(d?.timestamp)
          if (!text || !Number.isFinite(at)) continue
          const last = [...text.matchAll(IDENTITY_RE)].at(-1) // a verify brief quotes other text first; its own line is last
          if (last) entry.ids.push({ at, runId: last[1], nodeId: last[2] })
        } catch { /* partial or foreign line */ }
      }
    }
    briefIdentityCache.set(rolloutPath, entry)
    return entry.ids
  } finally {
    await fh.close()
  }
}

/** The graph node a turn completed at `at` was briefed as, or undefined when the rollout carries no graph brief. */
export function briefOwnerAt(ids: BriefIdentity[], at: number): BriefIdentity | undefined {
  return ids.filter((i) => i.at <= at).at(-1)
}

/** 269 r2 (F1): pin a Codex attempt to the conversation its pane's own hook proved. Called at brief delivery (the
 *  pane is already hook-bound) and whenever a hook binds or re-confirms a pane afterwards. First pin wins: a later
 *  session in the same pane (a replacement conversation) never replaces it. Guesses never pin here. */
function pinAttemptSession(run: ActiveRun, nodeId: string, codexSessionId: string): boolean {
  const node = run.state.nodes[nodeId]
  if (!node?.attemptId || node.state !== 'running' || !node.briefedAt || run.graph.nodes[nodeId]?.agent !== 'codex') return false
  if (node.providerSession?.attemptId === node.attemptId) return false
  node.providerSession = { attemptId: node.attemptId, id: codexSessionId, source: 'hook' }
  return true
}

/** 269 r2 (F1): a pane's own hook bound (or re-confirmed) its Codex conversation: pin every briefed, unpinned
 *  attempt running in that pane. Wired to tabStore.onCodexHookBound by wireCodexHookPinning (at the first run). */
export function onCodexHookSession(ptySessionId: string, codexSessionId: string): void {
  const paneOfSession = tabStore.findPaneBySessionId?.(ptySessionId)?.leaf.id
  for (const run of runs.values()) {
    if (run.state.finished) continue
    let changed = false
    for (const [nodeId, node] of Object.entries(run.state.nodes)) {
      if (node.sessionId !== ptySessionId && !(paneOfSession && node.paneId === paneOfSession)) continue
      if (pinAttemptSession(run, nodeId, codexSessionId)) {
        record(run, 'pinned', `Attempt pinned to Codex conversation ${codexSessionId} (reported by the pane's own hook)`, nodeId)
        changed = true
      }
    }
    if (changed) persist(run)
  }
}

/** 269 r3: the hook → pin wiring is registered when the runner first holds a run (`startRun`, `restoreRunHistory`;
 *  the only ways a run enters `runs`), never at module load. runner.ts sits on an import cycle
 *  (toast → pty-manager → … → runner → tab-store) in which `tabStore` can still be undefined while this module is
 *  evaluated: a top-level call broke the import of every module reached that way. Idempotent; it retries until
 *  tabStore can take the listener. */
let codexHookWired = false
function wireCodexHookPinning(): void {
  if (codexHookWired || typeof tabStore?.onCodexHookBound !== 'function') return
  tabStore.onCodexHookBound(onCodexHookSession)
  codexHookWired = true
}

/**
 * This attempt's Codex turns. A pinned attempt (269 r2: pinned by its pane's hook at delivery or at the first hook
 * after it, or by its own brief) reads ONLY its pinned conversation, whatever the pane's binding says later — a
 * later session in the pane is never read for it. An unpinned attempt (no hook ever proved its conversation: the
 * hook-less fallback) reads the pane's bound conversation; a brief there for this node pins it ('brief'). Either way
 * a turn whose latest graph brief names another run/node never counts; a rollout with no graph brief keeps 254's rule.
 */
async function attemptTurns(run: ActiveRun, nodeId: string, sessionId: string): Promise<{ path?: string; conversation?: string; turns: RolloutTurn[]; foreign?: string }> {
  const node = run.state.nodes[nodeId]
  if (!node) return { turns: [] }
  const pin = node.providerSession && node.providerSession.attemptId === node.attemptId ? node.providerSession : undefined
  const bound = await paneCodexRollout(sessionId)
  const conversation = pin?.id ?? bound?.id
  let path = bound && bound.id === conversation ? bound.path : undefined
  if (conversation && !path) {
    const { resolveCodexRolloutPath } = await import('../codex-discovery')
    path = resolveCodexRolloutPath(undefined, conversation) ?? undefined
  }
  if (!conversation || !path) return { conversation, turns: [] }
  const [all, ids] = await Promise.all([readCompletedTurns(path), readBriefIdentities(path).catch(() => [] as BriefIdentity[])])
  let foreign: string | undefined
  const turns = all.filter((t) => {
    const owner = briefOwnerAt(ids, t.completedAt)
    if (!owner || (owner.runId === run.state.runId && owner.nodeId === nodeId)) return true
    foreign = `${owner.runId}/${owner.nodeId}`
    return false
  })
  const ours = ids.some((i) => i.runId === run.state.runId && i.nodeId === nodeId)
  if (!pin && ours && node.attemptId) node.providerSession = { attemptId: node.attemptId, id: conversation, source: 'brief' }
  return { path, conversation, turns, foreign }
}

/** Wait briefly for the rollout to record the turn: notify and the rollout
 *  write are not ordered. A hold is re-checked on CODEX_RECONFIRM_MS (269). */
/** Tunable so tests can exercise the held path without real waits. */
export const CODEX_CONFIRM = { tries: 6, delayMs: 500 }

async function confirmCodexTurn(run: ActiveRun, nodeId: string, sessionId: string, since: number, consumed: string[], tries = CODEX_CONFIRM.tries): Promise<{ turn?: RolloutTurn; why: string }> {
  let why = 'rollout not found'
  for (let i = 0; i < tries; i++) {
    try {
      const got = await attemptTurns(run, nodeId, sessionId)
      const hit = pickConfirmedTurn(got.turns, since, consumed)
      if (hit) return { turn: hit, why: '' }
      why = !got.path ? 'rollout not found'
        : got.foreign ? `the pane's conversation ${got.conversation} was briefed as ${got.foreign}, not this node`
          : 'rollout records no turn completed since the brief'
    } catch {
      /* unreadable this instant */
    }
    if (i < tries - 1) await new Promise((r) => setTimeout(r, CODEX_CONFIRM.delayMs))
  }
  return { why }
}

// ── 269 (#133): a held Codex completion is re-checked, bounded ──────────────
/** Offsets after a hold at which the attempt's rollout is read again. A late rollout write or a binding the hook
 *  corrected after the notify then still completes the node; after the last one the stale-run reaper decides. */
export const CODEX_RECONFIRM_MS = [10_000, 30_000, 120_000, 600_000, 1_800_000, 3_600_000]
const reconfirmTimers = new Map<string, ReturnType<typeof setTimeout>[]>()

function stopReconfirm(prefix: string): void {
  for (const [key, timers] of reconfirmTimers) {
    if (!key.startsWith(prefix)) continue
    for (const t of timers) clearTimeout(t)
    reconfirmTimers.delete(key)
  }
}

function armReconfirm(run: ActiveRun, nodeId: string, sessionId: string, attemptId: string | undefined): void {
  const key = `${run.state.runId}\u0000${nodeId}\u0000${attemptId ?? ''}`
  if (reconfirmTimers.has(key)) return
  const timers = CODEX_RECONFIRM_MS.map((ms, i) => setTimeout(() => {
    void reconfirmHeld(run, nodeId, sessionId, attemptId, i === CODEX_RECONFIRM_MS.length - 1).catch((err) => logger.warn(`[${run.state.runId}] re-confirm of ${nodeId} failed: ${err}`))
  }, ms))
  for (const t of timers) t.unref?.()
  reconfirmTimers.set(key, timers)
}

async function reconfirmHeld(run: ActiveRun, nodeId: string, sessionId: string, attemptId: string | undefined, last: boolean): Promise<void> {
  const node = run.state.nodes[nodeId]
  const key = `${run.state.runId}\u0000${nodeId}\u0000${attemptId ?? ''}`
  if (runs.get(run.state.runId) !== run || run.state.finished || run.interrupted || !node || node.state !== 'running' || node.attemptId !== attemptId || !node.heldAt) {
    stopReconfirm(key)
    return
  }
  const { turn, why } = await confirmCodexTurn(run, nodeId, sessionId, node.briefedAt ?? node.promptAt ?? 0, node.completedTurnIds ?? [], 1)
  const current = run.state.nodes[nodeId]
  if (!current || current.state !== 'running' || current.attemptId !== attemptId || run.state.finished || !current.heldAt) return
  if (!turn) {
    if (last) {
      record(run, 'held', `Still no completed turn for this node after ${Math.round(CODEX_RECONFIRM_MS.at(-1)! / 60_000)} min of re-checks (${why}); the run's time limit decides now.`, nodeId)
      persist(run)
      stopReconfirm(key)
    }
    return
  }
  stopReconfirm(key)
  record(run, 'reconfirmed', `Held completion confirmed on re-check: rollout turn ${turn.turnId} completed ${new Date(turn.completedAt).toISOString()}`, nodeId)
  await applyCodexTurn(run, nodeId, turn)
}

/** Apply a confirmed Codex turn to a running attempt: its report comes from the rollout, never the notify. */
async function applyCodexTurn(run: ActiveRun, nodeId: string, turn: RolloutTurn): Promise<void> {
  const current = run.state.nodes[nodeId]
  if (!current) return
  current.completedTurnIds = [...(current.completedTurnIds ?? []), turn.turnId].slice(-50)
  current.heldAt = undefined
  const confirmed = turn.lastAgentMessage
  if (confirmed) {
    current.latestReport = confirmed.slice(-4000)
    current.reportAt = turn.completedAt
    record(run, 'report', confirmed, nodeId)
  }
  persist(run)
  if (finalMessageAsksQuestion(confirmed)) return
  await completeNode(run, nodeId, confirmed)
}

function record(run: ActiveRun, kind: string, text: string, node?: string): void {
  run.events = [...(run.events ?? []), { at: Date.now(), kind, text: text.slice(-4000), node }].slice(-200)
}

// ── Brief delivery and node liveness (founder.139) ──────────────────────────

/** Where a Claude node pane's transcript is, if its conversation id is known. */
/** Where this node's pane records what it was asked — Claude's transcript or
 *  Codex's rollout. Codex nodes used to get `null` here, so their briefs came
 *  back `unverifiable` and a brief that never landed looked like one being
 *  worked on. */
function nodeTranscriptOf(sessionId: string): TranscriptWatchTarget | null {
  const leaf = tabStore.findPaneBySessionId(sessionId)?.leaf
  return transcriptTargetForPane(
    leaf ? { kind: leaf.paneKind, claudeSessionId: leaf.claudeSessionId, codexSessionId: leaf.codexSessionId, codexRolloutPath: leaf.codexRolloutPath, cwd: leaf.cwd } : null,
    ptyManager.getAssignedClaudeSessionId(sessionId),
  )
}

function restoredStartIssues(saved: unknown): Record<string, NodeStartIssue> | undefined {
  if (!saved || typeof saved !== 'object') return undefined
  const out: Record<string, NodeStartIssue> = {}
  for (const [id, v] of Object.entries(saved as Record<string, any>)) {
    if (!v || !['brief-unconfirmed', 'node-not-started'].includes(v.kind) || !Number.isFinite(v.at) || typeof v.reason !== 'string' || typeof v.briefText !== 'string') continue
    // A snapshot without a delivery status reads as unsettled: never auto re-briefed.
    out[id] = { kind: v.kind, at: v.at, reason: v.reason, attemptId: typeof v.attemptId === 'string' ? v.attemptId : undefined, composer: COMPOSER_STATES.includes(v.composer) ? v.composer : 'unknown', delivery: DELIVERY_STATUSES.includes(v.delivery) ? v.delivery : 'pending', briefText: v.briefText }
  }
  return Object.keys(out).length ? out : undefined
}

const COMPOSER_STATES: string[] = ['empty', 'holds-brief', 'unknown']
const DELIVERY_STATUSES: string[] = ['not-typed', 'pending', 'confirmed', 'unverifiable', 'unconfirmed', 'not-ready']

function restoredBriefDelivery(saved: unknown): Record<string, BriefDeliveryRecord> | undefined {
  if (!saved || typeof saved !== 'object') return undefined
  const out: Record<string, BriefDeliveryRecord> = {}
  for (const [id, v] of Object.entries(saved as Record<string, any>)) {
    if (!v || !DELIVERY_STATUSES.includes(v.status) || !Number.isFinite(v.at)) continue
    out[id] = { attemptId: typeof v.attemptId === 'string' ? v.attemptId : undefined, briefedAt: Number.isFinite(v.briefedAt) ? v.briefedAt : undefined, status: v.status, composer: COMPOSER_STATES.includes(v.composer) ? v.composer : 'unknown', at: v.at }
  }
  return Object.keys(out).length ? out : undefined
}

function setBriefDelivery(run: ActiveRun, nodeId: string, rec: Omit<BriefDeliveryRecord, 'at'>): void {
  run.briefDelivery = { ...(run.briefDelivery ?? {}), [nodeId]: { ...rec, at: Date.now() } }
}

/** The delivery record for exactly this attempt's brief, if one exists. */
function briefDeliveryOf(run: ActiveRun, nodeId: string, attemptId: string | undefined, briefedAt: number | undefined): BriefDeliveryRecord | undefined {
  const rec = run.briefDelivery?.[nodeId]
  return rec && rec.attemptId === attemptId && rec.briefedAt === briefedAt ? rec : undefined
}

/** Why resume must not re-brief this node on its own, or undefined when a
 *  re-brief provably cannot duplicate a brief the agent has (or may have). */
function autoRebriefBlock(issue: NodeStartIssue): string | undefined {
  const then = 'check the pane, then resume naming this node to re-brief it'
  switch (issue.delivery) {
    case 'confirmed': return `its brief was confirmed in the agent transcript, so a re-brief would send it twice; ${then}`
    case 'pending': return `its brief delivery has not settled, so the agent may still receive it; ${then}`
    case 'parked': return `its brief is still waiting in the pane's inbox and is delivered there once the hold lifts; ${then}`
    case 'unverifiable': return `its brief was submitted without a transcript receipt and may have arrived; ${then}`
  }
  if (issue.composer !== 'empty') return `its composer may still hold the unconfirmed brief (${issue.composer}); ${then}`
  return undefined
}

/** The issue that describes the node's CURRENT attempt, if any. */
function currentStartIssue(run: ActiveRun, nodeId: string): NodeStartIssue | undefined {
  const issue = run.startIssues?.[nodeId]
  const node = run.state.nodes[nodeId]
  return issue && node && node.state === 'running' && issue.attemptId === node.attemptId ? issue : undefined
}

function noteStartIssue(run: ActiveRun, nodeId: string, kind: NodeStartIssue['kind'], reason: string, delivery: { status: BriefDeliveryStatus; composer: ComposerState }, briefText: string): void {
  const node = run.state.nodes[nodeId]
  const issue: NodeStartIssue = { kind, at: Date.now(), reason, attemptId: node?.attemptId, composer: delivery.composer, delivery: delivery.status, briefText: briefText.slice(0, MAX_ISSUE_BRIEF_CHARS) }
  run.startIssues = { ...(run.startIssues ?? {}), [nodeId]: issue }
  const block = autoRebriefBlock(issue)
  const hint = block ? `Not re-briefed automatically: ${block}` : 'workspace.graph.resume can re-brief it'
  record(run, kind, `${reason}. ${hint}.`, nodeId)
  persist(run)
  logger.warn(`[${run.state.runId}] ${kind} for ${nodeId}: ${reason}`)
  // 230 (QA-2): an unconfirmed brief is NOT quiet: it is recorded at once (the run's start issue and event above)
  // rather than left to the start deadline. 282: and told to the agent that launched the run, the one that can
  // resume or re-brief it. Never the founder ("I shouldn't get these things"): a run nobody launched (a schedule)
  // keeps it in its status and the log.
  const lost = kind === 'brief-unconfirmed'
  const said = lost ? `${nodeId} in "${run.graph.name}" did not receive its brief` : `${nodeId} in "${run.graph.name}" has not started`
  void tellSender({ event: kind, senderSessionId: runSender(run), text: `${said} (run ${run.state.runId}): ${reason}. ${hint}.` })
}

/**
 * 387 (A, C): whose a node's brief is, in Workspace's words and from the run's own record. A brief or a retry never
 * reaches its agent as an "unidentified caller", and the line typed before a pasted brief says what started the run:
 * a parent node, the agent that called graph.run, the graph's schedule (with the file that holds it: whoever wrote it
 * there set a standing instruction), or the app itself.
 */
function runBriefFrom(run: ActiveRun, nodeId: string, what?: string): { source: string; sender: BriefSender } {
  const rel = (() => { if (!run.graphId) return ''; const r = relative(run.root, run.graphId); return r && !r.startsWith('..') && !isAbsolute(r) ? r : run.graphId })()
  const startedBy = run.parentRunId
    ? `started by node ${run.parentNodeId ?? '?'} of run ${run.parentRunId}`
    : run.launchedBy
      ? `started by the agent in pane ${run.launchedBy.paneId ?? run.launchedBy.sessionId}${run.launchedBy.title ? ` (agent-chosen title: ${JSON.stringify(run.launchedBy.title)})` : ''}`
      : run.scheduled
        ? `started by its schedule (cron ${JSON.stringify(run.graph.schedule ?? '')}) in this project's graph file${rel ? ` ${rel}` : ''}, a standing instruction of whoever set that schedule`
        : 'started from the Workspace app, with no launching agent on record'
  const sender = graphSender({ graph: run.graph.name, runId: run.state.runId, node: nodeId, startedBy }, what)
  return { source: sender.who, sender }
}

/** 387: attempts whose owner was already told that the node did not start (one note per attempt). */
const notStartedTold = new Set<string>()

/** 387: who answers for a run: its sender (282), else the most recently active open lead of the run's project, so a
 *  scheduled run nobody launched still has an agent to tell. Never the founder (282). */
function runOwnerSession(run: ActiveRun): string | undefined {
  const sender = runSender(run)
  if (sender) return sender
  if (!run.domainId) return undefined
  const leads = (tabStore.listActiveAgentPanes?.() ?? [])
    .filter((p) => p.domainId === run.domainId && (routingLeadMembership(p) !== null || p.fleetRole === 'chief'))
    .sort((a, b) => b.lastActivityMs - a.lastActivityMs)
  return leads[0]?.sessionId
}

/** 282: who sent a run's briefs: the agent that called graph.run, else the parent node that spawned this run. */
function runSender(run: ActiveRun): string | undefined {
  if (run.launchedBy?.sessionId) return run.launchedBy.sessionId
  const parent = run.parentRunId ? runs.get(run.parentRunId) : undefined
  return parent && run.parentNodeId ? parent.state.nodes[run.parentNodeId]?.sessionId : undefined
}

/** Apply a brief's final receipt to the attempt it was typed for. */
function onBriefOutcome(run: ActiveRun, nodeId: string, attemptId: string | undefined, briefedAt: number, outcome: BriefOutcome, briefText: string): void {
  if (runs.get(run.state.runId) !== run || run.interrupted) return
  const node = run.state.nodes[nodeId]
  if (!node || node.state !== 'running' || node.attemptId !== attemptId || node.briefedAt !== briefedAt) return
  const composer: ComposerState = outcome.status === 'confirmed' ? 'empty'
    : outcome.status === 'unverifiable' ? 'unknown'
    : outcome.composer
  setBriefDelivery(run, nodeId, { attemptId, briefedAt, status: outcome.status, composer })
  // An issue already raised for this attempt (a slow receipt) takes the settled status.
  const raised = currentStartIssue(run, nodeId)
  if (raised) run.startIssues = { ...run.startIssues, [nodeId]: { ...raised, delivery: outcome.status, composer } }
  switch (outcome.status) {
    case 'confirmed':
      record(run, 'brief-confirmed', outcome.detail, nodeId)
      persist(run)
      return
    case 'unverifiable':
      persist(run)
      return
    case 'unconfirmed':
    case 'not-ready': {
      // Only the NODE's own report answers the question the receipt could not. 230 (QA-2): the agent merely
      // working proves nothing — it may be working on something else (the compare agent's "." turn).
      if ((node.reportAt ?? 0) >= briefedAt || node.undelivered) {
        record(run, 'brief-unconfirmed', `no transcript receipt (${outcome.detail}), but the node is reporting; not treated as an issue`, nodeId)
        persist(run)
        return
      }
      noteStartIssue(run, nodeId, 'brief-unconfirmed', `brief not confirmed: ${outcome.detail}`, { status: outcome.status, composer }, briefText)
    }
  }
}

function stopStartWatch(key: string): void {
  const timer = startWatchers.get(key)
  if (timer) clearInterval(timer)
  startWatchers.delete(key)
}

/**
 * Liveness for one briefed attempt: the node must be working or reporting
 * within NODE_START.deadlineMs of its brief. If it is not, record
 * `node-not-started` with the reason, surface it in status, and toast the
 * launcher; workspace.graph.resume can then re-brief it.
 */
function watchNodeStart(run: ActiveRun, nodeId: string, attemptId: string | undefined, sessionId: string, briefedAt: number, briefText: string): void {
  const key = `${run.state.runId}:${nodeId}`
  stopStartWatch(key)
  const check = (): void => {
    const node = run.state.nodes[nodeId]
    if (runs.get(run.state.runId) !== run || run.state.finished || run.interrupted || !node
      || node.state !== 'running' || node.attemptId !== attemptId || node.briefedAt !== briefedAt) {
      stopStartWatch(key)
      return
    }
    const liveSession = liveSessionOf(node) || sessionId
    const agentState = (ptyManager.getAgentStates() as Record<string, string>)[liveSession]
    const reporting = (node.reportAt ?? 0) >= briefedAt || !!node.undelivered
    const issue = currentStartIssue(run, nodeId)
    // 230 (QA-2): the agent's state counts as the brief starting it only once the brief is known to be IN its
    // conversation (confirmed, or a pane with no receipt to check). Any other turn — a stray ".", a human's own
    // message — is not receipt, and must not clear this watcher.
    const receipt = briefDeliveryOf(run, nodeId, attemptId, briefedAt)?.status
    const received = receipt === 'confirmed' || receipt === 'unverifiable'
    if (reporting || (received && agentState && STARTED_STATES.has(agentState))) {
      stopStartWatch(key)
      // It started after all (a slow receipt, or after the deadline): the
      // issue is no longer the node's state, only its history.
      if (issue) {
        const { [nodeId]: _started, ...rest } = run.startIssues!
        run.startIssues = Object.keys(rest).length ? rest : undefined
        record(run, 'node-started', `its agent is ${reporting ? 'reporting' : agentState}; clearing ${issue.kind}`, nodeId)
        persist(run)
      }
      return
    }
    // Past the deadline the watcher keeps looking (cheap, in memory) so a late
    // start clears the issue; the event and toast fire once.
    if (Date.now() - briefedAt < NODE_START.deadlineMs || issue?.kind === 'node-not-started') return
    const minutes = Math.round(NODE_START.deadlineMs / 60_000)
    // What the delivery established for THIS brief. No record means the
    // receipt has not settled: unknown composer, never an assumed 'empty'.
    const delivery = briefDeliveryOf(run, nodeId, attemptId, briefedAt) ?? { status: 'pending' as const, composer: 'unknown' as const }
    const reason = [
      `not working or reporting ${minutes >= 1 ? `${minutes} min` : `${Math.round(NODE_START.deadlineMs / 1000)} s`} after its brief`,
      `its agent is ${agentState ?? 'not reporting (no live pane)'}`,
      delivery.status === 'confirmed' ? 'its brief was confirmed in the agent transcript'
        : delivery.status === 'pending' ? 'its brief delivery has not settled'
        : delivery.status === 'unverifiable' ? 'its brief was submitted, with no transcript receipt for this pane'
        : issue?.kind === 'brief-unconfirmed' ? issue.reason : `brief ${delivery.status}`,
    ].filter(Boolean).join('; ')
    noteStartIssue(run, nodeId, 'node-not-started', reason, delivery, briefText)
  }
  const timer = setInterval(check, Math.min(NODE_START.pollMs, NODE_START.deadlineMs))
  ;(timer as { unref?: () => void }).unref?.()
  startWatchers.set(key, timer)
}

// ── Graph loading ──────────────────────────────────────────────────────────

/** Resolve a graph reference to a path: absolute, or `.hormesis/graphs/<name>.json`. */
export function resolveGraphPath(root: string, ref: string): string {
  if (isAbsolute(ref)) return ref
  if (ref.includes('/') || ref.endsWith('.json')) return resolve(root, ref)
  return join(root, '.hormesis', 'graphs', `${ref}.json`)
}

export function validateGraphFile(root: string, ref: string): { ok: boolean; errors: string[] } {
  const path = resolveGraphPath(root, ref)
  if (!existsSync(path)) return { ok: false, errors: [`graph not found: ${path}`] }
  const { graph, errors } = loadGraphText(readFileSync(path, 'utf8'), root)
  return { ok: !!graph, errors }
}

// ── Action execution ───────────────────────────────────────────────────────

/** Feed an event through the engine and perform whatever it returns. */
async function advance(run: ActiveRun, event: GraphEvent): Promise<GraphAction[]> {
  if (run.interrupted) return []
  record(run, event.kind, 'node' in event ? event.node : event.kind, 'node' in event ? event.node : undefined)
  const { state, actions } = step(run.graph, run.state, event)
  run.state = state
  if (run.state.finished?.at === 0) run.state.finished.at = Date.now()
  persist(run)
  for (const action of actions) {
    if (run.state.finished && action.type !== 'finished' && action.type !== 'escalate') break
    try {
      await perform(run, action)
    } catch (err) {
      stopOnFailedAction(run, action, err)
      break
    }
  }
  return actions
}

/** An action that could not be performed fails its node and stops the run, with one notice. Also the late end of a
 *  parked brief (518): its pane closed while it waited (draft-inbox `dropPane` rejects it), so nothing waits on it. */
function stopOnFailedAction(run: ActiveRun, action: GraphAction, err: unknown): void {
  logger.error(`action ${action.type} failed in run ${run.state.runId}`, err)
  if ('node' in action) {
    run.state.nodes[action.node] = { ...run.state.nodes[action.node], state: 'failed', lastVerdict: String(err) }
  }
  // 640: the run failed, and says so. Without a reason 446's release of a failed scheduled run's panes
  // (scheduled-pane-lifecycle `releasedClaims`) never applied: every hourly run that gave up for lack of a slot left its
  // pane behind for good (FOLLOWUPS 5 Nov: "stopOnFailedAction sets finished without a reason").
  run.state.finished = { ok: false, at: Date.now(), reason: 'failed' }
  persist(run)
  publishSupervisorOutcome(run)
  settleLedger(run)
  pushToast({ agentNotice: { scope: 'graph', runId: run.state.runId, kind: 'failure', incidentId: `graph:${run.state.runId}:failure` }, severity: 'error', title: `Graph "${run.graph.name}" stopped`, detail: `Could not ${action.type}: ${err}`, ttlMs: 0 })
}

async function perform(run: ActiveRun, action: GraphAction): Promise<void> {
  switch (action.type) {
    case 'spawn': {
      const node = run.graph.nodes[action.node]
      // 315: a node that opts in (`workdir`) works in its run's worktree or a read-only folder of its own; else the project.
      const mode = nodeWorkdirMode(node)
      const tree = mode === 'worktree' ? await ensureRunWorktree(run.root, app.getPath('userData'), run.state.runId) : null
      if (mode === 'read-only') ensureReadOnlyDir(app.getPath('userData'), run.state.runId, action.node)
      const cwd = nodeCwdOf(run, action.node)
      if (tree) mkdirSync(cwd, { recursive: true }) // a node cwd that is not in HEAD, inside the run's own worktree only
      // Account (S4): the node's own, else the run's. An unknown account fails
      // the node (perform's catch) rather than running it somewhere else.
      let accountProfileId: string | undefined
      let accountPlacement: AccountPlacement | undefined
      if (action.agent === 'claude') {
        // 511 (Q4): a node of a run with no named account, and no account of its own, is spread when spread is on.
        const named = node.account ?? (run.accountExplicit ? run.account : undefined)
        const spread = named ? null : placeSpread({ projectId: run.domainId ?? null, callerSessionId: null })
        const spreadProfile = spread ? accountStore().get(spread.id) : null
        if (spread && spreadProfile && !signInProblem(spreadProfile)) {
          accountProfileId = spreadProfile.id
          accountPlacement = { via: 'spread', at: Date.now(), why: spread.why, id: spread.placementId }
        } else {
          const ref = node.account ?? run.account
          let profile = ref ? accountStore().resolve(ref) : accountStore().get(effectiveDefaultId())
          if (!profile) throw new Error(`unknown account "${ref}"`)
          // 518: nobody waits on a scheduled run to pick another account, and on an exhausted one its brief only parks.
          // The target is judged on its live blockers (review r1) after this spawn's last await, so what was read is
          // what holds when its pane starts; sign-in is read once more from the target's own file. A spread pick
          // already avoids blocked accounts (511's placer); this only moves a pin.
          let rerouted: AccountPlacement | null = null
          if (run.scheduled) {
            const placed = placementOffExhausted(profile.id)
            const target = placed?.id ? accountStore().get(placed.id) : null
            if (placed && placed.id !== null && target && !signInProblem(target)) {
              record(run, 'placed', `${action.node} placed on ${target.label ?? target.id} instead of ${profile.label ?? profile.id}: ${placed.reason}`, action.node)
              // Lena (28 Oct): nobody named the target, so the move records as 'rerouted' with the pin it left, not 'explicit'.
              rerouted = reroutedPlacement(profile, placed.blocker, placed.weekLeft, Date.now())
              profile = target
            } else if (placed && !placed.id) {
              record(run, 'placement-held', `${action.node} stays on ${profile.label ?? profile.id}: ${placed.reason}`, action.node)
            }
          }
          const problem = signInProblem(profile)
          if (problem) throw new Error(problem)
          accountProfileId = profile.id
          accountPlacement = rerouted ?? { via: named ? 'explicit' : 'lineage', at: Date.now() }
        }
      }
      // Same sequence POST /api/panes uses: pty first, then the tab that owns
      // it, then the group. `kind` carries straight through, so a codex node
      // needs no special path.
      const sessionId = ptyManager.create({
        cwd,
        domainId: run.domainId ?? undefined,
        kind: action.agent,
        autoCommand: action.agent,
        accountProfileId,
        accountPlacement,
      })
      let tab: ReturnType<typeof tabStore.addTab>
      try {
        tab = createGraphAgentTab({
          sessionId,
          domainId: run.domainId,
          cwd,
          title: `${action.node} · ${run.graph.name}`,
          paneKind: action.agent,
          activate: false,
          graphRun: { id: run.state.runId, name: run.graph.name, nodeId: action.node, graphId: run.graphId },
        }, node.brief)
      } catch (err) {
        // A failed tab creation must not leave an invisible CLI running.
        ptyManager.kill(sessionId)
        throw err
      }
      tabStore.setTabGroup(tab.id, action.group)
      // 518: the leaf names the account this pane runs on before its first brief. Unnamed, it read as the default
      // account, whose capacity-wall pause then parked the brief of a node running elsewhere (BirdBite, 27 Oct).
      if (accountProfileId) tabStore.attributeLeafAccount?.(sessionId, accountProfileId) // ?.: partial tab-store fakes in tests
      // Track 9: this pane's first brief carries its role guide (a verifier node is a checker).
      firstBriefs.arm(sessionId, roleForSpawn({ verifies: Boolean(node.verifies), group: action.group }))
      const paneId = tab.tree.kind === 'leaf' ? tab.tree.id : sessionId
      await advance(run, { kind: 'spawned', node: action.node, paneId, sessionId })
      break
    }

    case 'brief': {
      const paneIdentity = tabStore.findPaneBySessionId(action.sessionId)?.leaf.agentIdentity
      let text = bindAgentPersona(action.text, paneIdentity)
      // Give every worker the exact identity to use when delegating a subgraph.
      // Kept after the assignment to preserve the task's prominence.
      const identity = `\n\nWorkspace graph identity: runId=${run.state.runId}; nodeId=${action.node}. When delegating a graph, pass parentRunId and parentNodeId with these values and retain the returned child runId.`
      const node = run.graph.nodes[action.node]
      // A verifier cannot check what it cannot see. Its target's transcript is
      // the only complete record — the pane's own scrollback is an alt-screen
      // TUI repainting one frame, and holds nothing older than the viewport.
      if (node?.verifies) {
        const target = run.state.nodes[node.verifies]
        const transcript = await readTranscript(target?.sessionId)
        text =
          `${text}\n\n` +
          `You are verifying node "${node.verifies}", whose brief was:\n` +
          `${run.graph.nodes[node.verifies].brief}\n\n` +
          (transcript
            ? `Its recent transcript follows (earlier turns may be omitted).\n\n${transcript}\n\n`
            : `Its transcript could not be read — inspect the working tree instead.\n\n`) +
          `End your reply with exactly one line:\n` +
          `VERDICT: PASS  or  VERDICT: FAIL — <what is wrong>`
      }
      // typeSubmit is readiness-gated: it parks until the agent owns the pty's
      // foreground process group AND its TUI has turned on its input mode, so
      // briefing a just-spawned pane is safe (founder.139).
      if (run.state.finished) return
      // The current direction goes into EVERY brief — first starts, retries and
      // re-reviews — so a pending node never starts on a superseded decision.
      // The captured graph brief stays as written; the prompt records both.
      const direction = directionText(run.graph, run.state, action.node)
      if (direction) text += `\n\n${direction}`
      // Producers say explicitly whether they delivered: a turn ending is not delivery.
      if (!node?.verifies) text += `\n\n${DELIVERY_PROTOCOL}${node?.outputs?.length ? `\nRequired outputs (must exist first): ${node.outputs.join(', ')}` : ''}`
      // 315: a read-only node is told where the project is (its own folder is empty).
      if (node && nodeWorkdirMode(node) === 'read-only') text = `${readOnlyBriefLine(run.root, nodeCwdOf(run, action.node))}\n\n${text}`
      text += identity
      let context: ContextSnapshot | undefined
      if (node.contextRole) {
        context = await memoryRequest({ action: 'prepareContext', params: { roleId: node.contextRole, task: action.text, runId: run.state.runId, nodeId: action.node, attempt: run.state.nodes[action.node].attempts, attemptId: run.state.nodes[action.node].attemptId } })
        text += `\n\nSaved starting context: ${context!.id}\n${context!.text}`
      }
      // Track 9: the node's first brief in this pane ends with its role guide; retries in the same pane don't repeat it.
      const roleGuide = firstBriefs.take(action.sessionId, text)
      if (roleGuide) text = roleGuide.prompt
      // typeSubmit (inside deliverBrief) is readiness-gated and fails closed;
      // the receipt and one bounded repair continue in the background, so a
      // fan-out is not serialised behind each node's transcript wait.
      // 518: a brief parked in the pane's inbox (a capacity-wall pause held one for 14 h on 27 Oct) must not hold
      // the run's start, the run's other nodes, or the scheduler that awaits the start: it is recorded on the run,
      // and the rest of this step runs when the inbox delivers it.
      const briefAttempt = run.state.nodes[action.node]?.attemptId
      let parkedNow: ((reason: string) => void) | undefined
      const parked = new Promise<{ kind: 'parked'; reason: string }>((r) => { parkedNow = (reason) => r({ kind: 'parked', reason }) })
      const delivery = deliverBrief(ptyManager, {
        sessionId: action.sessionId,
        text,
        transcript: nodeTranscriptOf(action.sessionId),
        slotWaitMs: run.graph.maxRunMinutes === undefined ? BRIEF_DELIVERY.slotWaitMs : run.graph.maxRunMinutes * 60_000,
        from: runBriefFrom(run, action.node),
        watch: watchAgentTranscript,
        // 518: a parked brief is typed only while its run goes on and this attempt is current; otherwise withdrawn.
        stillWanted: () => !run.state.finished && run.state.nodes[action.node]?.attemptId === briefAttempt,
        onParked: (reason) => parkedNow?.(reason),
      })
      const briefTyped = async (first: BriefTyped, late: boolean): Promise<void> => {
        // 640: the brief never reached the pane (the slot wait gave up, or it was withdrawn): a pane still queued for a
        // slot only to take it must not start later and sit at an empty prompt holding that slot (measured 14 Nov: ~10
        // such panes of failed runs on the founder's 34-pane fleet). It stays asleep, node and pane kept; a message or a
        // reveal wakes it. A pane with anything else waiting in its inbox, or already up, is left as it is.
        if (first.kind === 'error' || first.kind === 'withdrawn') ptyManager.dropQueuedStart?.(action.sessionId)
        // A late delivery for a run that is over or an attempt that moved on: the inbox withdrew it, or nothing applies.
        if (late && (run.state.finished || run.state.nodes[action.node]?.attemptId !== briefAttempt)) return
        if (roleGuide && first.kind !== 'typed') firstBriefs.untake(action.sessionId, text)
        if (first.kind === 'error') {
          void delivery.outcome.catch(() => {})
          throw first.error
        }
        // 524 R2: Workspace quit with the brief parked; the restarted inbox types it. This attempt is left as it was.
        if (first.kind === 'retained') { void delivery.outcome.catch(() => {}); return }
        if (first.kind === 'withdrawn') {
          // 524 R3: taken back before it reached the agent, while this attempt is current: the start failed for good
          // (a not-ready wait would leave the node running on a brief nobody will type). A stale one returned above.
          void delivery.outcome.catch(() => {})
          setBriefDelivery(run, action.node, { attemptId: briefAttempt, status: 'not-typed', composer: 'empty' })
          throw new Error(`its brief was withdrawn (by ${first.by}) before it reached the agent; nothing was typed`)
        }
        if (first.kind === 'not-ready') {
          void delivery.outcome.catch(() => {})
          setBriefDelivery(run, action.node, { attemptId: run.state.nodes[action.node]?.attemptId, status: 'not-typed', composer: 'empty' })
          noteStartIssue(run, action.node, 'node-not-started', `its agent never verifiably took input, so nothing was typed (${first.detail})`, { status: 'not-typed', composer: 'empty' }, action.text)
          if (late) persist(run)
          return
        }
        const attemptId = run.state.nodes[action.node]?.attemptId
        run.state.nodes[action.node] = {
          ...run.state.nodes[action.node],
          latestPrompt: text.slice(0, 4000),
          promptAt: Date.now(),
          // When this attempt's instructions actually reached the agent. Used to
          // reject a Stop hook that cannot possibly describe work done since.
          briefedAt: Date.now(),
          briefConversationId: node?.agent === 'claude' ? conversationOfPane(run.state.nodes[action.node], action.sessionId) : undefined,
          deliveryProtocol: !node?.verifies,
          undelivered: undefined,
        }
        // F1: where this attempt's usage will be found. The Codex ids may still be
        // unknown here (detection is async); the ledger re-resolves them by pane.
        if (attemptId && node) {
          const leaf = tabStore.findPaneBySessionId(action.sessionId)?.leaf
          const claudeSessionId = leaf?.claudeSessionId ?? ptyManager.getAssignedClaudeSessionId(action.sessionId) ?? undefined
          run.attemptLog = appendAttempt(run.attemptLog, action.node, {
            attemptId, at: Date.now(), agent: node.agent, ptySessionId: action.sessionId,
            ...(node.agent === 'claude' && claudeSessionId ? { claudeSessionId } : {}),
            ...(leaf?.codexSessionId ? { codexSessionId: leaf.codexSessionId } : {}),
            ...(leaf?.codexRolloutPath ? { codexRolloutPath: leaf.codexRolloutPath } : {}),
            ...(leaf?.cwd ? { cwd: leaf.cwd } : {}),
          })
          // 269 r2 (F1): a pane its own hook already bound receives this brief in that conversation — pin it now,
          // before any completion can be read. An unbound pane is pinned by its first hook (onCodexHookSession).
          if (leaf?.codexSessionId && leaf.codexSessionSource === 'hook') pinAttemptSession(run, action.node, leaf.codexSessionId)
        }
        if (context) {
          const state = run.state.nodes[action.node]
          state.contextSnapshotId = context.id
          state.contextSnapshotIds = [...(state.contextSnapshotIds ?? []), context.id]
        }
        record(run, 'prompt', text, action.node)
        if (run.startIssues?.[action.node]) {
          const { [action.node]: _superseded, ...rest } = run.startIssues
          run.startIssues = Object.keys(rest).length ? rest : undefined
        }
        const briefedAt = run.state.nodes[action.node].briefedAt!
        setBriefDelivery(run, action.node, { attemptId, briefedAt, status: 'pending', composer: 'unknown' })
        persist(run)
        void delivery.outcome.then(
          (outcome) => onBriefOutcome(run, action.node, attemptId, briefedAt, outcome, action.text),
          (err) => onBriefOutcome(run, action.node, attemptId, briefedAt, { status: 'unconfirmed', attempts: 1, detail: `delivery failed: ${err}`, composer: 'unknown' }, action.text),
        )
        watchNodeStart(run, action.node, attemptId, action.sessionId, briefedAt, action.text)
      }
      const raced = await Promise.race([delivery.typed, parked])
      if (raced.kind === 'parked') {
        setBriefDelivery(run, action.node, { attemptId: briefAttempt, status: 'parked', composer: 'empty' })
        noteStartIssue(run, action.node, 'brief-parked', `its brief is waiting in the pane's inbox: ${raced.reason}`, { status: 'parked', composer: 'empty' }, action.text)
        persist(run)
        void delivery.typed.then((first) => briefTyped(first, true)).catch((err) => {
          logger.warn(`late brief for ${run.state.runId}/${action.node} failed: ${err}`)
          // A run that is over, or a newer attempt, owns the node now; this brief's end changes nothing.
          if (run.state.finished || run.state.nodes[action.node]?.attemptId !== briefAttempt) return
          setBriefDelivery(run, action.node, { attemptId: briefAttempt, status: 'not-typed', composer: 'unknown' })
          stopOnFailedAction(run, action, err)
        })
        return
      }
      await briefTyped(raced, false)
      break
    }

    case 'run-gate': {
      // 315: a gate checks the producer's work: in the run's worktree when it has one (never a read-only node's empty folder).
      const tree = runWorktreePath(app.getPath('userData'), run.state.runId)
      const cwd = existsSync(tree) ? cwdWithin(run.root, tree, action.cwd) : action.cwd ? resolve(run.root, action.cwd) : run.root
      const { ok, output } = await runGate(action.command, cwd)
      // Correlate: a gate is async, and by the time it exits the node may be on
      // a later attempt. Without this the engine cannot tell a current result
      // from one describing code that is no longer the candidate.
      //
      // Re-read the TARGET's identity now. A gate is the longest window in
      // which someone can edit the tree underneath a pending PASS, and the
      // value captured when the reviewer started cannot show that.
      await advance(run, {
        kind: 'gate-result',
        node: action.node,
        ok,
        output,
        attemptId: action.attemptId,
        targetCandidate: await targetCandidateFor(run, action.node),
      })
      break
    }

    case 'notify': {
      // A direction change for an agent that is already working. It is NOT
      // typed into the pane: typing can merge with, and submit, a human's
      // unsent draft. It is published to the durable context inbox for that
      // pane (idempotent per decision revision and node), so it is AVAILABLE,
      // not yet delivered or acknowledged — see WORKSPACE_DIRECTION_PROPAGATION.md.
      const requestKey = `${action.decision.id}:r${action.decision.revision}:${action.node}`
      try {
        await memoryRequest({ action: 'publishUpdate', params: {
          recipientId: `pane:${action.paneId}`, requestKey, version: `r${action.decision.revision}`,
          content: `${action.text}\n\n(run ${run.state.runId}, node ${action.node})`, author: action.decision.source,
        } })
        record(run, 'direction', `r${action.decision.revision} available to pane ${action.paneId} (${requestKey}); not typed into the pane`, action.node)
      } catch (err) {
        record(run, 'direction', `r${action.decision.revision} could not be published for pane ${action.paneId}: ${err}`, action.node)
      }
      persist(run)
      break
    }

    case 'escalate': {
      // Engine escalation means unresolved work, not necessarily a human recipient.
      // Notification policy attributes it to the recorded responsible lead.
      pushToast({
        severity: 'error',
        agentNotice: { scope: 'graph', runId: run.state.runId, kind: 'failure', incidentId: `graph:${run.state.runId}:failure` },
        title: `Graph "${run.graph.name}" has unresolved work`,
        detail: action.reason,
        ttlMs: 0,
      })
      logger.warn(`[${run.state.runId}] escalation: ${action.reason}`)
      break
    }

    case 'finished': {
      publishSupervisorOutcome(run)
      settleLedger(run)
      const supervisor = run.parentRunId ? runs.get(run.parentRunId) : undefined
      if (supervisor) { record(supervisor, 'child-finished', `${run.state.runId}: ${action.ok ? 'completed' : 'stopped'}`, run.parentNodeId); persist(supervisor) }
      pushToast({
        agentNotice: { scope: 'graph', runId: run.state.runId, kind: action.ok || run.state.finished?.reason === 'stopped' ? 'routine' : 'failure', incidentId: action.ok ? undefined : `graph:${run.state.runId}:failure` },
        severity: action.ok ? 'info' : 'error',
        title: `Graph "${run.graph.name}" ${action.ok ? 'completed' : run.state.finished?.reason === 'stopped' ? 'scheduling stopped' : 'has unresolved work'}`,
        detail: summarize(run.state),
        ttlMs: action.ok ? 8000 : 0,
      })
      logger.info(`[${run.state.runId}] finished ok=${action.ok} — ${summarize(run.state)}`)
      break
    }
  }
}

function summarize(state: RunState): string {
  const counts: Record<string, number> = {}
  for (const n of Object.values(state.nodes)) counts[n.state] = (counts[n.state] ?? 0) + 1
  return Object.entries(counts)
    .map(([k, v]) => `${v} ${k}`)
    .join(', ')
}

/**
 * Run a gate command.
 *
 * `/bin/sh -c` is used on purpose: a gate is a COMMAND by definition
 * (`tsc && vitest run`), and `&&` needs a shell. What matters is that the
 * command is passed as one argv element and nothing else is interpolated into
 * it — node ids, briefs and verifier text never reach a shell. The gate string
 * is authored in a checked-in file the human reviews, exactly like an npm
 * script.
 */
function runGate(command: string, cwd: string): Promise<{ ok: boolean; output: string }> {
  const shell = process.platform === 'win32' ? process.env.COMSPEC || 'cmd.exe' : '/bin/sh'
  const args = process.platform === 'win32' ? ['/c', command] : ['-c', command]
  return new Promise((res) => {
    execFile(
      shell,
      args,
      { cwd, timeout: 10 * 60_000, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout, stderr) => {
        const output = `${stdout ?? ''}${stderr ?? ''}`
        res({ ok: !err, output })
      },
    )
  })
}

/** Rendered transcript for a node's agent, or null. */
async function readTranscript(sessionId: string | undefined): Promise<string | null> {
  if (!sessionId) return null
  try {
    const leaf = tabStore.findPaneBySessionId(sessionId)
    const isCodex = leaf?.leaf?.paneKind === 'codex'
    const convoId = isCodex ? leaf?.leaf?.codexSessionId : leaf?.leaf?.claudeSessionId
    if (!convoId) return null
    const { resolveConversationPath, readConversationTail } = await import('../conversation-tail')
    const path = isCodex
      ? (await import('../codex-discovery')).resolveCodexRolloutPath(leaf?.leaf?.codexRolloutPath, convoId)
      : await resolveConversationPath({ sessionId: convoId, cwd: leaf?.leaf?.cwd })
    if (!path) return null
    const snap = await readConversationTail(path)
    const { formatTranscript, formatCodexTranscript } = await import('../../../shared/transcript-format')
    const text = isCodex ? formatCodexTranscript(snap.lines) : formatTranscript(snap.lines)
    // A six-day agent's transcript can be 40 MB. The verifier needs the recent
    // work, not the archaeology, and an oversized brief is itself a failure.
    const CAP = 60_000
    return text.length > CAP || snap.omitted ? `…(earlier turns omitted)…\n${text.slice(-CAP)}` : text
  } catch (err) {
    logger.warn(`transcript read failed for ${sessionId}: ${err}`)
    return null
  }
}

// ── Public surface ─────────────────────────────────────────────────────────

export interface StartResult {
  runId?: string
  errors?: string[]
}

export interface RunLauncher {
  sessionId: string; paneId?: string; tabId?: string; projectId?: string | null; title?: string
  /** How this was established: the identified caller of graph.run, or — for runs
   *  started before callers were identifiable — the graph.run call and its runId
   *  result found in that agent's own transcript. Never inferred from cwd/title. */
  source?: 'caller' | 'transcript-evidence'
  evidence?: { file: string; line: number; at: string; tool: string }
}

/** A run's pinned account: explicit, else the parent run's (a child graph stays
 *  on its supervisor's subscription, T4.4), else the launcher's, else the
 *  current default. Only ids that still exist are inherited. */
export function runAccountFor(explicit: string | undefined, parent: string | undefined, caller: string | null | undefined): string {
  const store = accountStore()
  for (const id of [explicit, parent, caller]) {
    const p = id ? store.get(id) : null
    if (p && !signInProblem(p)) return p.id
  }
  return effectiveDefaultId()
}

/** A graph node's pane got a new PTY outside the runner (an account move, S4):
 *  point every live node on that pane at it, so later briefs and notices reach
 *  the relaunched agent. Stop hooks already match through the pane. */
export function remapPaneSession(paneId: string, sessionId: string): void {
  for (const run of runs.values()) {
    if (run.state.finished) continue
    let changed = false
    for (const [nodeId, node] of Object.entries(run.state.nodes)) {
      if (node.paneId !== paneId || node.sessionId === sessionId) continue
      record(run, 'remap-session', `Pane relaunched on another account: ${node.sessionId ?? 'none'} → ${sessionId}`, nodeId)
      node.sessionId = sessionId
      changed = true
    }
    if (changed) persist(run)
  }
}

export async function startRun(opts: {
  scheduled?: boolean
  root: string
  graph: string
  domainId?: string | null
  params?: Record<string, string>
  parentRunId?: string
  parentNodeId?: string
  requestKey?: string
  launchedBy?: RunLauncher
  /** Resolved account profile id requested for this run (S4). */
  account?: string
  /** The launching agent pane's pinned account, for lineage. */
  callerAccountId?: string | null
}): Promise<StartResult> {
  if (!FEATURES.agentGraphs) return { errors: ['agent graphs are disabled in this build'] }
  if (opts.parentNodeId && !opts.parentRunId) return { errors: ['parentNodeId requires parentRunId'] }
  if (opts.requestKey !== undefined && (typeof opts.requestKey !== 'string' || !opts.requestKey.length || opts.requestKey.length > 200)) return { errors: ['requestKey must be 1–200 characters'] }
  // Startup history is loaded before parent lookup/deduplication. Requests can
  // retry after a lost response without creating a second worker fleet.
  if (opts.parentRunId || opts.requestKey) await restoreRunHistory()
  const parent = opts.parentRunId ? runs.get(opts.parentRunId) : undefined
  if (opts.parentRunId && (!parent || (opts.parentNodeId && !parent.graph.nodes[opts.parentNodeId]))) return { errors: ['Supervisor run or node not found'] }
  const path = resolveGraphPath(opts.root, opts.graph)
  const requestFingerprint = JSON.stringify([resolve(path), opts.parentNodeId ?? null, opts.domainId ?? null, Object.entries(opts.params ?? {}).sort(([a], [b]) => a.localeCompare(b))])
  if (opts.requestKey) {
    try {
      for (const a of await listArchivedRuns(opts.root)) {
        const d = JSON.parse(readFileSync(a.path, 'utf8'))
        if (d.requestKey === opts.requestKey && d.parentRunId === opts.parentRunId) return { errors: [`requestKey belongs to archived run ${a.runId}; use a new key to start fresh`] }
      }
    } catch { /* archive unreadable: fall through to live runs */ }
    const previous = [...runs.values()].find(r => r.root === opts.root && r.parentRunId === opts.parentRunId && r.requestKey === opts.requestKey)
    if (previous) {
      if (previous.requestFingerprint !== requestFingerprint) return { errors: ['requestKey already belongs to a different assignment'] }
      return { runId: previous.state.runId }
    }
  }
  if (!existsSync(path)) return { errors: [`graph not found: ${path}`] }
  const loaded = loadGraphText(readFileSync(path, 'utf8'), opts.root)
  if (!loaded.graph) return { errors: loaded.errors }
  // Params are substituted at RUN time, so the file stays a template and one
  // graph serves many runs. A missing required param refuses the run rather
  // than typing "{{feature}}" into an agent.
  const bound = applyParams(loaded.graph, opts.params ?? {})
  if (!bound.graph) return { errors: bound.errors }
  const graph = bound.graph

  const runId = `r_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`
  const run: ActiveRun = {
    graph,
    scheduled: opts.scheduled === true,
    state: initialRunState(graph, runId),
    root: opts.root,
    domainId: opts.domainId ?? null,
    supervisorOwner: recordedSupervisorOwner(parent && opts.parentNodeId ? parent.state.nodes[opts.parentNodeId] : opts.launchedBy),
    parentRunId: opts.parentRunId, parentNodeId: opts.parentNodeId, launchedBy: opts.launchedBy, requestKey: opts.requestKey, requestFingerprint,
    account: runAccountFor(opts.account, parent?.account, opts.callerAccountId),
    accountExplicit: (opts.account !== undefined && opts.account !== '') || parent?.accountExplicit === true,
    graphId: resolve(path),
    version: createHash('sha256').update(JSON.stringify(loaded.graph)).digest('hex').slice(0, 12),
    startedAt: Date.now(),
    params: Object.fromEntries(Object.entries(loaded.graph.params ?? {}).map(([key, spec]) => [key, opts.params?.[key] ?? spec.default ?? ''])),
    events: [],
  }
  wireCodexHookPinning()
  runs.set(runId, run)
  if (run.scheduled && !persist(run)) {
    runs.delete(runId)
    return { errors: ['scheduled ownership could not persist; no panes started'] }
  }
  if (parent) { record(parent, 'delegated', `Started child run ${runId}`, opts.parentNodeId); persist(parent) }
  logger.info(`[${runId}] starting "${graph.name}" (${Object.keys(graph.nodes).length} nodes)`)
  await advance(run, { kind: 'start' })
  return { runId }
}

/**
 * The Stop hook fired for a pane. Called from api-server's /api/toast handler.
 * The returned promise covers confirmation, candidate reads and resulting
 * actions, so callers can await the actual completion boundary. Unknown panes
 * resolve immediately. Hook handlers may still observe without awaiting.
 */
export async function onAgentStopped(sessionId: string, lastMessage?: string): Promise<void> {
  if (!FEATURES.agentGraphs) return
  const paneOfSession = tabStore.findPaneBySessionId?.(sessionId)?.leaf.id
  for (const run of runs.values()) {
    // HORMESIS_PANE_ID is the PTY session ID, not the persisted leaf ID. After a
    // restart a node's recorded session is dead, so match through the pane too.
    const node = Object.values(run.state.nodes).find(
      (n) => n.sessionId === sessionId || (!!paneOfSession && n.paneId === paneOfSession),
    )
    if (!node?.paneId) continue
    const nodeId = Object.keys(run.state.nodes).find((id) => run.state.nodes[id] === node)
    if (!nodeId) return

    // WS-003: a stopped or interrupted run must still SEE what its agents
    // report — reviewers kept working after the stop and wrote FAIL reports the
    // graph never recorded, so they read "running" indefinitely. Record the
    // observation; never advance, schedule or judge on it.
    if (run.state.finished || run.interrupted) {
      return observeOnly(run, nodeId, sessionId, lastMessage)
    }
    if (node.state !== 'running') continue
    const isCodex = run.graph.nodes[nodeId]?.agent === 'codex'

    if (!isCodex) {
      // Claude path, unchanged: its Stop hook fires for the conversation's own
      // turn and carries that turn's final message.
      if (lastMessage) {
        node.latestReport = lastMessage.slice(-4000)
        node.reportAt = Date.now()
        record(run, 'report', lastMessage, nodeId)
        persist(run)
      }
      if (finalMessageAsksQuestion(lastMessage)) return
      if (holdIfSilentSinceBrief(run, node, sessionId)) return
      return completeNode(run, nodeId, lastMessage)
    }

    // Codex path: the notify is a hint, not the record. Its text is NOT stored
    // as the report — that is how {"title":…} became a node's report.
    const since = node.briefedAt ?? node.promptAt ?? 0
    const attemptId = node.attemptId
    return (async () => {
      const { turn, why } = await confirmCodexTurn(run, nodeId, sessionId, since, node.completedTurnIds ?? [])
      const current = run.state.nodes[nodeId]
      // The node may have moved on while we waited; never apply to a different attempt.
      if (!current || current.state !== 'running' || current.attemptId !== attemptId || run.state.finished) return
      if (!turn) {
        record(run, 'held', `Codex signalled completion but ${why === 'rollout records no turn completed since the brief' ? 'its rollout records no turn completed since the brief' : why}; waiting for the assigned turn. Notify text: ${(lastMessage ?? '').slice(0, 160)}`, nodeId)
        current.heldAt ??= Date.now()
        persist(run)
        logger.warn(`[${run.state.runId}] held unconfirmed codex completion for ${nodeId} (${sessionId}): ${why}`)
        // 269: no later notify may come for the real completion; re-check on a bounded schedule.
        armReconfirm(run, nodeId, sessionId, attemptId)
        return
      }
      await applyCodexTurn(run, nodeId, turn)
    })()
  }
}


/** Record an agent's report on a run that is not scheduling. Codex text is only
 *  recorded when its rollout confirms a completed turn, same rule as live runs. */
async function observeOnly(run: ActiveRun, nodeId: string, sessionId: string, notifyText?: string): Promise<void> {
  const node = run.state.nodes[nodeId]
  if (!node) return
  let text = notifyText
  if (run.graph.nodes[nodeId]?.agent === 'codex') {
    const { turn } = await confirmCodexTurn(run, nodeId, sessionId, node.reportAt ?? node.briefedAt ?? 0, node.completedTurnIds ?? [])
    if (!turn) return
    node.completedTurnIds = [...(node.completedTurnIds ?? []), turn.turnId].slice(-50)
    node.stoppedTurn = { turnId: turn.turnId, attemptId: node.attemptId }
    text = turn.lastAgentMessage
  }
  if (text) {
    node.latestReport = text.slice(-4000)
    node.reportAt = Date.now()
    record(run, 'report', text, nodeId)
  }
  // 446 r2 (2): a node of a failed run that was still running has now ended its turn; the last one frees the slot.
  if (stillRunningAfterFail(run, node)) { endAfterRun(run, nodeId, 'its Stop arrived'); return }
  persist(run)
}

// ── 446: turns whose Stop never reached the run ──────────────────────────────
//
// A node advances on its pane's Stop hook (onAgentStopped). On 17 Oct a scheduled capture node ended its turn with a
// DELIVERED line and the hook never reached the run (no `report` event), so it read `running` until the reaper's
// 60 min; and a turn that ends on an API error ("Login expired", "computer went to sleep") fires Claude's StopFailure
// INSTEAD of Stop, which only account auto-switch heard. The transcript records both turns as ended. These read it.

/** 1a: how long after a turn's final message the backstop waits for its Stop hook before applying the transcript. */
export const TURN_BACKSTOP = { graceMs: 120_000 }

/** 3a: what a turn that ended on an API error means for its node. `other` (a usage limit, a bad request) is recorded
 *  and left to account auto-switch and the run's time limit. */
export type TurnFailureKind = 'auth' | 'transient' | 'other'
export function classifyTurnFailure(errorClass: string): TurnFailureKind {
  if (/auth|login|unauthori[sz]ed|credential|oauth|forbidden/i.test(errorClass)) return 'auth'
  if (/connect|network|timeout|timed[ _-]?out|sleep|abort|socket|econn|server_error|overload|unknown/i.test(errorClass)) return 'transient'
  return 'other'
}

/** 3b: Claude's own error banner as a turn's whole final message (no StopFailure reached us), or null. */
export function errorBannerOf(text: string | null | undefined): { kind: TurnFailureKind; detail: string } | null {
  const t = (text ?? '').trim()
  if (/^Login expired\b/.test(t)) return { kind: 'auth', detail: t.slice(0, 200) }
  if (/^API Error:/.test(t)) return { kind: /\b(401|403|authenticat|oauth|login|credential)/i.test(t) ? 'auth' : 'transient', detail: t.slice(0, 200) }
  return null
}

/** The running Claude node a hook from this PTY session belongs to (the same match as onAgentStopped). */
function runningNodeOf(sessionId: string): { run: ActiveRun; nodeId: string } | null {
  const paneOfSession = tabStore.findPaneBySessionId?.(sessionId)?.leaf.id
  for (const run of runs.values()) {
    if (run.state.finished || run.interrupted) continue
    const nodeId = Object.keys(run.state.nodes).find((id) => {
      const n = run.state.nodes[id]
      return !!n.paneId && (n.sessionId === sessionId || (!!paneOfSession && n.paneId === paneOfSession))
    })
    if (!nodeId || run.state.nodes[nodeId].state !== 'running' || run.graph.nodes[nodeId]?.agent === 'codex') continue
    return { run, nodeId }
  }
  return null
}

/** r2 (1): the Claude conversation a node's pane holds now (its leaf's, else the one Workspace assigned the PTY). */
function conversationOfPane(node: { paneId?: string }, sessionId?: string): string | undefined {
  const leaf = (sessionId ? tabStore.findPaneBySessionId?.(sessionId)?.leaf : undefined) ?? (node.paneId ? tabStore.findPaneById?.(node.paneId)?.leaf : undefined)
  return (leaf as { claudeSessionId?: string } | undefined)?.claudeSessionId ?? (sessionId ? ptyManager.getAssignedClaudeSessionId?.(sessionId) ?? undefined : undefined)
}

/** r2 (2): a node that was still running when its run FAILED and whose turn has not ended since. Such a node keeps the
 *  failed run's schedule slot (it may be mid-edit); once none is left, the slot is free. */
function stillRunningAfterFail(run: ActiveRun, node: ActiveRun['state']['nodes'][string]): boolean {
  return run.state.finished?.reason === 'failed' && node.state === 'running' && !node.endedAfterRunAt
}

/** The Claude node of a failed run, still running, that a hook from this PTY session belongs to. */
function stillRunningAfterFailOf(sessionId: string): { run: ActiveRun; nodeId: string } | null {
  const paneOfSession = tabStore.findPaneBySessionId?.(sessionId)?.leaf.id
  for (const run of runs.values()) {
    if (run.state.finished?.reason !== 'failed' || run.interrupted) continue
    const nodeId = Object.keys(run.state.nodes).find((id) => {
      const n = run.state.nodes[id]
      return !!n.paneId && (n.sessionId === sessionId || (!!paneOfSession && n.paneId === paneOfSession)) && stillRunningAfterFail(run, n)
    })
    if (nodeId && run.graph.nodes[nodeId]?.agent !== 'codex') return { run, nodeId }
  }
  return null
}

/** r2 (2): that node's turn ended (its Stop, the transcript, its pane gone, the reaper). Recorded, never judged; the last
 *  one to end frees the failed run's schedule slot. */
function endAfterRun(run: ActiveRun, nodeId: string, why: string): void {
  const node = run.state.nodes[nodeId]
  if (!node || !stillRunningAfterFail(run, node)) return
  run.state.nodes[nodeId] = { ...node, endedAfterRunAt: Date.now() }
  record(run, 'node-ended', `${nodeId} ended after its run failed (${why}); recorded, not judged.`, nodeId)
  if (!Object.values(run.state.nodes).some((n) => stillRunningAfterFail(run, n))) {
    record(run, 'run-settled', 'No node of this failed run is still running; its schedule slot is free.')
  }
  persist(run)
}

/**
 * 3a: Claude's StopFailure for a pane (api-server's /api/accounts/stop-failure, after its own-session check). A
 * graph node's turn that ended on an API error is not left `running`: a login failure fails the node and its run at
 * once; a connection or sleep failure is retried once when the Mac is awake, then fails. True when it was a node's.
 * r2 (3): the hook does not say which turn failed, so the pane's transcript is read for it (see applyTurnFailure).
 */
export async function onAgentFailed(sessionId: string, errorClass: string): Promise<boolean> {
  if (!FEATURES.agentGraphs) return false
  const after = stillRunningAfterFailOf(sessionId)
  if (after) { endAfterRun(after.run, after.nodeId, `its turn ended on an API error: ${errorClass}`); return true }
  const found = runningNodeOf(sessionId)
  if (!found) return false
  const { run, nodeId } = found
  const attemptId = run.state.nodes[nodeId].attemptId
  const read = await readAttemptTurn(run, nodeId)
  // r3 (2): the pane, its session, its conversation or the attempt changed during the read: this hook belongs to what
  // was there before. Nothing is applied to the replacement and nothing is recorded.
  if (read.kind === 'stale') {
    logger.info(`[${run.state.runId}] ${nodeId}: a StopFailure (${errorClass}) arrived for what the pane held before; discarded`)
    return true
  }
  const current = run.state.nodes[nodeId]
  if (current?.state !== 'running' || current.attemptId !== attemptId || run.state.finished || run.interrupted) return true
  await applyTurnFailure(run, nodeId, classifyTurnFailure(errorClass), errorClass, 'StopFailure hook', failedTurnStart(read))
  return true
}

/** r2 (3): is this report the failure already recorded? While the retry is due, any report is (no new turn of ours has
 *  started). After it, only a turn started at or after the retry was typed is new; a report the transcript cannot place
 *  (r3: no evidence its latest turn is the failed one) is left to the backstop, which places it when that turn ends. */
function sameFailedTurn(prior: NonNullable<ActiveRun['state']['nodes'][string]['turnFailure']>, turnStartedAt: number | undefined): boolean {
  if (prior.retryDue) return true
  if (!prior.retried) return false
  if (turnStartedAt == null) return true
  if (prior.turnStartedAt != null && turnStartedAt === prior.turnStartedAt) return true
  return prior.retryAt != null && turnStartedAt < prior.retryAt
}

async function applyTurnFailure(run: ActiveRun, nodeId: string, kind: TurnFailureKind, detail: string, via: string, turnStartedAt?: number): Promise<void> {
  const node = run.state.nodes[nodeId]
  const prior = node.turnFailure && node.turnFailure.attemptId === node.attemptId ? node.turnFailure : undefined
  if (prior && sameFailedTurn(prior, turnStartedAt)) {
    logger.info(`[${run.state.runId}] ${nodeId}: ${via} reported the failed turn already recorded (${detail}); counted once`)
    return
  }
  record(run, 'turn-failed', `The turn ended on an API error (${via}): ${detail}`, nodeId)
  if (kind === 'other') { persist(run); return }
  const now = Date.now()
  if (kind === 'transient' && !prior?.retried) {
    run.state.nodes[nodeId] = { ...node, turnFailure: { at: now, kind, detail, retryDue: true, attemptId: node.attemptId, turnStartedAt }, undelivered: { at: now, reason: `the turn was cut off (${detail})` } }
    record(run, 'retry-due', 'A connection or sleep failure: retried once, as soon as the Mac is awake.', nodeId)
    persist(run)
    await retryTurnIfAwake(run, nodeId)
    return
  }
  failNodeForTurn(run, nodeId, kind, detail, turnStartedAt)
}

/** 3a: the one retry of a transient failure, typed only while the Mac is awake (a dark wake would fail it again). */
async function retryTurnIfAwake(run: ActiveRun, nodeId: string): Promise<void> {
  const node = run.state.nodes[nodeId]
  if (!node?.turnFailure?.retryDue || run.state.finished || run.interrupted) return
  const last = sleepSpans().at(-1)
  if (last && last.resumeAt === null) return // asleep: the scheduler's next awake tick retries
  // r2 (3): stamped before typing, so the retry's own turn starts at or after it.
  run.state.nodes[nodeId] = { ...node, turnFailure: { ...node.turnFailure, retryDue: false, retried: true, retryAt: Date.now() } }
  record(run, 'retry', `Retrying the turn once: ${node.turnFailure.detail}`, nodeId)
  persist(run)
  await resumeRun(run.state.runId, { apply: true, nodes: [nodeId] })
}

/** 3a: a node whose turn cannot succeed fails, and so does its run: the slot frees and the founder and the run's owner
 *  are told once (a graph failure notice, routed as the abandoned one is). */
function failNodeForTurn(run: ActiveRun, nodeId: string, kind: 'auth' | 'transient', detail: string, turnStartedAt?: number): void {
  const node = run.state.nodes[nodeId]
  // 511: a spread node runs on its pane's own account, not the run's.
  const account = run.graph.nodes[nodeId]?.account ?? (node?.sessionId ? tabStore.findPaneBySessionId(node.sessionId)?.leaf.accountProfileId : undefined) ?? run.account ?? effectiveDefaultId()
  const reason = kind === 'auth'
    ? `the login of Claude account ${account} has expired (${detail}); sign it in again in Settings → Accounts`
    : `its turn failed twice on a connection or sleep error (${detail})`
  const now = Date.now()
  run.state.nodes[nodeId] = { ...node, state: 'failed', lastVerdict: reason, undelivered: undefined,
    turnFailure: { at: now, kind, detail, retried: node.turnFailure?.retried, retryAt: node.turnFailure?.retryAt, attemptId: node.attemptId, turnStartedAt } }
  run.state.finished = { ok: false, at: now, reason: 'failed' }
  // r2 (2): a sibling still running keeps the slot until its turn ends.
  const running = Object.entries(run.state.nodes).filter(([, n]) => stillRunningAfterFail(run, n)).map(([id]) => id)
  record(run, 'node-failed', `${nodeId} failed: ${reason}. The run is over; ${running.length ? `its schedule slot frees when ${running.join(', ')} ${running.length === 1 ? 'ends' : 'end'}` : 'its schedule slot is free'}.`, nodeId)
  persist(run)
  publishSupervisorOutcome(run)
  settleLedger(run)
  pushToast({ agentNotice: { scope: 'graph', runId: run.state.runId, kind: 'failure', incidentId: `graph:${run.state.runId}:${nodeId}:turn-failed` },
    severity: 'error', title: `Graph "${run.graph.name}": ${nodeId} failed`, detail: reason, ttlMs: 0 })
  logger.warn(`[${run.state.runId}] ${nodeId} failed: ${reason}`)
}

/**
 * 1a + 3b, on the scheduler's minute tick: a running Claude node whose pane's transcript ENDED a turn of this attempt,
 * at least TURN_BACKSTOP.graceMs ago, with no Stop seen for it, is applied from the transcript: once per turn, through
 * the same completion path a Stop takes (DELIVERED or fresh outputs complete; NOT DELIVERED holds; a question waits).
 * A turn whose whole final message is Claude's error banner is a failure (3a). Also retries a transient failure that
 * was due while the Mac slept. Never a turn older than the attempt's brief.
 */
export async function reconcileEndedTurns(now = Date.now()): Promise<string[]> {
  if (!FEATURES.agentGraphs) return []
  const applied: string[] = []
  for (const run of [...runs.values()]) {
    if (run.interrupted) continue
    if (run.state.finished) { if (run.state.finished.reason === 'failed') await settleFailedRun(run, now); continue }
    for (const [nodeId, node] of Object.entries(run.state.nodes)) {
      if (node.state !== 'running' || !node.paneId || !node.briefedAt || run.graph.nodes[nodeId]?.agent === 'codex') continue
      if (node.turnFailure?.retryDue) { await retryTurnIfAwake(run, nodeId); continue }
      const msg = await endedTurnOf(run, nodeId, now)
      if (!msg) continue
      const current = run.state.nodes[nodeId]
      if (current.state !== 'running' || run.state.finished || run.interrupted) continue
      // Applied already, or its Stop arrived (a report or a hold at or after the turn's final message).
      if ((current.backstopTurnAt ?? 0) >= msg.timestamp || (current.reportAt ?? 0) >= msg.timestamp || (current.undelivered?.at ?? 0) >= msg.timestamp) continue
      run.state.nodes[nodeId] = { ...current, backstopTurnAt: msg.timestamp }
      const text = msg.text ?? ''
      const banner = errorBannerOf(text)
      // r2 (3): its StopFailure already recorded this failed turn: nothing more to apply.
      const prior = current.turnFailure?.attemptId === current.attemptId ? current.turnFailure : undefined
      if (banner && prior && sameFailedTurn(prior, msg.turnStartedAt)) {
        run.state.nodes[nodeId] = { ...current, backstopTurnAt: msg.timestamp }
        persist(run)
        continue
      }
      record(run, 'stop-missing', `The transcript ended this attempt's turn at ${new Date(msg.timestamp).toISOString()} and no Stop hook reached the run within ${Math.round(TURN_BACKSTOP.graceMs / 1000)} s; applied from the transcript.`, nodeId)
      applied.push(`${run.state.runId}:${nodeId}`)
      if (banner) { await applyTurnFailure(run, nodeId, banner.kind, banner.detail, 'transcript', msg.turnStartedAt); continue }
      if (text) {
        run.state.nodes[nodeId] = { ...run.state.nodes[nodeId], latestReport: text.slice(-4000), reportAt: now }
        record(run, 'report', text, nodeId)
      }
      persist(run)
      if (finalMessageAsksQuestion(text)) continue
      await completeNode(run, nodeId, text)
    }
  }
  return applied
}

type EndedTurn = { text?: string; timestamp: number; turnStartedAt: number }
/** What a read of the attempt's transcript gave: `stale` when the pane, its PTY session, its conversation or the attempt
 *  (its brief) changed while it was read, or the reader answered for another conversation (the read is discarded, never
 *  applied to the replacement); `none` when there was nothing to read; else the latest turn. */
type AttemptTurnRead = { kind: 'stale' } | { kind: 'none' } | { kind: 'turn'; turn: EndedTurn & { turnEnded: boolean; fromCurrentTurn: boolean | null } }

/** r2 (1), r3 (2): the latest turn in the conversation this attempt was briefed in. The identity captured before the
 *  awaited read is checked again after it, whether the read succeeded or not. */
async function readAttemptTurn(run: ActiveRun, nodeId: string): Promise<AttemptTurnRead> {
  const node = run.state.nodes[nodeId]
  if (!node?.paneId) return { kind: 'none' }
  const pane = (): { claudeSessionId?: string; cwd?: string } | undefined => tabStore.findPaneById?.(node.paneId!)?.leaf as never
  const leaf = pane()
  const conversation = leaf?.claudeSessionId
  if (!conversation || (node.briefConversationId && node.briefConversationId !== conversation)) return { kind: 'none' }
  const { attemptId, briefedAt, sessionId, paneId } = node
  let msg: Awaited<ReturnType<typeof readAgentLastMessage>> | null = null
  try { msg = await readAgentLastMessage({ paneKind: 'claude', claudeSessionId: conversation, cwd: leaf?.cwd ?? nodeCwdOf(run, nodeId) }) } catch { /* unreadable: checked below */ }
  const now = run.state.nodes[nodeId]
  if (!now || now.attemptId !== attemptId || now.briefedAt !== briefedAt || now.sessionId !== sessionId || now.paneId !== paneId) return { kind: 'stale' }
  if (pane()?.claudeSessionId !== conversation || (msg?.conversationId != null && msg.conversationId !== conversation)) return { kind: 'stale' }
  if (!msg?.found || msg.timestamp == null || msg.turnStartedAt == null) return { kind: 'none' }
  return { kind: 'turn', turn: { text: msg.text ?? undefined, timestamp: msg.timestamp, turnStartedAt: msg.turnStartedAt, turnEnded: msg.turnEnded === true, fromCurrentTurn: msg.fromCurrentTurn ?? null } }
}

/** r3 (1): the start of the turn a StopFailure reports, only with evidence that the transcript's latest turn is that
 *  failed turn: it ended, its last text answers it, and that text is Claude's error banner. Otherwise (the retry's
 *  prompt is in but not answered, its text is an earlier turn's, it ended normally) the hook is not attributed. */
function failedTurnStart(read: AttemptTurnRead): number | undefined {
  if (read.kind !== 'turn') return undefined
  const t = read.turn
  return t.turnEnded && t.fromCurrentTurn === true && errorBannerOf(t.text) ? t.turnStartedAt : undefined
}

/** 1a, r2 (1): a turn of THIS attempt (started at or after its brief, in its conversation) that ended at least
 *  TURN_BACKSTOP.graceMs ago, or null. */
async function endedTurnOf(run: ActiveRun, nodeId: string, now: number): Promise<EndedTurn | null> {
  const briefedAt = run.state.nodes[nodeId]?.briefedAt
  if (!briefedAt) return null
  const read = await readAttemptTurn(run, nodeId)
  if (read.kind !== 'turn') return null
  const turn = read.turn
  if (!turn.turnEnded || turn.fromCurrentTurn === false) return null
  if (turn.turnStartedAt < briefedAt || now - turn.timestamp < TURN_BACKSTOP.graceMs) return null
  return turn
}

/** r2 (2), on the tick: a failed run's nodes still running end when their pane is gone or their transcript ended the
 *  turn (recorded as observed, never judged), so a dead or finished sibling never keeps the slot. */
async function settleFailedRun(run: ActiveRun, now: number): Promise<void> {
  for (const [nodeId, node] of Object.entries(run.state.nodes)) {
    if (!stillRunningAfterFail(run, node)) continue
    if (!node.paneId || !tabStore.findPaneById?.(node.paneId)) { endAfterRun(run, nodeId, 'its pane is gone'); continue }
    if (run.graph.nodes[nodeId]?.agent === 'codex') continue
    const turn = await endedTurnOf(run, nodeId, now)
    if (!turn || !stillRunningAfterFail(run, run.state.nodes[nodeId])) continue
    if (turn.text && (run.state.nodes[nodeId].reportAt ?? 0) < turn.timestamp) {
      run.state.nodes[nodeId] = { ...run.state.nodes[nodeId], latestReport: turn.text.slice(-4000), reportAt: now }
      record(run, 'report', turn.text, nodeId)
    }
    endAfterRun(run, nodeId, 'its transcript ended the turn')
  }
}

/** 1b: the Stop handler judged a hook for this pane foreign and moved nothing. If the pane is a running graph node, the
 *  run records it, so a dropped completion shows in graph.status and not only in the app log. */
export function noteStopSuppressed(sessionId: string, why: string): void {
  if (!FEATURES.agentGraphs) return
  const found = runningNodeOf(sessionId)
  if (!found) return
  record(found.run, 'stop-suppressed', `A Stop hook for this node's pane was not applied: ${why}. If the turn did end, the transcript backstop applies it.`, found.nodeId)
  persist(found.run)
}

/** Output-recency hold for hooks that cannot carry origin identity. */
function holdIfSilentSinceBrief(run: ActiveRun, node: RunState['nodes'][string], sessionId: string): boolean {
  const briefedAt = node.briefedAt
  if (!briefedAt) return false
  const live = ptyManager.listSessions?.().find((x) => x.id === sessionId)
  if (live && live.lastOutputAt <= briefedAt) {
    logger.info(`[${run.state.runId}] held an ambiguous stop hook for ${sessionId}: no output since its brief`)
    return true
  }
  return false
}

/** Resolve identities, then hand the completion to the engine. */
async function completeNode(run: ActiveRun, nodeId: string, lastMessage?: string): Promise<void> {
  const node = run.state.nodes[nodeId]
  if (!node?.paneId) return
  const def = run.graph.nodes[nodeId]
  const cwdForNode = def ? nodeCwdOf(run, nodeId) : run.root
  const isProducer = !def?.verifies
  if (isProducer) {
    // WS-022: an ended turn only completes a producer when it DELIVERED.
    let reading = readDelivery(lastMessage, !!node.deliveryProtocol)
    // 387 r4: "did not start" holds only with no STRUCTURAL delivery evidence. The output files the brief asked for,
    // all present, non-empty and written since this run started, are that evidence: the turn is accepted (unmarked)
    // and the verifier judges it. (A DELIVERED line is the other; readDelivery reads it first.)
    if (!reading.delivered && reading.notStarted && await freshOutputs(cwdForNode, def?.outputs, run.startedAt ?? 0)) {
      record(run, 'not-started-overruled', `The turn reads as not started (${reading.reason}), but every declared output was written during this run (${def!.outputs!.join(', ')}); accepted as delivered for the reviewer to judge.`, nodeId)
      reading = { delivered: true, summary: '', ...(node.deliveryProtocol ? { unmarked: true } : {}) }
    }
    // 518: without a DELIVERED line, the graph's own contract is its declared outputs: written since this attempt's brief.
    // A file left by an earlier run (BirdBite's latest.md, 28 Oct) is not this attempt's delivery.
    if (reading.delivered && reading.unmarked && def?.outputs?.length && !await freshOutputs(cwdForNode, def.outputs, node.briefedAt ?? run.startedAt ?? 0)) {
      reading = { delivered: false, reason: `the turn ended without a DELIVERED line and its declared outputs were not written since its brief (${def.outputs.join(', ')})` }
    }
    const missing = reading.delivered ? await missingOutputs(cwdForNode, def?.outputs) : []
    if (!reading.delivered || missing.length) {
      const reason = !reading.delivered ? reading.reason : `declared outputs missing: ${missing.join(', ')}`
      run.state.nodes[nodeId] = { ...node, undelivered: { at: Date.now(), reason } }
      // 387 (B): a turn that says the agent did not start is a node waiting on an answer, not a delivery. It is recorded
      // as such and told to the run's owner (the agent that launched it, else the project's lead), who can answer the
      // agent in its pane or re-brief it. Told once per attempt.
      const notStarted = !reading.delivered && reading.notStarted === true
      if (notStarted) {
        record(run, 'not-started', `Held — the agent did not start: ${reason}. Nothing is treated as delivered and its reviewer is not started. Answer it in its pane, or re-brief it with workspace.graph.resume.`, nodeId)
        const toldKey = `${run.state.runId}:${nodeId}:${node.attemptId ?? ''}`
        if (!notStartedTold.has(toldKey)) {
          notStartedTold.add(toldKey)
          void tellSender({ event: 'node-not-started', senderSessionId: runOwnerSession(run), text: `${nodeId} in "${run.graph.name}" (run ${run.state.runId}) ended its turn without starting: ${reason}. Its reviewer was not started. Answer it in its pane, or call workspace.graph.resume to re-brief it.` })
        }
      } else
      record(run, 'not-delivered', `Held — not treated as delivery: ${reason}. The node stays running; its reviewer is not started. Resume it with workspace.graph.resume when appropriate.`, nodeId)
      // A hold must be visible, or a forgotten protocol line becomes a silent stall.
      pushToast({ severity: 'info', agentNotice: { scope: 'graph', runId: run.state.runId, kind: 'routine', incidentId: `graph:${run.state.runId}:${nodeId}:not-delivered:${node.attemptId ?? ''}` },
        title: notStarted ? `${run.graph.name}: ${nodeId} did not start` : `${run.graph.name}: ${nodeId} ended a turn without delivering`, detail: reason, ttlMs: 8000 })
      persist(run)
      logger.info(`[${run.state.runId}] ${nodeId} turn ended without delivery: ${reason}`)
      return
    }
    if (reading.delivered && reading.unmarked) record(run, 'delivery-unmarked', 'Turn ended without a DELIVERED line and without signs of unfinished work; accepted as delivered.', nodeId)
    if (node.undelivered) run.state.nodes[nodeId] = { ...node, undelivered: undefined }
  }
  // Only a producer has a candidate; a reviewer finishing carries the target's
  // CURRENT identity so an edit during review invalidates its verdict.
  const candidate = isProducer ? await computeCandidate(cwdForNode) : undefined
  const targetCandidate = isProducer ? undefined : await targetCandidateFor(run, nodeId)
  await advance(run, {
    kind: 'agent-finished',
    paneId: node.paneId,
    lastMessage,
    attemptId: node.attemptId,
    candidate,
    targetCandidate,
  })
}

/**
 * Status payload. Carries the graph's EDGES as well as node state — without
 * them the hub view cannot rank anything and renders every node in one flat
 * column, which is a status list, not a graph.
 */
/** The pane's CURRENT PTY session; a node's recorded one dies with a restart. */
function liveSessionOf(node: { paneId?: string; sessionId?: string }): string {
  return (node.paneId && tabStore.findPaneById?.(node.paneId)?.leaf.sessionId) || node.sessionId || ''
}

/** Status shape of a node's current start issue; the brief text stays out. */
function startIssueView(run: ActiveRun, nodeId: string): { kind: NodeStartIssue['kind']; at: number; reason: string; composer: ComposerState; delivery: BriefDeliveryStatus } | undefined {
  const issue = currentStartIssue(run, nodeId)
  return issue ? { kind: issue.kind, at: issue.at, reason: issue.reason, composer: issue.composer, delivery: issue.delivery } : undefined
}

function startIssuesView(run: ActiveRun): Array<{ node: string } & NonNullable<ReturnType<typeof startIssueView>>> | undefined {
  const list = Object.keys(run.state.nodes).flatMap((id) => {
    const v = startIssueView(run, id)
    return v ? [{ node: id, ...v }] : []
  })
  return list.length ? list : undefined
}

/** Runs by parent run id, for one status read (P2: the per-run `children` filter scanned every run for every run). */
function childrenByParent(): Map<string, ActiveRun[]> {
  const out = new Map<string, ActiveRun[]>()
  for (const run of runs.values()) {
    if (!run.parentRunId) continue
    const list = out.get(run.parentRunId)
    if (list) list.push(run)
    else out.set(run.parentRunId, [run])
  }
  return out
}

function viewOf(run: ActiveRun, agentStates: Record<string, string> = {}, detail = false, children: Map<string, ActiveRun[]> = childrenByParent()) {
  const edges: Record<string, string[]> = {}
  const verifies: Record<string, string> = {}
  for (const [id, node] of Object.entries(run.graph.nodes)) {
    edges[id] = effectiveNeeds(node)
    if (node.verifies) verifies[id] = node.verifies
  }
  return {
    runId: run.state.runId,
    activityCheckedAt: Date.now(),
    graph: run.graph.name,
    graphId: run.graphId, version: run.version, startedAt: run.startedAt, params: run.params, interrupted: run.interrupted, orphanedAt: run.orphanedAt, events: detail ? run.events : undefined,
    supervisorOwner: run.supervisorOwner,
    supervision: detail ? supervisorStore().summaryForRun(run.state.runId) : undefined,
    parentRunId: run.parentRunId, parentNodeId: run.parentNodeId, launchedBy: run.launchedBy, account: run.account,
    children: (children.get(run.state.runId) ?? []).map(child => ({ runId: child.state.runId, graph: child.graph.name, finished: child.state.finished, interrupted: child.interrupted })),
    group: run.state.group,
    root: run.root,
    domainId: run.domainId,
    nodes: Object.fromEntries(Object.entries(run.state.nodes).map(([id, node]) => {
      // One pane lookup per node (P2: it was three, each a store scan for a pane that is gone).
      const liveSessionId = liveSessionOf(node)
      return [id, {
        ...node, agent: run.graph.nodes[id].agent, brief: run.graph.nodes[id].brief,
        cwd: nodeCwdOf(run, id), gate: run.graph.nodes[id].gate,
        agentState: !run.interrupted && node.state === 'running' && node.sessionId ? agentStates[liveSessionId] : undefined,
        // WS-003: what the agent in this pane is ACTUALLY doing, independent of
        // the graph's view of the node. On a stopped run a node can read
        // awaiting-verify while its agent is still working; the two must not be
        // collapsed into one field.
        liveSessionId,
        liveAgentState: agentStates[liveSessionId],
        startIssue: startIssueView(run, id),
      }]
    })) ,
    // Compact: only present when a node's current attempt has not verifiably started.
    startIssues: startIssuesView(run),
    edges,
    verifies,
    finished: run.state.finished,
    requirements: run.state.requirements,
  }
}

/** Workspace Health's compact view of every run: node timing only, no prompts
 *  or transcripts (the full status payload is ~35k chars per run, D21). */
export function runHealthSnapshot(): import('../workspace-health/invariants').HealthRun[] {
  return [...runs.values()].map((run) => ({
    runId: run.state.runId,
    graph: run.graph.name,
    projectId: run.domainId,
    startedAt: run.startedAt ?? null,
    finished: !!run.state.finished,
    interrupted: !!run.interrupted,
    lastEventAt: run.events?.length ? run.events[run.events.length - 1].at : run.startedAt ?? null,
    nodes: Object.entries(run.state.nodes).map(([nodeId, n]) => ({
      nodeId, state: n.state, paneId: n.paneId, sessionId: liveSessionOf(n) || undefined,
      verifies: run.graph.nodes[nodeId]?.verifies, briefedAt: n.briefedAt, resumedAt: n.resumedAt, undelivered: n.undelivered,
    })),
  }))
}

/** Every restored run the restart-resume service looks at: which are paused
 *  by the restart, and which came from a schedule (those resume on their own
 *  by default; a human- or agent-started run waits for a Continue). */
export function listRunsForRestore(): Array<{ runId: string; graph: string; projectId: string | null; scheduled: boolean; interrupted: boolean; finished: boolean; running: string[] }> {
  return [...runs.values()].map((run) => ({
    runId: run.state.runId,
    graph: run.graph.name,
    projectId: run.domainId,
    scheduled: !!run.graph.schedule && !run.launchedBy && !run.parentRunId,
    interrupted: !!run.interrupted,
    finished: !!run.state.finished,
    running: Object.entries(run.state.nodes).filter(([, n]) => n.state === 'running' || n.state === 'awaiting-verify').map(([id]) => id),
  }))
}

/** Boot recovery's second half: after sessions are remapped, a run nothing
 *  will drive is marked interrupted again — durably — instead of staying
 *  "in flight" forever. Re-checked here: every running node was briefed (or
 *  resumed) by an earlier process, none is working, none has a resume in its
 *  inbox. Returns the reason when it marked the run, else null. */
export function markOrphanedRun(runId: string): string | null {
  const run = runs.get(runId)
  if (!run || run.state.finished || run.interrupted) return null
  const states = ptyManager.getAgentStates() as Record<string, string>
  const inFlight = Object.entries(run.state.nodes).filter(([, n]) => n.state === 'running' || n.state === 'awaiting-verify')
  const running = inFlight.filter(([, n]) => n.state === 'running')
  if (!inFlight.length || !running.length) return null
  for (const [nodeId, n] of running) {
    if (resumeInFlight.has(`${runId}:${nodeId}`)) return null
    if (Math.max(n.briefedAt ?? 0, n.resumedAt ?? 0) >= processStartedAt) return null
    const sid = liveSessionOf(n)
    if (sid && STARTED_STATES.has(states[sid])) return null
  }
  const reason = `orphaned at restart: ${running.map(([id]) => id).join(', ')} ${running.length === 1 ? 'was' : 'were'} briefed before ${new Date(processStartedAt).toLocaleTimeString()} and nothing will continue ${running.length === 1 ? 'it' : 'them'}; recover and resume by hand, or archive`
  run.interrupted = true
  run.orphanedAt = Date.now()
  record(run, 'orphaned', reason)
  persist(run)
  logger.info(`[${runId}] ${reason}`)
  return reason
}

/** 516 C: one bounded release pass of the node panes of runs that are over without completing, whoever started them
 *  (stale-run-cleanup.ts `runOverRunRelease`). Lazy for the same import cycle as the scheduled cleanup below. */
let overRelease: Promise<unknown> | null = null
export function releaseOverRunPanes(): Promise<unknown> {
  if (overRelease) return overRelease
  overRelease = import('./stale-run-cleanup')
    .then(m => m.runOverRunRelease())
    .finally(() => { overRelease = null })
  return overRelease
}

/** One bounded completion pass, also used for residue dry runs. Lazy to keep
 * the existing GC/runner dependency cycle out of module initialization. */
let scheduledCleanup: Promise<unknown> | null = null
export function cleanupScheduledRunPanes(dryRun = true): Promise<unknown> {
  if (scheduledCleanup) return scheduledCleanup
  scheduledCleanup = import('./scheduled-pane-lifecycle-host')
    .then(m => m.runScheduledPaneCleanup({ dryRun }))
    .finally(() => { scheduledCleanup = null })
  return scheduledCleanup
}

/**
 * 561a: unfinished orphaned runs of a scheduled graph that no longer own its slot but
 * whose node panes are still LIVE — present, not archived, with a running PTY. While any exists the scheduler skips the
 * tick instead of starting a run beside them: that is how panes piled up (one abandoned hourly brief per hour, each
 * holding its pane). Completed runs are not counted: the completed-run cleanup retires their panes. Released panes
 * leave through the archive policy. Finished runs never hold a schedule, whatever their panes do.
 */
export function scheduledRunPaneHolders(root: string, graphId: string): Array<{ runId: string; paneIds: string[] }> {
  const path = resolve(root, '.hormesis', 'graphs', graphId.endsWith('.json') ? graphId : `${graphId}.json`)
  const live = (paneId: string): boolean => {
    const leaf = tabStore.findPaneById?.(paneId)?.leaf as { sessionId?: string; archived?: unknown } | undefined
    return !!leaf && !leaf.archived && !!leaf.sessionId && !!ptyManager.getSession?.(leaf.sessionId)
  }
  return [...runs.values()]
    .filter(run => resolve(run.root) === resolve(root) && run.graphId === path
      && !run.state.finished && !!run.orphanedAt)
    .map(run => ({ runId: run.state.runId, paneIds: [...new Set(Object.values(run.state.nodes).flatMap(n => n.paneId && live(n.paneId) ? [n.paneId] : []))] }))
    .filter(h => h.paneIds.length > 0)
}

/** 310 r2 (F1): how the archive policy judges a pane right now — its keeps (pane-archive-host.evaluatePanes, agent rules). */
export type ArchiveKeepEvaluator = (paneIds: string[]) => Promise<Array<{ paneId: string; keeps: Array<{ code: string; detail: string }> }>>
const liveArchiveEvaluator: ArchiveKeepEvaluator = async (paneIds) => (await import('../pane-archive-host')).evaluatePanes(paneIds, 'agent')
const liveWillArchive = async (): Promise<boolean> => (await import('../pane-archive-host')).archivePassWillRun()

/**
 * 310 r2 (F1, PM ruling option i): only the leftover panes the archive policy could still archive count as holders.
 * Every keep code is hard except `recent-activity` (shared/pane-archive.ts), so a pane whose only keep is that idle
 * floor will be archived and is worth waiting for; a pinned, perma, kept-alive, visible or otherwise hard-kept leftover
 * never will be, and never blocks its graph's schedule. An evaluation that fails counts every pane (no new run beside
 * panes it could not judge); the scheduler's Health finding (two skipped ticks) names it.
 * 446 (2b): "will be archived" also needs an automatic pass that will run (`willArchive`: auto-archive on, or terminal or
 * memory pressure). Without one an idle leftover stays until a human acts, and holding the schedule for it held it
 * indefinitely. A custom evaluator without `willArchive` keeps the earlier assumption (a pass will run).
 */
export async function scheduledRunArchivableHolders(root: string, graphId: string, evaluate: ArchiveKeepEvaluator = liveArchiveEvaluator,
  willArchive: () => Promise<boolean> = evaluate === liveArchiveEvaluator ? liveWillArchive : async () => true): Promise<Array<{ runId: string; paneIds: string[] }>> {
  const holders = scheduledRunPaneHolders(root, graphId)
  if (!holders.length) return holders
  let judged: Awaited<ReturnType<ArchiveKeepEvaluator>>
  try { judged = await evaluate([...new Set(holders.flatMap(h => h.paneIds))]) } catch (err) {
    logger.warn(`scheduled leftover panes of "${graphId}" could not be judged by the archive policy: ${err}`)
    return holders
  }
  const passWillRun = await willArchive().catch(() => true)
  if (!passWillRun) return []
  const archivable = new Set(judged.filter(j => j.keeps.every(k => k.code === 'recent-activity')).map(j => j.paneId))
  return holders.map(h => ({ ...h, paneIds: h.paneIds.filter(p => archivable.has(p)) })).filter(h => h.paneIds.length > 0)
}

/** Restored ownership, independent of scheduler memory and last-fired stamps.
 * Unknown/corrupt history cannot establish that a new run would not overlap. */
export function scheduledRunOccupants(root: string, graphId: string): string[] {
  if (unreadableRunHistory.size) throw new Error(`scheduled dispatch held: unreadable run history (${[...unreadableRunHistory].join(', ')})`)
  const path = resolve(root, '.hormesis', 'graphs', graphId.endsWith('.json') ? graphId : `${graphId}.json`)
  // 561a: finishing releases the schedule, independently of pane lifetime or residual node states.
  return [...runs.values()].filter(run => resolve(run.root) === resolve(root) && run.graphId === path
    && !run.orphanedAt && !run.state.finished)
    .map(run => run.state.runId)
}

export function getRunStatus(runId?: string): unknown {
  const agentStates = ptyManager.getAgentStates()
  if (runId) {
    const run = runs.get(runId)
    return run ? viewOf(run, agentStates, true) : null
  }
  const children = childrenByParent()
  return [...runs.values()].map(run => viewOf(run, agentStates, false, children))
}

/** Stop scheduling. Panes are deliberately LEFT RUNNING — an agent mid-edit
 *  should not be killed by a control-plane decision; the human closes them. */

/**
 * Has this reviewer pane been given a new turn since `since`?
 *
 * DURABLE evidence first. Deploying a fix needs an app restart, and in-memory
 * PTY activity does not survive one — a signal based only on it would read a
 * manually re-briefed reviewer as idle after the restart, and recovery would
 * re-brief it on top of the review it is already doing.
 *   Claude pane: a user turn with text in its transcript after `since`.
 *   Codex pane:  a task_started in its rollout after `since`.
 *   Otherwise:   agent-attributed PTY output after `since` (live session only).
 */
async function reviewerEngagedSince(paneId: string | undefined, sessionId: string | undefined, since: number): Promise<{ engaged: boolean; evidence: string }> {
  const leaf = paneId ? tabStore.findPaneById(paneId)?.leaf : sessionId ? tabStore.findPaneBySessionId(sessionId)?.leaf : undefined
  const scan = async (path: string, match: (d: any) => boolean): Promise<string | undefined> => {
    const { open } = await import('fs/promises')
    const fh = await open(path, 'r')
    try {
      const size = (await fh.stat()).size
      const start = Math.max(0, size - 8 * 1024 * 1024)
      const buf = Buffer.alloc(size - start)
      await fh.read(buf, 0, buf.length, start)
      const lines = buf.toString('utf8').split('\n')
      if (start > 0) lines.shift()
      for (const line of lines) {
        let d: any
        try { d = JSON.parse(line) } catch { continue }
        const at = Date.parse(d?.timestamp)
        if (Number.isFinite(at) && at > since && match(d)) return new Date(at).toISOString()
      }
      return undefined
    } finally {
      await fh.close()
    }
  }
  try {
    if (leaf?.claudeSessionId) {
      const { resolveConversationPath } = await import('../conversation-tail')
      const path = await resolveConversationPath({ sessionId: leaf.claudeSessionId, cwd: leaf.cwd })
      if (path) {
        const hit = await scan(path, (d) => {
          if (d?.type !== 'user') return false
          const c = d.message?.content
          if (typeof c === 'string') return c.trim().length > 0
          return Array.isArray(c) && c.some((x: any) => x?.type === 'text' && String(x.text ?? '').trim())
        })
        if (hit) return { engaged: true, evidence: `transcript user turn at ${hit}` }
        return { engaged: false, evidence: 'transcript has no user turn since' }
      }
    }
    if (leaf?.codexSessionId) {
      const { resolveCodexRolloutPath } = await import('../codex-discovery')
      const path = resolveCodexRolloutPath(leaf.codexRolloutPath, leaf.codexSessionId)
      if (path) {
        const hit = await scan(path, (d) => d?.payload?.type === 'task_started')
        if (hit) return { engaged: true, evidence: `rollout turn started at ${hit}` }
        return { engaged: false, evidence: 'rollout has no turn started since' }
      }
    }
  } catch {
    /* fall through to the live signal */
  }
  const live = sessionId ? ptyManager.listSessions?.().find((x) => x.id === sessionId) : undefined
  if (live && (live.lastAgentOutputAt ?? 0) > since) return { engaged: true, evidence: 'live agent output since (not durable)' }
  return { engaged: false, evidence: 'no durable or live evidence of a new turn' }
}

/**
 * The reviewer's turn since `since`, and whether it has ENDED.
 *
 * Adoption used to ask only whether a review had started. A review that started
 * and already finished while scheduling was stopped then got adopted as
 * "running" and waited for a stop event that had already been sent — a silent,
 * permanent stall, with the real verdict never applied.
 *   Claude: the last text user turn after `since`; ended when the last assistant
 *           record after it has stop_reason end_turn. Its text is the final message.
 *   Codex:  the last task_started after `since`; ended when the rollout records
 *           task_complete for that turn id.
 * Anything unreadable or ambiguous reads as still running — adoption without
 * completion is a stall a human can see, never an invented verdict.
 */
export interface ReviewTurn {
  state: 'running' | 'ended'
  startedAt: number
  endedAt?: number
  finalMessage?: string
  evidence: string
}

async function readTail(path: string, bytes = 8 * 1024 * 1024): Promise<any[]> {
  const { open } = await import('fs/promises')
  const fh = await open(path, 'r')
  try {
    const size = (await fh.stat()).size
    const start = Math.max(0, size - bytes)
    const buf = Buffer.alloc(size - start)
    await fh.read(buf, 0, buf.length, start)
    const lines = buf.toString('utf8').split('\n')
    if (start > 0) lines.shift()
    const out: any[] = []
    for (const line of lines) {
      try { out.push(JSON.parse(line)) } catch { /* partial or blank */ }
    }
    return out
  } finally {
    await fh.close()
  }
}

const textOf = (content: unknown): string =>
  typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content.filter((x: any) => x?.type === 'text').map((x: any) => String(x.text ?? '')).join('\n')
      : ''

async function reviewTurnSince(paneId: string | undefined, sessionId: string | undefined, since: number): Promise<ReviewTurn | undefined> {
  const leaf = paneId ? tabStore.findPaneById(paneId)?.leaf : sessionId ? tabStore.findPaneBySessionId(sessionId)?.leaf : undefined
  const at = (d: any) => Date.parse(d?.timestamp)
  try {
    if (leaf?.claudeSessionId) {
      const { resolveConversationPath } = await import('../conversation-tail')
      const path = await resolveConversationPath({ sessionId: leaf.claudeSessionId, cwd: leaf.cwd })
      if (!path) return undefined
      const rows = (await readTail(path)).filter((d) => Number.isFinite(at(d)) && at(d) > since)
      let userIdx = -1
      rows.forEach((d, i) => { if (d?.type === 'user' && textOf(d.message?.content).trim()) userIdx = i })
      if (userIdx < 0) return undefined
      const startedAt = at(rows[userIdx])
      const after = rows.slice(userIdx + 1).filter((d) => d?.type === 'assistant')
      const last = after.at(-1)
      const lastText = [...after].reverse().find((d) => textOf(d.message?.content).trim())
      if (last && last.message?.stop_reason === 'end_turn' && lastText) {
        return { state: 'ended', startedAt, endedAt: at(last), finalMessage: textOf(lastText.message.content).trim(), evidence: `transcript turn ${new Date(startedAt).toISOString()} → ended ${new Date(at(last)).toISOString()}` }
      }
      return { state: 'running', startedAt, evidence: `transcript user turn at ${new Date(startedAt).toISOString()}, no end_turn since` }
    }
    if (leaf?.codexSessionId) {
      const { resolveCodexRolloutPath } = await import('../codex-discovery')
      const path = resolveCodexRolloutPath(leaf.codexRolloutPath, leaf.codexSessionId)
      if (!path) return undefined
      const rows = (await readTail(path)).filter((d) => Number.isFinite(at(d)) && at(d) > since)
      const started = [...rows].reverse().find((d) => d?.payload?.type === 'task_started')
      if (!started) return undefined
      const turnId = started.payload.turn_id
      const done = rows.find((d) => d?.payload?.type === 'task_complete' && d.payload.turn_id === turnId)
      if (done) {
        return { state: 'ended', startedAt: at(started), endedAt: at(done), finalMessage: typeof done.payload.last_agent_message === 'string' ? done.payload.last_agent_message : undefined, evidence: `rollout turn ${turnId} ended ${new Date(at(done)).toISOString()}` }
      }
      return { state: 'running', startedAt: at(started), evidence: `rollout turn ${turnId} started ${new Date(at(started)).toISOString()}, not complete` }
    }
  } catch {
    /* unreadable: fall back to the adoption signal */
  }
  return undefined
}

// ── Coordinator association for runs without recorded provenance ─────────────
//
// Runs started before the workspace could identify its caller have no
// `launchedBy`, so Home cannot say which agent coordinates them. The truth is
// still on disk: the coordinating agent's own transcript holds the graph.run
// call and the runId it returned. This finds that record — nothing weaker.

async function* lines(path: string): AsyncGenerator<[number, string]> {
  const { createReadStream } = await import('fs')
  const { createInterface } = await import('readline')
  const rl = createInterface({ input: createReadStream(path, { encoding: 'utf8' }), crlfDelay: Infinity })
  let n = 0
  for await (const line of rl) yield [++n, line]
}

/** runIds a tool result actually RETURNED: `runId` fields of its JSON text blocks.
 *  Error text that merely mentions a run id is not a return value. */
function returnedRunIds(content: unknown): string[] {
  const texts: string[] = typeof content === 'string' ? [content]
    : Array.isArray(content) ? content.map((b: any) => (typeof b === 'string' ? b : typeof b?.text === 'string' ? b.text : '')).filter(Boolean)
    : content && typeof content === 'object' && typeof (content as any).runId === 'string' ? [JSON.stringify(content)] : []
  const out: string[] = []
  for (const t of texts) {
    try { const v = JSON.parse(t); if (v && typeof v.runId === 'string') out.push(v.runId) } catch { /* not a JSON return value */ }
  }
  return out
}

/** The graph.run call in one transcript that returned `runId`, or undefined. */
export async function findGraphRunEvidence(path: string, runId: string): Promise<RunLauncher['evidence'] | undefined> {
  const pendingClaude = new Map<string, string>() // tool_use id → tool name
  for await (const [n, line] of lines(path)) {
    if (!line.includes('graph') && !line.includes(runId)) continue
    let d: any
    try { d = JSON.parse(line) } catch { continue }
    // Codex rollout: one completed MCP tool call item carries arguments and result.
    const item = d?.payload?.item
    if (item?.type === 'McpToolCall' && /graph[._]run$/.test(String(item.tool ?? '')) && (item.status === undefined || item.status === 'completed') && !item.error && returnedRunIds(item.result?.content ?? item.result).includes(runId)) {
      return { file: path, line: n, at: String(d.timestamp ?? ''), tool: String(item.tool) }
    }
    // Claude transcript: tool_use then a tool_result that returned the runId.
    const content = d?.message?.content
    if (!Array.isArray(content)) continue
    for (const c of content) {
      if (c?.type === 'tool_use' && /workspace[._]graph[._]run$/.test(String(c.name ?? ''))) pendingClaude.set(String(c.id), String(c.name))
      if (c?.type === 'tool_result' && pendingClaude.has(String(c.tool_use_id)) && !c.is_error && returnedRunIds(c.content).includes(runId)) {
        return { file: path, line: n, at: String(d.timestamp ?? ''), tool: pendingClaude.get(String(c.tool_use_id))! }
      }
    }
  }
  return undefined
}

export interface CoordinatorCandidate { paneId: string; tabId: string; sessionId: string; title: string; projectId: string | null; evidence: NonNullable<RunLauncher['evidence']> }

/**
 * Find (dry run) or record (apply) the coordinator of a run that has none, from
 * transcript evidence in open agent panes. Pass `paneId` to check one pane.
 * Refuses when the run already has a coordinator, when no evidence exists, or
 * when several panes have evidence and no paneId was chosen.
 */
export async function associateCoordinator(runId: string, opts: { paneId?: string; apply?: boolean } = {}): Promise<{ ok: boolean; candidates: CoordinatorCandidate[]; launchedBy?: RunLauncher; error?: string }> {
  const run = runs.get(runId) ?? (await restoreRunHistory(), runs.get(runId))
  if (!run) return { ok: false, candidates: [], error: 'run not found' }
  if (run.launchedBy || run.parentRunId) return { ok: false, candidates: [], launchedBy: run.launchedBy, error: run.parentRunId ? 'run already has a recorded supervisor (parent run)' : 'run already has a recorded coordinator' }
  const panes = tabStore.listActiveAgentPanes().filter(p => !opts.paneId || p.paneId === opts.paneId)
  const candidates: CoordinatorCandidate[] = []
  for (const p of panes) {
    let path: string | null | undefined
    try {
      if (p.codexSessionId) {
        const { resolveCodexRolloutPath } = await import('../codex-discovery')
        const leaf = tabStore.findPaneById(p.paneId)?.leaf
        path = resolveCodexRolloutPath(leaf?.codexRolloutPath, p.codexSessionId)
      } else if (p.claudeSessionId) {
        const { resolveConversationPath } = await import('../conversation-tail')
        path = await resolveConversationPath({ sessionId: p.claudeSessionId, cwd: p.cwd })
      }
      const evidence = path ? await findGraphRunEvidence(path, runId) : undefined
      if (evidence) candidates.push({ paneId: p.paneId, tabId: p.tabId, sessionId: p.sessionId, title: p.title ?? p.tabTitle ?? 'Agent', projectId: p.domainId, evidence })
    } catch { /* unreadable transcript: not evidence */ }
  }
  if (!opts.apply) return { ok: true, candidates }
  if (!candidates.length) return { ok: false, candidates, error: opts.paneId ? 'no graph.run call returning this runId in that pane\'s transcript' : 'no open agent pane has a graph.run call returning this runId; the coordinator stays unrecorded' }
  if (candidates.length > 1) return { ok: false, candidates, error: 'several panes have evidence; pass paneId to choose' }
  const c = candidates[0]
  // Transcript scans awaited above: re-check that nobody recorded a coordinator meanwhile.
  if (run.launchedBy || run.parentRunId) return { ok: false, candidates, launchedBy: run.launchedBy, error: 'run already has a recorded coordinator' }
  run.launchedBy = { sessionId: c.sessionId, paneId: c.paneId, tabId: c.tabId, projectId: c.projectId, title: c.title, source: 'transcript-evidence', evidence: c.evidence }
  record(run, 'coordinator-associated', `Coordinator recorded from transcript evidence: ${c.title} (pane ${c.paneId}) called ${c.evidence.tool} at ${c.evidence.at} and received this runId (${c.evidence.file}:${c.evidence.line})`)
  persist(run)
  return { ok: true, candidates, launchedBy: run.launchedBy }
}

// ── Resume after restart ─────────────────────────────────────────────────────
//
// An app restart ends every agent's turn. Panes come back with `--resume`, so
// the conversation survives, but the agent sits idle: nothing tells it to carry
// on. The graph still says `running`, which reads as "work is happening".
// Recovery remaps sessions; it does not wake anyone. This finds those nodes from
// recorded evidence and offers an explicit, draft-safe resume.

/** When this process started. A brief delivered before it was delivered to a
 *  turn that the restart ended. */
let processStartedAt = Date.now()
/** Test seam. */
export function __setProcessStartedAt(ms: number): void { processStartedAt = ms }
/** When this process started, as graph recovery counts it: the restart boundary. */
export function getProcessStartedAt(): number { return processStartedAt }

export interface ResumeNeed {
  /** Last delivered turn, for restart auto-continue generation/age checks. */
  lastTurnAt?: number
  node: string
  paneId?: string
  sessionId?: string
  reason: string
  /** The node ended a turn without delivering, rather than being cut off by a restart. */
  undelivered?: boolean
  /** The node's brief never verifiably started it (brief-unconfirmed /
   *  node-not-started): resume re-sends the attempt's brief. */
  rebrief?: boolean
  /** Why an automatic resume would be unsafe; resume by hand. */
  blocked?: string
  /** Its resume is in the pane's inbox (being typed, or held behind the chip). */
  queued?: boolean
}

export async function resumeNeeds(runId: string, opts: { named?: string[] } = {}): Promise<{ ok: boolean; needs: ResumeNeed[]; error?: string }> {
  const run = runs.get(runId)
  if (!run) return { ok: false, needs: [], error: archivedSnapshotPath(runId) ? 'run is archived; workspace.graph.unarchive it first' : 'run not found' }
  const states = ptyManager.getAgentStates() as Record<string, string>
  const sessions = ptyManager.listSessions?.() ?? []
  const needs: ResumeNeed[] = []
  for (const [nodeId, node] of Object.entries(run.state.nodes)) {
    if (node.state !== 'running' || !node.paneId) continue
    if (resumeInFlight.has(`${runId}:${nodeId}`)) { // its resume is in the pane's inbox
      needs.push({ node: nodeId, paneId: node.paneId, sessionId: liveSessionOf(node), reason: RESUME_QUEUED, queued: true, blocked: RESUME_QUEUED })
      continue
    }
    // A brief that never verifiably started the node (founder.139): re-brief.
    const issue = currentStartIssue(run, nodeId)
    if (issue) {
      const sid = liveSessionOf(node)
      const reason = `${issue.kind} at ${new Date(issue.at).toLocaleTimeString()}: ${issue.reason}`
      if (!sid || !tabStore.findPaneById(node.paneId)) {
        needs.push({ node: nodeId, paneId: node.paneId, reason, rebrief: true, blocked: 'its pane is gone; decide whether to rerun the node' })
        continue
      }
      if (states[sid] && STARTED_STATES.has(states[sid])) continue // it started after all
      const live = sessions.find(x => x.id === sid)
      // Naming the node explicitly is the caller's statement that they checked
      // the pane: it lifts the composer and draft guards for a re-brief only.
      const named = opts.named?.includes(nodeId) === true
      const blocked = named ? undefined
        : autoRebriefBlock(issue)
        ?? ((live?.lastHumanInputAt ?? 0) > (node.resumedAt ?? node.briefedAt ?? 0) ? 'someone typed in this pane since Workspace last briefed it; check the pane, then resume naming this node to re-brief it'
        : undefined)
      needs.push({ node: nodeId, paneId: node.paneId, sessionId: sid, reason, rebrief: true, blocked })
      continue
    }
    // A turn that ended without delivering (WS-022) needs a nudge too, restart or not.
    if (node.undelivered && (node.resumedAt ?? 0) < node.undelivered.at) {
      const sid = liveSessionOf(node)
      if (sid && states[sid] !== 'working' && tabStore.findPaneById(node.paneId)) {
        const live = sessions.find(x => x.id === sid)
        needs.push({ node: nodeId, paneId: node.paneId, sessionId: sid, undelivered: true,
          reason: `its last turn ended without delivering (${node.undelivered.reason}) at ${new Date(node.undelivered.at).toLocaleTimeString()}; its agent is ${states[sid] ?? 'not reporting'}`,
          blocked: (live?.lastHumanInputAt ?? 0) > (node.resumedAt ?? node.briefedAt ?? node.undelivered.at) ? 'someone typed in this pane since Workspace last briefed it; resuming could type into their draft — resume by hand' : undefined })
      }
      continue
    }
    if (!node.briefedAt || node.briefedAt >= processStartedAt) continue // briefed in this process: a normal turn
    if ((node.resumedAt ?? 0) >= processStartedAt) continue // already resumed
    const sessionId = liveSessionOf(node)
    if (!sessionId || !tabStore.findPaneById(node.paneId)) {
      needs.push({ node: nodeId, paneId: node.paneId, reason: 'its pane is gone', blocked: 'no pane to resume; decide whether to rerun the node' })
      continue
    }
    if (states[sessionId] === 'working') continue
    // Someone already gave it a turn since the restart (e.g. a supervisor's continue message).
    const since = await reviewerEngagedSince(node.paneId, sessionId, processStartedAt)
    if (since.engaged && !since.evidence.startsWith('live agent output')) continue
    const live = sessions.find(x => x.id === sessionId)
    const reason = `the app restarted at ${new Date(processStartedAt).toLocaleTimeString()} after this node was briefed (${new Date(node.briefedAt).toLocaleTimeString()}); its agent is ${states[sessionId] ?? 'not reporting'} and has not reported since`
    needs.push({ node: nodeId, paneId: node.paneId, sessionId, reason, lastTurnAt: Math.max(node.briefedAt, node.resumedAt ?? 0),
      blocked: (live?.lastHumanInputAt ?? 0) > processStartedAt ? 'someone typed in this pane since the restart; resuming would type into their draft — resume by hand' : undefined })
  }
  return { ok: true, needs }
}

/**
 * Resume nodes whose turn a restart ended: one bounded "continue your existing
 * assignment" message into the SAME pane. Dry run by default. Never spawns a
 * worker, never re-briefs from scratch, never types into a pane a human has
 * typed in since the restart. Keeps the attempt; the Stop-hook guard counts from
 * the resume.
 */
export async function resumeRun(runId: string, opts: { apply?: boolean; nodes?: string[]; stillWanted?: () => boolean } = {}): Promise<{ ok: boolean; needs: ResumeNeed[]; resumed: string[]; queued?: string[]; error?: string }> {
  const plan = await resumeNeeds(runId, { named: opts.nodes })
  if (!plan.ok) return { ...plan, resumed: [] }
  const run = runs.get(runId)!
  if (run.interrupted) return { ok: false, needs: plan.needs, resumed: [], error: 'run is interrupted; apply workspace.graph.recover first so sessions are remapped' }
  if (run.state.finished) return { ok: false, needs: plan.needs, resumed: [], error: 'run is not scheduling (stopped or finished); a resumed turn could only be observed, not applied — recover it first' }
  const chosen = plan.needs.filter(n => !opts.nodes || opts.nodes.includes(n.node))
  if (!opts.apply) return { ok: true, needs: chosen, resumed: [] }
  const resumed: string[] = []
  const queued: string[] = []
  for (const need of chosen) {
    if (need.blocked || !need.sessionId) continue
    if (need.rebrief) {
      const issue = currentStartIssue(run, need.node)
      const node = run.state.nodes[need.node]
      if (!issue || !node.paneId) continue
      record(run, 'rebrief', `Re-briefing after ${issue.kind}: ${issue.reason}`, need.node)
      try {
        await perform(run, { type: 'brief', node: need.node, paneId: node.paneId, sessionId: need.sessionId, text: issue.briefText })
      } catch (err) {
        record(run, 'rebrief-failed', `Could not re-brief: ${err}`, need.node)
        continue
      }
      // perform recorded the brief as delivered (typed) or noted a fresh
      // not-started issue; only the former is a resume.
      if (run.state.nodes[need.node].briefedAt !== node.briefedAt) {
        run.state.nodes[need.node] = { ...run.state.nodes[need.node], resumedAt: run.state.nodes[need.node].briefedAt }
        resumed.push(need.node)
      }
      continue
    }
    const direction = directionText(run.graph, run.state, need.node)
    const text = (need.undelivered
      ? `Workspace check-in (run ${run.state.runId}, node ${need.node}): your last turn ended without delivering the assignment (${run.state.nodes[need.node].undelivered?.reason}). ` +
        `Check whether what you were waiting on has finished. Then continue the SAME assignment; do not start over and do not open new workers. `
      : `Workspace resume (run ${run.state.runId}, node ${need.node}): the Workspace app restarted while you were working on this assignment, and your turn stopped. ` +
        `Continue the SAME assignment from where you left off. Check your working tree, notes and any results file first; do not start over and do not open new workers. `) +
      `Finish and report exactly as the original brief asked.\n\n${DELIVERY_PROTOCOL}${direction ? `\n\n${direction}` : ''}`
    // Readiness waits can be long: re-check for human input right before typing.
    const live = ptyManager.listSessions?.().find(x => x.id === need.sessionId)
    const lastWorkspaceInput = run.state.nodes[need.node].resumedAt ?? run.state.nodes[need.node].briefedAt ?? 0
    if ((live?.lastHumanInputAt ?? 0) > Math.max(lastWorkspaceInput, need.undelivered ? 0 : processStartedAt)) {
      record(run, 'resume-skipped', 'Someone typed in this pane just before the resume; nothing was typed. Resume by hand.', need.node)
      continue
    }
    const key = `${runId}:${need.node}`
    if (resumeInFlight.has(key)) continue // a concurrent resume is typing it
    resumeInFlight.add(key)
    // Through the pane's draft inbox (WS-027): typed at once into an untouched
    // composer, else parked behind the chip. Never awaited unbounded — the
    // inbox owns a message a key press re-parked; its landing is watched here.
    const nodeId = need.node
    const stamp = (): void => {
      const now = Date.now()
      const n = run.state.nodes[nodeId]
      run.state.nodes[nodeId] = { ...n, resumedAt: now, briefedAt: now, latestPrompt: text.slice(0, 4000), promptAt: now, deliveryProtocol: true,
        briefConversationId: run.graph.nodes[nodeId]?.agent === 'claude' ? conversationOfPane(n, need.sessionId) : n.briefConversationId }
      record(run, 'resumed', text, nodeId)
    }
    let landing: Promise<{ submitted: boolean; detail: string } | { err: string } | { retained: true }>
    try {
      const handle = ptyManager.queueInput(need.sessionId, text, { ...runBriefFrom(run, need.node, 'a check-in on your assignment'), stillWanted: opts.stillWanted })
      landing = handle.delivery.then(
        (r) => r.retained ? { retained: true as const } : ({ submitted: r.submitted && !r.leftInComposer, detail: r.submitted && !r.leftInComposer ? 'typed' : r.heldForHuman || r.interruptedByHuman || r.leftInComposer ? 'left for the human to send' : 'not submitted' }),
        (err: unknown) => ({ err: err instanceof Error ? err.message : String(err) }),
      )
      const decision = await handle.decided
      if (decision.parked) {
        record(run, 'resume-parked', `Resume waits in the pane's inbox: ${decision.reason ?? 'someone has typed in this pane'}. It is typed when the human delivers it from the pane's chip.`, nodeId)
      }
    } catch (err) {
      resumeInFlight.delete(key)
      record(run, 'resume-failed', `Could not queue the resume: ${err}`, nodeId)
      continue
    }
    const settle = (outcome: Awaited<typeof landing>): void => {
      resumeInFlight.delete(key)
      if ('retained' in outcome) return // 524 R2: Workspace quit with it parked; the restarted inbox types it
      if ('err' in outcome) { record(run, 'resume-failed', `Resume not delivered: ${outcome.err}`, nodeId); persist(run); return }
      if (outcome.submitted) stamp()
      else record(run, 'resume-skipped', `Resume not typed: ${outcome.detail}. Resume by hand.`, nodeId)
      persist(run)
    }
    const raced = await Promise.race([landing, sleep(RESUME_DELIVERY_BOUND_MS).then(() => null)])
    if (raced === null) {
      void landing.then(settle)
      queued.push(nodeId)
      continue
    }
    settle(raced)
    if ('submitted' in raced && raced.submitted) resumed.push(nodeId)
  }
  persist(run)
  return { ok: true, needs: chosen, resumed, ...(queued.length ? { queued } : {}) }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => { const t = setTimeout(r, ms); (t as { unref?: () => void }).unref?.() })
}

export interface RecoveryAction {
  node: string
  action:
    | 'remap-session'
    | 'revert-to-running'
    | 'confirm-completion'
    | 'rearm-reviewer'
    | 'adopt-active-review'
    | 'apply-completed-review'
    | 'needs-resume'
    | 'rereview-current-candidate'
    | 'blocked'
    | 'none'
  detail: string
}

/**
 * Recover a run whose scheduling was stopped after premature completions
 * (INCIDENT r_mtyq21x8_7tj1 / r_mtyq284l_cwqv, WS-001), without duplicating a
 * single worker.
 *
 * Dry run by default: returns the plan and changes nothing. With `apply`:
 *   - Re-resolves each node's live PTY session through its persistent pane id,
 *     so a run recovered after a restart addresses the terminals that exist now
 *     rather than PTYs that died with the old process (WS-003).
 *   - A Codex producer marked awaiting-verify whose rollout records no turn
 *     completed since its brief goes back to `running`. No re-brief: its agent
 *     is still working in the same pane on the same instructions.
 *   - If the rollout DOES now record that turn, the completion is applied with
 *     the rollout's message, exactly as a live notify would be.
 *   - A reviewer summoned against a reverted producer returns to `pending`,
 *     keeping its pane, so when the producer genuinely finishes the SAME pane
 *     is re-briefed. No new reviewer is spawned by recovery.
 *   - Scheduling resumes only after that.
 *
 * Reconciliation keeps existing worker identities. Applying a confirmed
 * completion may schedule newly ready nodes or re-brief an existing reviewer;
 * it never duplicates an active worker or answers a permission prompt.
 * Idempotent: already-applied completions are not applied again.
 */
export interface RecoverOptions {
  apply?: boolean
  /** Supervisor-supplied final verdicts for reviews that ENDED without a
   *  parseable VERDICT line, keyed by reviewer node: the full line, e.g.
   *  "VERDICT: FAIL — <reason>". Recorded in the node history as supplied. */
  verdicts?: Record<string, string>
  /** Reviewer nodes to re-arm for a fresh review of their target's CURRENT
   *  candidate, after the review failed without accepting or rejecting it (e.g.
   *  WS-019: bound to a candidate the work had moved past). Opt-in and audited;
   *  it never accepts work itself. */
  rereview?: string[]
  /** With `apply`, also resume the nodes the restart cut off — the same
   *  bounded message workspace.graph.resume types, with its draft guards — in
   *  the same call (D44: recover then resume was two steps by hand). Default
   *  true; pass false to remap sessions only. */
  resume?: boolean
}

export async function recoverRun(runId: string, opts: RecoverOptions = {}): Promise<{ ok: boolean; plan: RecoveryAction[]; blocked?: string[]; needsResume?: RecoveryAction[]; rereviewable?: RecoveryAction[]; resumed?: string[]; queued?: string[]; error?: string }> {
  const run = runs.get(runId)
  if (!run) return { ok: false, plan: [], error: archivedSnapshotPath(runId) ? 'run is archived; workspace.graph.unarchive it first' : 'run not found' }
  if (run.state.finished?.reason === 'completed') return { ok: false, plan: [], error: 'run completed; nothing to recover' }
  const plan: RecoveryAction[] = []
  const stoppedAt = run.state.finished?.at ?? 0
  const paused = !!run.state.finished || !!run.interrupted
  const blocked: string[] = []
  const block = (node: string, detail: string) => {
    plan.push({ node, action: 'blocked', detail })
    blocked.push(`${node}: ${detail}`)
  }
  const reverted = new Set<string>()
  const confirmations: Array<{ nodeId: string; message?: string; turnId: string; completedAt: number }> = []
  // Planning never mutates: a blocked apply must leave the run exactly as it was.
  const remaps: Array<{ nodeId: string; sessionId: string }> = []

  for (const [nodeId, node] of Object.entries(run.state.nodes)) {
    const def = run.graph.nodes[nodeId]
    if (node.paneId) {
      const live = tabStore.findPaneById(node.paneId)
      if (live && live.leaf.sessionId && live.leaf.sessionId !== node.sessionId) {
        plan.push({ node: nodeId, action: 'remap-session', detail: `${node.sessionId ?? 'none'} → ${live.leaf.sessionId}` })
        remaps.push({ nodeId, sessionId: live.leaf.sessionId })
      }
    }
    if (def?.agent !== 'codex' || def.verifies || !node.sessionId) continue
    if (node.state !== 'awaiting-verify' && !(paused && node.state === 'running')) continue
    const since = node.briefedAt ?? node.promptAt ?? 0
    const sessionId = node.paneId ? (tabStore.findPaneById(node.paneId)?.leaf.sessionId ?? node.sessionId) : node.sessionId
    // 269: this attempt's conversation, and only turns briefed as this node.
    const { path, turns } = await attemptTurns(run, nodeId, sessionId).catch(() => ({ path: undefined, turns: [] as RolloutTurn[] }))
    const consumed = node.completedTurnIds ?? []
    let turn = pickConfirmedTurn(turns, since, consumed)
    if (node.state === 'running') {
      // While stopped, observeOnly consumed the notify but did not apply the
      // completion. Use the latest durable turn: an earlier answer must not
      // hide a later question. Old snapshots lacked stoppedTurn; their report
      // and stop timestamp must both identify this observed completion.
      const latest = turns.filter(t => t.completedAt >= since).at(-1)
      const observed = latest && (node.stoppedTurn
        ? node.stoppedTurn.turnId === latest.turnId && node.stoppedTurn.attemptId === node.attemptId
        : stoppedAt > 0 && latest.completedAt >= stoppedAt && (node.reportAt ?? 0) >= stoppedAt &&
          !!latest.lastAgentMessage && node.latestReport === latest.lastAgentMessage.slice(-4000))
      turn = latest && (!consumed.includes(latest.turnId) || observed) ? latest : undefined
      if (!turn || finalMessageAsksQuestion(turn.lastAgentMessage)) continue
      const followUp = await reviewTurnSince(node.paneId, sessionId, turn.completedAt)
      if (followUp) {
        block(nodeId, `a later producer turn exists (${followUp.evidence}); the earlier completion is not applied`)
        continue
      }
    } else if (!turn && pickConfirmedTurn(turns, since)) {
      // This awaiting-verify completion was already applied. In particular,
      // repeating recovery must not revert it or re-brief its reviewer.
      continue
    }
    if (turn && finalMessageAsksQuestion(turn.lastAgentMessage)) {
      // A historical premature completion can also be a question. Restore the
      // worker's running state without accepting the question as completed work.
      plan.push({ node: nodeId, action: 'revert-to-running', detail: 'confirmed turn asks a question; work is still waiting' })
      reverted.add(nodeId)
    } else if (turn) {
      plan.push({ node: nodeId, action: 'confirm-completion', detail: `rollout turn ${turn.turnId} completed ${new Date(turn.completedAt).toISOString()}` })
      confirmations.push({ nodeId, message: turn.lastAgentMessage, turnId: turn.turnId, completedAt: turn.completedAt })
    } else {
      plan.push({ node: nodeId, action: 'revert-to-running', detail: path ? 'rollout records no turn completed since the brief' : 'rollout not found; treated as unconfirmed' })
      reverted.add(nodeId)
    }
  }

  // A reviewer pane that has been active SINCE scheduling stopped is engaged in
  // a turn nobody told the graph about — e.g. a supervisor manually re-briefed
  // it for the real candidate. Re-briefing it would type over that review, so it
  // is adopted as the current review instead: left running, no brief sent.
  const adopted = new Set<string>()
  const completedReviews: Array<{ nodeId: string; message: string; supplied: boolean }> = []
  for (const [nodeId, def] of Object.entries(run.graph.nodes)) {
    if (!def.verifies) continue
    const target = def.verifies
    const reviewer = run.state.nodes[nodeId]
    if (!reverted.has(target) && !confirmations.some((c) => c.nodeId === target)) continue
    const liveSession = reviewer.paneId ? (tabStore.findPaneById(reviewer.paneId)?.leaf.sessionId ?? reviewer.sessionId) : reviewer.sessionId
    const confirmed = confirmations.find((c) => c.nodeId === target)
    // Engaged = the reviewer received a new turn after the producer's real turn
    // completed. After the candidate existed, not merely after the stop: a
    // review of the real candidate cannot start before the candidate does, and
    // the premature baseline reviews kept working past the stop.
    const threshold = Math.max(stoppedAt, confirmed?.completedAt ?? 0)
    const eng = confirmed && threshold > 0
      ? await reviewerEngagedSince(reviewer.paneId, liveSession, threshold)
      : { engaged: false, evidence: '' }
    if (eng.engaged) {
      const turn = await reviewTurnSince(reviewer.paneId, liveSession, threshold)
      if (turn?.state === 'ended') {
        const supplied = opts.verdicts?.[nodeId]
        const message = supplied ?? turn.finalMessage ?? ''
        const verdict = parseVerdict(message)
        if (verdict.kind === 'incomplete') {
          block(nodeId, `${turn.evidence}; the review ENDED but its final message has no VERDICT line. Supply it via verdicts.${nodeId} ("VERDICT: FAIL — <reason>") from the review's own record; nothing is applied and nothing is re-briefed until then`)
          continue
        }
        // Never type over newer work: if the producer has been given a turn
        // since the review ended, a supervisor is already handling the outcome.
        const targetNode = run.state.nodes[target]
        const targetSession = targetNode.paneId ? (tabStore.findPaneById(targetNode.paneId)?.leaf.sessionId ?? targetNode.sessionId) : targetNode.sessionId
        const prodTurn = await reviewTurnSince(targetNode.paneId, targetSession, turn.endedAt ?? turn.startedAt)
        if (prodTurn) {
          block(nodeId, `${target} received follow-up work after the review ended (${prodTurn.evidence}); applying the verdict would brief it again`)
          continue
        }
        // A PASS is only about the candidate it read. If the producer finished
        // another turn after the review began, that approval is not for what exists now.
        if (verdict.kind === 'pass') {
          const tPath = targetSession ? await rolloutPathForSession(targetSession) : undefined
          const later = tPath ? (await readCompletedTurns(tPath).catch(() => [])).find((t) => t.completedAt > turn.startedAt) : undefined
          if (later) {
            block(nodeId, `PASS predates ${target}'s turn ${later.turnId} completed ${new Date(later.completedAt).toISOString()}; stale approval not applied`)
            continue
          }
        }
        const def = run.graph.nodes[nodeId]
        const attempts = run.state.nodes[target]?.attempts ?? 0
        const limit = def.maxAttempts ?? DEFAULT_MAX_ATTEMPTS
        const then = verdict.kind === 'pass'
          ? `${def.gate ? 'gate runs; if it passes, ' : ''}${target} passes`
          : attempts + 1 < limit
            ? `${def.gate ? 'gate runs, then ' : ''}${target} is SENT BACK with this complaint (producer attempt ${attempts + 1} of ${limit}) — this types into ${target}'s pane`
            : `${def.gate ? 'gate runs, then ' : ''}${target} is ESCALATED (attempts exhausted) — nothing is typed`
        plan.push({
          node: nodeId,
          action: 'apply-completed-review',
          detail: `${turn.evidence}; ${verdict.kind === 'pass' ? 'PASS' : 'FAIL'}${supplied ? ' (verdict supplied by supervisor)' : ''}: ${verdict.reason.slice(0, 300)}; on apply: ${then}`,
        })
        adopted.add(nodeId)
        completedReviews.push({ nodeId, message, supplied: !!supplied })
        continue
      }
      plan.push({ node: nodeId, action: 'adopt-active-review', detail: `${eng.evidence}; adopted as the current review, not re-briefed` })
      adopted.add(nodeId)
      continue
    }
    if (reviewer.state === 'pending') continue
    plan.push({ node: nodeId, action: 'rearm-reviewer', detail: `was ${reviewer.state}; pane ${reviewer.paneId ?? 'none'} kept for re-brief` })
  }

  // Remapping a session does not wake its agent. Reported beside the plan (not
  // in it): recovery does not perform a resume, so it is not a recovery action.
  const needsResume = (await resumeNeeds(runId)).needs.map(n => ({ node: n.node, action: 'needs-resume' as const, detail: `${n.reason}. Recovery does not resume it: use workspace.graph.resume${n.blocked ? ` (${n.blocked})` : ''}` }))
  // Failed reviews that never judged their target: offered, not applied by default.
  const rereviewable: RecoveryAction[] = []
  const rereviews: Array<{ nodeId: string; target: string; candidate: string }> = []
  for (const [nodeId, def] of Object.entries(run.graph.nodes)) {
    const r = run.state.nodes[nodeId], t = def.verifies ? run.state.nodes[def.verifies] : undefined
    if (!def.verifies || r?.state !== 'failed' || t?.state !== 'awaiting-verify') continue
    const last = r.history?.at(-1)
    const action: RecoveryAction = { node: nodeId, action: 'rereview-current-candidate',
      detail: `review of "${def.verifies}" failed without accepting or rejecting it (last: ${last?.reason ?? r.lastVerdict ?? 'unknown'}). Re-review would be bound to the target's candidate computed at apply; failure history kept; review budget reset; nothing is accepted by recovery` }
    rereviewable.push(action)
    if (!opts.rereview?.includes(nodeId)) continue
    const candidate = await targetCandidateFor(run, nodeId)
    if (!candidate) { block(nodeId, `cannot compute "${def.verifies}"'s current candidate; re-review not armed`); continue }
    plan.push({ ...action, detail: `re-review "${def.verifies}" at ${candidate}; failure history kept; nothing accepted by recovery` })
    rereviews.push({ nodeId, target: def.verifies, candidate })
  }
  for (const n of opts.rereview ?? []) if (!rereviewable.some(a => a.node === n)) block(n, 'not a failed reviewer whose target awaits review')
  const extra = { ...(needsResume.length ? { needsResume } : {}), ...(rereviewable.length ? { rereviewable } : {}) }
  if (!opts.apply) return blocked.length ? { ok: true, plan, blocked, ...extra } : { ok: true, plan, ...extra }
  // All or nothing: a partly recovered run is harder to reason about than a stopped one.
  if (blocked.length) return { ok: false, plan, blocked, error: 'recovery blocked; nothing was changed' }
  for (const r of remaps) run.state.nodes[r.nodeId].sessionId = r.sessionId

  for (const nodeId of reverted) {
    const n = run.state.nodes[nodeId]
    run.state.nodes[nodeId] = {
      ...n,
      state: 'running',
      candidate: undefined,
      latestReport: undefined,
      history: [...(n.history ?? []), { attemptId: n.attemptId, kind: 'incomplete', reason: 'recovered: premature completion was not confirmed by the rollout' }],
    }
  }
  for (const a of plan.filter((p) => p.action === 'rearm-reviewer')) {
    const r = run.state.nodes[a.node]
    run.state.nodes[a.node] = { ...r, state: 'pending', pendingVerdict: undefined, reviewedCandidate: undefined }
  }
  // Adopted reviewers become running BEFORE any producer completion is applied,
  // so the engine sees them as busy and never schedules a brief into them.
  for (const nodeId of adopted) {
    const r = run.state.nodes[nodeId]
    run.state.nodes[nodeId] = {
      ...r,
      state: 'running',
      pendingVerdict: undefined,
      // A fresh attempt: nothing from the premature review can be applied to it.
      attemptId: `${nodeId}#${r.attempts ?? 0}.${(r.reviewAttempts ?? 0)}.adopted`,
      history: [...(r.history ?? []), { attemptId: r.attemptId, kind: 'incomplete', reason: 'recovered: premature review superseded by an active review of the real candidate' }],
    }
  }
  for (const rr of rereviews) {
    const r = run.state.nodes[rr.nodeId], t = run.state.nodes[rr.target]
    run.state.nodes[rr.target] = { ...t, candidate: rr.candidate }
    run.state.nodes[rr.nodeId] = { ...r, state: 'pending', reviewAttempts: 0, staleRebinds: 0, pendingVerdict: undefined,
      rereviewReason: `a supervisor requested a fresh review of the current work (${rr.candidate}) after the previous review failed without a usable verdict`,
      history: [...(r.history ?? []), { attemptId: r.attemptId, kind: 'incomplete', reason: `recovery: re-review of ${rr.candidate} requested; the failure above is kept`, candidate: r.reviewedCandidate }] }
  }
  const wasStopped = !!run.state.finished
  run.state.finished = undefined
  run.interrupted = false
  run.orphanedAt = undefined
  record(run, 'recovered', `Recovery applied: ${plan.map((p) => `${p.node}:${p.action}`).join(', ') || 'no changes'}. Confirmed completions resume normal dependency scheduling.`)
  persist(run)
  logger.info(`[${runId}] recovery applied (was stopped: ${wasStopped}) — ${plan.length} action(s)`)

  // Producers whose real turn has already completed: apply it now, since their
  // notify arrived while scheduling was stopped and will not be sent again.
  for (const c of confirmations) {
    const n = run.state.nodes[c.nodeId]
    run.state.nodes[c.nodeId] = { ...n, state: 'running', stoppedTurn: undefined, completedTurnIds: [...new Set([...(n.completedTurnIds ?? []), c.turnId])].slice(-50) }
    if (c.message) {
      run.state.nodes[c.nodeId].latestReport = c.message.slice(-4000)
      record(run, 'report', c.message, c.nodeId)
    }
    await completeNode(run, c.nodeId, c.message)
  }
  // Bind each adopted review to the candidate that now exists, so its verdict is
  // judged against the committed work and invalidated if that work moves.
  for (const nodeId of adopted) {
    const target = run.graph.nodes[nodeId].verifies!
    const r = run.state.nodes[nodeId]
    run.state.nodes[nodeId] = { ...r, reviewedCandidate: run.state.nodes[target]?.candidate }
  }
  if (adopted.size) persist(run)
  // Reviews that already ENDED: apply their real verdict now, through the same
  // completion path a live stop would have taken. Their stop was sent while
  // scheduling was stopped and will not be sent again.
  for (const c of completedReviews) {
    const r = run.state.nodes[c.nodeId]
    if (c.supplied) record(run, 'recovered', `Verdict supplied by supervisor for an ended review: ${c.message}`, c.nodeId)
    r.latestReport = c.message.slice(-4000)
    record(run, 'report', c.message, c.nodeId)
    await completeNode(run, c.nodeId, c.message)
  }
  // Re-armed reviewers start through normal scheduling: bound to the current
  // candidate, briefed in their existing pane with the reason.
  if (rereviews.length) await advance(run, { kind: 'start' })
  // Remapped sessions do not wake anyone: resume the cut-off nodes now, in
  // the same call, unless the caller wants the remap alone. Blocked nodes
  // (someone typed in the pane) stay reported in `needsResume`, untouched.
  if (opts.resume !== false) {
    const r = await resumeRun(runId, { apply: true })
    const needs = r.needs.filter((n) => !r.resumed.includes(n.node)).map((n) => ({ node: n.node, action: 'needs-resume' as const, detail: r.queued?.includes(n.node) ? RESUME_QUEUED : `${n.reason}${n.blocked ? ` (by hand: ${n.blocked})` : ''}` }))
    return { ok: true, plan, resumed: r.resumed, ...(r.queued?.length ? { queued: r.queued } : {}), ...(needs.length ? { needsResume: needs } : {}) }
  }
  return { ok: true, plan, ...(needsResume.length ? { needsResume } : {}) }
}

/**
 * Apply an explicit direction change to a run. `decisionId` should name the
 * durable record of the decision (a memory `decision` record). Idempotent by id.
 *
 * Active run: the engine notifies affected in-flight agents, holds stale
 * acceptance for re-review, and includes the direction in every later brief.
 * Unaffected nodes continue. Nothing is killed and no worktree is touched.
 * Finished or interrupted run: recorded, but no scheduling changes — its
 * results stay historical and a coordinator decides whether to run again.
 */
export async function applyDecision(runId: string, d: { decisionId: string; summary: string; source: string; nodes?: string[] | 'all' }): Promise<{ ok: boolean; revision?: number; notified?: string[]; reopened?: string[]; error?: string; note?: string }> {
  const run = runs.get(runId)
  if (!run) return { ok: false, error: archivedSnapshotPath(runId) ? 'run is archived' : 'run not found' }
  if (!d.decisionId?.trim() || !d.summary?.trim() || !d.source?.trim()) return { ok: false, error: 'decisionId, summary and source are required' }
  const nodes = d.nodes ?? 'all'
  if (nodes !== 'all') {
    const unknown = nodes.filter(n => !run.graph.nodes[n])
    if (unknown.length) return { ok: false, error: `unknown nodes: ${unknown.join(', ')}` }
  }
  const existing = run.state.requirements?.decisions.find(x => x.id === d.decisionId)
  if (existing) return { ok: true, revision: existing.revision, notified: [], reopened: [], note: 'decision already applied to this run' }
  if (run.state.finished || run.interrupted) {
    const revision = requirementsRevision(run.state) + 1
    run.state.requirements = { revision, decisions: [...(run.state.requirements?.decisions ?? []), { id: d.decisionId, revision, summary: d.summary, source: d.source, at: Date.now(), nodes }] }
    record(run, 'decision', `r${revision} from ${d.source}: ${d.summary} — run is not scheduling; recorded only, results stay historical`)
    persist(run)
    return { ok: true, revision, notified: [], reopened: [], note: 'run is not scheduling: recorded only; no nodes were reopened or notified' }
  }
  const before = Object.fromEntries(Object.entries(run.state.nodes).map(([k, v]) => [k, v.state]))
  record(run, 'decision', `from ${d.source}: ${d.summary}`)
  const actions = await advance(run, { kind: 'decision', id: d.decisionId, summary: d.summary, source: d.source, at: Date.now(), nodes })
  return {
    ok: true,
    revision: requirementsRevision(run.state),
    notified: actions.filter(a => a.type === 'notify').map(a => (a as { node: string }).node),
    reopened: Object.keys(before).filter(k => before[k] === 'passed' && run.state.nodes[k].state !== 'passed'),
  }
}

/** Why a stop was refused, in words — `{ok:false}` alone left callers guessing. */
export function stopRunResult(runId: string): { ok: boolean; error?: string } {
  const run = runs.get(runId)
  if (!run) return { ok: false, error: archivedSnapshotPath(runId) ? 'run is archived; nothing to stop' : 'run not found' }
  if (run.interrupted) return { ok: false, error: 'run was interrupted by an app restart and is not scheduling; nothing to stop. Agents it started, if still open, are unaffected. Archive it to remove it from the list.' }
  if (run.state.finished) {
    const how = run.state.finished.reason ?? (run.state.finished.ok ? 'completed' : 'stopped or failed, not recorded')
    return { ok: false, error: `run already finished (${how}) at ${new Date(run.state.finished.at).toISOString()}; nothing to stop` }
  }
  return { ok: stopRun(runId) }
}

// ── Archive ───────────────────────────────────────────────────────────────
//
// Removing a run from the list without destroying its evidence. The snapshot
// (events, prompts, reports, verdicts, candidates) moves intact to
// graph-runs/archive/ with who/when/why; restore never reads that directory.
// Panes and worktrees are never touched.

function archiveDir(): string {
  const dir = join(runsDir(), 'archive')
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  return dir
}

function archivedSnapshotPath(runId: string): string | undefined {
  if (!/^r_[a-z0-9_]+$/.test(runId)) return undefined
  const path = join(runsDir(), 'archive', `${runId}.json`)
  return existsSync(path) ? path : undefined
}

export function archiveRun(runId: string, opts: { reason?: string } = {}): { ok: boolean; archivedTo?: string; error?: string } {
  const run = runs.get(runId)
  if (!run) return { ok: false, error: archivedSnapshotPath(runId) ? 'run is already archived' : 'run not found' }
  if (!run.state.finished && !run.interrupted) return { ok: false, error: 'run is still scheduling; stop it first' }
  const activeChild = [...runs.values()].find((r) => r.parentRunId === runId && !r.state.finished && !r.interrupted)
  if (activeChild) return { ok: false, error: `run supervises active child run ${activeChild.state.runId}; archive that first or let it finish` }
  const live = join(runsDir(), `${runId}.json`)
  const target = join(archiveDir(), `${runId}.json`)
  const tmp = `${target}.tmp`
  try {
    const snapshot = existsSync(live) ? JSON.parse(readFileSync(live, 'utf8')) : { ...run.state, graph: run.graph, scheduled: run.scheduled, root: run.root, events: run.events }
    snapshot.archived = { at: Date.now(), reason: opts.reason?.slice(0, 500) }
    writeFileSync(tmp, JSON.stringify(snapshot, null, 2), 'utf8')
    renameSync(tmp, target)
    runs.delete(runId)
    if (existsSync(live)) unlinkSync(live)
  } catch (err) {
    try { unlinkSync(tmp) } catch { /* nothing to clean */ }
    return { ok: false, error: `could not archive: ${err}` }
  }
  logger.info(`[${runId}] archived${opts.reason ? `: ${opts.reason}` : ''}`)
  return { ok: true, archivedTo: target }
}

// ── Obsolete runs ─────────────────────────────────────────────────────────────
//
// Only work in use belongs in the run list and on Home. A run that has stopped
// scheduling and has no agent still busy in its panes is obsolete once a newer
// run of the same graph (same params) replaced it, or once it has been quiet
// for OBSOLETE_AFTER_MS. It is archived — the full record kept — not deleted.

export const OBSOLETE_AFTER_MS = 24 * 3_600_000

export function obsoleteRuns(now = Date.now()): Array<{ runId: string; reason: string }> {
  const states = ptyManager.getAgentStates() as Record<string, string>
  const all = [...runs.values()]
  const out: Array<{ runId: string; reason: string }> = []
  for (const run of all) {
    if (run.keep || (!run.state.finished && !run.interrupted)) continue
    // Recoverable work is not obsolete: a review awaiting re-review, or a node
    // that was working (resume, undelivered hold) in a pane that still exists.
    const recoverable = Object.entries(run.state.nodes).some(([id, n]) => {
      const def = run.graph.nodes[id]
      if (def?.verifies && n.state === 'failed' && run.state.nodes[def.verifies]?.state === 'awaiting-verify') return true
      return (n.state === 'running' || n.state === 'awaiting-verify' || !!n.undelivered) && !!n.paneId && !!tabStore.findPaneById?.(n.paneId)
    })
    if (recoverable) continue
    // Still in use: an agent in one of its panes is busy or waiting on a person.
    if (Object.values(run.state.nodes).some(n => n.paneId && ['working', 'awaiting', 'blocked'].includes(states[liveSessionOf(n)] ?? ''))) continue
    if (all.some(r => r.parentRunId === run.state.runId && !r.state.finished && !r.interrupted)) continue
    const params = JSON.stringify(Object.entries(run.params ?? {}).sort())
    const newer = all.filter(r => r !== run && r.graphId && r.graphId === run.graphId && (r.startedAt ?? 0) > (run.startedAt ?? 0) && JSON.stringify(Object.entries(r.params ?? {}).sort()) === params
      && r.parentRunId === run.parentRunId && r.parentNodeId === run.parentNodeId && (r.requestKey === undefined || run.requestKey === undefined || r.requestKey === run.requestKey))
      .sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0))[0]
    if (newer) { out.push({ runId: run.state.runId, reason: `superseded by ${newer.state.runId}` }); continue }
    const lastAt = Math.max(run.state.finished?.at ?? 0, ...(run.events ?? []).map(e => e.at), run.startedAt ?? 0)
    if (lastAt && now - lastAt >= OBSOLETE_AFTER_MS) out.push({ runId: run.state.runId, reason: `${run.interrupted ? 'interrupted' : `finished (${run.state.finished?.reason ?? (run.state.finished?.ok ? 'completed' : 'not recorded')})`} with no activity for ${Math.round((now - lastAt) / 3_600_000)}h` })
  }
  return out
}

/** Archive every obsolete run. Called on the scheduler tick. */
export function archiveObsoleteRuns(now = Date.now()): string[] {
  const done: string[] = []
  for (const { runId, reason } of obsoleteRuns(now)) {
    const r = archiveRun(runId, { reason: `obsolete: ${reason}` })
    if (r.ok) done.push(runId)
  }
  if (done.length) logger.info(`archived ${done.length} obsolete run(s): ${done.join(', ')}`)
  return done
}

/** Bring an archived run back into the list, kept there until archived by hand. */
export async function unarchiveRun(runId: string): Promise<{ ok: boolean; error?: string }> {
  const path = archivedSnapshotPath(runId)
  if (!path) return { ok: false, error: runs.has(runId) ? 'run is not archived' : 'run not found in the archive' }
  const snapshot = JSON.parse(readFileSync(path, 'utf8'))
  snapshot.keep = true
  snapshot.unarchived = { at: Date.now(), previouslyArchived: snapshot.archived }
  delete snapshot.archived
  writeFileSync(join(runsDir(), `${runId}.json`), JSON.stringify(snapshot, null, 2), 'utf8')
  unlinkSync(path)
  restoring = undefined
  await restoreRunHistory()
  return runs.has(runId) ? { ok: true } : { ok: false, error: 'snapshot could not be restored' }
}

/** Archived runs, newest archive first — summaries only; the files hold the evidence. */
export interface ArchivedRunSummary { runId: string; graph?: string; root?: string; startedAt?: number; finished?: unknown; interrupted?: boolean; archivedAt?: number; reason?: string; path: string }

export async function listArchivedRuns(root?: string): Promise<ArchivedRunSummary[]> {
  const dir = archiveDir()
  const out: ArchivedRunSummary[] = []
  for (const file of await readdir(dir)) {
    if (!/^r_[a-z0-9_]+\.json$/.test(file)) continue
    try {
      const path = join(dir, file)
      const d = JSON.parse(await readFile(path, 'utf8'))
      if (root && d.root !== root) continue
      out.push({ runId: d.runId, graph: d.graph?.name, root: d.root, startedAt: d.startedAt, finished: d.finished, interrupted: d.interrupted, archivedAt: d.archived?.at, reason: d.archived?.reason, path })
    } catch { /* unreadable archive entry: skip, leave the file */ }
  }
  return out.sort((a, b) => (b.archivedAt ?? 0) - (a.archivedAt ?? 0))
}

export function stopRun(runId: string): boolean {
  const run = runs.get(runId)
  if (!run || run.state.finished || run.interrupted) return false
  // STOPPED, not failed (WS-002). Scheduling ends; agents already running are
  // deliberately left alone and keep working, so the outcome must not read as
  // a failure of their work.
  run.state.finished = { ok: false, at: Date.now(), reason: 'stopped' }
  record(run, 'stopped', 'Scheduling stopped by request. Agents already running were not stopped.')
  persist(run)
  settleLedger(run)
  publishSupervisorOutcome(run)
  logger.info(`[${runId}] stopped by request`)
  return true
}

// ── 269 (#134): the stale-run reaper ──────────────────────────────────────
/** A scheduled run's default limit when its graph sets no `maxRunMinutes` (capped by the schedule's interval). */
export const DEFAULT_MAX_RUN_MINUTES = 360
/** The shortest limit a schedule's interval can impose: a run is never reaped for merely outliving a tight cron. */
export const MIN_SCHEDULED_RUN_MINUTES = 30

/** Minutes this run may stay unfinished, or undefined when the reaper leaves it alone (an unscheduled run whose
 *  graph sets no limit). `intervalMinutes` is the graph schedule's interval, from the scheduler. */
export function runLimitMinutes(run: Pick<ActiveRun, 'graph' | 'scheduled'>, intervalMinutes?: number): number | undefined {
  const own = run.graph.maxRunMinutes
  if (!run.scheduled) return own
  const base = own ?? DEFAULT_MAX_RUN_MINUTES
  return intervalMinutes && intervalMinutes > 0 ? Math.min(base, Math.max(MIN_SCHEDULED_RUN_MINUTES, intervalMinutes)) : base
}

/** 446 r2 (2): past a FAILED run's limit, its nodes still running that are not working right now (no turn end was seen,
 *  or their session is gone) end, so the slot frees; a node really working keeps it until its turn ends. */
function endStaleAfterFail(run: ActiveRun, now: number, intervalMinutesOf: (graph: AgentGraph) => number | undefined, asleep: Asleep, states: Record<string, string>): void {
  const minutes = runLimitMinutes(run, run.graph.schedule ? intervalMinutesOf(run.graph) : undefined)
  const startedAt = run.startedAt
  if (!minutes || !startedAt || awakeNow(asleep, startedAt, now) < startedAt + minutes * 60_000) return
  for (const [nodeId, node] of Object.entries(run.state.nodes)) {
    if (stillRunningAfterFail(run, node) && states[liveSessionOf(node)] !== 'working') endAfterRun(run, nodeId, `no end of its turn was seen within the run's ${minutes}-minute limit and it is not working`)
  }
}

/**
 * Finish every run past its limit as `abandoned` so it stops owning its graph's scheduled slot; the next due tick
 * (with catch-up) then fires. Never closes, kills or types into a pane: a run whose node is WORKING right now gets
 * one extension of its limit instead. The founder gets a persistent alert naming the unfinished nodes.
 * `intervalMinutesOf` gives a scheduled graph's interval (the scheduler owns cron). Called on the scheduler tick.
 */
export function reapStaleRuns(now = Date.now(), intervalMinutesOf: (graph: AgentGraph) => number | undefined = () => undefined, asleep: Asleep = asleepMs): string[] {
  const reaped: string[] = []
  const states = ptyManager.getAgentStates() as Record<string, string>
  for (const run of runs.values()) {
    if (run.state.finished?.reason === 'failed' && !run.interrupted && run.startedAt) { endStaleAfterFail(run, now, intervalMinutesOf, asleep, states); continue }
    if (run.state.finished || !run.startedAt) continue
    // 310: an ORPHANED run (interrupted, nothing left to drive it) is reaped too — before, it was skipped and stayed
    // unfinished for good (measured 3 Oct: 10 such runs, up to 205 h old). Quietly: nothing is working in it, and the
    // founder was never told it was running.
    const orphaned = !!run.orphanedAt
    const minutes = runLimitMinutes(run, run.graph.schedule ? intervalMinutesOf(run.graph) : undefined)
    if (!minutes) continue
    const limitMs = minutes * 60_000
    // F4 (r2): the one extension runs from when it was GRANTED (a late tick, sleep or restart must not announce a
    // deadline already past); the granted deadline is persisted. An r1 snapshot has only reapExtendedAt.
    const deadline = run.reapDeadlineAt ?? (run.reapExtendedAt ? run.reapExtendedAt + limitMs : run.startedAt + limitMs)
    // 431: the limit is time the run could work. The Mac's sleep since the run started (or since its extension was
    // granted) is not counted, so a sleep does not abandon a run at the wake. The stored deadline is left as it is.
    if (awakeNow(asleep, run.reapExtendedAt ?? run.startedAt, now) < deadline) continue
    const working = orphaned ? [] : Object.entries(run.state.nodes).filter(([, n]) => n.paneId && states[liveSessionOf(n)] === 'working').map(([id]) => id)
    if (working.length && !run.reapExtendedAt) {
      run.reapExtendedAt = now
      run.reapDeadlineAt = now + limitMs
      record(run, 'extended', `Past its ${minutes}-minute limit, but ${working.join(', ')} ${working.length === 1 ? 'is' : 'are'} still working: extended once, by ${minutes} minutes, until ${new Date(run.reapDeadlineAt).toISOString()}.`)
      persist(run)
      logger.info(`[${run.state.runId}] past its ${minutes}-minute limit; extended once for working node(s) ${working.join(', ')}`)
      continue
    }
    const open = Object.entries(run.state.nodes).filter(([, n]) => n.state === 'pending' || n.state === 'running' || n.state === 'awaiting-verify')
    const stuck = open.map(([id, n]) => `${id} (${n.state}${n.heldAt ? `, completion held since ${new Date(n.heldAt).toISOString()}` : ''})`)
    run.state.finished = { ok: false, at: now, reason: 'abandoned' }
    // Recovery would otherwise offer to resume it; it is over. 310: its idle node panes are no longer held (agent-gc
    // keeps a node's pane only while its run is live), so the normal archive policy may archive them, resumable.
    run.interrupted = false
    run.orphanedAt = undefined
    record(run, 'abandoned', `${orphaned ? 'Interrupted with nothing left to drive it, and no' : 'No'} completion within ${minutes} minutes${run.reapExtendedAt ? ' (after one extension)' : ''}. Unfinished: ${stuck.join('; ') || 'none recorded'}. Its idle panes are released to the archive policy; the next scheduled run may start once they are.`)
    persist(run)
    stopReconfirm(`${run.state.runId}\u0000`)
    settleLedger(run)
    publishSupervisorOutcome(run)
    if (orphaned) { logger.info(`[${run.state.runId}] orphaned run abandoned after ${minutes} min`); reaped.push(run.state.runId); continue }
    pushToast({
      agentNotice: { scope: 'graph', runId: run.state.runId, kind: 'failure', incidentId: `graph:${run.state.runId}:abandoned` },
      severity: 'error',
      title: `Graph "${run.graph.name}" abandoned after ${minutes} min`,
      detail: `Unfinished: ${stuck.join('; ') || 'none recorded'}. Its idle panes will be archived (resumable)${run.scheduled ? '; the next scheduled run starts once they are' : ''}.`,
      ttlMs: 0,
    })
    logger.warn(`[${run.state.runId}] abandoned after ${minutes} min; unfinished: ${stuck.join('; ')}`)
    reaped.push(run.state.runId)
  }
  return reaped
}

/** 310: what the stale-run cleanup reads of each run in the list (stale-run-cleanup.ts decides). */
export interface StaleRunView {
  runId: string
  graph: string
  root: string
  scheduled: boolean
  startedAt?: number
  finished?: { ok: boolean; reason?: string; at: number }
  interrupted: boolean
  orphanedAt?: number
  /** Its time limit (runLimitMinutes), undefined when none applies. */
  limitMinutes?: number
  /** The limit's deadline, with the reaper's one extension if granted. */
  deadlineAt?: number
  nodes: Array<{ nodeId: string; state: string; paneId?: string }>
}
export function staleRunViews(intervalMinutesOf: (graph: AgentGraph) => number | undefined = () => undefined): StaleRunView[] {
  return [...runs.values()].map(run => {
    const limitMinutes = runLimitMinutes(run, run.graph.schedule ? intervalMinutesOf(run.graph) : undefined)
    const deadlineAt = limitMinutes && run.startedAt ? run.reapDeadlineAt ?? (run.reapExtendedAt ? run.reapExtendedAt + limitMinutes * 60_000 : run.startedAt + limitMinutes * 60_000) : undefined
    return {
      runId: run.state.runId, graph: run.graph.name, root: run.root, scheduled: !!run.scheduled, startedAt: run.startedAt,
      finished: run.state.finished, interrupted: !!run.interrupted, orphanedAt: run.orphanedAt, limitMinutes, deadlineAt,
      nodes: Object.entries(run.state.nodes).map(([nodeId, n]) => ({ nodeId, state: n.state, paneId: n.paneId })),
    }
  })
}

/**
 * 315: what the archive and GC need to know about a graph node pane: is its run OVER (finished, orphaned, or archived —
 * no live run will drive the node again), when did the run start, and was the node ever briefed. From the live run, else
 * from its archived snapshot (immutable, read once). Null when the run is unknown (no claim either way).
 */
export interface GraphNodeFacts { runId: string; nodeId: string; over: boolean; archived: boolean; startedAt?: number; briefed: boolean }
const archivedFacts = new Map<string, { startedAt?: number; nodes: Record<string, { briefedAt?: number }> } | null>()
export function graphNodeFacts(runId: string, nodeId: string): GraphNodeFacts | null {
  const run = runs.get(runId)
  if (run) {
    const node = run.state.nodes[nodeId] as { briefedAt?: number } | undefined
    return { runId, nodeId, over: !!run.state.finished || !!run.orphanedAt, archived: false, startedAt: run.startedAt, briefed: !!node?.briefedAt }
  }
  if (!archivedFacts.has(runId)) {
    const path = archivedSnapshotPath(runId)
    let facts: { startedAt?: number; nodes: Record<string, { briefedAt?: number }> } | null = null
    if (path) {
      try {
        const snap = JSON.parse(readFileSync(path, 'utf8')) as { startedAt?: unknown; nodes?: Record<string, { briefedAt?: unknown }> }
        facts = {
          startedAt: typeof snap.startedAt === 'number' ? snap.startedAt : undefined,
          nodes: Object.fromEntries(Object.entries(snap.nodes ?? {}).map(([id, n]) => [id, { briefedAt: typeof n?.briefedAt === 'number' ? n.briefedAt : undefined }])),
        }
      } catch { facts = null }
    }
    // Only a found snapshot is cached: a run archived later must still be found then.
    if (facts) archivedFacts.set(runId, facts)
    else return null
  }
  const facts = archivedFacts.get(runId)!
  return { runId, nodeId, over: true, archived: true, startedAt: facts.startedAt, briefed: !!facts.nodes[nodeId]?.briefedAt }
}

/** 315 (5): runs in graph-runs/archive with the panes their nodes ran in (read-only; unreadable snapshots skipped). */
export function archivedRunNodes(): Array<{ runId: string; graph: string; nodes: Array<{ nodeId: string; paneId?: string; sessionId?: string }> }> {
  const dir = join(runsDir(), 'archive')
  if (!existsSync(dir)) return []
  const out: Array<{ runId: string; graph: string; nodes: Array<{ nodeId: string; paneId?: string; sessionId?: string }> }> = []
  for (const name of readdirSync(dir)) {
    if (!/^r_[a-z0-9_]+\.json$/.test(name)) continue
    try {
      const snap = JSON.parse(readFileSync(join(dir, name), 'utf8')) as { runId?: string; graph?: { name?: string }; nodes?: Record<string, { paneId?: unknown; sessionId?: unknown }> }
      if (!snap.runId || `${snap.runId}.json` !== name) continue
      const nodes = Object.entries(snap.nodes ?? {}).map(([nodeId, n]) => ({ nodeId, paneId: typeof n?.paneId === 'string' ? n.paneId : undefined, sessionId: typeof n?.sessionId === 'string' ? n.sessionId : undefined }))
      if (nodes.some(n => n.paneId || n.sessionId)) out.push({ runId: snap.runId, graph: snap.graph?.name ?? snap.runId, nodes })
    } catch { /* unreadable snapshot: skipped, never touched */ }
  }
  return out
}

/** 315: is this run still live (scheduling, or interrupted and recoverable)? Its workdir is never pruned while it is. */
export function runIsLive(runId: string): boolean {
  const run = runs.get(runId)
  return !!run && !run.state.finished && !run.orphanedAt
}

/** Test seam — drops in-memory runs. */
export function __resetRuns(): void {
  unreadableRunHistory.clear()
  archivedFacts.clear()
  stopReconfirm('')
  for (const key of [...startWatchers.keys()]) stopStartWatch(key)
  runs.clear()
  restoring = undefined
}

/** Terminal graph outcomes only: title/idle/turn notifications are not events.
 * The immutable business key contains the terminal transition timestamp, so a
 * deliberately recovered run's later outcome is a new event, not a duplicate. */
function publishSupervisorOutcome(run: ActiveRun): void {
  const finished = run.state.finished
  if (!finished || (!run.parentRunId && !run.launchedBy)) return
  try {
    const key = `outcome:${run.state.runId}:${finished.at}:${finished.ok}`
    if (supervisorStore().hasEvent(key)) return
    supervisorStore().publish({
      key,
      runId: run.state.runId, parentRunId: run.parentRunId, parentNodeId: run.parentNodeId,
      owner: run.supervisorOwner, type: finished.ok ? 'completed' : 'failed', audience: 'lead',
      action: finished.ok ? 'Inspect child outcome and acceptance evidence before continuing.' : 'Inspect unresolved child work and decide the next authorized step.',
      evidence: 'Immutable terminal graph snapshot available through the supervision evidence action.',
      evidenceSnapshotId: saveSupervisorOutcome(key, { graph: run.graph, state: run.state, events: run.events, parentRunId: run.parentRunId, parentNodeId: run.parentNodeId, supervisorOwner: run.supervisorOwner }),
    })
  } catch (error) { logger.error(`Supervisor outbox publication failed for ${run.state.runId}; terminal snapshot retained for replay`, error) }
}

/** Explicit metadata only; heuristic question/permission hooks do not establish
 * audience and must never be classified as lead questions or auto-answered. */
export function publishSupervisorQuestion(input: { runId: string; nodeId: string; requestKey: string; audience: 'lead' | 'human'; question: string }, callerPtyId: string) {
  const run = runs.get(input.runId), node = run?.state.nodes[input.nodeId]
  if (!run || !node || node.sessionId !== callerPtyId || !supervisorOwner(callerPtyId)) throw new Error('Question source must be the recorded live graph worker')
  if (!['lead', 'human'].includes(input.audience) || !input.question?.trim() || input.question.length > 64000 || !input.requestKey?.trim() || input.requestKey.length > 300) throw new Error('Invalid explicit question metadata')
  return supervisorStore().publish({
    key: `question:${input.runId}:${input.nodeId}:${input.requestKey}`, runId: input.runId, nodeId: input.nodeId,
    parentRunId: run.parentRunId, parentNodeId: run.parentNodeId, owner: run.supervisorOwner,
    type: 'question', audience: input.audience, action: input.audience === 'lead' ? 'Answer the worker question within delegated authority.' : 'Human decision required; do not answer permissions automatically.', evidence: input.question,
  })
}

function recordedSupervisorOwner(recorded: { sessionId?: string; paneId?: string } | undefined): Owner | undefined {
  if (!recorded?.paneId) return
  const owner = supervisorOwner(recorded.sessionId)
  return owner?.paneId === recorded.paneId ? owner : undefined
}
