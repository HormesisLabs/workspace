import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, statSync, writeFileSync } from 'fs'
import { homedir } from 'os'
import { isAbsolute, join } from 'path'
import { randomBytes } from 'crypto'
import { assertPrimaryForGlobalWrite } from '../instance'
import { app } from 'electron'
import { TERMS_AUTO_DEFAULTS, isTermsTraining, type TermsAutoSettings, type TermsTraining } from '../../../shared/terms-accept'
import {
  ACCOUNT_ID_RE,
  DEFAULT_CLAUDE_ACCOUNT_ID,
  normalizeAccountLabel,
  type AccountProfile,
  type AccountsSnapshot,
  AUTO_SWITCH_DEFAULTS,
  type AutoSwitchSettings,
  type FolderLogin,
} from '../../../shared/accounts'
import { adoptedNow, signedInNow } from './login-health'

/**
 * Account profile store — `userData/account-profiles.json`.
 *
 * Holds labels and config-directory REFERENCES only. The file never contains a
 * token, key, email or provider account id; the provider's own `/login` keeps
 * credentials inside the directory (or its Keychain entry), and nothing here
 * reads them (T4.5).
 *
 * Binding rule (§5 "Pinning"): a profile id is written onto the pane leaf at
 * spawn and every later respawn — restore, restart, unarchive — reuses it. A
 * leaf with no id predates accounts and is the implicit default profile, NOT
 * whatever "default for new agents" is set to now: changing that setting must
 * never move an existing conversation to another subscription.
 */

const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567'

interface StoreFile {
  version: 1
  defaultId?: string
  profiles: AccountProfile[]
  autoSwitch?: AutoSwitchSettings
  /** 519: accept Claude's new terms by itself, with the training he chose there. Founder-only (IPC from the app window), OFF by default. */
  termsAuto?: TermsAutoSettings
}

export interface AccountStoreOptions {
  /** Absolute path of the JSON store. */
  file: () => string
  /** Parent of per-account config dirs (`~/.claude-accounts`). */
  accountsRoot?: () => string
  /** Claude's default config dir (`~/.claude`). */
  defaultClaudeDir?: () => string
  now?: () => number
  random?: (n: number) => Buffer
}

export function newAccountId(random: (n: number) => Buffer = randomBytes): string {
  const bytes = random(8)
  let id = ''
  for (let i = 0; i < 8; i++) id += BASE32[bytes[i] % 32]
  return `acct_${id}`
}

export class AccountStore {
  private data: StoreFile | null = null

  constructor(private readonly opts: AccountStoreOptions) {}

  private accountsRoot(): string {
    return this.opts.accountsRoot?.() ?? join(homedir(), '.claude-accounts')
  }

  defaultClaudeDir(): string {
    return this.opts.defaultClaudeDir?.() ?? join(homedir(), '.claude')
  }

  private implicitDefault(): AccountProfile {
    return { id: DEFAULT_CLAUDE_ACCOUNT_ID, label: 'Default Claude', provider: 'claude', configDir: null, createdAt: 0 }
  }

  private load(): StoreFile {
    if (this.data) return this.data
    let parsed: StoreFile = { version: 1, profiles: [] }
    try {
      const raw = JSON.parse(readFileSync(this.opts.file(), 'utf8')) as Partial<StoreFile>
      const profiles = Array.isArray(raw.profiles) ? raw.profiles.filter(isValidProfile).map(withValidLogin) : []
      parsed = { version: 1, defaultId: typeof raw.defaultId === 'string' ? raw.defaultId : undefined, profiles, autoSwitch: validAutoSwitch(raw.autoSwitch), termsAuto: validTermsAuto(raw.termsAuto) }
    } catch {
      /* no store yet: only the implicit default exists */
    }
    // The implicit default is always present and always first.
    if (!parsed.profiles.some((p) => p.id === DEFAULT_CLAUDE_ACCOUNT_ID)) {
      parsed.profiles.unshift(this.implicitDefault())
    }
    this.data = parsed
    return parsed
  }

  private save(): void {
    const data = this.load()
    const file = this.opts.file()
    const tmp = `${file}.tmp`
    writeFileSync(tmp, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 })
    renameSync(tmp, file)
  }

  snapshot(): AccountsSnapshot {
    const data = this.load()
    return { profiles: data.profiles.map((p) => ({ ...p })), defaultId: this.defaultId() }
  }

  get(id: string | null | undefined): AccountProfile | null {
    if (!id) return null
    return this.load().profiles.find((p) => p.id === id) ?? null
  }

  /** An id, or a label (case-insensitive) — what an agent passes as `account`. */
  resolve(ref: string | null | undefined): AccountProfile | null {
    if (typeof ref !== 'string' || !ref.trim()) return null
    const r = ref.trim()
    const byId = this.get(r)
    if (byId) return byId
    const lower = r.toLowerCase()
    const matches = this.load().profiles.filter((p) => p.label.toLowerCase() === lower)
    return matches.length === 1 ? matches[0] : null
  }

  defaultId(): string {
    const id = this.load().defaultId
    return id && this.get(id) ? id : DEFAULT_CLAUDE_ACCOUNT_ID
  }

  create(rawLabel: unknown): AccountProfile {
    // Profiles live in the SHARED ~/.claude-accounts namespace (F4-r2).
    assertPrimaryForGlobalWrite('Create a Claude account profile')
    const label = normalizeAccountLabel(rawLabel)
    if (!label) throw new Error('account label must be 1–40 characters')
    const data = this.load()
    if (data.profiles.some((p) => p.label.toLowerCase() === label.toLowerCase())) {
      throw new Error(`an account named "${label}" already exists`)
    }
    let id = newAccountId(this.opts.random)
    while (this.get(id)) id = newAccountId(this.opts.random)
    const configDir = join(this.accountsRoot(), id)
    mkdirSync(configDir, { recursive: true, mode: 0o700 })
    const profile: AccountProfile = { id, label, provider: 'claude', configDir, createdAt: (this.opts.now ?? Date.now)() }
    data.profiles.push(profile)
    this.save()
    return { ...profile }
  }

  /** The profile whose Claude config dir IS `dir` (symlinks resolved; the
   *  default profile owns `~/.claude`), or null. */
  findByConfigDir(dir: string): AccountProfile | null {
    const want = canonicalDir(dir)
    for (const p of this.load().profiles) {
      if (canonicalDir(this.claudeDirFor(p)) === want) return { ...p }
    }
    return null
  }

  /**
   * Import an EXISTING Claude config directory the human already signed in to
   * (auto-discovery, accounts-auto slice A). The profile points at the dir in
   * place: nothing is moved, copied or created.
   */
  importExisting(rawLabel: unknown, dir: string): AccountProfile {
    const label = normalizeAccountLabel(rawLabel)
    if (!label) throw new Error('account label must be 1–40 characters')
    if (!isAbsolute(dir) || !existsSync(dir) || !statSync(dir).isDirectory()) throw new Error('that folder does not exist')
    const existing = this.findByConfigDir(dir)
    if (existing) throw new Error(`that folder is already the account "${existing.label}"`)
    const data = this.load()
    if (data.profiles.some((p) => p.label.toLowerCase() === label.toLowerCase())) {
      throw new Error(`an account named "${label}" already exists`)
    }
    let id = newAccountId(this.opts.random)
    while (this.get(id)) id = newAccountId(this.opts.random)
    const profile: AccountProfile = { id, label, provider: 'claude', configDir: canonicalDir(dir), createdAt: (this.opts.now ?? Date.now)(), origin: 'imported' }
    data.profiles.push(profile)
    this.save()
    return { ...profile }
  }

  /** statusbar-v2: forget a profile. Nothing on disk is touched (the folder and its sign-in stay); the default cannot be removed. */
  remove(id: string): AccountProfile {
    const data = this.load()
    const profile = data.profiles.find((p) => p.id === id)
    if (!profile) throw new Error('account not found')
    if (data.defaultId === id) throw new Error('this profile is the default for new agents; set another default first')
    if (id === DEFAULT_CLAUDE_ACCOUNT_ID) throw new Error('the built-in default profile cannot be removed')
    data.profiles = data.profiles.filter((p) => p.id !== id)
    this.save()
    return { ...profile }
  }

  rename(id: string, rawLabel: unknown): AccountProfile {
    const label = normalizeAccountLabel(rawLabel)
    if (!label) throw new Error('account label must be 1–40 characters')
    const data = this.load()
    const profile = data.profiles.find((p) => p.id === id)
    if (!profile) throw new Error('account not found')
    if (data.profiles.some((p) => p.id !== id && p.label.toLowerCase() === label.toLowerCase())) {
      throw new Error(`an account named "${label}" already exists`)
    }
    profile.label = label
    this.save()
    return { ...profile }
  }

  setDefault(id: string): void {
    if (!this.get(id)) throw new Error('account not found')
    this.load().defaultId = id
    this.save()
  }

  /** The directory Claude Code actually uses for this profile (default → ~/.claude). */
  claudeDirFor(profile: AccountProfile): string {
    return profile.configDir ?? this.defaultClaudeDir()
  }

  /**
   * Can a Claude pane spawn on this profile right now? A missing profile or a
   * missing config directory refuses (§5 "Pinning", T4.3): a directory that is
   * gone holds neither the sign-in nor the conversations, and recreating it
   * would start a fresh, signed-out session where the human expects theirs.
   */
  claudeSpawnTarget(id: string | null | undefined): { ok: true; profile: AccountProfile; projectsDir: string } | { ok: false; error: string } {
    const profile = this.get(id ?? DEFAULT_CLAUDE_ACCOUNT_ID)
    if (!profile) return { ok: false, error: `account profile missing: ${id}` }
    if (profile.configDir && !existsSync(profile.configDir)) {
      return { ok: false, error: `The folder for account "${profile.label}" is missing (${profile.configDir}). Sign in again from Settings → Accounts, then retry.` }
    }
    return { ok: true, profile: { ...profile }, projectsDir: join(this.claudeDirFor(profile), 'projects') }
  }

  /** `<dir>/projects` for a profile id; unknown id → null (caller must refuse). */
  projectsDirFor(id: string | null | undefined): string | null {
    const profile = this.get(id ?? DEFAULT_CLAUDE_ACCOUNT_ID)
    return profile ? join(this.claudeDirFor(profile), 'projects') : null
  }

  /** Every Claude transcript root, default first. Readers that locate a
   *  conversation by id (tails, subagents, stats, discovery) search these. */
  claudeProjectsRoots(): string[] {
    const out: string[] = []
    for (const p of this.load().profiles) {
      const dir = join(this.claudeDirFor(p), 'projects')
      if (!out.includes(dir)) out.push(dir)
    }
    return out
  }

  /** Which profile holds this conversation's transcript, searching each
   *  profile's projects folders. After an account move the conversation exists
   *  under both accounts; the most recently written copy is the live one (the
   *  other is the frozen original), the same rule resolveConversationPath uses.
   *  Null when none does. Sync: used on spawn. */
  profileForClaudeSession(sessionId: string): AccountProfile | null {
    if (!/^[0-9a-f-]{36}$/i.test(sessionId)) return null
    const file = `${sessionId}.jsonl`
    let best: { profile: AccountProfile; mtime: number } | null = null
    for (const p of this.load().profiles) {
      const root = join(this.claudeDirFor(p), 'projects')
      try {
        if (!existsSync(root)) continue
        for (const folder of readdirSync(root)) {
          let path = join(root, folder, file)
          if (!existsSync(path)) path += '.gz'
          if (!existsSync(path)) continue
          const mtime = statSync(path).mtimeMs
          if (!best || mtime > best.mtime) best = { profile: p, mtime }
        }
      } catch {
        /* unreadable root: try the next profile */
      }
    }
    return best ? { ...best.profile } : null
  }

  /**
   * Record the fingerprint currently signed in on a profile's directory. The
   * FIRST one seen is kept; a different later one reports `changed` and is not
   * adopted (no automatic relabelling) until acceptFingerprint.
   */
  observeFingerprint(id: string, fp: string, now: number = Date.now()): 'verified' | 'changed' {
    const profile = this.load().profiles.find((p) => p.id === id)
    if (!profile) return 'changed'
    if (!profile.fingerprint) {
      profile.fingerprint = fp
      profile.fingerprintSeenAt = now
      this.save()
      return 'verified'
    }
    return profile.fingerprint === fp ? 'verified' : 'changed'
  }

  /** Part 3 re-sign: the profile keeps its identity and takes over the FRESH folder of the temporary profile `fromId`
   *  (whose record is dropped). The old folder stays on disk untouched (running agents keep using it until they restart). */
  adoptDir(id: string, fromId: string, now: number = Date.now()): AccountProfile {
    const data = this.load()
    const profile = data.profiles.find((p) => p.id === id)
    const from = data.profiles.find((p) => p.id === fromId)
    if (!profile || !from) throw new Error('account not found')
    if (fromId === DEFAULT_CLAUDE_ACCOUNT_ID || data.defaultId === fromId) throw new Error('cannot take over the default profile')
    if (!from.configDir) throw new Error('the temporary profile has no folder')
    profile.configDir = from.configDir
    profile.fingerprintSeenAt = now
    // 685: the adopted folder was signed in just now; a stop seen on the old folder is not this one's.
    profile.login = adoptedNow(from.configDir, now)
    data.profiles = data.profiles.filter((p) => p.id !== fromId)
    this.save()
    return { ...profile }
  }

  /** The human confirmed the account now signed in on this profile. */
  acceptFingerprint(id: string, fp: string, now: number = Date.now()): void {
    const profile = this.load().profiles.find((p) => p.id === id)
    if (!profile) throw new Error('account not found')
    profile.fingerprint = fp
    profile.fingerprintSeenAt = now
    // 685: an accepted login event is a sign-in on this folder that works from now.
    profile.login = signedInNow(profile.configDir, now, profile.login)
    this.save()
  }

  /** 685: what panes showed of this folder's sign-in (`login-health.ts nextFolderLogin`). Saved only on a change. */
  noteLogin(id: string, login: FolderLogin): void {
    const profile = this.load().profiles.find((p) => p.id === id)
    if (!profile || login.dir !== profile.configDir) return
    // 730 r2 (review r1 item 3): kept only once written. A failed save puts the record back as it was and throws, so no
    // reader of this store sees a sign-in state the file does not hold (another store, or this one after a restart).
    const before = profile.login
    profile.login = { ...login }
    try { this.save() } catch (err) {
      if (before === undefined) delete profile.login
      else profile.login = before
      throw err
    }
  }

  /** Automatic-move settings (OFF unless the founder turned them on). */
  autoSwitch(): AutoSwitchSettings {
    const s = this.load().autoSwitch ?? AUTO_SWITCH_DEFAULTS
    const known = new Set(this.load().profiles.map((p) => p.id))
    return { ...s, profileIds: s.profileIds.filter((id) => known.has(id)) }
  }

  /**
   * Update automatic-move settings. Enabling requires the policy notice to
   * have been accepted (now or before) and at least two accounts in the group.
   */
  setAutoSwitch(patch: Partial<Pick<AutoSwitchSettings, 'enabled' | 'profileIds' | 'thresholdPercent' | 'routeNewAgentsByHeadroom' | 'placement' | 'allAccounts'>> & { acceptPolicy?: boolean }, now: number = Date.now()): AutoSwitchSettings {
    const next: AutoSwitchSettings = { ...this.autoSwitch() }
    if (patch.allAccounts !== undefined) next.allAccounts = patch.allAccounts === true
    if (patch.routeNewAgentsByHeadroom !== undefined) next.routeNewAgentsByHeadroom = patch.routeNewAgentsByHeadroom === true
    if (patch.placement !== undefined) {
      if (patch.placement !== 'default' && patch.placement !== 'spread') throw new Error("placement must be 'default' or 'spread'")
      next.placement = patch.placement
    }
    if (patch.acceptPolicy === true) next.policyAcceptedAt = now
    if (patch.profileIds !== undefined) {
      if (!Array.isArray(patch.profileIds) || !patch.profileIds.every((id) => typeof id === 'string' && this.get(id))) throw new Error('unknown account in the group')
      next.profileIds = [...new Set(patch.profileIds)]
    }
    if (patch.thresholdPercent !== undefined) {
      if (typeof patch.thresholdPercent !== 'number' || !Number.isFinite(patch.thresholdPercent) || patch.thresholdPercent < 50 || patch.thresholdPercent > 100) throw new Error('threshold must be between 50 and 100')
      next.thresholdPercent = Math.round(patch.thresholdPercent)
    }
    if (patch.enabled !== undefined) next.enabled = patch.enabled === true
    if (next.enabled && !next.policyAcceptedAt) throw new Error('accept the usage-terms notice before turning on automatic moves')
    // 511: spreading agents over several subscriptions is the notice's case too (shared/accounts.ts AUTO_SWITCH_POLICY_TEXT).
    if (next.placement === 'spread' && !next.policyAcceptedAt) throw new Error('accept the usage-terms notice before spreading agents across accounts')
    // 652: moving work across every subscription is the notice's case too.
    if (next.allAccounts && !next.policyAcceptedAt) throw new Error('accept the usage-terms notice before automatic moves cover all your accounts')
    if (next.enabled && !next.allAccounts && next.profileIds.length < 2) throw new Error('put at least two accounts in the group')
    this.load().autoSwitch = next
    this.save()
    return { ...next }
  }

  /** 519: the standing "accept new Claude terms automatically" setting and its training choice (OFF, none chosen, until
   *  the founder sets them). */
  termsAuto(): TermsAutoSettings {
    return { ...(this.load().termsAuto ?? TERMS_AUTO_DEFAULTS) }
  }

  /** 519: only the app window's IPC calls this (terms-accept-host); no API route does. */
  setTermsAuto(next: { enabled: boolean; training: TermsTraining | null }, now: number = Date.now()): TermsAutoSettings {
    const training = isTermsTraining(next.training) ? next.training : null
    this.load().termsAuto = { enabled: next.enabled === true && training !== null, training, changedAt: now }
    this.save()
    return this.termsAuto()
  }

  /** Test hook: forget the in-memory copy. */
  reload(): void {
    this.data = null
  }
}

/** Absolute, symlink-resolved form of a directory (the path itself when it cannot be resolved). */
export function canonicalDir(dir: string): string {
  try {
    return realpathSync(dir)
  } catch {
    return dir.replace(/\/+$/, '')
  }
}

function validTermsAuto(raw: unknown): TermsAutoSettings | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const r = raw as Record<string, unknown>
  // A setting saved before the choice existed (r1/r2) has none: it reads as off, never as a guessed choice.
  const training = isTermsTraining(r.training) ? r.training : null
  return { enabled: r.enabled === true && training !== null, training, changedAt: typeof r.changedAt === 'number' && Number.isFinite(r.changedAt) ? r.changedAt : null }
}

function validAutoSwitch(raw: unknown): AutoSwitchSettings | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const r = raw as Record<string, unknown>
  return {
    enabled: r.enabled === true && typeof r.policyAcceptedAt === 'number',
    policyAcceptedAt: typeof r.policyAcceptedAt === 'number' ? r.policyAcceptedAt : null,
    profileIds: Array.isArray(r.profileIds) ? r.profileIds.filter((x): x is string => typeof x === 'string' && ACCOUNT_ID_RE.test(x)) : [],
    thresholdPercent: typeof r.thresholdPercent === 'number' && r.thresholdPercent >= 50 && r.thresholdPercent <= 100 ? r.thresholdPercent : AUTO_SWITCH_DEFAULTS.thresholdPercent,
    // 511: both were dropped here, so "route by headroom" OFF came back ON after a restart.
    routeNewAgentsByHeadroom: r.routeNewAgentsByHeadroom !== false,
    placement: r.placement === 'spread' && typeof r.policyAcceptedAt === 'number' ? 'spread' : 'default',
    // 652: every signed-in account in the group; the notice's case, so never without it.
    allAccounts: r.allAccounts === true && typeof r.policyAcceptedAt === 'number',
  }
}

/** 685: a torn `login` record is dropped, never read as an expiry. */
function withValidLogin(p: AccountProfile): AccountProfile {
  const l = p.login as unknown as Record<string, unknown> | undefined
  if (l === undefined) return p
  const num = (v: unknown) => v === undefined || (typeof v === 'number' && Number.isFinite(v))
  const reasons = ['time-limit', 'expired', 'revoked', 'signed-out']
  const ok = !!l && typeof l === 'object' && (l.dir === null || typeof l.dir === 'string') && num(l.stopAt) && num(l.okAt) && num(l.since) && (l.reason === undefined || reasons.includes(l.reason as string))
  if (ok) return p
  const { login: _drop, ...rest } = p
  return rest
}

function isValidProfile(p: unknown): p is AccountProfile {
  if (!p || typeof p !== 'object') return false
  const r = p as Record<string, unknown>
  return (
    typeof r.id === 'string' && ACCOUNT_ID_RE.test(r.id) &&
    typeof r.label === 'string' && r.label.length > 0 &&
    r.provider === 'claude' &&
    (r.configDir === null || (typeof r.configDir === 'string' && r.configDir.length > 0)) &&
    typeof r.createdAt === 'number'
  )
}

/** A pane that must not start because its account cannot serve it. The
 *  message is shown on the pane's error card. */
export class AccountSpawnError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'AccountSpawnError'
  }
}

/** POSIX single-quote a value for an inline `VAR=value cmd` prefix. */
export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

/**
 * How a pane on `profile` sets its config dir. The variable goes into the PTY
 * env (so a `claude` typed by hand in that pane uses it) AND, on POSIX, as an
 * inline prefix on the command Workspace types — the shell rc runs after the
 * spawn env and could otherwise override it (§3). The default profile sets
 * nothing (T4.2).
 */
export function accountSpawnSettings(
  profile: AccountProfile | null,
  platform: NodeJS.Platform = process.platform,
): { env: Record<string, string>; commandPrefix: string | null } {
  if (!profile?.configDir) return { env: {}, commandPrefix: null }
  return {
    env: { CLAUDE_CONFIG_DIR: profile.configDir },
    commandPrefix: platform === 'win32' ? null : `CLAUDE_CONFIG_DIR=${shellQuote(profile.configDir)}`,
  }
}

let singleton: AccountStore | null = null

/** The app's store, bound to Electron userData on first use. */
export function accountStore(): AccountStore {
  if (!singleton) {
    singleton = new AccountStore({
      file: () => join(app.getPath('userData'), 'account-profiles.json'),
    })
  }
  return singleton
}

/** Tests only. */
export function setAccountStoreForTests(store: AccountStore | null): void {
  singleton = store
}
