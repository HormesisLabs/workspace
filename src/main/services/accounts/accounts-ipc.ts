import type { IpcMain } from 'electron'
import { existsSync } from 'fs'
import { homedir } from 'os'
import { BrowserWindow } from 'electron'
import { ACCOUNTS_CHANGED_EVENT, ACCOUNTS_IPC, DEFAULT_CLAUDE_ACCOUNT_ID, loginExpiryOf, type AccountProfile, type AccountsResult, type MoveAllResult } from '../../../shared/accounts'
import type { SignInPlans } from '../../../shared/sign-in-plan'
import { signedInNow } from './login-health'
import { signInPlansFrom, watchRenewal, type RenewalOutcome } from './login-renew'
import { randomUUID } from 'crypto'
import { pushToast } from '../toast'
import { effectiveDefaultId, identityOf, signInProblem } from './identity-host'
import { watchForSignIn } from './signin-watch'
import { getLogger } from '../logger'
import { accountStore, type AccountStore } from './profiles'
import { accountFacts } from './account-facts'
import { provisionClaudeProfile, type ProvisionReport } from './provision'
import { backfillFolderTrust } from './folder-trust'
import { syncProfilePermissions } from './permission-sync-host'
import { ptyManager } from '../pty-manager'
import { tabStore } from '../tab-store'

/**
 * Human-only account management (S4): renderer IPC, deliberately not an HTTP
 * route — every agent pane holds the local API key, and an agent must not be
 * able to add a subscription or open a sign-in on the human's behalf. Agents
 * get the read-only `GET /api/accounts` and an `account` argument on spawn.
 */

const logger = getLogger('accounts')

export interface AccountsHostDeps {
  store(): AccountStore
  provision(profile: AccountProfile): Promise<ProvisionReport>
  /** Open a claude pane on `profile` so the human can complete the provider's
   *  own sign-in there. Returns the new tab id. 730: `command` (default `claude`): `claude /login` opens the sign-in screen
   *  at start, for a folder whose sign-in ran out (Claude starts at its composer there, "Not logged in · run /login"). */
  openLoginPane(profile: AccountProfile, where: { cwd: string; domainId: string | null }, command?: string): { tabId: string; paneId: string }
  /** The sign-in pane already open for this profile, if any. */
  findLoginPane?(profileId: string): { tabId: string; paneId: string; domainId: string | null } | null
  /** Why new work can't go to this profile yet (not signed in), or null. */
  signInProblem?(profile: AccountProfile): string | null
  /** The default for new agents that can take work. */
  effectiveDefaultId?(): string
  /** statusbar-v2: live Claude agents pinned to a profile (remove is refused while any run). */
  agentsOn?(profileId: string): number
  /** Start noticing when this profile finishes signing in. */
  watchSignIn?(profile: AccountProfile): void
  /** Test seam; defaults to fs.existsSync. */
  dirExists?(path: string): boolean
  /** 207: merge the default config's permission allow-list into this profile's settings.json. */
  syncPermissions?(profile: AccountProfile): unknown
  /** 730: watch the renewal pane's own session (`where`) in `profile`'s folder for its /login success since `since`; the taker
   *  says whether it is recorded. `onEnd` on any end. Returns a stop. */
  watchRenewal?(profile: AccountProfile, where: { cwd: string; sessionId: string; paneId: string }, since: number, onProof: (at: number) => RenewalOutcome, onEnd: () => void): () => void
  /** 730 r2: the id given to the renewal pane's Claude session (`claude --session-id`). Test seam. */
  newSessionId?(): string
  /** 730: the account fingerprint signed in on the profile's folder now (`.claude.json`), or null when unreadable. */
  fingerprintOf?(profile: AccountProfile): string | null
  /** 730: the sign-in pane's job is done. */
  closeSignInPanes?(profileId: string): void
  /** 730: tell the renderer an account's sign-in state changed. */
  changed?(): void
  now?(): number
  log?(line: string): void
}

async function defaultProvision(profile: AccountProfile): Promise<ProvisionReport> {
  const config = await import('../claude-config')
  const { claudeMcpJsonPath } = await import('../claude-paths')
  const settings = await import('../settings')
  const store = accountStore()
  return provisionClaudeProfile(profile, {
    defaultClaudeDir: store.defaultClaudeDir(),
    defaultMcpJson: claudeMcpJsonPath(),
    install: (opts) => config.installIntoClaude(opts),
    statusLine: { enabled: settings.getClaudePlanUsageSync, enable: (t) => config.enableClaudeStatusLine(t) },
  })
}

/**
 * The sign-in pane is a plain SHELL running interactive `claude` in the
 * profile's config dir — not an agent pane: no `--session-id`, no
 * `--permission-mode`, no spawn curtain or agent-readiness gating. Claude's
 * first-run screens (theme, login method, browser) need the human's keys and
 * nothing else in the way (founder.140: four agent-style sign-in panes sat on
 * the theme picker behind the Settings overlay).
 */
function defaultOpenLoginPane(profile: AccountProfile, where: { cwd: string; domainId: string | null }, command = 'claude'): { tabId: string; paneId: string } {
  const sessionId = ptyManager.create({
    cwd: where.cwd,
    domainId: where.domainId ?? undefined,
    kind: 'shell',
    autoCommand: command,
    accountProfileId: profile.id,
  })
  try {
    const tab = tabStore.addTab({ sessionId, domainId: where.domainId, cwd: where.cwd, title: `Sign in · ${profile.label}`, paneKind: 'shell', signInFor: profile.id })
    return { tabId: tab.id, paneId: tab.activePaneId }
  } catch (err) {
    ptyManager.kill(sessionId)
    throw err
  }
}

const signInWatches = new Map<string, () => void>()
/** 730: one renewal watch per profile (a second click on Sign in focuses the pane and keeps the first watch). */
/** 730 r3 (review r2 item 1): the watch on each profile's CURRENT renewal, with the session it reads. A new renewal pane
 *  replaces it (the old watch is stopped); an old watch's end never removes its successor. */
const renewWatches = new Map<string, { sessionId: string; stop: () => void }>()
/** 730 r2: the renewal each profile's sign-in pane was opened for: the pane, its own Claude session and project, since when. */
type Renewal = { paneId: string; cwd: string; sessionId: string; since: number; dir: string | null }
const renewals = new Map<string, Renewal>()
/** Profiles whose signed-in folder's account could not be read yet (logged once). */
const waitingIdentity = new Set<string>()
/** Test hook: forget every renewal and its watch (each is stopped). */
export function __resetRenewWatches(): void { for (const w of [...renewWatches.values()]) w.stop(); renewWatches.clear(); renewals.clear(); waitingIdentity.clear() }
/** Part 3: a re-sign runs in a FRESH folder; when it completes, the identity decides (same → adopt the folder; different → it stays a new account). */
const resignOf = new Map<string, string>()
/** Part 3: "Add account" placeholders are renamed to the email's local part once signed in. */
const placeholderLabels = new Set<string>()

/** What a completed sign-in on `temp` means for the profile it re-signs: pure, tested. */
export function resolveResign(original: { id: string; label: string; fingerprint?: string }, tempFp: string): { outcome: 'adopt' } | { outcome: 'fork'; notice: string } {
  if (!original.fingerprint || original.fingerprint === tempFp) return { outcome: 'adopt' }
  return { outcome: 'fork', notice: `The sign-in was a different Claude account, so "${original.label}" was left untouched and the new account was added as its own row.` }
}

export function defaultWatchSignIn(profile: AccountProfile): void {
  if (!profile.configDir || signInWatches.has(profile.id)) return
  const stop = watchForSignIn({
    dir: profile.configDir,
    check: () => identityOf(profile).state === 'signed-in',
    onSignedIn: () => {
      signInWatches.delete(profile.id)
      logger.info(`account ${profile.id} signed in`)
      // 193: the sign-in pane is not an agent and its job is done.
      const closed = tabStore.closeSignInPanes(profile.id)
      if (closed) logger.info(`account ${profile.id}: closed ${closed} sign-in pane(s)`)
      try { completeSignIn(profile) } catch (err) { logger.warn(`sign-in completion for ${profile.id}: ${message(err)}`) }
      backfillFolderTrust() // 577: a new account starts with every project the human added
      for (const win of BrowserWindow.getAllWindows()) win.webContents.send(ACCOUNTS_CHANGED_EVENT)
    },
  })
  signInWatches.set(profile.id, () => { stop(); signInWatches.delete(profile.id) })
}

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err))

/** Part 3: what a finished sign-in does — a re-sign adopts or forks; a placeholder takes the email's local part; else the plain notice. */
function completeSignIn(profile: AccountProfile): void {
  const store = accountStore()
  const id = identityOf(profile)
  const fp = id.state === 'signed-in' ? id.fp : null
  const originalId = resignOf.get(profile.id)
  if (originalId) {
    resignOf.delete(profile.id)
    const original = store.get(originalId)
    if (original && fp && profile.configDir) {
      const r = resolveResign(original, fp)
      if (r.outcome === 'adopt') {
        store.adoptDir(original.id, profile.id) // the temporary record goes; its folder is now the original's
        pushToast({ severity: 'info', title: `Re-signed: ${original.label}`, detail: 'Same account, fresh sign-in, in a new folder; the old folder was not touched.', ttlMs: 8000 })
        return
      }
      relabelByEmail(profile)
      pushToast({ severity: 'warn', title: `Added as a new account instead of re-signing ${original.label}`, detail: r.notice, ttlMs: 0 })
      return
    }
  }
  if (placeholderLabels.has(profile.id)) { placeholderLabels.delete(profile.id); relabelByEmail(profile) }
  pushToast({ severity: 'info', title: `Signed in: ${store.get(profile.id)?.label ?? profile.label}`, detail: 'This account can now run agents.', ttlMs: 8000 })
}

/** The email's local part as the label (display only; the email itself is never persisted). */
function relabelByEmail(profile: AccountProfile): void {
  try {
    const local = accountFacts(profile.id)?.email?.split('@')[0]?.trim()
    if (local) accountStore().rename(profile.id, local.slice(0, 40))
  } catch { /* the placeholder label stays */ }
}

export class AccountsHost {
  constructor(private readonly deps: AccountsHostDeps) {}

  /** The list as the human should see it: the default is the one new agents
   *  actually get; a chosen default that is not signed in yet is "pending". */
  private view() {
    const snap = this.deps.store().snapshot()
    const effective = this.deps.effectiveDefaultId?.() ?? snap.defaultId
    return effective === snap.defaultId ? snap : { ...snap, defaultId: effective, pendingDefaultId: snap.defaultId }
  }

  list(): AccountsResult {
    return { ok: true, snapshot: this.view() }
  }

  async create(label: unknown): Promise<AccountsResult> {
    try {
      const profile = this.deps.store().create(label)
      const report = await this.provision(profile)
      if (report.errors.length) logger.warn(`account ${profile.id} provisioned with issues: ${report.errors.join('; ')}`)
      logger.info(`account ${profile.id} created (linked ${report.linked.join(',') || 'none'}; mcp=${report.mcp} hooks=${report.hooks})`)
      return { ok: true, snapshot: this.view(), profile }
    } catch (err) {
      return { ok: false, error: message(err) }
    }
  }

  rename(id: unknown, label: unknown): AccountsResult {
    try {
      if (typeof id !== 'string') throw new Error('invalid account id')
      const profile = this.deps.store().rename(id, label)
      return { ok: true, snapshot: this.deps.store().snapshot(), profile }
    } catch (err) {
      return { ok: false, error: message(err) }
    }
  }

  setDefault(id: unknown): AccountsResult {
    try {
      if (typeof id !== 'string') throw new Error('invalid account id')
      const profile = this.deps.store().get(id)
      if (!profile) throw new Error('account not found')
      const problem = this.deps.signInProblem?.(profile)
      if (problem) throw new Error(problem)
      this.deps.store().setDefault(id)
      return { ok: true, snapshot: this.view() }
    } catch (err) {
      return { ok: false, error: message(err) }
    }
  }

  /** Part 3: add an account = a fresh, dedicated folder every time; nothing existing is touched. The row is named by the email once signed in. */
  async addAccount(input: unknown): Promise<AccountsResult & { tabId?: string }> {
    const data = (input ?? {}) as { cwd?: unknown; domainId?: unknown; label?: unknown }
    try {
      const n = this.deps.store().snapshot().profiles.length
      const label = typeof data.label === 'string' && data.label.trim() ? data.label.trim() : `Account ${n + 1}`
      const profile = this.deps.store().create(label)
      if (typeof data.label !== 'string' || !data.label.trim()) placeholderLabels.add(profile.id)
      return this.openLogin({ id: profile.id, cwd: data.cwd, domainId: data.domainId })
    } catch (err) {
      return { ok: false, error: message(err) }
    }
  }

  /** Part 3: re-sign = sign in again in a FRESH folder. Same identity → the profile adopts the folder (old one untouched);
   *  a different identity → it becomes a new account and the profile is left as it was. Never overwrites a folder. */
  async resign(input: unknown): Promise<AccountsResult & { tabId?: string }> {
    const data = (input ?? {}) as { id?: unknown; cwd?: unknown; domainId?: unknown }
    try {
      const original = typeof data.id === 'string' ? this.deps.store().get(data.id) : null
      if (!original) throw new Error('account not found')
      if (!original.configDir) throw new Error('the default account signs in through Claude itself')
      const temp = this.deps.store().create(`${original.label} (re-sign)`.slice(0, 40))
      resignOf.set(temp.id, original.id)
      return this.openLogin({ id: temp.id, cwd: data.cwd, domainId: data.domainId })
    } catch (err) {
      return { ok: false, error: message(err) }
    }
  }

  /**
   * 730: sign a profile's folder in again IN PLACE, the built-in default (~/.claude) included: its agents read only the
   * Keychain item of the folder they run in, so a re-sign into a fresh folder leaves them stopped. Only for a folder whose
   * sign-in ran out (685's record). Opens `claude /login` there; when that session's transcript shows "Login successful"
   * (written after the pane opened, `login-renew.ts`), the folder works again from that moment: the expiry clears without a
   * reply from any stopped pane, and 726's recovery carries them on at Health's next pass. A sign-in that changed the
   * folder's account records nothing here: the login card (login-events) asks which account the agents use.
   */
  async renewLogin(input: unknown): Promise<AccountsResult & { tabId?: string }> {
    const data = (input ?? {}) as { id?: unknown; cwd?: unknown; domainId?: unknown }
    try {
      const profile = typeof data.id === 'string' ? this.deps.store().get(data.id) : null
      if (!profile) throw new Error('account not found')
      if (!loginExpiryOf(profile)) throw new Error(`the sign-in in "${profile.label}"'s folder works; nothing to renew`)
      if (typeof data.cwd !== 'string' || !data.cwd) throw new Error('cwd required')
      const open = this.deps.findLoginPane?.(profile.id)
      if (open) {
        // r2 (review r1 item 1): the pane already open is watched for ITS OWN session, in the project it was opened in,
        // never the cwd of this click. A sign-in pane this renewal did not open has no session to read: say so.
        const mine = renewals.get(profile.id)
        if (!mine || mine.paneId !== open.paneId) throw new Error(`a sign-in pane for "${profile.label}" is already open: finish it there or close it, then sign in again`)
        this.watchRenewalOf(profile, mine)
        return { ok: true, snapshot: this.view(), profile, tabId: open.tabId, paneId: open.paneId, domainId: open.domainId, existing: true }
      }
      // The default folder is the boot install's (never ~/.claude from here: tests do not isolate HOME).
      if (profile.configDir) await this.provision(profile)
      if (typeof data.domainId !== 'string' || !data.domainId) throw new Error('open a project first, then sign in')
      const since = this.now()
      const sessionId = this.deps.newSessionId?.() ?? randomUUID()
      const pane = this.deps.openLoginPane(profile, { cwd: data.cwd, domainId: data.domainId }, `claude --session-id ${sessionId} /login`)
      const renewal: Renewal = { paneId: pane.paneId, cwd: data.cwd, sessionId, since, dir: profile.configDir }
      renewals.set(profile.id, renewal)
      this.watchRenewalOf(profile, renewal)
      this.deps.log?.(`account ${profile.id}: renewing the sign-in in its own folder (${profile.configDir ?? '~/.claude'}), session ${sessionId}`)
      return { ok: true, snapshot: this.view(), profile, tabId: pane.tabId, paneId: pane.paneId, domainId: data.domainId, existing: false }
    } catch (err) {
      return { ok: false, error: message(err) }
    }
  }

  private now(): number { return this.deps.now?.() ?? Date.now() }

  /** One watch per profile, on its current renewal's own pane and session (r3, review r2 item 1): the watch of an earlier
   *  pane (cancelled, closed, then Sign in again before its next poll) is stopped and replaced, and it watches only while
   *  ITS pane lives, never "any sign-in pane of the profile". */
  private watchRenewalOf(profile: AccountProfile, renewal: Renewal): void {
    if (!this.deps.watchRenewal) return
    const current = renewWatches.get(profile.id)
    if (current?.sessionId === renewal.sessionId) return
    current?.stop()
    renewWatches.delete(profile.id)
    let ended = false
    const entry = { sessionId: renewal.sessionId, stop: () => {} }
    entry.stop = this.deps.watchRenewal(profile, { cwd: renewal.cwd, sessionId: renewal.sessionId, paneId: renewal.paneId }, renewal.since, (at) => this.renewed(profile.id, renewal.dir, at, renewal.sessionId),
      () => { ended = true; if (renewWatches.get(profile.id) === entry) renewWatches.delete(profile.id) })
    if (!ended) renewWatches.set(profile.id, entry)
  }

  /**
   * 730: the renewal pane's /login worked at `at`. `done`: the folder's proof is saved, the pane closes. `retry` (r2,
   * review r1 items 2 and 3): the folder's account can't be read right now while the profile knows its account, or the
   * save failed (the store keeps nothing it could not write); the expiry and the pane stay, and the next poll asks again.
   * `reject`: the folder is no longer the profile's, or it now holds another account (the login card asks). Public for tests.
   */
  renewed(profileId: string, dir: string | null, at: number, sessionId?: string): RenewalOutcome {
    // r3: a renewal record is cleared only by its own session's outcome (a newer pane's record stays).
    const forget = () => { if (sessionId === undefined || renewals.get(profileId)?.sessionId === sessionId) renewals.delete(profileId) }
    const store = this.deps.store()
    const profile = store.get(profileId)
    if (!profile || profile.configDir !== dir) {
      forget()
      this.deps.log?.(`account ${profileId}: a sign-in finished in ${dir ?? '~/.claude'}, which is no longer its folder; nothing recorded`)
      return 'reject'
    }
    const fp = this.deps.fingerprintOf?.(profile) ?? null
    if (!fp) {
      if (!waitingIdentity.has(profileId)) this.deps.log?.(`account ${profileId}: signed in, but the account in its folder can't be read yet; its expiry stays until it can`)
      waitingIdentity.add(profileId)
      return 'retry'
    }
    waitingIdentity.delete(profileId)
    if (profile.fingerprint && fp !== profile.fingerprint) {
      forget()
      this.deps.log?.(`account ${profileId}: the sign-in in its folder is another Claude account now; the login card asks which one its agents use`)
      return 'reject'
    }
    try {
      store.noteLogin(profile.id, signedInNow(profile.configDir, at, profile.login))
    } catch (err) {
      this.deps.log?.(`account ${profileId}: signed in, but saving it failed (${message(err)}); its expiry stays, tried again`)
      return 'retry'
    }
    forget()
    this.deps.log?.(`account ${profileId}: signed in again in its own folder at ${new Date(at).toISOString()}; its sign-in works, and agents stopped there carry on`)
    this.deps.closeSignInPanes?.(profile.id)
    this.deps.changed?.()
    return 'done'
  }

  /** 730: per profile, its folder and the agents stopped at a sign-in by the folder they run in (Settings' one line). */
  signInPlans(stopped: Array<{ profileId: string; launchDir: string | null | undefined }>, home: string): SignInPlans {
    return signInPlansFrom(this.deps.store().snapshot().profiles, stopped, home)
  }

  /** statusbar-v2: forget a profile — refused for the default and while agents run on it (they would lose their pin). */
  remove(id: unknown): AccountsResult {
    try {
      if (typeof id !== 'string') throw new Error('invalid account id')
      const live = this.deps.agentsOn?.(id) ?? 0
      if (live > 0) throw new Error(`${live} agent${live === 1 ? '' : 's'} still run on this profile; move them first (Move all agents to…)`)
      this.deps.store().remove(id)
      return { ok: true, snapshot: this.view() }
    } catch (err) {
      return { ok: false, error: message(err) }
    }
  }

  async openLogin(input: unknown): Promise<AccountsResult & { tabId?: string }> {
    const data = (input ?? {}) as { id?: unknown; cwd?: unknown; domainId?: unknown }
    try {
      const profile = typeof data.id === 'string' ? this.deps.store().get(data.id) : null
      if (!profile) throw new Error('account not found')
      if (!profile.configDir) throw new Error('the default account signs in through Claude itself')
      if (typeof data.cwd !== 'string' || !data.cwd) throw new Error('cwd required')
      // One sign-in pane per profile: a second click focuses the first.
      const open = this.deps.findLoginPane?.(profile.id)
      if (open) {
        this.deps.watchSignIn?.(profile)
        return { ok: true, snapshot: this.view(), profile, tabId: open.tabId, paneId: open.paneId, domainId: open.domainId, existing: true }
      }
      // Re-provision first: idempotent, and repairs a directory whose hooks were
      // removed, so the account works for agents as soon as sign-in completes.
      await this.provision(profile)
      // In a PROJECT: the grid renders tabs per project only, so a project-less
      // tab is never on screen (signin-fix R1). The renderer passes the shown one.
      if (typeof data.domainId !== 'string' || !data.domainId) throw new Error('open a project first, then sign in')
      const pane = this.deps.openLoginPane(profile, { cwd: data.cwd, domainId: data.domainId })
      this.deps.watchSignIn?.(profile)
      return { ok: true, snapshot: this.view(), profile, tabId: pane.tabId, paneId: pane.paneId, domainId: data.domainId, existing: false }
    } catch (err) {
      return { ok: false, error: message(err) }
    }
  }

  /** Provision one profile now (import uses it). */
  provisionOne(profile: AccountProfile): Promise<ProvisionReport> {
    return this.provision(profile)
  }

  /** Every provisioning path (create, sign-in, import, boot) ends with the
   *  permission sync (207), AFTER the settings.json seed so the seed is not skipped. */
  private async provision(profile: AccountProfile): Promise<ProvisionReport> {
    const report = await this.deps.provision(profile)
    try {
      this.deps.syncPermissions?.(profile)
    } catch (err) {
      logger.warn(`account ${profile.id} permission sync failed: ${message(err)}`)
    }
    return report
  }

  /** Boot: keep every profile's hooks/MCP/statusline current (idempotent). */
  async provisionAll(): Promise<void> {
    for (const profile of this.deps.store().snapshot().profiles) {
      if (!profile.configDir) continue
      // A deleted account folder stays deleted until the human signs in again
      // (Settings → Accounts → Sign in re-creates it). Recreating it here would
      // turn the pinned panes' "folder missing" error into fresh, signed-out
      // sessions (T4.3).
      if (!(this.deps.dirExists ?? existsSync)(profile.configDir)) {
        logger.warn(`account ${profile.id} folder is missing (${profile.configDir}); not recreating it at boot`)
        continue
      }
      try {
        const r = await this.provision(profile)
        if (r.errors.length) logger.warn(`account ${profile.id} provisioning: ${r.errors.join('; ')}`)
      } catch (err) {
        logger.warn(`account ${profile.id} provisioning failed: ${message(err)}`)
      }
    }
  }
}

export const accountsHost = new AccountsHost({
  store: accountStore,
  provision: defaultProvision,
  openLoginPane: defaultOpenLoginPane,
  findLoginPane: (id) => tabStore.findSignInPane(id),
  signInProblem: (p) => signInProblem(p),
  effectiveDefaultId: () => effectiveDefaultId(),
  agentsOn: (id) => tabStore.listActiveAgentPanes().filter((p) => p.kind === 'claude' && (p.accountProfileId ?? DEFAULT_CLAUDE_ACCOUNT_ID) === id).length,
  watchSignIn: defaultWatchSignIn,
  syncPermissions: syncProfilePermissions,
  watchRenewal: (profile, where, since, onProof, onEnd) => watchRenewal({ claudeDir: accountStore().claudeDirFor(profile), cwd: where.cwd, sessionId: where.sessionId, since, onProof, onEnd, open: () => { const leaf = tabStore.findPaneById(where.paneId)?.leaf; return !!leaf && !leaf.archived && leaf.signInFor === profile.id } }),
  fingerprintOf: (profile) => { const id = identityOf(profile); return id.state === 'signed-in' ? id.fp : null },
  closeSignInPanes: (id) => { const closed = tabStore.closeSignInPanes(id); if (closed) logger.info(`account ${id}: closed ${closed} sign-in pane(s)`) },
  changed: () => { for (const win of BrowserWindow.getAllWindows()) win.webContents.send(ACCOUNTS_CHANGED_EVENT) },
  log: (line) => logger.info(line),
})

/** 730: the live Claude agents stopped at a sign-in (their own block or Claude's sign-in screen), with the folder their
 *  process was launched in (undefined: unknown, the profile's folder is assumed). */
function stoppedAtSignIn(): Array<{ profileId: string; launchDir: string | null | undefined }> {
  const out: Array<{ profileId: string; launchDir: string | null | undefined }> = []
  for (const p of tabStore.listActiveAgentPanes()) {
    if (p.kind !== 'claude' || ptyManager.capacityStopOf(p.sessionId)?.kind !== 'login') continue
    out.push({ profileId: p.accountProfileId ?? DEFAULT_CLAUDE_ACCOUNT_ID, launchDir: ptyManager.getAccountConfigDir(p.sessionId) })
  }
  return out
}

export function registerAccountsHandlers(ipc: Pick<IpcMain, 'handle'>, host: AccountsHost = accountsHost): void {
  ipc.handle(ACCOUNTS_IPC.list, () => host.list())
  ipc.handle(ACCOUNTS_IPC.create, (_e, input: { label?: unknown } | null) => host.create(input?.label))
  ipc.handle(ACCOUNTS_IPC.rename, (_e, input: { id?: unknown; label?: unknown } | null) => host.rename(input?.id, input?.label))
  ipc.handle(ACCOUNTS_IPC.setDefault, (_e, input: { id?: unknown } | null) => host.setDefault(input?.id))
  ipc.handle(ACCOUNTS_IPC.openLogin, (_e, input: unknown) => host.openLogin(input))
  ipc.handle(ACCOUNTS_IPC.remove, (_e, input: { id?: unknown } | null) => host.remove(input?.id))
  ipc.handle(ACCOUNTS_IPC.add, (_e, input: unknown) => host.addAccount(input))
  ipc.handle(ACCOUNTS_IPC.resign, (_e, input: unknown) => host.resign(input))
  ipc.handle(ACCOUNTS_IPC.renewLogin, (_e, input: unknown) => host.renewLogin(input))
  ipc.handle(ACCOUNTS_IPC.signInPlans, () => host.signInPlans(stoppedAtSignIn(), homedir()))
  // statusbar-v2 "Move all agents to…": one move-when-idle per agent on the source account (idle ones move at once).
  // 606: `check` asks nothing to move and returns the batch's one low-credit question, if any; without the
  // human's `confirmLowQuota`, a batch the < 10 % gate holds is refused whole, before any member moves.
  ipc.handle(ACCOUNTS_IPC.moveAll, async (_e, input: { from?: unknown; to?: unknown; confirmLowQuota?: unknown; check?: unknown } | null): Promise<MoveAllResult> => {
    const from = typeof input?.from === 'string' ? input.from : null, to = typeof input?.to === 'string' ? input.to : null
    if (!from || !to) return { ok: false, error: 'from and to are required', queued: 0, moved: 0, failed: [] }
    if (from === to) return { ok: false, error: 'that is the account they are already on', queued: 0, moved: 0, failed: [] }
    const { queueMoveWhenIdle, openMoveBatch, batchLowQuota } = await import('./move-when-idle-host')
    const { liveAccountGroups } = await import('./account-groups-host')
    const members = new Set(liveAccountGroups().members.get(from) ?? [from])
    const panes = tabStore.listActiveAgentPanes().filter((p) => p.kind === 'claude' && members.has(p.accountProfileId ?? DEFAULT_CLAUDE_ACCOUNT_ID))
    const confirmLowQuota = typeof input?.confirmLowQuota === 'number' ? input.confirmLowQuota : undefined
    const ask = batchLowQuota(to, panes.map((p) => p.paneId), confirmLowQuota)
    const none = { queued: 0, moved: 0, failed: [], members: panes.length }
    if (ask?.percentLeft === 0) return { ok: false, error: `not moved: ${ask.error}`, ...none }
    const lowQuota = ask ? { percentLeft: ask.percentLeft, resetsAt: ask.resetsAt, label: ask.label, gated: ask.gated } : undefined
    if (input?.check === true) return { ok: true, ...none, ...(lowQuota ? { lowQuota } : {}) }
    if (ask) return { ok: false, error: `not moved: ${ask.error}`, ...none, lowQuota }
    const out: MoveAllResult = { ok: true, queued: 0, moved: 0, failed: [], members: panes.length }
    // 263: ONE summary for the whole batch: the agents that move now and the ones that move later at their idle boundary.
    const batch = openMoveBatch(`move-all:${from}:${to}:${Date.now()}`)
    try {
      for (const p of panes) {
        const r = await queueMoveWhenIdle({ paneId: p.paneId, account: to, caller: null, confirmLowQuota, batch })
        if (!r.ok) out.failed.push({ paneId: p.paneId, title: p.displayName, error: r.error })
        else if (r.queued) out.queued++
        else out.moved++
      }
    } finally {
      batch.release()
    }
    return out
  })
}
