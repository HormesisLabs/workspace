import { promises as fsp } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  ASC_ISSUER_ID_RE, ASC_KEY_ID_RE, last4Of, ORG_PROJECT, SECRET_DESTINATIONS, SECRET_FILE_MAX_BYTES, secretFileTypeLabel, secretValueProblem, shareCovers, SECRET_REQUEST_TTL_MS,
  type FounderSecretRow, type OrgKeysSnapshot, type OrgKeyView, type OrgShare, type OrgShareView, type OrgUsageLine,
  type SecretDestination, type SecretFileType, type SecretRailwayTarget, type SecretRequestView, type SecretScope, type SecretView,
} from '../../../shared/secrets'
import { redactSecrets } from './redactor'
import { decodeSecretPayload, encodeFileSecret, fileCoverageProblem, learnSecretForRedaction, redactionPiecesOf, safeFileName, type SecretPayload } from './secret-files'

/**
 * 306: the per-project secret store and its audit log. No Electron here: the cipher is a port, so the whole
 * store is testable with a fake cipher and a temp dir (host.ts wires Electron safeStorage).
 *
 * Files under `dir` (userData/secrets): `store.json` (ciphertext only, 0600, atomic tmp+rename) and
 * `audit.jsonl` (append-only, never a value). Every mutation runs on one promise chain, so two requests,
 * a set and a use can never interleave a read-modify-write.
 */

export interface SecretCipher {
  /** False when the OS keychain is unavailable: nothing is stored then (no plaintext fallback). */
  available(): boolean
  encrypt(plain: string): string
  decrypt(enc: string): string
}

export interface StoredSecret {
  projectId: string
  name: string
  enc: string
  last4: string
  createdAt: string
  updatedAt: string
  lastUsedAt: string | null
  consumers: string[]
  scope: SecretScope
  requesterPaneId: string | null
  destinations: SecretDestination[]
  envFile?: string
  railway?: SecretRailwayTarget
  purpose: string
  requestedBy: string
  /** 439 s2: the human's "founder only" (Keys tab): no agent may share it. r2: sticky; only the human's toggle clears it. */
  founderOnly?: true
  /** 439 s2 r2: this key's incarnation, minted when it is made (and again when it is made anew after a revoke); a
   *  rotation, a promotion to a shared key and Undo's demotion keep it. r3: a key stored before r2 gets one at load. */
  inc?: string
  /** 587: a file secret (its ciphertext holds the file envelope, secret-files.ts); the file's name and size for lists. */
  type?: SecretFileType
  fileName?: string
  size?: number
}

/** 587: a file secret as checkUse hands it to the ONE command about to run. */
export interface UseFile {
  fileName: string
  bytes: Buffer
  fields: Record<string, string>
}

/**
 * 439: a shared (org) key. One value, under the same cipher, file, lock, redactor and audit as the project keys; a
 * project may use it only with an `allowed` OrgGrant (the human's yes for that project), and its own key of the same
 * name always wins. Org keys are made only by the human (promote a project key); no code seeds one.
 */
export interface OrgSecret {
  name: string
  enc: string
  last4: string
  share: OrgShare
  /** The most this key may ever do; a grant holds a subset. */
  destinations: SecretDestination[]
  purpose: string
  createdAt: string
  rotatedAt: string | null
  promotedFrom?: { projectId: string }
  /** 439 s2: the human's "founder only" (Keys tab): no agent may share it further. */
  founderOnly?: true
  /** 439 s2 r2: the incarnation of the key this was promoted from (see StoredSecret.inc). */
  inc?: string
}

/**
 * 439 s2: one share a LEAD made (workspace.secrets.share), kept so the human's Undo restores exactly what it changed:
 * the projects it added (and the grants it made for them), and, when it turned a project key into a shared one, the
 * project key as it was (its ciphertext moved, so the current one moves back; nothing is decrypted).
 */
export interface OrgShareRecord {
  id: string
  name: string
  /** The owning project (the lead's). */
  projectId: string
  toProjects: string[]
  agent: string
  paneId: string | null
  /** The sharing lead's session, to tell it when the human undoes the share. */
  sessionId?: string | null
  at: string
  /** The project key before this share made it a shared key (without its ciphertext). */
  promoted?: Omit<StoredSecret, 'enc' | 'last4'>
  /** r2: the incarnation of the key this shared. Undo is refused once the current key's differs (revoked, made anew).
   *  r3: a row from before r2 has none and can never be undone (it cannot prove which key it shared). */
  inc?: string
  undoneAt?: string
}

export interface OrgGrant {
  name: string
  projectId: string
  state: 'allowed' | 'denied'
  destinations: SecretDestination[]
  /** The targets come from the grant, never from a use call (as 306). */
  envFile?: string
  railway?: SecretRailwayTarget
  decidedAt: string
  requestedBy: string
  lastUsedAt: string | null
  consumers: string[]
  /** 439 s2: made by a lead's share (that share's id), not by the human's Allow. Undo removes only these. */
  sharedBy?: string
  /** 439 s2 r2: minted when the grant is made; a use authorized through it is audited by it (UseAuth). */
  id?: string
}

/** 439: the org's own requests (a rotation the human starts on the Org page) carry this instead of a project id. */
export { ORG_PROJECT }

export interface SecretRequest {
  id: string
  /** 439: `allow` asks the human to let one project use a shared key (answered Allow/Decline, never with a value).
   *  661: `grant` asks him to let a STORED project secret go to more destinations (`adds`); the same two answers. */
  kind: 'new' | 'rotate' | 'allow' | 'grant'
  /** 661: what a `grant` ask adds (`destinations` is the grant as it would be after Allow). */
  adds?: SecretDestination[]
  /** 439: a rotation of a shared key (projectId is ORG_PROJECT). */
  org?: true
  status: 'pending' | 'set' | 'declined' | 'expired' | 'revoked'
  projectId: string
  projectName: string
  name: string
  purpose: string
  scope: SecretScope
  destinations: SecretDestination[]
  envFile?: string
  railway?: SecretRailwayTarget
  requesterPaneId: string | null
  requesterSessionId: string | null
  requestedBy: string
  createdAt: string
  expiresAt: string
  closedAt?: string
  /** 587: a file secret (a rotation carries its key's type). */
  type?: SecretFileType
  /** 587: the path the agent proposed; the human confirms or chooses another in the dialog. */
  proposedPath?: string
}

export type AuditEvent = 'request' | 'set' | 'rotate' | 'use' | 'revoke' | 'decline' | 'denied' | 'expire' | 'promote' | 'share' | 'allow' | 'unshare' | 'founder-only'
export interface AuditEntry {
  at: string
  event: AuditEvent
  projectId: string
  name: string
  agent: string | null
  paneId: string | null
  detail?: string
  /** 439: about a shared key; `projectId` is the project that used or asked (ORG_PROJECT for the key itself). */
  org?: true
}

interface FileShape {
  version: 1
  secrets: StoredSecret[]
  requests: SecretRequest[]
  /** r4: panes that ran a secret through exec, .env or Railway. While the store is locked their journals are held. */
  usedPanes?: string[]
  orgSecrets?: OrgSecret[]
  orgGrants?: OrgGrant[]
  /** 439 s2: the shares leads made, newest last (capped at ORG_SHARES_KEPT). */
  orgShares?: OrgShareRecord[]
}

/** 439 s2: how many lead shares the store remembers (their history rows and Undo). */
const ORG_SHARES_KEPT = 200

/** 439 s2: a lead's share, as the store answers it. */
export type AgentShareResult =
  | { ok: true; record: OrgShareRecord }
  | { ok: false; status: 403 | 404 | 409 | 503; error: string }

/** 439: the lock/redaction key of a stored value (a project's, or the org's). */
const keyOf = (projectId: string, name: string) => `${projectId}\0${name}`

/** The panes that used a secret, from the store file's plain metadata (no keychain). */
export function usedPanesOf(raw: unknown): string[] {
  const list = (raw as Partial<FileShape> | null)?.usedPanes
  return Array.isArray(list) ? list.filter((p): p is string => typeof p === 'string') : []
}

/** r4 (F4, PM ruling): the store is LOCKED when any stored value cannot be decrypted (and has not been queued for
 *  revoke). While locked the secrets feature is off and the store file is never rewritten. */
export const LOCKED_ERROR = (reason: string) => `secrets are off: the secret store is locked (${reason}). Nothing can be requested, set or used until it unlocks.`

/** Closed requests are kept this long for `GET /api/secrets/requests/:id`, then dropped. */
const CLOSED_REQUEST_KEEP_MS = 7 * 24 * 60 * 60 * 1000
const MAX_CONSUMERS = 20
/** 439 s2 r3: with more than this many authorized uses not yet reported, a new use is refused (none is ever dropped). */
const IN_FLIGHT_MAX = 1000
/** 439 s2 r3: reported capture ids remembered so a repeat report is a no-op (beyond this, a repeat is "unknown"). */
const REPORTED_KEPT = 10000

export interface RequestInput {
  projectId: string
  projectName: string
  name: string
  purpose: string
  scope: SecretScope
  destinations: SecretDestination[]
  envFile?: string
  railway?: SecretRailwayTarget
  requesterPaneId: string | null
  requesterSessionId: string | null
  requestedBy: string
  /** 587 */
  type?: SecretFileType
  proposedPath?: string
}

/**
 * 439 s2 r2: what authorized one use of one name, captured by checkUse when the use STARTS. noteUse audits the use from
 * it when the use completes, even if the key or grant was undone, revoked or replaced meanwhile (nothing is recreated,
 * and an environment already handed to a child is not taken back).
 */
export interface UseAuth {
  id: string
  name: string
  projectId: string
  paneId: string | null
  org: boolean
  inc: string
  grantId?: string
}

export type UseCheck =
  /** 587: a file secret comes back in `files`, never in `values` (it is no env value; the command gets a copy's path). */
  | { ok: true; values: Record<string, string>; files: Record<string, UseFile>; records: StoredSecret[]; auth: UseAuth[] }
  /** 439: `ask` names a shared key this project has not been allowed yet: the caller raises the human's allow card. */
  | { ok: false; status: 403 | 404 | 409 | 503; error: string; locked?: true; ask?: string }

export type OrgAsk =
  | { ok: true; request: SecretRequest; existing: boolean }
  | { ok: false; status: 403 | 409; error: string }

export class SecretStore {
  private state: FileShape = { version: 1, secrets: [], requests: [] }
  private chain: Promise<unknown> = Promise.resolve()
  private loaded = false
  /** r3 (F4): stored names whose value could not be decrypted at load: the redactor cannot know them. */
  private undecryptable = new Set<string>()
  /** r4 (F4): revokes asked for while locked; applied (non-destructively, once unlocked) when they clear the lock. */
  private revokeQueue = new Set<string>()
  /** 439 s2 r2: uses checkUse authorized that noteUse has not reported yet, by UseAuth id (in memory, insertion order).
   *  r3: never evicted; an entry leaves only once its use or denial is in the audit. */
  private inFlight = new Map<string, UseAuth>()
  /** 439 s2 r3: capture ids already in the audit (a repeat report is a no-op), oldest first. */
  private reported = new Set<string>()
  /** 439 s2 r3: identities minted at load for keys and grants from before r2, not yet written. */
  private migrationPending = false

  constructor(private readonly dir: string, private readonly cipher: SecretCipher, private readonly now: () => number = Date.now) {}

  private get storePath() { return join(this.dir, 'store.json') }
  private get auditPath() { return join(this.dir, 'audit.jsonl') }

  /** Run `fn` after every earlier mutation, with the state loaded. */
  private serial<T>(fn: () => Promise<T> | T): Promise<T> {
    const run = this.chain.then(async () => { await this.load(); return fn() })
    this.chain = run.catch(() => undefined)
    return run
  }

  private async load(): Promise<void> {
    if (this.loaded) return
    try {
      const raw = JSON.parse(await fsp.readFile(this.storePath, 'utf8')) as Partial<FileShape>
      this.state = {
        version: 1, secrets: Array.isArray(raw.secrets) ? raw.secrets : [], requests: Array.isArray(raw.requests) ? raw.requests : [], usedPanes: usedPanesOf(raw),
        orgSecrets: Array.isArray(raw.orgSecrets) ? raw.orgSecrets : [], orgGrants: Array.isArray(raw.orgGrants) ? raw.orgGrants : [],
        orgShares: Array.isArray(raw.orgShares) ? raw.orgShares : [],
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
    }
    // r2 (F4): the redactor learns every stored value BEFORE any operation on this store can run, so no route can
    // hand a value to a child (or read one back) while redaction does not know it. A value that cannot be
    // decrypted here cannot be decrypted for use either (checkUse refuses it). 439: the org's values too, under the
    // same rule: one undecryptable shared key locks the store as a project key does.
    const stored = [...this.state.secrets, ...this.orgs().map((o) => ({ ...o, projectId: ORG_PROJECT }))]
    const usable = stored.length > 0 && this.cipher.available()
    for (const s of stored) {
      try {
        if (!usable) throw new Error('keychain unavailable')
        // 587: a file secret is learnt as its pieces; a malformed envelope counts as undecryptable (fail closed).
        learnSecretForRedaction(s.name, decodeSecretPayload(this.cipher.decrypt(s.enc)))
      } catch { this.undecryptable.add(keyOf(s.projectId, s.name)) }
    }
    // r3: keys and grants from before r2 get their identity now. It is persisted by the store's next atomic write, which
    // always comes before any value leaves (checkUse), so a refusal stays write-free. A history row is never stamped.
    for (const k of [...this.state.secrets, ...this.orgs()]) if (!k.inc) { k.inc = randomUUID(); this.migrationPending = true }
    for (const g of this.grants()) if (!g.id) { g.id = randomUUID(); this.migrationPending = true }
    this.loaded = true
  }

  /** 439: the shared keys and their grants (absent in a 306 store file). */
  private orgs(): OrgSecret[] { return (this.state.orgSecrets ??= []) }
  private grants(): OrgGrant[] { return (this.state.orgGrants ??= []) }
  private shares(): OrgShareRecord[] { return (this.state.orgShares ??= []) }
  private findOrg(name: string): OrgSecret | undefined { return this.orgs().find((o) => o.name === name) }
  private findGrant(projectId: string, name: string): OrgGrant | undefined { return this.grants().find((g) => g.projectId === projectId && g.name === name) }

  /** Does the store still hold the value behind a lock key? */
  private holds(key: string): boolean {
    const [projectId, name] = key.split('\0')
    return projectId === ORG_PROJECT ? !!this.findOrg(name) : !!this.find(projectId, name)
  }

  /** Resolves once the store is loaded and every DECRYPTABLE stored value is known to the redactor (boot, F4). */
  ready(): Promise<void> {
    return this.serial(() => undefined)
  }

  /** Why the store is locked, or null. Never names a value. */
  private lockedReason(): string | null {
    const stuck = [...this.undecryptable].filter((k) => !this.revokeQueue.has(k) && this.holds(k))
    if (!stuck.length) return null
    if (!this.cipher.available()) return 'the system keychain is not available, so stored secrets cannot be decrypted'
    return `${stuck.length} stored secret(s) could not be decrypted on this machine (${stuck.map((k) => k.split('\0')[1]).join(', ')}); revoke them to unlock`
  }

  /** r3/r4 (F4): why the store is locked (the redactor cannot know every stored value), or null when it is not. */
  unlockProblem(): Promise<string | null> {
    return this.serial(() => this.lockedReason())
  }

  /** r4: panes that used a secret (see FileShape.usedPanes). */
  usedPanes(): Promise<string[]> {
    return this.serial(() => [...(this.state.usedPanes ?? [])])
  }

  /** r5 (F4.2): forget only panes whose history no longer exists (`historyExists` false). Unlocked writes only. */
  pruneUsedPanes(historyExists: (paneId: string) => boolean): Promise<string[]> {
    return this.serial(async () => {
      if (this.lockedReason()) return []
      const gone = (this.state.usedPanes ?? []).filter((p) => !historyExists(p))
      if (!gone.length) return []
      this.state.usedPanes = (this.state.usedPanes ?? []).filter((p) => !gone.includes(p))
      await this.save()
      return gone
    })
  }

  private async save(): Promise<void> {
    await fsp.mkdir(this.dir, { recursive: true, mode: 0o700 })
    const tmp = `${this.storePath}.${process.pid}.${randomUUID()}.tmp`
    // r4 (F4): the source of truth is never rewritten while locked.
    const locked = this.lockedReason()
    if (locked) throw new Error(LOCKED_ERROR(locked))
    try {
      // r2 (F6): free text an agent supplied (purpose, requester and consumer names) is redacted on its way to disk.
      // r4: ONLY those fields: identities (project, name), grant structure and ciphertext are written exactly.
      const free = <T extends { purpose: string; requestedBy: string }>(x: T): T => ({ ...x, purpose: redactSecrets(x.purpose), requestedBy: redactSecrets(x.requestedBy) })
      const safe: FileShape = {
        version: 1,
        secrets: this.state.secrets.map((s) => ({ ...free(s), consumers: s.consumers.map(redactSecrets) })),
        // 587: the agent's proposed path is free text too.
        requests: this.state.requests.map((r) => ({ ...free(r), ...(r.proposedPath ? { proposedPath: redactSecrets(r.proposedPath) } : {}) })),
        usedPanes: this.state.usedPanes ?? [],
        // 439: the same rule for the shared keys: free text redacted, identities, grants and ciphertext exact. A store
        // that never had one is written exactly as 306 wrote it.
        ...(this.orgs().length ? { orgSecrets: this.orgs().map((o) => ({ ...o, purpose: redactSecrets(o.purpose) })) } : {}),
        ...(this.grants().length ? { orgGrants: this.grants().map((g) => ({ ...g, requestedBy: redactSecrets(g.requestedBy), consumers: g.consumers.map(redactSecrets) })) } : {}),
        // 439 s2: a lead's share; its agent name and the saved project key's free text are redacted the same way.
        ...(this.shares().length ? { orgShares: this.shares().map((x) => ({ ...x, agent: redactSecrets(x.agent), ...(x.promoted ? { promoted: { ...free(x.promoted), consumers: x.promoted.consumers.map(redactSecrets) } } : {}) })) } : {}),
      }
      await fsp.writeFile(tmp, JSON.stringify(safe, null, 1), { mode: 0o600 })
      await fsp.rename(tmp, this.storePath)
      this.migrationPending = false
    } catch (err) {
      await fsp.unlink(tmp).catch(() => undefined)
      throw err
    }
  }

  /** Append one audit line. Called inside `serial`, so lines keep their order. */
  private async audit(e: Omit<AuditEntry, 'at'>): Promise<void> {
    await fsp.mkdir(this.dir, { recursive: true, mode: 0o700 })
    // r2 (F6): the agent name and the detail (a command line) are caller-supplied text; redact at the boundary.
    const line: AuditEntry = { at: new Date(this.now()).toISOString(), ...e, agent: e.agent === null ? null : redactSecrets(e.agent), ...(e.detail !== undefined ? { detail: redactSecrets(e.detail) } : {}) }
    await fsp.appendFile(this.auditPath, `${JSON.stringify(line)}\n`, { mode: 0o600 })
  }

  private iso(ms = this.now()) { return new Date(ms).toISOString() }

  private find(projectId: string, name: string): StoredSecret | undefined {
    return this.state.secrets.find((s) => s.projectId === projectId && s.name === name)
  }

  /** Expire stale pending requests and drop long-closed ones. Returns the requests that just expired. */
  private async sweep(): Promise<SecretRequest[]> {
    if (this.lockedReason()) return [] // r4: nothing is rewritten while locked
    const now = this.now()
    const expired: SecretRequest[] = []
    for (const r of this.state.requests) {
      if (r.status === 'pending' && Date.parse(r.expiresAt) <= now) {
        r.status = 'expired'; r.closedAt = this.iso(now); expired.push(r)
        await this.audit({ event: 'expire', projectId: r.projectId, name: r.name, agent: r.requestedBy, paneId: r.requesterPaneId })
      }
    }
    const before = this.state.requests.length
    this.state.requests = this.state.requests.filter((r) => r.status === 'pending' || !r.closedAt || now - Date.parse(r.closedAt) < CLOSED_REQUEST_KEEP_MS)
    if (expired.length || this.state.requests.length !== before) await this.save()
    return expired
  }

  sweepExpired(): Promise<SecretRequest[]> { return this.serial(() => this.sweep()) }

  /** A new pending request, or the open one for the same project + name (`existing: true`; no second card). */
  request(input: RequestInput): Promise<{ request: SecretRequest; existing: boolean; tookOver?: string }> {
    return this.serial(() => this.requestUnlocked(input, 'new'))
  }

  /** A rotate is a request for a stored secret's grant, unchanged. */
  rotate(projectId: string, name: string, by: { paneId: string | null; sessionId: string | null; agent: string; projectName: string }): Promise<{ ok: true; request: SecretRequest; existing: boolean } | { ok: false; status: 404; error: string }> {
    return this.serial(async () => {
      const s = this.find(projectId, name)
      if (!s) return { ok: false as const, status: 404 as const, error: `no secret named ${name} in this project` }
      return { ok: true as const, ...await this.requestUnlocked({
        projectId, projectName: by.projectName, name, purpose: s.purpose, scope: s.scope, destinations: s.destinations,
        envFile: s.envFile, railway: s.railway, requesterPaneId: s.requesterPaneId ?? by.paneId, requesterSessionId: by.sessionId, requestedBy: by.agent,
        ...(s.type ? { type: s.type } : {}),
      }, 'rotate') }
    })
  }

  /**
   * 443 r2 (PM ruling 2): the founder's own "Replace value…" on a project key (Project settings → Secrets, top-frame IPC
   * only) is always HIS rotation. An agent's rotation already open for the key is superseded, not inherited: it becomes
   * requestedBy 'you' with no asker session, its grant (pane, scope, destinations) kept, and the audit says whose it was.
   * The rule that a sessionless AGENT re-request takes over nothing (requestUnlocked) is unchanged.
   */
  founderRotate(projectId: string, name: string, projectName: string): Promise<{ ok: true; request: SecretRequest; superseded?: SecretRequest } | { ok: false; error: string }> {
    return this.serial(async () => {
      const locked = this.lockedReason()
      if (locked) return { ok: false as const, error: LOCKED_ERROR(locked) }
      const s = this.find(projectId, name)
      if (!s) return { ok: false as const, error: `No secret named ${name} in this project.` }
      await this.sweep()
      const open = this.state.requests.find((r) => r.status === 'pending' && r.projectId === projectId && r.name === name && r.kind !== 'allow' && r.kind !== 'grant')
      if (open) {
        const before = { ...open }
        if (open.requestedBy === 'you' && !open.requesterSessionId) return { ok: true as const, request: { ...open } } // already his
        open.requestedBy = 'you'
        open.requesterSessionId = null
        await this.save()
        await this.audit({ event: 'request', projectId, name, agent: 'you', paneId: null, detail: `replaced by founder (superseded ${before.requestedBy}'s request)` })
        return { ok: true as const, request: { ...open }, superseded: before }
      }
      const { request } = await this.requestUnlocked({
        projectId, projectName, name, purpose: s.purpose, scope: s.scope, destinations: s.destinations,
        envFile: s.envFile, railway: s.railway, requesterPaneId: s.requesterPaneId ?? null, requesterSessionId: null, requestedBy: 'you',
        ...(s.type ? { type: s.type } : {}),
      }, 'rotate')
      return { ok: true as const, request }
    })
  }

  /** 443 r2 (PM ruling 3): the rows of Project settings → Secrets (the founder's; renderer IPC only). This project's
   *  keys, then the shared keys shared with it (the project's own key of a name hides the shared one, as in `list`), with
   *  how widely each is shared. Never a value. */
  founderList(projectId: string): Promise<FounderSecretRow[]> {
    return this.serial(async () => {
      await this.sweep()
      const rows: FounderSecretRow[] = this.state.secrets.filter((s) => s.projectId === projectId).map((s) => ({
        name: s.name, last4: s.last4, createdAt: s.createdAt, updatedAt: s.updatedAt, lastUsedAt: s.lastUsedAt,
        consumers: [...s.consumers], scope: s.scope, destinations: [...s.destinations], purpose: s.purpose, ...fileView(s),
      }))
      for (const o of this.orgs()) {
        if (!shareCovers(o.share, projectId) || rows.some((r) => r.name === o.name)) continue
        rows.push({
          name: o.name, last4: o.last4, createdAt: o.createdAt, updatedAt: o.rotatedAt ?? o.createdAt, lastUsedAt: this.findGrant(projectId, o.name)?.lastUsedAt ?? null,
          consumers: [], scope: 'project', destinations: [...o.destinations], purpose: o.purpose,
          org: true, shared: o.share === 'all' ? 'all' : o.share.projects.length,
        })
      }
      return rows
    })
  }

  private async requestUnlocked(input: RequestInput & { adds?: SecretDestination[] }, kind: SecretRequest['kind'], org = false): Promise<{ request: SecretRequest; existing: boolean; tookOver?: string }> {
    const locked = this.lockedReason()
    if (locked) throw new Error(LOCKED_ERROR(locked)) // the routes refuse first; this is the store's own backstop
    await this.sweep()
    // 439: an allow ask and a value request for the same name are different questions; neither stands in for the other.
    // 661: nor does a grant ask (more destinations for a stored value) stand in for a rotation, or the reverse.
    const question = (k: SecretRequest['kind']) => (k === 'allow' || k === 'grant' ? k : 'value')
    const open = this.state.requests.find((r) => r.status === 'pending' && r.projectId === input.projectId && r.name === input.name && question(r.kind) === question(kind))
    if (open) {
      // 443 r1 (PM rule 4): a re-request from a different live agent of the same project (the routes allow only the
      // caller's own project) takes over as the asker: it is the one told when the value is set, and for a new secret
      // the pane a 'requester' grant names. A rotation keeps its grant's pane. A caller with no session changes nothing.
      if (!input.requesterSessionId || input.requesterSessionId === open.requesterSessionId) return { request: { ...open }, existing: true }
      const from = open.requestedBy
      open.requesterSessionId = input.requesterSessionId
      open.requestedBy = input.requestedBy
      if (open.kind === 'new' && input.requesterPaneId) open.requesterPaneId = input.requesterPaneId
      await this.save()
      await this.audit({ event: 'request', projectId: open.projectId, name: open.name, agent: input.requestedBy, paneId: input.requesterPaneId, detail: `asker taken over from ${from}`, ...(open.org || open.kind === 'allow' ? { org: true as const } : {}) })
      return { request: { ...open }, existing: true, tookOver: from }
    }
    const now = this.now()
    const request: SecretRequest = { id: randomUUID(), kind, ...(org ? { org: true as const } : {}), status: 'pending', ...input, createdAt: this.iso(now), expiresAt: this.iso(now + SECRET_REQUEST_TTL_MS) }
    this.state.requests.push(request)
    await this.save()
    const fileDetail = input.type ? `; ${secretFileTypeLabel(input.type)}${input.proposedPath ? ` (proposed ${input.proposedPath})` : ''}` : ''
    await this.audit({ event: 'request', projectId: input.projectId, name: input.name, agent: input.requestedBy, paneId: input.requesterPaneId, detail: `${kind}; destinations ${input.destinations.join(',')}; scope ${input.scope}${fileDetail}`, ...(org || kind === 'allow' ? { org: true as const } : {}) })
    return { request: { ...request }, existing: false }
  }

  has(projectId: string, name: string): Promise<boolean> {
    return this.serial(() => !!this.find(projectId, name))
  }

  getRequest(id: string): Promise<SecretRequest | null> {
    return this.serial(async () => { await this.sweep(); const r = this.state.requests.find((x) => x.id === id); return r ? { ...r } : null })
  }

  pendingRequests(): Promise<SecretRequest[]> {
    return this.serial(async () => { await this.sweep(); return this.state.requests.filter((r) => r.status === 'pending').map((r) => ({ ...r })) })
  }

  /** The human's value for a pending request. The value is encrypted before anything is written. */
  submit(requestId: string, value: string): Promise<{ ok: true; request: SecretRequest; rotated: boolean } | { ok: false; error: string }> {
    return this.serial(async () => {
      const locked = this.lockedReason()
      if (locked) return { ok: false as const, error: `${LOCKED_ERROR(locked)} Nothing was saved.` }
      await this.sweep()
      const r = this.state.requests.find((x) => x.id === requestId)
      if (!r || r.status !== 'pending') return { ok: false as const, error: r ? `This request is ${r.status}.` : 'Unknown request.' }
      if (r.kind === 'allow') return { ok: false as const, error: 'This asks to use a shared key: allow or decline it; no value is entered.' }
      if (r.kind === 'grant') return { ok: false as const, error: 'This asks to use a stored secret in one more way: allow or decline it; no value is entered.' }
      if (r.type) return { ok: false as const, error: 'This secret is a file: choose the file. Nothing was saved.' }
      const problem = secretValueProblem(value)
      if (problem) return { ok: false as const, error: problem }
      if (!this.cipher.available()) return { ok: false as const, error: 'The system keychain is not available, so the secret cannot be stored encrypted. Nothing was saved.' }
      const enc = this.cipher.encrypt(value)
      const now = this.iso()
      if (r.org) {
        // 439: rotate once: every project picks the new value up on its next use; grants are untouched.
        const org = this.findOrg(r.name)
        r.status = org ? 'set' : 'revoked'; r.closedAt = now
        if (org) { org.enc = enc; org.last4 = last4Of(value); org.rotatedAt = now }
        await this.save()
        if (!org) return { ok: false as const, error: 'This shared key was revoked meanwhile. Nothing was saved.' }
        await this.audit({ event: 'rotate', projectId: ORG_PROJECT, name: r.name, agent: 'human', paneId: null, org: true })
        return { ok: true as const, request: { ...r }, rotated: true }
      }
      return this.storeProjectValue(r, enc, { last4: last4Of(value) }, `for ${r.requestedBy}`)
    })
  }

  /**
   * 587: the human's FILE for a pending file request (host.ts read it from the path they confirmed, on their Save). It is
   * encrypted as one envelope (the bytes and, for an App Store Connect key, its Key ID and Issuer ID) under the same
   * cipher, file and audit as a value; the redactor learns its pieces before anything is written.
   */
  submitFile(requestId: string, file: { fileName: string; bytes: Buffer; fields: Record<string, string> }): Promise<{ ok: true; request: SecretRequest; rotated: boolean } | { ok: false; error: string }> {
    return this.serial(async () => {
      const locked = this.lockedReason()
      if (locked) return { ok: false as const, error: `${LOCKED_ERROR(locked)} Nothing was saved.` }
      await this.sweep()
      const r = this.state.requests.find((x) => x.id === requestId)
      if (!r || r.status !== 'pending') return { ok: false as const, error: r ? `This request is ${r.status}.` : 'Unknown request.' }
      if (r.kind === 'allow' || r.org) return { ok: false as const, error: 'A shared key is never a file. Nothing was saved.' }
      if (r.kind === 'grant') return { ok: false as const, error: 'This asks to use a stored secret in one more way: allow or decline it. Nothing was saved.' }
      if (!r.type) return { ok: false as const, error: 'This secret is a typed value, not a file. Nothing was saved.' }
      if (!file.bytes.length) return { ok: false as const, error: 'The file is empty. Nothing was saved.' }
      if (file.bytes.length > SECRET_FILE_MAX_BYTES) return { ok: false as const, error: 'The file is larger than 1 MB, so it is not a key file. Nothing was saved.' }
      const fields: Record<string, string> = r.type === 'app-store-connect' ? { KEY_ID: file.fields.KEY_ID ?? '', ISSUER_ID: file.fields.ISSUER_ID ?? '' } : {}
      if (r.type === 'app-store-connect' && (!ASC_KEY_ID_RE.test(fields.KEY_ID) || !ASC_ISSUER_ID_RE.test(fields.ISSUER_ID))) {
        return { ok: false as const, error: 'An App Store Connect key needs its Key ID (10 capital letters or digits) and Issuer ID (a UUID). Nothing was saved.' }
      }
      if (!this.cipher.available()) return { ok: false as const, error: 'The system keychain is not available, so the secret cannot be stored encrypted. Nothing was saved.' }
      // r2 (Codex P1): every piece is taught or the file is refused; nothing is kept out of redaction silently.
      const uncovered = fileCoverageProblem({ bytes: file.bytes, fields })
      if (uncovered) return { ok: false as const, error: uncovered }
      const fileName = safeFileName(file.fileName)
      const payload = { type: r.type, fileName, bytes: file.bytes, fields }
      // Known to the redactor before it is stored (as the boot load would teach it).
      learnSecretForRedaction(r.name, { kind: 'file', ...payload })
      const enc = this.cipher.encrypt(encodeFileSecret(payload))
      return this.storeProjectValue(r, enc, { last4: '••••', type: r.type, fileName, size: file.bytes.length },
        `${r.type === 'app-store-connect' ? 'App Store Connect key, ' : ''}file ${fileName} (${file.bytes.length} bytes) for ${r.requestedBy}`)
    })
  }

  /** In `serial`: store (or rotate) a project key for a pending request and close it. Shared by submit and submitFile. */
  private async storeProjectValue(r: SecretRequest, enc: string, meta: Pick<StoredSecret, 'last4' | 'type' | 'fileName' | 'size'>, detail: string): Promise<{ ok: true; request: SecretRequest; rotated: boolean } | { ok: false; error: string }> {
    const now = this.iso()
    const prior = this.find(r.projectId, r.name)
    // r2 (F5): a rotation is for a stored grant; if that grant was revoked meanwhile, nothing comes back to life.
    if (r.kind === 'rotate' && !prior) {
      r.status = 'revoked'; r.closedAt = this.iso()
      await this.save()
      return { ok: false as const, error: 'This secret was revoked; an agent must ask for it again.' }
    }
    const rotated = !!prior
    const record: StoredSecret = {
      projectId: r.projectId, name: r.name, enc, last4: meta.last4,
      createdAt: prior?.createdAt ?? now, updatedAt: now, lastUsedAt: prior?.lastUsedAt ?? null, consumers: prior?.consumers ?? [],
      scope: r.scope, requesterPaneId: r.scope === 'requester' ? r.requesterPaneId : null, destinations: r.destinations,
      envFile: r.envFile, railway: r.railway, purpose: r.purpose, requestedBy: r.requestedBy,
      // r2: a rotation is the same key (its incarnation and the human's Founder only carry on); a new key is a new
      // incarnation. Founder only is cleared only by the human's toggle.
      ...(r.kind === 'rotate' ? (prior?.inc ? { inc: prior.inc } : {}) : { inc: randomUUID() }),
      ...(prior?.founderOnly ? { founderOnly: true as const } : {}),
      ...(meta.type ? { type: meta.type, fileName: meta.fileName, size: meta.size } : {}),
    }
    this.state.secrets = this.state.secrets.filter((s) => s !== prior).concat(record)
    r.status = 'set'; r.closedAt = now
    await this.save()
    await this.audit({ event: rotated ? 'rotate' : 'set', projectId: r.projectId, name: r.name, agent: 'human', paneId: null, detail })
    return { ok: true as const, request: { ...r }, rotated }
  }

  decline(requestId: string): Promise<SecretRequest | null> {
    return this.serial(async () => {
      const r = this.state.requests.find((x) => x.id === requestId)
      if (!r || r.status !== 'pending' || this.lockedReason()) return null
      r.status = 'declined'; r.closedAt = this.iso()
      // 439: a declined shared key stays declined for that project: a later use is refused without a new card; only an
      // explicit request asks again.
      if (r.kind === 'allow') this.putGrant(r, 'denied')
      await this.save()
      await this.audit({ event: 'decline', projectId: r.projectId, name: r.name, agent: 'human', paneId: null, detail: `asked by ${r.requestedBy}`, ...(r.kind === 'allow' ? { org: true as const } : {}) })
      return { ...r }
    })
  }

  /**
   * 661: an agent asks for a secret that is ALREADY stored for its project, naming a destination the grant lacks
   * (ToneHill, 16-19 Nov: writeEnv said 403, request said 409 "already stored", rotate kept the grant; the founder
   * retyped the value under a second name). This opens a `grant` ask: the human answers Allow or Decline on a card, no
   * value is typed, and ONLY `grantAllow` (reached from the app's top frame, host.ts `answerAllow`) changes the grant.
   * Asking changes nothing. Null: no project secret of that name (the caller goes on to a shared key or a new request).
   */
  askGrant(input: RequestInput): Promise<{ ok: true; request: SecretRequest; existing: boolean } | { ok: false; status: 403 | 409; error: string } | null> {
    return this.serial(async () => {
      const s = this.find(input.projectId, input.name)
      if (!s) return null
      const adds = input.destinations.filter((d) => !s.destinations.includes(d))
      if (!adds.length) return { ok: false as const, status: 409 as const, error: `${input.name} is already stored for this project; use it by name, or workspace.secrets.rotate to replace its value` }
      if (s.type && adds.some((d) => d !== 'exec')) return { ok: false as const, status: 403 as const, error: `${input.name} is a file; it goes only to commands (workspace.secrets.exec)` }
      if (s.scope === 'requester' && s.requesterPaneId !== input.requesterPaneId) return { ok: false as const, status: 403 as const, error: `${input.name} is scoped to the agent that requested it; only that agent can ask to use it another way` }
      const destinations = SECRET_DESTINATIONS.filter((d) => s.destinations.includes(d) || adds.includes(d))
      const r = await this.requestUnlocked({
        ...input, scope: s.scope, destinations, adds,
        envFile: adds.includes('env-file') ? input.envFile ?? '.env' : s.envFile,
        railway: adds.includes('railway') ? input.railway : s.railway,
        ...(s.type ? { type: s.type } : {}),
      }, 'grant')
      return { ok: true as const, ...r }
    })
  }

  /** 661: the human's Allow on a `grant` card: the stored secret keeps its value and gains the asked destinations. */
  grantAllow(requestId: string): Promise<{ ok: true; request: SecretRequest } | { ok: false; error: string }> {
    return this.serial(async () => {
      const locked = this.lockedReason()
      if (locked) return { ok: false as const, error: LOCKED_ERROR(locked) }
      await this.sweep()
      const r = this.state.requests.find((x) => x.id === requestId)
      if (!r || r.kind !== 'grant' || r.status !== 'pending') return { ok: false as const, error: r ? `This request is ${r.status}.` : 'Unknown request.' }
      const s = this.find(r.projectId, r.name)
      // A revoke closes its open asks, so this is a backstop: never a grant for a secret that is gone.
      if (!s) { r.status = 'revoked'; r.closedAt = this.iso(); await this.save(); return { ok: false as const, error: `${r.name} is no longer stored for this project.` } }
      const adds = (r.adds ?? []).filter((d) => !s.destinations.includes(d))
      if (s.type && adds.some((d) => d !== 'exec')) return { ok: false as const, error: `${r.name} is a file; it goes only to commands.` }
      s.destinations = SECRET_DESTINATIONS.filter((d) => s.destinations.includes(d) || adds.includes(d))
      if (adds.includes('env-file')) s.envFile = r.envFile ?? '.env'
      if (adds.includes('railway')) s.railway = r.railway
      r.status = 'set'; r.closedAt = this.iso()
      await this.save()
      await this.audit({ event: 'allow', projectId: r.projectId, name: r.name, agent: 'human', paneId: null, detail: `for ${r.requestedBy}; added destinations ${adds.join(',') || 'none (already granted)'}; value unchanged` })
      return { ok: true as const, request: { ...r } }
    })
  }

  /**
   * May this caller use these names through `destination`? On success the decrypted values come back for the
   * ONE spawn/write the caller is about to make; nothing keeps them. A refusal is audited as `denied`.
   */
  checkUse(projectId: string, names: string[], destination: SecretDestination, caller: { paneId: string | null; agent: string }): Promise<UseCheck> {
    return this.serial(async () => {
      const values: Record<string, string> = {}
      const files: Record<string, UseFile> = {}
      const records: StoredSecret[] = []
      const auth: UseAuth[] = []
      const locked = this.lockedReason()
      if (locked) {
        for (const name of names) await this.audit({ event: 'denied', projectId, name, agent: caller.agent, paneId: caller.paneId, detail: `${destination}: store locked` })
        return { ok: false, status: 503, error: LOCKED_ERROR(locked), locked: true } // the same answer as the route gate
      }
      // 439 s1 r2 (the agent's review #4): expiry is decided BEFORE the open-ask dedupe below, so the first use after the
      // 24 h lifetime asks again at once (PM answer a) instead of waiting for the next timer sweep.
      await this.sweep()
      // r3: an outstanding capture is never dropped, so past the limit a new use is refused before any value leaves.
      if (this.inFlight.size > IN_FLIGHT_MAX) {
        const error = `over ${IN_FLIGHT_MAX} uses of secrets are still running and not reported yet; nothing was injected. Try again when some finish.`
        for (const name of names) await this.audit({ event: 'denied', projectId, name, agent: caller.agent, paneId: caller.paneId, detail: `${destination}: ${error}` })
        return { ok: false, status: 503, error }
      }
      for (const name of names) {
        const org = this.find(projectId, name) ? undefined : this.findOrg(name)
        const deny = async (status: 403 | 404 | 409, error: string, ask?: string): Promise<UseCheck> => {
          await this.audit({ event: 'denied', projectId, name, agent: caller.agent, paneId: caller.paneId, detail: `${destination}: ${error}`, ...(org ? { org: true as const } : {}) })
          return { ok: false, status, error, ...(ask ? { ask } : {}) }
        }
        // 439: the project's own key first; else a shared key, only through this project's allowed grant.
        const s = this.find(projectId, name) ?? (org && this.orgRecord(org, projectId))
        if (org && !s) {
          if (!shareCovers(org.share, projectId)) return deny(403, `${name} is a shared key that is not shared with this project; only the human can share it`)
          const grant = this.findGrant(projectId, name)
          if (grant?.state === 'denied') return deny(403, `the human declined ${name} for this project; ask with workspace.secrets.request only if they say so`)
          const pending = this.state.requests.some((r) => r.status === 'pending' && r.projectId === projectId && r.name === name)
          return deny(409, pending ? `${name} is a shared key; the human has not allowed it for this project yet` : `${name} is a shared key not yet allowed for this project`, pending ? undefined : name)
        }
        if (!s) {
          const pending = this.state.requests.some((r) => r.status === 'pending' && r.projectId === projectId && r.name === name)
          return deny(pending ? 409 : 404, pending ? `${name} has been requested and the human has not set it yet` : `no secret named ${name} in this project (ask with workspace.secrets.request)`)
        }
        if (s.scope === 'requester' && s.requesterPaneId !== caller.paneId) return deny(403, `${name} is scoped to the agent that requested it`)
        if (!s.destinations.includes(destination)) return deny(403, `${name} was not granted for ${destination} (granted: ${s.destinations.join(', ')}); ask for it with workspace.secrets.request({ name: "${name}", purpose, destinations: ["${destination}"] }): the human allows it with one click, the stored value stays and nothing is retyped`)
        if (!this.cipher.available()) return deny(409, 'the system keychain is not available')
        let payload: SecretPayload
        try { payload = decodeSecretPayload(this.cipher.decrypt(s.enc)) } catch { return deny(409, `${name} could not be decrypted on this machine; ask for it again`) }
        // The redactor learned it at load; registering again costs nothing and keeps this path closed on its own.
        learnSecretForRedaction(name, payload)
        // 587: a file goes only to a command, as a private copy (never an env value, a .env line or Railway).
        if (payload.kind === 'file') {
          if (destination !== 'exec') return deny(403, `${name} is a file; it goes only to commands (workspace.secrets.exec)`)
          files[name] = { fileName: payload.fileName, bytes: payload.bytes, fields: payload.fields }
        } else values[name] = payload.value
        records.push({ ...s })
        const inc = org ? org.inc : s.inc
        if (!inc) return deny(409, `${name} has no key identity; reopen the app`) // never: load gives every key one
        auth.push({ id: randomUUID(), name, projectId, paneId: caller.paneId, org: !!org, inc, ...(org ? { grantId: this.findGrant(projectId, name)?.id } : {}) })
      }
      // r5 (F4.1): the pane's exposure is persisted BEFORE any value leaves the store, so an exit between injection
      // and completion still holds this pane's history in a later locked session. No record, no value.
      // r3: identities minted at load are written here at the latest, before any value leaves.
      if ((caller.paneId && !(this.state.usedPanes ?? []).includes(caller.paneId)) || this.migrationPending) {
        const before = this.state.usedPanes
        if (caller.paneId && !(before ?? []).includes(caller.paneId)) this.state.usedPanes = [caller.paneId, ...(before ?? [])]
        try { await this.save() } catch {
          this.state.usedPanes = before
          for (const name of names) await this.audit({ event: 'denied', projectId, name, agent: caller.agent, paneId: caller.paneId, detail: `${destination}: exposure could not be recorded` }).catch(() => undefined)
          return { ok: false, status: 503, error: 'the secret store could not record that this pane uses a secret, so nothing was injected' }
        }
      }
      for (const a of auth) this.inFlight.set(a.id, a)
      return { ok: true, values, files, records, auth }
    })
  }

  /** Audit a refusal made outside `checkUse` (an obvious print, an env file git would commit). r3: a refusal after the
   *  check settles its captures (`auth`) once the denial is in the audit, so they never count as running. r4: as noteUse,
   *  a capture already settled is skipped BEFORE appending (a retried multi-key denial adds only what failed), one this
   *  store never issued throws, and a failed append keeps its capture. An uncaptured denial is always its own line. */
  deny(projectId: string, names: string[], caller: { paneId: string | null; agent: string }, detail: string, auth?: UseAuth[]): Promise<void> {
    return this.serial(async () => {
      for (const name of names) {
        const a = auth?.find((x) => x.name === name && x.projectId === projectId)
        if (a && this.reported.has(a.id)) continue // already in the audit
        if (a && !this.inFlight.has(a.id)) throw new Error(`unknown use authorization for ${name}: this store did not issue it`)
        await this.audit({ event: 'denied', projectId, name, agent: caller.agent, paneId: caller.paneId, detail })
        if (a) this.settle(a.id)
      }
    })
  }

  /** r3: a capture is in the audit (as a use or a denial): it leaves the running set and a repeat report is a no-op. */
  private settle(id: string): void {
    if (!this.inFlight.delete(id)) return
    this.reported.add(id)
    for (const old of this.reported) { if (this.reported.size <= REPORTED_KEPT) break; this.reported.delete(old) }
  }

  /**
   * Record a use: last used, the consumer, and an audit line with what was run (never a value). r2: the use is the one
   * checkUse authorized (`auth`, its capture; without it, the oldest unreported capture for this project, pane and
   * name). It is audited from that capture even when its key or grant is gone or replaced since; only the key or grant
   * that authorized it records it. r3: the capture is settled only after its audit line is appended (a failed append can
   * be retried with the same capture); a repeat report is a no-op, and a capture this store never issued is an error.
   */
  noteUse(projectId: string, names: string[], caller: { paneId: string | null; agent: string }, detail: string, auth?: UseAuth[]): Promise<void> {
    return this.serial(async () => {
      const now = this.iso()
      for (const name of names) {
        const a = auth
          ? auth.find((x) => x.name === name && x.projectId === projectId)
          : [...this.inFlight.values()].find((x) => x.name === name && x.projectId === projectId && x.paneId === caller.paneId)
        if (auth && (!a || this.reported.has(a.id))) continue // already in the audit
        if (a && !this.inFlight.has(a.id)) throw new Error(`unknown use authorization for ${name}: this store did not issue it`)
        // 439: a shared key's use is recorded on this project's grant (the Keys tab's per-project usage).
        const own = this.find(projectId, name)
        const s = own ?? (this.findOrg(name) ? this.findGrant(projectId, name) : undefined)
        const same = !a || (a.org ? !own && !!s && (s as OrgGrant).id === a.grantId && (s as OrgGrant).state === 'allowed' && this.findOrg(name)?.inc === a.inc : !!own && own.inc === a.inc)
        if (!a && !s) continue
        if (s && same) {
          s.lastUsedAt = now
          s.consumers = [caller.agent, ...s.consumers.filter((c) => c !== caller.agent)].slice(0, MAX_CONSUMERS)
        }
        const org = a ? a.org : !!s && !('enc' in s)
        await this.audit({ event: 'use', projectId, name, agent: caller.agent, paneId: caller.paneId, detail: same ? detail : `${detail}; authorized at its start; that key or grant has changed since`, ...(org ? { org: true as const } : {}) })
        if (a) this.settle(a.id)
      }
      // r4/r5: remember the pane (already recorded by checkUse before the value left; kept for direct callers). Never
      // evicted by count (F4.2): only `pruneUsedPanes` removes a pane, once its history is gone.
      if (caller.paneId && !(this.state.usedPanes ?? []).includes(caller.paneId)) this.state.usedPanes = [caller.paneId, ...(this.state.usedPanes ?? [])]
      await this.save()
    })
  }

  /**
   * Delete a grant. r2 (F5): its open requests (a pending rotation) close as `revoked` too, so a late value can never
   * bring it back; the caller retires their cards (`closedRequests`).
   * r4 (F4): while the store is LOCKED a revoke is QUEUED, never written. If the queued revokes cover every
   * undecryptable value, the store unlocks and the queue is applied then, as an ordinary unlocked write that keeps
   * every other record byte-for-byte. `queued: true` means it waits for that.
   */
  revoke(projectId: string, name: string, caller: { paneId: string | null; agent: string }): Promise<{ revoked: boolean; queued: boolean; closedRequests: string[] }> {
    return this.serial(async () => {
      const key = keyOf(projectId, name)
      if (!this.holds(key)) return { revoked: false, queued: false, closedRequests: [] }
      if (this.lockedReason() || this.revokeQueue.size) {
        this.revokeQueue.add(key)
        await this.audit({ event: 'revoke', projectId, name, agent: caller.agent, paneId: caller.paneId, detail: 'queued: store locked' })
        if (this.lockedReason()) return { revoked: false, queued: true, closedRequests: [] }
        // The queue clears the lock: apply it now (unlocked), then this revoke with it.
        const closedRequests: string[] = []
        for (const k of [...this.revokeQueue]) {
          const [p, n] = k.split('\0')
          closedRequests.push(...this.removeGrant(p, n))
        }
        const applied = [...this.revokeQueue]
        this.revokeQueue.clear()
        await this.save()
        for (const k of applied) { const [p, n] = k.split('\0'); await this.audit({ event: 'revoke', projectId: p, name: n, agent: caller.agent, paneId: caller.paneId, detail: 'applied: store unlocked' }) }
        return { revoked: true, queued: false, closedRequests }
      }
      const closed = this.removeGrant(projectId, name)
      await this.save()
      await this.audit({ event: 'revoke', projectId, name, agent: caller.agent, paneId: caller.paneId, ...(closed.length ? { detail: `closed ${closed.length} open request(s)` } : {}) })
      return { revoked: true, queued: false, closedRequests: closed }
    })
  }

  /** In memory only: drop one grant and close its open requests. Returns the closed request ids. 439: for ORG_PROJECT,
   *  the shared key itself, every project's grant of it and every open ask for it (its allow cards). */
  private removeGrant(projectId: string, name: string): string[] {
    const org = projectId === ORG_PROJECT
    if (org) {
      this.state.orgSecrets = this.orgs().filter((o) => o.name !== name)
      this.state.orgGrants = this.grants().filter((g) => g.name !== name)
    } else this.state.secrets = this.state.secrets.filter((x) => !(x.projectId === projectId && x.name === name))
    this.undecryptable.delete(keyOf(projectId, name))
    const now = this.iso()
    const closed = this.state.requests.filter((r) => r.status === 'pending' && r.name === name && (org ? r.org || r.kind === 'allow' : r.projectId === projectId && r.kind !== 'allow'))
    for (const r of closed) { r.status = 'revoked'; r.closedAt = now }
    return closed.map((r) => r.id)
  }

  list(projectId: string): Promise<{ secrets: SecretView[]; requests: SecretRequestView[] }> {
    return this.serial(async () => {
      await this.sweep()
      const secrets = this.state.secrets.filter((s) => s.projectId === projectId).map((s): SecretView => ({
        name: s.name, last4: s.last4, createdAt: s.createdAt, updatedAt: s.updatedAt, lastUsedAt: s.lastUsedAt,
        consumers: [...s.consumers], scope: s.scope, destinations: [...s.destinations], purpose: s.purpose, ...fileView(s),
      }))
      // 439: the shared keys shared with THIS project, by name, with this project's grant only: never their last 4,
      // never which other projects use them. The project's own key of the same name hides the shared one.
      for (const o of this.orgs()) {
        if (!shareCovers(o.share, projectId) || secrets.some((s) => s.name === o.name)) continue
        const g = this.findGrant(projectId, o.name)
        const pending = this.state.requests.some((r) => r.status === 'pending' && r.kind === 'allow' && r.projectId === projectId && r.name === o.name)
        secrets.push({
          name: o.name, last4: '••••', createdAt: o.createdAt, updatedAt: o.rotatedAt ?? o.createdAt, lastUsedAt: g?.lastUsedAt ?? null,
          consumers: [...(g?.consumers ?? [])], scope: 'project', destinations: [...(g?.state === 'allowed' ? g.destinations : o.destinations)], purpose: o.purpose,
          org: true, grant: pending ? 'pending' : g?.state ?? 'none',
        })
      }
      const requests = this.state.requests.filter((r) => r.projectId === projectId).map(requestView)
      return { secrets, requests }
    })
  }

  // ---- 439: shared keys. Agents reach them only through askOrg / checkUse / noteUse / list; everything below askOrg
  // is the human's, called from renderer IPC in host.ts (no HTTP route reaches it).

  /** A project's view of a shared key, as the stored-secret record the use routes expect, when its grant allows it. */
  private orgRecord(o: OrgSecret, projectId: string): StoredSecret | undefined {
    const g = this.findGrant(projectId, o.name)
    if (!g || g.state !== 'allowed' || !shareCovers(o.share, projectId)) return undefined
    return {
      projectId, name: o.name, enc: o.enc, last4: o.last4, createdAt: o.createdAt, updatedAt: o.rotatedAt ?? o.createdAt, lastUsedAt: g.lastUsedAt,
      consumers: [...g.consumers], scope: 'project', requesterPaneId: null, destinations: g.destinations.filter((d) => o.destinations.includes(d)),
      envFile: g.envFile, railway: g.railway, purpose: o.purpose, requestedBy: g.requestedBy,
    }
  }

  /** In memory: record the human's answer for the project an allow request came from. */
  private putGrant(r: SecretRequest, state: OrgGrant['state']): void {
    const prior = this.findGrant(r.projectId, r.name)
    const grant: OrgGrant = {
      name: r.name, projectId: r.projectId, state, destinations: r.destinations, envFile: r.envFile, railway: r.railway,
      decidedAt: this.iso(), requestedBy: r.requestedBy, lastUsedAt: prior?.lastUsedAt ?? null, consumers: prior?.consumers ?? [], id: randomUUID(),
    }
    this.state.orgGrants = this.grants().filter((g) => g !== prior).concat(grant)
  }

  /**
   * An agent asks for (or first uses) `input.name` in its project. Null when no shared key has that name (the 306
   * request path applies). Otherwise the human's allow card is due (`ok`), or the reason it is not: the key is not
   * shared with this project, it may not go where the agent asks, or it is already allowed for all of that.
   */
  askOrg(input: RequestInput): Promise<OrgAsk | null> {
    return this.serial(async () => {
      const o = this.findOrg(input.name)
      if (!o || this.find(input.projectId, input.name)) return null
      const locked = this.lockedReason()
      if (locked) throw new Error(LOCKED_ERROR(locked))
      if (!shareCovers(o.share, input.projectId)) return { ok: false as const, status: 403 as const, error: `${input.name} is a shared key that is not shared with this project; only the human can share it` }
      const extra = input.destinations.filter((d) => !o.destinations.includes(d))
      if (extra.length) return { ok: false as const, status: 403 as const, error: `the shared key ${input.name} may not go to ${extra.join(', ')} (it may go to: ${o.destinations.join(', ')})` }
      const g = this.findGrant(input.projectId, input.name)
      if (g?.state === 'allowed' && input.destinations.every((d) => g.destinations.includes(d))) return { ok: false as const, status: 409 as const, error: `${input.name} is already allowed for this project; use it by name` }
      // A wider ask keeps what was allowed and adds the new destinations, so a yes never narrows a grant.
      const destinations = g?.state === 'allowed' ? o.destinations.filter((d) => input.destinations.includes(d) || g.destinations.includes(d)) : input.destinations
      return { ok: true as const, ...await this.requestUnlocked({ ...input, scope: 'project', destinations, envFile: input.envFile ?? g?.envFile, railway: input.railway ?? g?.railway }, 'allow') }
    })
  }

  /** The human's Allow on an allow card. `shareAll` also shares the key with every project. */
  orgAllow(requestId: string, opts: { shareAll?: boolean } = {}): Promise<{ ok: true; request: SecretRequest } | { ok: false; error: string }> {
    return this.serial(async () => {
      const locked = this.lockedReason()
      if (locked) return { ok: false as const, error: LOCKED_ERROR(locked) }
      await this.sweep()
      const r = this.state.requests.find((x) => x.id === requestId)
      if (!r || r.kind !== 'allow' || r.status !== 'pending') return { ok: false as const, error: r ? `This request is ${r.status}.` : 'Unknown request.' }
      const o = this.findOrg(r.name)
      if (!o) { r.status = 'revoked'; r.closedAt = this.iso(); await this.save(); return { ok: false as const, error: 'This shared key was revoked meanwhile.' } }
      if (opts.shareAll) o.share = 'all'
      if (!shareCovers(o.share, r.projectId)) return { ok: false as const, error: `${r.name} is no longer shared with ${r.projectName || 'this project'}.` }
      this.putGrant({ ...r, destinations: r.destinations.filter((d) => o.destinations.includes(d)) }, 'allowed')
      r.status = 'set'; r.closedAt = this.iso()
      await this.save()
      await this.audit({ event: 'allow', projectId: r.projectId, name: r.name, agent: 'human', paneId: null, detail: `for ${r.requestedBy}; destinations ${r.destinations.join(',')}${opts.shareAll ? '; shared with all projects' : ''}`, org: true })
      return { ok: true as const, request: { ...r } }
    })
  }

  /**
   * The human shares a project's key with other projects. Its ciphertext moves as it is (no value is decrypted or
   * entered), and the source project keeps using it through an allowed grant with the same destinations and targets.
   */
  orgPromote(projectId: string, name: string, share: OrgShare): Promise<{ ok: true } | { ok: false; error: string }> {
    return this.serial(async () => {
      const locked = this.lockedReason()
      if (locked) return { ok: false as const, error: LOCKED_ERROR(locked) }
      const s = this.find(projectId, name)
      if (!s) return { ok: false as const, error: `No key named ${name} in that project.` }
      const blocked = this.promoteBlock(s)
      if (blocked) return { ok: false as const, error: blocked }
      const now = this.iso()
      const projects = share === 'all' ? 'all' as const : { projects: [...new Set([projectId, ...share.projects])] }
      // r2: the same key moves (its incarnation and the human's Founder only with it).
      this.orgs().push({ name, enc: s.enc, last4: s.last4, share: projects, destinations: [...s.destinations], purpose: s.purpose, createdAt: now, rotatedAt: null, promotedFrom: { projectId }, inc: s.inc ?? randomUUID(), ...(s.founderOnly ? { founderOnly: true as const } : {}) })
      this.grants().push({ name, projectId, state: 'allowed', destinations: [...s.destinations], envFile: s.envFile, railway: s.railway, decidedAt: now, requestedBy: s.requestedBy, lastUsedAt: s.lastUsedAt, consumers: [...s.consumers], id: randomUUID() })
      this.state.secrets = this.state.secrets.filter((x) => x !== s)
      await this.save()
      await this.audit({ event: 'promote', projectId, name, agent: 'human', paneId: null, detail: `shared with ${projects === 'all' ? 'all projects' : `${projects.projects.length} project(s)`}`, org: true })
      return { ok: true as const }
    })
  }

  private promoteBlock(s: StoredSecret): string | undefined {
    if (s.scope === 'requester') return `${s.name} may be used only by the agent that asked for it, so it cannot be shared.`
    // 587: a file secret stays in its project (the shared-key paths carry no file type yet).
    if (s.type) return `${s.name} is a file secret (${secretFileTypeLabel(s.type)}); file secrets stay in their project for now.`
    if (this.findOrg(s.name)) return `A shared key named ${s.name} already exists.`
    return undefined
  }

  /**
   * The human changes who a shared key reaches. A project it no longer reaches has its grant turned `denied` and its
   * open ask closed (the value stays; nothing else changes). Returns the closed request ids (their cards retire).
   */
  orgSetShare(name: string, share: OrgShare): Promise<{ ok: true; closedRequests: string[] } | { ok: false; error: string }> {
    return this.serial(async () => {
      const locked = this.lockedReason()
      if (locked) return { ok: false as const, error: LOCKED_ERROR(locked) }
      const o = this.findOrg(name)
      if (!o) return { ok: false as const, error: `No shared key named ${name}.` }
      o.share = share === 'all' ? 'all' : { projects: [...new Set(share.projects)] }
      const now = this.iso()
      const dropped: string[] = []
      for (const g of this.grants()) if (g.name === name && g.state === 'allowed' && !shareCovers(o.share, g.projectId)) { g.state = 'denied'; g.decidedAt = now; dropped.push(g.projectId) }
      const closed = this.state.requests.filter((r) => r.status === 'pending' && r.kind === 'allow' && r.name === name && !shareCovers(o.share, r.projectId))
      for (const r of closed) { r.status = 'revoked'; r.closedAt = now }
      await this.save()
      await this.audit({ event: 'share', projectId: ORG_PROJECT, name, agent: 'human', paneId: null, detail: `${o.share === 'all' ? 'all projects' : `${o.share.projects.length} project(s)`}${dropped.length ? `; stopped for ${dropped.join(',')}` : ''}`, org: true })
      return { ok: true as const, closedRequests: closed.map((r) => r.id) }
    })
  }

  /**
   * 439 s2 (the founder's go, 18 Oct: "add in permissions that agents can share keys"): a LEAD of the project that owns
   * `name` shares it with other projects (workspace.secrets.share; the route checks the caller is that project's lead).
   * No value is decrypted or entered: a project key becomes a shared key with its ciphertext as it is (as orgPromote),
   * or a shared key this project owns reaches more projects. Each added project gets an allowed grant at once (the
   * share was the decision), so its first use raises no card; every use is still audited per project, and the human's
   * Undo (orgUndoShare) restores what this changed. Refused: a key the human marked founder only, a shared key another
   * project owns, a key only its requesting agent may use, and a project the human declined or stopped sharing it with.
   */
  agentShare(input: { projectId: string; name: string; toProjects: string[]; agent: string; paneId: string | null; sessionId?: string | null; projectNames?: Record<string, string> }): Promise<AgentShareResult> {
    return this.serial(async () => {
      const locked = this.lockedReason()
      if (locked) return { ok: false as const, status: 503 as const, error: LOCKED_ERROR(locked) }
      const { projectId, name, agent, paneId } = input
      const label = (p: string) => input.projectNames?.[p] || p
      const to = [...new Set(input.toProjects)].filter((p) => p && p !== projectId && p !== ORG_PROJECT)
      if (!to.length) return { ok: false as const, status: 409 as const, error: 'name at least one other project to share it with' }
      const s = this.find(projectId, name)
      const o = s ? undefined : this.findOrg(name)
      if (!s && !o) return { ok: false as const, status: 404 as const, error: `no key named ${name} in this project` }
      if (s?.founderOnly || o?.founderOnly) return { ok: false as const, status: 403 as const, error: `${name} is kept by the human: only the human can share it (Keys tab)` }
      if (s) {
        const blocked = this.promoteBlock(s)
        if (blocked) return { ok: false as const, status: 409 as const, error: blocked }
      }
      if (o && o.promotedFrom?.projectId !== projectId) return { ok: false as const, status: 403 as const, error: `${name} is a shared key that another project owns: only a lead of that project, or the human, can share it` }
      if (o && o.share === 'all') return { ok: false as const, status: 409 as const, error: `${name} is already shared with all projects` }
      const reached = o && o.share !== 'all' ? o.share.projects : []
      const added = to.filter((p) => !reached.includes(p))
      if (!added.length) return { ok: false as const, status: 409 as const, error: `${name} is already shared with ${to.map(label).join(', ')}` }
      const refused = added.filter((p) => this.findGrant(p, name)?.state === 'denied')
      if (refused.length) return { ok: false as const, status: 403 as const, error: `the human declined or stopped sharing ${name} for ${refused.map(label).join(', ')}; only they can share it there again` }

      const now = this.iso()
      const id = randomUUID()
      let promoted: OrgShareRecord['promoted']
      let key: OrgSecret
      if (s) {
        const { enc, last4, ...meta } = s
        promoted = { ...meta, consumers: [...s.consumers], destinations: [...s.destinations] }
        key = { name, enc, last4, share: { projects: [projectId] }, destinations: [...s.destinations], purpose: s.purpose, createdAt: now, rotatedAt: null, promotedFrom: { projectId }, inc: s.inc ?? randomUUID() }
        this.orgs().push(key)
        this.grants().push({ name, projectId, state: 'allowed', destinations: [...s.destinations], envFile: s.envFile, railway: s.railway, decidedAt: now, requestedBy: s.requestedBy, lastUsedAt: s.lastUsedAt, consumers: [...s.consumers], id: randomUUID() })
        this.state.secrets = this.state.secrets.filter((x) => x !== s)
      } else key = o!
      key.inc ??= randomUUID() // a shared key from before r2 gets its incarnation with its first lead share
      key.share = { projects: [...(key.share === 'all' ? [] : key.share.projects), ...added] }
      // An added project was not on the share, so it has no open ask and no grant but a denied one (refused above).
      // Its grant may do what the key may do; a .env goes to the project's own `.env` (as a first-use ask asks for),
      // and Railway to whatever that project folder is linked to.
      for (const p of added) {
        this.state.orgGrants = this.grants().filter((g) => !(g.name === name && g.projectId === p))
        this.grants().push({
          name, projectId: p, state: 'allowed', destinations: [...key.destinations], ...(key.destinations.includes('env-file') ? { envFile: '.env' } : {}),
          decidedAt: now, requestedBy: agent, lastUsedAt: null, consumers: [], sharedBy: id, id: randomUUID(),
        })
      }
      const record: OrgShareRecord = { id, name, projectId, toProjects: added, agent, paneId, sessionId: input.sessionId ?? null, at: now, inc: key.inc, ...(promoted ? { promoted } : {}) }
      this.state.orgShares = [...this.shares(), record].slice(-ORG_SHARES_KEPT)
      await this.save()
      await this.audit({ event: 'share', projectId, name, agent, paneId, detail: `shared by a lead with ${added.join(',')}${promoted ? '; made a shared key from this project key' : ''}`, org: true })
      return { ok: true as const, record: { ...record, toProjects: [...added] } }
    })
  }

  /** 439 s2: why the human's Undo of a lead's share can no longer run, else undefined. */
  private undoBlock(rec: OrgShareRecord): string | undefined {
    if (rec.undoneAt) return 'This share was already undone.'
    const o = this.findOrg(rec.name)
    if (!o) return `${rec.name} is no longer a shared key (revoked, or that share was undone).`
    // r3: a row from before r2 cannot prove which key it shared.
    if (!rec.inc) return 'This share was made before this version; change sharing in Settings → Secrets instead.'
    // r2: the same name may be a different key now (revoked and made again, perhaps by another project).
    if (o.inc !== rec.inc || o.promotedFrom?.projectId !== rec.projectId) return `This key has changed since; nothing undone (${rec.name} was revoked or replaced after this share).`
    if (o.share === 'all') return `${rec.name} has since been shared with all projects: change who it reaches on the Keys tab.`
    return undefined
  }

  /**
   * 439 s2: the human's Undo of a lead's share (the toast's button or the Keys tab's history row; top frame only, in
   * host.ts). It removes the projects that share added, with the grants it made that are still its own (a project the
   * human allowed or stopped since keeps that decision), and closes nothing else. When the share had turned a project
   * key into a shared key and the key now reaches only its own project again, it is a project key again, exactly as
   * it was, with the current ciphertext (a rotation since is kept) and the use record its grant collected.
   */
  orgUndoShare(id: string): Promise<{ ok: true; record: OrgShareRecord; removed: string[] } | { ok: false; error: string }> {
    return this.serial(async () => {
      const locked = this.lockedReason()
      if (locked) return { ok: false as const, error: LOCKED_ERROR(locked) }
      const rec = this.shares().find((x) => x.id === id)
      if (!rec) return { ok: false as const, error: 'Unknown share.' }
      const blocked = this.undoBlock(rec)
      if (blocked) return { ok: false as const, error: blocked }
      const o = this.findOrg(rec.name)!
      const ours = this.grants().filter((g) => g.name === rec.name && g.sharedBy === rec.id && g.state === 'allowed')
      const removed = ours.map((g) => g.projectId)
      this.state.orgGrants = this.grants().filter((g) => !ours.includes(g))
      const kept = (o.share as { projects: string[] }).projects.filter((p) => !removed.includes(p))
      o.share = { projects: kept }
      let demoted = false
      if (rec.promoted && kept.length === 1 && kept[0] === rec.projectId && !this.find(rec.projectId, rec.name)) {
        const g = this.findGrant(rec.projectId, rec.name)
        // r2: the human's Founder only is the shared key's CURRENT flag, never the one saved at the share.
        const { founderOnly: _was, ...was } = rec.promoted
        this.state.secrets.push({
          ...was, enc: o.enc, last4: o.last4, updatedAt: o.rotatedAt ?? rec.promoted.updatedAt,
          lastUsedAt: g?.lastUsedAt ?? rec.promoted.lastUsedAt, consumers: g ? [...g.consumers] : [...rec.promoted.consumers],
          ...(o.inc ? { inc: o.inc } : {}), ...(o.founderOnly ? { founderOnly: true as const } : {}),
        })
        this.state.orgSecrets = this.orgs().filter((x) => x !== o)
        this.state.orgGrants = this.grants().filter((x) => x.name !== rec.name)
        demoted = true
      }
      rec.undoneAt = this.iso()
      await this.save()
      await this.audit({ event: 'unshare', projectId: rec.projectId, name: rec.name, agent: 'human', paneId: null, detail: `undid ${rec.agent}'s share with ${removed.join(',') || 'no project still on it'}${demoted ? '; a project key again' : ''}`, org: true })
      return { ok: true as const, record: { ...rec, toProjects: [...rec.toProjects] }, removed }
    })
  }

  /** 439 s2: the human's "Founder only" on the Keys tab (a project key, or a shared key with ORG_PROJECT). */
  setFounderOnly(projectId: string, name: string, on: boolean): Promise<{ ok: true } | { ok: false; error: string }> {
    return this.serial(async () => {
      const locked = this.lockedReason()
      if (locked) return { ok: false as const, error: LOCKED_ERROR(locked) }
      const k: { founderOnly?: true } | undefined = projectId === ORG_PROJECT ? this.findOrg(name) : this.find(projectId, name)
      if (!k) return { ok: false as const, error: `No key named ${name} there.` }
      if (on) k.founderOnly = true
      else delete k.founderOnly
      await this.save()
      await this.audit({ event: 'founder-only', projectId, name, agent: 'human', paneId: null, detail: on ? 'on' : 'off', ...(projectId === ORG_PROJECT ? { org: true as const } : {}) })
      return { ok: true as const }
    })
  }

  /** The human's "Rotate…" on a shared key: a request the masked dialog answers (no card, no agent). */
  orgRotate(name: string, projectName: string): Promise<{ ok: true; request: SecretRequest } | { ok: false; error: string }> {
    return this.serial(async () => {
      const o = this.findOrg(name)
      if (!o) return { ok: false as const, error: `No shared key named ${name}.` }
      const { request } = await this.requestUnlocked({
        projectId: ORG_PROJECT, projectName, name, purpose: o.purpose, scope: 'project', destinations: o.destinations,
        requesterPaneId: null, requesterSessionId: null, requestedBy: 'you',
      }, 'rotate', true)
      return { ok: true as const, request }
    })
  }

  /** The Keys tab: every shared key with its projects, and the project keys that could be shared. Never a value. */
  orgSnapshot(): Promise<OrgKeysSnapshot> {
    return this.serial(async () => {
      await this.sweep()
      const keys = this.orgs().map((o) => {
        const byShare = new Map(this.shares().map((x) => [x.id, x.agent]))
        const grants: OrgKeyView['grants'] = this.grants().filter((g) => g.name === o.name).map((g) => ({
          projectId: g.projectId, state: g.state, destinations: [...g.destinations], lastUsedAt: g.lastUsedAt, requestedBy: g.requestedBy,
          ...(g.sharedBy && byShare.has(g.sharedBy) ? { sharedBy: byShare.get(g.sharedBy)! } : {}),
        }))
        for (const r of this.state.requests) {
          if (r.status !== 'pending' || r.kind !== 'allow' || r.name !== o.name) continue
          const at = grants.findIndex((g) => g.projectId === r.projectId)
          const row = { projectId: r.projectId, state: 'pending' as const, destinations: [...r.destinations], lastUsedAt: at >= 0 ? grants[at].lastUsedAt : null, requestedBy: r.requestedBy }
          if (at >= 0) grants[at] = row; else grants.push(row)
        }
        const used = grants.map((g) => g.lastUsedAt).filter((t): t is string => !!t).sort()
        return {
          name: o.name, last4: o.last4, purpose: o.purpose, share: o.share === 'all' ? 'all' as const : { projects: [...o.share.projects] }, destinations: [...o.destinations],
          createdAt: o.createdAt, rotatedAt: o.rotatedAt, ...(o.promotedFrom ? { promotedFrom: { ...o.promotedFrom } } : {}), grants, lastUsedAt: used.at(-1) ?? null,
          ...(o.founderOnly ? { founderOnly: true as const } : {}),
        }
      })
      const projectKeys = this.state.secrets.map((s) => {
        const blocked = this.promoteBlock(s)
        return { projectId: s.projectId, name: s.name, purpose: s.purpose, destinations: [...s.destinations], lastUsedAt: s.lastUsedAt, ...(blocked ? { blocked } : {}), ...(s.founderOnly ? { founderOnly: true as const } : {}) }
      })
      // 439 s2: the lead shares, newest first, each with whether Undo can still run.
      const shares: OrgShareView[] = this.shares().slice(-50).reverse().map((x) => {
        const undoBlocked = x.undoneAt ? undefined : this.undoBlock(x)
        return { id: x.id, name: x.name, projectId: x.projectId, toProjects: [...x.toProjects], by: x.agent, at: x.at, ...(x.undoneAt ? { undoneAt: x.undoneAt } : {}), ...(undoBlocked ? { undoBlocked } : {}) }
      })
      return { keys, projectKeys, shares, locked: this.lockedReason() }
    })
  }

  /** A shared key's audit lines (who, when, which project, what ran), newest first. Never a value: none is audited. */
  orgUsage(name: string, limit = 100): Promise<OrgUsageLine[]> {
    return this.serial(async () => {
      let text = ''
      try { text = await fsp.readFile(this.auditPath, 'utf8') } catch { return [] }
      const out: OrgUsageLine[] = []
      for (const line of text.split('\n').reverse()) {
        if (!line) continue
        let e: AuditEntry
        try { e = JSON.parse(line) as AuditEntry } catch { continue }
        if (e.name !== name || !(e.org || e.projectId === ORG_PROJECT)) continue
        out.push({ at: e.at, event: e.event, projectId: e.projectId, agent: e.agent, ...(e.detail ? { detail: e.detail } : {}) })
        if (out.length >= limit) break
      }
      return out
    })
  }

  /** Every stored value with its name, for the redactor at boot. Undecryptable entries are skipped. */
  allForRedaction(): Promise<Array<{ name: string; value: string }>> {
    return this.serial(() => {
      if (!this.cipher.available()) return []
      const out: Array<{ name: string; value: string }> = []
      for (const s of [...this.state.secrets, ...this.orgs()]) {
        try {
          const p = decodeSecretPayload(this.cipher.decrypt(s.enc))
          // 587: a file is its redaction pieces, never one megabyte-long value.
          for (const value of p.kind === 'text' ? [p.value] : redactionPiecesOf(p)) out.push({ name: s.name, value })
        } catch { /* a key from another machine: skip */ }
      }
      return out
    })
  }
}

export function requestView(r: SecretRequest): SecretRequestView {
  return { requestId: r.id, name: r.name, kind: r.kind, status: r.status, requestedBy: r.requestedBy, createdAt: r.createdAt, expiresAt: r.expiresAt, ...(r.type ? { type: r.type } : {}), ...(r.adds ? { adds: [...r.adds] } : {}) }
}

/** 587: a file secret's list fields: its type and the chosen file's name (never its content). */
function fileView(s: StoredSecret): Pick<SecretView, 'type' | 'fileName'> {
  return s.type ? { type: s.type, ...(s.fileName ? { fileName: s.fileName } : {}) } : {}
}
