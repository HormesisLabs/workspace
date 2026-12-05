import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { dirname, join } from 'path'
import { randomUUID } from 'crypto'
import { fileUrlPath } from './judge-artifact-policy'
import { admitArtifact, ArtifactError, snapshotArtifact, type ArtifactScope as SharedScope } from './artifact-snapshot'
import { ORPHANED_CARD_REFUSAL,
  judgeArtifactCap,
  validateJudgeDecision,
  type JudgeArtifact,
  type JudgeArtifactInput,
  type JudgeAudit,
  type JudgeAuditEvent,
  type JudgeCard,
  type JudgeChoices,
  type JudgeDecision,
  type JudgeDeliveryState,
  type JudgeAttention,
  type JudgeProvenance,
  type JudgeState,
  isImagePath,
  isVideoPath,
} from '../../shared/judge'

/**
 * Durable store for judge cards.
 *
 * One JSON file (atomic temp+rename, like component-store) holding every card
 * ever posted, plus a snapshot folder per card for the artifacts. NOTHING IS
 * DELETED: a superseded or expired card keeps its artifacts and audit log,
 * because "what did the founder see when he approved v1" is the whole point
 * of the traceability view.
 *
 * Synchronous on purpose. All mutations run on the main process; a sync
 * read-modify-write per call is the simplest way to keep two decisions from
 * racing on one card.
 */

type Store = Record<string, JudgeCard>

let pathOverride: string | null = null
let snapshotOverride: string | null = null
let cache: { path: string; store: Store } | null = null

/** Test seam: both the cards file and the snapshot root. */
export function __setJudgeStorePathsForTest(cards: string | null, snapshots: string | null): void {
  pathOverride = cards
  snapshotOverride = snapshots
  cache = null
}

function storePath(getUserData: () => string): string {
  return pathOverride ?? join(getUserData(), 'judge-cards.json')
}

function snapshotRoot(getUserData: () => string): string {
  return snapshotOverride ?? join(getUserData(), 'judge')
}

function load(path: string): Store {
  if (cache && cache.path === path) return cache.store
  let store: Store = {}
  if (existsSync(path)) {
    try {
      store = JSON.parse(readFileSync(path, 'utf8')) as Store
    } catch {
      // Corrupt → keep the bad file aside rather than silently start over:
      // history must not vanish because one write was interrupted.
      try { renameSync(path, `${path}.corrupt-${Date.now()}`) } catch { /* best effort */ }
      store = {}
    }
  }
  cache = { path, store }
  return store
}

function save(path: string, store: Store): void {
  mkdirSync(dirname(path), { recursive: true })
  const tmp = `${path}.tmp`
  writeFileSync(tmp, JSON.stringify(store, null, 2), 'utf8')
  renameSync(tmp, path)
  cache = { path, store }
}

function audit(card: JudgeCard, event: JudgeAuditEvent, at: string, detail?: string): void {
  const entry: JudgeAudit = { at, event }
  if (detail) entry.detail = detail
  card.audit.push(entry)
}

/** Judge keeps its own error name for callers; the fence is shared (artifact-snapshot). */
export const JudgeArtifactError = ArtifactError
export type ArtifactScope = SharedScope

// 563: a video's cap is its own (JUDGE_LIMITS.videoBytes); every other file keeps artifactBytes.
function admit(given: string, scope: ArtifactScope): { real: string; size: number } {
  return admitArtifact(given, scope, judgeArtifactCap(given))
}

function snapshotFile(given: string, scope: ArtifactScope, dir: string, slot: string): string {
  return snapshotArtifact(given, scope, judgeArtifactCap(given), dir, slot)
}

/** Every artifact is admitted BEFORE any file is copied, so a refused path
 *  fails the post with nothing written. */
function admitAll(inputs: JudgeArtifactInput[], scope: ArtifactScope): void {
  for (const a of inputs) {
    if (a.kind === 'pair') { admit(a.before, scope); admit(a.after, scope) }
    else if (a.kind === 'video') { admit(a.path, scope); if (a.poster) admit(a.poster, scope) }
    else if (a.kind === 'url') { const p = fileUrlPath(a.url); if (p) admit(p, scope) }
    else if (a.kind === 'markdown' && a.path === undefined) { /* inline text: nothing on disk to fence */ }
    else if (a.kind === 'accounts' || a.kind === 'command') { /* facts Workspace computed: nothing on disk */ }
    else admit(a.path, scope)
  }
}

function snapshotArtifacts(inputs: JudgeArtifactInput[], scope: ArtifactScope, dir: string): JudgeArtifact[] {
  admitAll(inputs, scope)
  const out: JudgeArtifact[] = []
  inputs.forEach((a, i) => {
    const slot = String(i + 1).padStart(2, '0')
    switch (a.kind) {
      case 'image':
        out.push({ kind: 'image', label: a.label, source: a.path, snapshot: snapshotFile(a.path, scope, dir, slot) })
        break
      case 'pair':
        out.push({
          kind: 'pair', label: a.label,
          // P-V5: anything but two images renders side by side; `format` absent stays the image slider, as on older cards.
          // 563: two videos (normalizeJudgeRequest refuses a video beside anything else) play side by side.
          ...(isImagePath(a.before) && isImagePath(a.after) ? {} : { format: isVideoPath(a.before) ? 'video' as const : 'document' as const }),
          ...(a.beforeLabel ? { beforeLabel: a.beforeLabel } : {}), ...(a.afterLabel ? { afterLabel: a.afterLabel } : {}),
          ...(a.beforeChoice ? { beforeChoice: a.beforeChoice } : {}), ...(a.afterChoice ? { afterChoice: a.afterChoice } : {}),
          before: { source: a.before, snapshot: snapshotFile(a.before, scope, dir, `${slot}-before`) },
          after: { source: a.after, snapshot: snapshotFile(a.after, scope, dir, `${slot}-after`) },
        })
        break
      case 'file':
        out.push({ kind: 'file', label: a.label, source: a.path, snapshot: snapshotFile(a.path, scope, dir, slot) })
        break
      case 'video':
        out.push({
          kind: 'video', label: a.label, source: a.path, snapshot: snapshotFile(a.path, scope, dir, slot),
          ...(a.poster ? { poster: { source: a.poster, snapshot: snapshotFile(a.poster, scope, dir, `${slot}-poster`) } } : {}),
        })
        break
      case 'markdown':
        if (a.path === undefined) {
          // Inline text becomes the snapshot itself; `source` says so.
          mkdirSync(dir, { recursive: true })
          const dest = join(dir, `${slot}-inline.md`)
          writeFileSync(dest, a.text, 'utf8')
          out.push({ kind: 'markdown', label: a.label, source: 'inline', snapshot: dest })
          break
        }
        out.push({ kind: 'markdown', label: a.label, source: a.path, snapshot: snapshotFile(a.path, scope, dir, slot) })
        break
      case 'url':
        out.push({ kind: 'url', label: a.label, url: a.url })
        break
      case 'accounts':
        out.push({ kind: 'accounts', label: a.label, from: a.from, to: a.to, fact: a.fact })
        break
      case 'command':
        out.push({ kind: 'command', command: a.command, tool: a.tool, cwd: a.cwd, intent: a.intent, ...(a.label ? { label: a.label } : {}), ...(a.total != null ? { total: a.total } : {}) })
        break
    }
  })
  return out
}

/** Same key means the same decision only inside one project (or both global). */
function sameProject(card: JudgeCard, projectId: string | null): boolean {
  return (card.provenance.projectId ?? null) === (projectId ?? null)
}

export interface CreateJudgeParams {
  title: string
  question: string
  artifacts: JudgeArtifactInput[]
  choices: JudgeChoices
  commentRequired: boolean
  blocking: boolean
  key: string | null
  supersedes: string | null
  expiresAt: string | null
  attention?: JudgeAttention | null
  provenance: JudgeProvenance
  /** 193: set by Workspace only — see JudgeCard.answerChannel. */
  answerChannel?: 'permission-hook'
  /** Where artifacts may be read from (R3). */
  scope: ArtifactScope
  now: string
}

export interface CreateJudgeResult {
  card: JudgeCard
  /** Earlier versions this post voided: open ones are now `superseded`;
   *  decided ones keep their state for history but carry `supersededBy`, so
   *  their gate status is `superseded` too (R4). */
  superseded: JudgeCard[]
}

export class JudgeSupersedeError extends Error {}

/** Post a card. A `key` (or explicit `supersedes`) makes it v(n+1) of that
 *  decision and voids every earlier version for gates: an open one becomes
 *  `superseded` and can't be decided; a decided one keeps its state but is
 *  marked `supersededBy`. An explicit `supersedes` must exist and belong to
 *  the same project or key (R6). Artifacts are admitted and snapshotted
 *  before anything is written, so a refused file fails the whole post and
 *  leaves the store untouched. */
export function createJudgeCard(getUserData: () => string, p: CreateJudgeParams): CreateJudgeResult {
  const path = storePath(getUserData)
  const store = load(path)
  const id = randomUUID()

  const explicit = p.supersedes ? store[p.supersedes] : undefined
  if (p.supersedes && !explicit) throw new JudgeSupersedeError(`supersedes: no judge card ${p.supersedes}`)
  if (explicit && !sameProject(explicit, p.provenance.projectId) && !(p.key && explicit.key === p.key)) {
    throw new JudgeSupersedeError(`supersedes: card ${p.supersedes} belongs to another project`)
  }
  if (explicit && p.key && explicit.key && explicit.key !== p.key) {
    throw new JudgeSupersedeError(`supersedes: card ${p.supersedes} has key ${explicit.key}, not ${p.key}`)
  }

  const artifacts = snapshotArtifacts(p.artifacts, p.scope, join(snapshotRoot(getUserData), id))

  const key = p.key ?? explicit?.key ?? null
  const lineage = new Map<string, JudgeCard>()
  if (explicit) lineage.set(explicit.id, explicit)
  if (key) {
    for (const c of Object.values(store)) {
      if (c.key === key && sameProject(c, p.provenance.projectId)) lineage.set(c.id, c)
    }
  }
  const earlier = [...lineage.values()].filter(c => !c.supersededBy)
  const version = lineage.size ? Math.max(...[...lineage.values()].map(c => c.version)) + 1 : 1
  const supersedes = earlier.find(c => c.state === 'pending')?.id ?? earlier.sort((a, b) => b.version - a.version)[0]?.id ?? null

  const card: JudgeCard = {
    id, key, version, supersedes, supersededBy: null,
    title: p.title, question: p.question, artifacts, choices: p.choices,
    commentRequired: p.commentRequired, blocking: p.blocking, expiresAt: p.expiresAt, ...(p.attention ? { attention: p.attention } : {}),
    createdAt: p.now, provenance: p.provenance, state: 'pending', decision: null,
    delivery: { state: 'none' }, viewedAt: null, audit: [], ...(p.answerChannel ? { answerChannel: p.answerChannel } : {}),
  }
  audit(card, 'posted', p.now, `v${version}${supersedes ? ` supersedes ${supersedes}` : ''}`)
  const superseded: JudgeCard[] = []
  for (const old of earlier) {
    if (old.state === 'pending') old.state = 'superseded'
    old.supersededBy = id
    audit(old, 'superseded', p.now, `by ${id} (v${version})`)
    superseded.push(old)
  }
  store[id] = card
  save(path, store)
  return { card, superseded }
}

export function getJudgeCard(getUserData: () => string, id: string): JudgeCard | null {
  return load(storePath(getUserData))[id] ?? null
}

export interface ListJudgeFilter {
  projectId?: string | null
  state?: JudgeState | JudgeState[]
  key?: string
  /** Only cards posted from this pane. */
  paneId?: string
}

/** Newest first. `projectId: undefined` = every project. */
export function listJudgeCards(getUserData: () => string, f: ListJudgeFilter = {}): JudgeCard[] {
  const states = f.state ? new Set(Array.isArray(f.state) ? f.state : [f.state]) : null
  return Object.values(load(storePath(getUserData)))
    .filter(c => f.projectId === undefined || sameProject(c, f.projectId))
    .filter(c => !states || states.has(c.state))
    .filter(c => !f.key || c.key === f.key)
    .filter(c => !f.paneId || c.provenance.paneId === f.paneId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

export type DecideResult = { ok: true; card: JudgeCard } | { ok: false; error: string; card: JudgeCard | null }

/** Record the human's decision. Refused for anything but a pending card, so a
 *  superseded or expired version can never be decided late. */
export function decideJudgeCard(getUserData: () => string, id: string, input: { choice?: unknown; pick?: unknown; comment?: unknown }, source: JudgeDecision['source'], now: string): DecideResult {
  const path = storePath(getUserData)
  const store = load(path)
  const card = store[id]
  if (!card) return { ok: false, error: `no judge card ${id}`, card: null }
  if (card.orphaned) return { ok: false, error: ORPHANED_CARD_REFUSAL, card }
  const v = validateJudgeDecision(card, input)
  if (!v.ok) return { ok: false, error: v.error, card }
  card.decision = { ...v.decision, decidedAt: now, source }
  card.state = v.decision.choice === 'approve' ? 'approved' : v.decision.choice === 'reject' ? 'rejected' : v.decision.choice === 'answer' ? 'answered' : 'picked'
  audit(card, 'decided', now, v.decision.choice === 'pick' ? `pick ${v.decision.pick}` : v.decision.choice)
  save(path, store)
  return { ok: true, card }
}

/** 713: the pane of a pending permission card is gone: the founder keeps the record, with nothing left to grant. Also
 *  takes back one that only its own deadline had expired. Null when there is no such card or it was already closed. */
export function orphanJudgeCard(getUserData: () => string, id: string, now: string, reason: string): JudgeCard | null {
  const path = storePath(getUserData)
  const store = load(path)
  const card = store[id]
  if (!card || card.answerChannel !== 'permission-hook' || card.state !== 'pending' || card.orphaned) return null
  card.orphaned = { at: now, reason: reason.slice(0, 200) }
  card.expiresAt = null
  card.choices = { approve: false, reject: false, pick: [] }
  audit(card, 'orphaned', now, reason.slice(0, 200))
  save(path, store)
  return card
}

/** 389: a pending card goes to its agent's lead (`heldBy`), or comes back to the founder (`null`). Null when the card is
 *  unknown or no longer pending. */
export function setJudgeHolder(getUserData: () => string, id: string, heldBy: { paneId: string; name: string } | null, now: string, detail?: string): JudgeCard | null {
  const path = storePath(getUserData)
  const store = load(path)
  const card = store[id]
  if (!card || card.state !== 'pending') return null
  if (heldBy) card.heldBy = { ...heldBy, at: now }
  else delete card.heldBy
  audit(card, heldBy ? 'handed-to-lead' : 'returned-to-founder', now, detail ?? heldBy?.name)
  save(path, store)
  return card
}

export function markJudgeViewed(getUserData: () => string, id: string, now: string): JudgeCard | null {
  const path = storePath(getUserData)
  const store = load(path)
  const card = store[id]
  if (!card) return null
  if (!card.viewedAt) {
    card.viewedAt = now
    audit(card, 'viewed', now)
    save(path, store)
  }
  return card
}

/** Record how far the reply got. `acknowledged` is terminal, and a delivered
 *  line (`typed` / `hook`) is never downgraded to `inbox` or `parked`: the
 *  ledger only moves forward, so nothing can be sent twice. */
export function markJudgeDelivery(getUserData: () => string, id: string, state: JudgeDeliveryState, now: string, detail?: string): JudgeCard | null {
  const path = storePath(getUserData)
  const store = load(path)
  const card = store[id]
  if (!card) return null
  const rank: Record<JudgeDeliveryState, number> = { none: 0, parked: 1, inbox: 1, typed: 2, hook: 2, acknowledged: 3 }
  if (rank[card.delivery.state] > rank[state]) return card
  if (rank[card.delivery.state] === 2 && rank[state] === 2 && card.delivery.state !== state) return card
  // A retry that lands in the same place is not news: no audit line, no write.
  if (card.delivery.state === state && (card.delivery.detail ?? undefined) === (detail ?? undefined)) return card
  card.delivery = { state, at: now, ...(detail ? { detail } : {}) }
  audit(card, state === 'acknowledged' ? 'acknowledged' : state === 'parked' || state === 'inbox' ? 'parked' : 'delivered', now, detail ?? (state === 'none' ? undefined : state))
  save(path, store)
  return card
}

export function ackJudgeCard(getUserData: () => string, id: string, now: string): { ok: true; card: JudgeCard } | { ok: false; error: string } {
  const card = getJudgeCard(getUserData, id)
  if (!card) return { ok: false, error: `no judge card ${id}` }
  if (card.state === 'pending') return { ok: false, error: 'card is still pending; nothing to acknowledge yet' }
  return { ok: true, card: markJudgeDelivery(getUserData, id, 'acknowledged', now)! }
}

/** Flip every pending card past its expiresAt. Returns the newly expired. `held` (713): a card the caller cannot let
 *  its deadline settle yet. */
export function expireDueJudgeCards(getUserData: () => string, now: string, held?: (card: JudgeCard) => boolean): JudgeCard[] {
  const path = storePath(getUserData)
  const store = load(path)
  const nowMs = Date.parse(now)
  const out: JudgeCard[] = []
  for (const c of Object.values(store)) {
    if (c.state !== 'pending' || !c.expiresAt) continue
    if (Date.parse(c.expiresAt) > nowMs || held?.(c)) continue
    c.state = 'expired'
    audit(c, 'expired', now)
    out.push(c)
  }
  if (out.length) save(path, store)
  return out
}

/** Withdraw pending cards by id (170 hotfix: the per-agent emergency and restart-time login cards): they expire
 *  now with the reason in the audit, never decided, gates read them as expired. Returns the cards that changed. */
export function withdrawJudgeCards(getUserData: () => string, ids: string[], now: string, reason: string): JudgeCard[] {
  const path = storePath(getUserData)
  const store = load(path)
  const out: JudgeCard[] = []
  for (const id of ids) {
    const c = store[id]
    if (!c || c.state !== 'pending') continue
    c.state = 'expired'
    audit(c, 'expired', now, `withdrawn: ${reason.slice(0, 200)}`)
    out.push(c)
  }
  if (out.length) save(path, store)
  return out
}

/** Closed cards whose reply hasn't gone out (`none`, `inbox`, `parked`), for
 *  the retry tick. `inbox` is included because an app restart empties the
 *  in-memory inbox; the service skips the ones still in flight. */
export function undeliveredJudgeCards(getUserData: () => string, paneId?: string): JudgeCard[] {
  return Object.values(load(storePath(getUserData)))
    .filter(c => c.state !== 'pending' && c.state !== 'superseded')
    .filter(c => c.delivery.state === 'none' || c.delivery.state === 'inbox' || c.delivery.state === 'parked')
    .filter(c => !paneId || c.provenance.paneId === paneId)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
}

/** Expiry, computed lazily as well as on the tick, so a read between ticks
 *  never reports an overdue card as pending. Returns the cards it flipped. */
export function expireIfDue(getUserData: () => string, card: JudgeCard | null, now: string, held?: (card: JudgeCard) => boolean): JudgeCard | null {
  if (!card || card.state !== 'pending' || !card.expiresAt || Date.parse(card.expiresAt) > Date.parse(now)) return card
  return expireDueJudgeCards(getUserData, now, held).find(c => c.id === card.id) ?? getJudgeCard(getUserData, card.id)
}
