/**
 * The workspace role registry — the roles no lane names.
 *
 * A lane's cast lives in the lane record and is rebound by
 * `LaneService.rebindParty`. A release integrator, a PM, a lane lead between
 * lanes: nothing holds those today, which is why "the integrator" was an
 * address only a human could resolve, and only by looking at the sidebar.
 *
 * `userData/roles.json`, written temp + rename (the window-state pattern the
 * lane store uses), loaded once at construction. Small enough to keep whole
 * in memory and synchronous on purpose: resolution happens inside the
 * queue-input request path, and an await there is another window in which a
 * pane can die between the resolve and the send.
 */

import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'fs'
import { join } from 'path'
import { app } from 'electron'
import { normalizeRoleKey, ROLE_HISTORY_MAX, sameConversation, type RoleClaim, type RoleConversation } from '../../shared/agent-roles'
import { getLogger } from './logger'

const logger = getLogger('agent-roles')

export interface ClaimInput {
  /** As written by the claimant; normalized for the key, kept for humans. */
  role: string
  paneId: string
  sessionId: string | null
  holder: string | null
  projectId?: string | null
  /** A file a successor reads to take over. A pointer, never content. */
  handoff?: string | null
  /** Where a vacancy is announced — an INBOX path. */
  announce?: string | null
  /** The provider conversation this pane runs, when known. */
  conversation?: RoleConversation | null
}

function parseConversation(value: unknown): RoleConversation | null {
  const c = value as Partial<RoleConversation> | null | undefined
  return c && (c.provider === 'claude' || c.provider === 'codex') && typeof c.root === 'string' && c.root
    ? { provider: c.provider, root: c.root }
    : null
}

export type ClaimResult =
  | { ok: true; claim: RoleClaim; took?: { paneId: string; holder: string | null } }
  | { ok: false; error: string; code: 'bad-input' | 'held' }

/** A claim over 400 chars is a brief, not a pointer. */
const HANDOFF_MAX = 400

function pointer(label: string, value: unknown): string | null | { error: string } {
  if (value === undefined || value === null || value === '') return null
  if (typeof value !== 'string') return { error: `${label}: expected a file path` }
  const v = value.trim()
  if (v.length > HANDOFF_MAX) return { error: `${label}: over ${HANDOFF_MAX} chars — a file path, not the handoff itself` }
  if (v.includes('\n')) return { error: `${label}: multi-line; point to a file instead` }
  return v
}

export function parseRoleClaims(raw: string): RoleClaim[] {
  try {
    const data = JSON.parse(raw) as { version?: number; claims?: unknown }
    if (data.version !== 1 || !Array.isArray(data.claims)) return []
    return data.claims.flatMap((c) => {
      const r = c as Partial<RoleClaim>
      if (typeof r.role !== 'string' || !r.role) return []
      return [{
        role: r.role,
        label: typeof r.label === 'string' && r.label ? r.label : r.role,
        paneId: typeof r.paneId === 'string' ? r.paneId : null,
        sessionId: typeof r.sessionId === 'string' ? r.sessionId : null,
        holder: typeof r.holder === 'string' ? r.holder : null,
        projectId: typeof r.projectId === 'string' ? r.projectId : null,
        claimedAt: typeof r.claimedAt === 'number' ? r.claimedAt : 0,
        vacatedAt: typeof r.vacatedAt === 'number' ? r.vacatedAt : null,
        handoff: typeof r.handoff === 'string' ? r.handoff : null,
        announce: typeof r.announce === 'string' ? r.announce : null,
        history: Array.isArray(r.history)
          ? r.history.filter((h): h is RoleClaim['history'][number] => !!h && typeof (h as { paneId?: unknown }).paneId === 'string')
          : [],
        conversation: parseConversation(r.conversation),
      }]
    })
  } catch {
    return []
  }
}

export class RoleRegistry {
  private claims = new Map<string, RoleClaim>()
  // Monotonic conversation identity history: never trimmed with role-holder history.
  private transcriptIdentities = new Map<string, boolean>()
  private transcriptHistoryHealthy = true

  noteTranscriptIdentity(sessionId: string, protectedRole: boolean, bornHere = false): void {
    const previous = this.transcriptIdentities.get(sessionId)
    // An ordinary role now cannot disprove a lead role before history existed.
    // Only a conversation minted by this instrumented Workspace has complete history.
    if (previous === true) {
      if (!this.transcriptHistoryHealthy && !this.persist()) throw new Error('Cannot preserve transcript role history; retry before closing this pane')
      return
    }
    if (!protectedRole && (!bornHere || previous === false)) return
    this.transcriptIdentities.set(sessionId, protectedRole)
    if (!this.persist() && protectedRole) throw new Error('Cannot preserve transcript role history; retry before closing this pane')
  }

  transcriptMayArchive(sessionId: string): boolean {
    return this.transcriptHistoryHealthy && this.transcriptIdentities.get(sessionId) === false
  }

  private rememberClaim(claim: RoleClaim): void {
    if (claim.conversation?.provider !== 'claude') return
    const id = claim.conversation.root
    const protectedRole = /\b(lead|consultant|chief)\b/i.test(`${claim.role} ${claim.label}`)
    if (protectedRole) this.transcriptIdentities.set(id, true)
  }
  /** Where a claim learns its pane's conversation at claim time (tab-store). */
  private conversationSource: ((paneId: string) => RoleConversation | null) | null = null

  /** Installed by the pane store, so every claim is stamped DURABLY the moment
   *  it is made — not a sweep later. A pane that closes, and an app that
   *  restarts, before the first sweep must still leave the link on disk. */
  setConversationSource(fn: ((paneId: string) => RoleConversation | null) | null): void {
    this.conversationSource = fn
  }

  constructor(private readonly file: string, private readonly now: () => number = Date.now) {
    try {
      if (existsSync(file)) {
        const raw = readFileSync(file, 'utf8'), data = JSON.parse(raw)
        this.transcriptHistoryHealthy = data.transcriptHistoryIncomplete !== true
        if (data.version !== 1 || !Array.isArray(data.claims)) throw new Error('Invalid role history')
        if (data.transcriptIdentities !== undefined) {
          if (!Array.isArray(data.transcriptIdentities) || data.transcriptIdentities.some((entry: unknown) => !Array.isArray(entry) || typeof entry[0] !== 'string' || typeof entry[1] !== 'boolean')) throw new Error('Invalid transcript identity history')
          this.transcriptIdentities = new Map(data.transcriptIdentities)
        }
        for (const c of parseRoleClaims(raw)) { this.claims.set(c.role, c); this.rememberClaim(c) }
      }
    } catch (err) {
      this.transcriptHistoryHealthy = false
      // An unreadable registry reads as empty rather than taking the app down;
      // a claim rewrites it. Never throw on the read path.
      logger.warn(`roles: ${this.file} unreadable (${err}); starting empty`)
    }
  }

  list(): RoleClaim[] {
    return [...this.claims.values()].sort((a, b) => a.role.localeCompare(b.role))
  }

  get(role: string): RoleClaim | undefined {
    return this.claims.get(normalizeRoleKey(role))
  }

  /**
   * Take a role. A role held by a pane that is still LIVE is not taken from
   * it — `live` is supplied by the caller, which is the only thing that knows.
   * A role whose holder is gone (or which the same pane re-claims, after its
   * own respawn) transfers, and the predecessor goes to history.
   */
  claim(input: ClaimInput, live: (paneId: string) => boolean): ClaimResult {
    const key = normalizeRoleKey(input.role)
    if (!key) return { ok: false, error: `role: "${input.role}" normalizes to nothing`, code: 'bad-input' }
    if (typeof input.paneId !== 'string' || !input.paneId) return { ok: false, error: 'paneId: required (from workspace.agents.list)', code: 'bad-input' }
    const handoff = pointer('handoff', input.handoff)
    if (handoff && typeof handoff === 'object') return { ok: false, error: handoff.error, code: 'bad-input' }
    const announce = pointer('announce', input.announce)
    if (announce && typeof announce === 'object') return { ok: false, error: announce.error, code: 'bad-input' }

    const now = this.now()
    const existing = this.claims.get(key)
    let took: { paneId: string; holder: string | null } | undefined
    if (existing?.paneId && existing.paneId !== input.paneId) {
      if (live(existing.paneId)) {
        return {
          ok: false, code: 'held',
          error: `"${existing.label}" is held by ${existing.holder ?? existing.paneId}, whose pane is live — a role is taken over when its holder is gone, or handed over by them`,
        }
      }
      took = { paneId: existing.paneId, holder: existing.holder }
    }
    const history = existing?.paneId && existing.paneId !== input.paneId
      ? [{ paneId: existing.paneId, holder: existing.holder, from: existing.claimedAt, to: now }, ...(existing.history ?? [])].slice(0, ROLE_HISTORY_MAX)
      : existing?.history ?? []
    const claim: RoleClaim = {
      role: key,
      label: input.role.trim() || existing?.label || key,
      paneId: input.paneId,
      sessionId: input.sessionId ?? null,
      holder: input.holder ?? null,
      projectId: input.projectId ?? existing?.projectId ?? null,
      claimedAt: existing?.paneId === input.paneId ? existing.claimedAt : now,
      vacatedAt: null,
      // An unmentioned pointer is kept: a successor must not silently lose the
      // handoff its predecessor registered.
      handoff: (handoff as string | null) ?? existing?.handoff ?? null,
      announce: (announce as string | null) ?? existing?.announce ?? null,
      history,
      // A different pane runs a different conversation unless told otherwise.
      conversation: input.conversation ?? this.lookupConversation(input.paneId) ??
        (existing?.paneId === input.paneId ? existing.conversation ?? null : null),
    }
    this.put(claim)
    return { ok: true, claim, took }
  }

  /** The holder hands the role back. Only the holder may (the watchdog uses `vacate`). */
  release(role: string, paneId: string): ClaimResult {
    const key = normalizeRoleKey(role)
    const existing = this.claims.get(key)
    if (!existing) return { ok: false, error: `no role "${role}"`, code: 'bad-input' }
    if (existing.paneId && existing.paneId !== paneId) {
      return { ok: false, error: `"${existing.label}" is held by ${existing.holder ?? existing.paneId}, not you`, code: 'held' }
    }
    return { ok: true, claim: this.vacate(key) ?? existing }
  }

  /** Record the conversation the CURRENT holder runs. Ignored for any other
   *  pane, so a stale sweep cannot stamp a successor's claim. */
  noteConversation(role: string, paneId: string, conversation: RoleConversation): boolean {
    const existing = this.claims.get(normalizeRoleKey(role))
    if (!existing || existing.paneId !== paneId || sameConversation(existing.conversation, conversation)) return false
    this.put({ ...existing, conversation })
    return true
  }

  /** A pane's conversation became known (or changed): stamp every claim that
   *  pane holds, durably. Returns how many claims changed. */
  notePaneConversation(paneId: string, conversation: RoleConversation): number {
    let changed = 0
    for (const claim of this.claims.values()) {
      if (claim.paneId !== paneId || sameConversation(claim.conversation, conversation)) continue
      this.put({ ...claim, conversation })
      changed++
    }
    return changed
  }

  private lookupConversation(paneId: string): RoleConversation | null {
    try {
      return this.conversationSource?.(paneId) ?? null
    } catch {
      return null
    }
  }

  /** Mark a role vacant — the holder is gone. Keeps the handoff and the history. */
  vacate(role: string): RoleClaim | undefined {
    const key = normalizeRoleKey(role)
    const existing = this.claims.get(key)
    if (!existing || !existing.paneId) return existing
    const now = this.now()
    const claim: RoleClaim = {
      ...existing,
      paneId: null,
      sessionId: null,
      vacatedAt: now,
      history: [{ paneId: existing.paneId, holder: existing.holder, from: existing.claimedAt, to: now }, ...existing.history].slice(0, ROLE_HISTORY_MAX),
    }
    this.put(claim)
    return claim
  }

  private put(claim: RoleClaim): void {
    this.claims.set(claim.role, claim)
    this.rememberClaim(claim)
    if (!this.persist() && claim.conversation?.provider === 'claude' && this.transcriptIdentities.get(claim.conversation.root)) throw new Error('Cannot preserve protected transcript role history')
  }

  private persist(): boolean {
    const tmp = `${this.file}.tmp`
    try {
      mkdirSync(join(this.file, '..'), { recursive: true })
      writeFileSync(tmp, JSON.stringify({ version: 1, claims: this.list(), transcriptIdentities: [...this.transcriptIdentities], transcriptHistoryIncomplete: !this.transcriptHistoryHealthy }, null, 2), 'utf8')
      renameSync(tmp, this.file)
      return true
    } catch (err) {
      try { unlinkSync(tmp) } catch { /* nothing to clean */ }
      // The in-memory claim stands: losing the address for this session is bad,
      // losing it AND failing the call is worse.
      this.transcriptHistoryHealthy = false
      logger.warn(`roles: could not persist ${this.file}: ${err}`)
      return false
    }
  }
}

let registry: RoleRegistry | undefined
export function roles(): RoleRegistry {
  return registry ??= new RoleRegistry(join(app.getPath('userData'), 'roles.json'))
}
