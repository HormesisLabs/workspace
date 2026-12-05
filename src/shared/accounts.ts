/**
 * Account profiles (multi-subscription S4) — shared between main, preload and
 * renderer. Workspace stores NO secrets here: a profile is a label plus the
 * Claude Code config directory that the provider's own `/login` writes its
 * credentials under. Workspace never reads, copies or injects those.
 *
 * Design: docs/reviews/0913/PROVIDER-CAPACITY-AND-ACCOUNT-ROUTING.md §5, §8 S4, §9.
 */

export type AccountProvider = 'claude'

export interface AccountProfile {
  /** `acct_default_claude` for the implicit default, else `acct_` + 8 base32 chars. */
  id: string
  label: string
  provider: AccountProvider
  /** CLAUDE_CONFIG_DIR for panes on this profile. `null` = the provider's
   *  default directory, with the variable left UNSET (T4.2): an explicit
   *  `CLAUDE_CONFIG_DIR=~/.claude` is not documented to reuse the same login. */
  configDir: string | null
  createdAt: number
  /** Salted fingerprint of the provider account first seen signed in here
   *  (§9), kept until the human accepts a different one. Never the raw id. */
  fingerprint?: string
  fingerprintSeenAt?: number
  /** `imported`: an existing Claude config dir the human already used outside
   *  Workspace. Provisioning then only adds Workspace's hooks/MCP/statusline —
   *  it never links, seeds or merges anything else into the human's dir. */
  origin?: 'imported'
  /** 685: what Workspace last saw of this folder's sign-in (Claude keeps one per folder). Valid only while `dir` is
   *  still `configDir` (a re-sign that adopts a new folder starts clean). Expired while `stopAt > okAt`. */
  login?: FolderLogin
}

/** 685: a folder's sign-in as panes on it showed it: the newest "Please run /login" stop and the newest proof it
 *  worked (a real model reply, or `/login`'s "Login successful"). Timestamps only, never a credential. */
export interface FolderLogin {
  dir: string | null
  /** When `dir` became this profile's folder (a re-sign adopted it); absent = always was. */
  since?: number
  stopAt?: number
  okAt?: number
  reason?: 'time-limit' | 'expired' | 'revoked' | 'signed-out'
}

/** 685: this folder's sign-in has stopped working (and nothing since proved it works again), or null. */
export function loginExpiryOf(p: Pick<AccountProfile, 'configDir' | 'login'> | null | undefined): { at: number; reason?: FolderLogin['reason'] } | null {
  const l = p?.login
  if (!l || typeof l !== 'object' || l.dir !== p!.configDir || typeof l.stopAt !== 'number' || !Number.isFinite(l.stopAt)) return null
  return l.stopAt > (typeof l.okAt === 'number' ? l.okAt : -Infinity) ? { at: l.stopAt, ...(l.reason ? { reason: l.reason } : {}) } : null
}

/** 685: `accounts.list`'s sign-in fields. `signedIn` is false while the folder's sign-in has run out (agents there stop
 *  at "Please run /login"), and `loginExpired` says since when and why. */
export function accountSignInView(p: Pick<AccountProfile, 'configDir' | 'login'>, signedIn: boolean): { signedIn: boolean; loginExpired?: { at: string; reason: string } } {
  const e = loginExpiryOf(p)
  return e ? { signedIn: false, loginExpired: { at: new Date(e.at).toISOString(), reason: e.reason ?? 'unknown' } } : { signedIn }
}

export interface AccountsSnapshot {
  profiles: AccountProfile[]
  /** Profile new agents use when nothing more specific applies. */
  defaultId: string
  /** The chosen default when it cannot take work yet (not signed in); new
   *  agents use `defaultId` until it is. */
  pendingDefaultId?: string
}

export const DEFAULT_CLAUDE_ACCOUNT_ID = 'acct_default_claude'

/**
 * What adding an account does with the user's data, word for word from the PM ruling on 302 F3
 * (tmp/next191/302-accounts-public/RULING-F3.md). Shown on Settings → Accounts' add-account step; the AUDIT and
 * the landing page use the same sentence. Provisioning copies `mcpServers` (keys included) into the new
 * profile's `.claude.json` (accounts/provision.ts) on purpose, so this must never claim "no keys are copied".
 */
export const ACCOUNTS_PRIVACY_LINE = 'Workspace never reads, copies or sends your Claude login. When you add an account, your MCP server settings (including their keys) are copied into that account\'s local profile on your machine, so your tools keep working there. Nothing leaves your machine.'

export const ACCOUNT_ID_RE = /^acct_(?:default_claude|[a-z2-7]{8})$/

export const ACCOUNTS_IPC = {
  list: 'accounts:list',
  create: 'accounts:create',
  setDefault: 'accounts:set-default',
  rename: 'accounts:rename',
  openLogin: 'accounts:open-login',
  /** statusbar-v2: forget a profile (its folder stays on disk); refused for the default or while agents run on it. */
  remove: 'accounts:remove',
  /** statusbar-v2: queue a move-when-idle for every agent on one account to another. */
  moveAll: 'accounts:move-all-when-idle',
  /** Part 3: add an account in a fresh folder (never overwrites); re-sign a profile in a fresh folder (adopts or forks). */
  add: 'accounts:add',
  resign: 'accounts:resign',
  /** 730: sign an expired folder in again in place (the built-in default included); its success is the folder's proof. */
  renewLogin: 'accounts:renew-login',
  /** 730: per profile, its folder and the agents stopped at a sign-in by the folder they run in (Settings' one line). */
  signInPlans: 'accounts:sign-in-plans',
} as const

/** statusbar-v2: a dropped move, kept until retried or the pane leaves. */
export interface DroppedMove { paneId: string; title: string; fromId: string | null; toId: string; toLabel: string; reason: string; at: number }

/** statusbar-v2: "Move all agents to…" — one move-when-idle per agent on the source account. */
export interface MoveAllResult {
  ok: boolean
  error?: string
  /** Agents queued (or moved at once because idle). */
  queued: number
  moved: number
  /** Agents that could not be queued, with why. */
  failed: Array<{ paneId: string; title: string; error: string }>
  /** 606: the agents on the source account (asleep ones included). */
  members?: number
  /** 606: the target is under the < 10 % line for `gated` live members (asleep ones skip the gate).
   *  With `check`, nothing moves and this is the one question; without `confirmLowQuota`, the batch
   *  is refused whole (`ok: false`) before any member moves. */
  lowQuota?: LowQuotaRefusal & { label: string; gated: number }
}

/** Main → renderer: an account's sign-in state or the list changed. */
export const ACCOUNTS_CHANGED_EVENT = 'accounts:changed'

/** Moving an agent between accounts (slice 2). */
export const ACCOUNT_SWITCH_IPC = {
  switch: 'accounts:switch',
  forPane: 'accounts:for-pane',
  /** Queue a move for the agent's next idle boundary (move-when-idle). */
  whenIdle: 'accounts:switch-when-idle',
  cancelPending: 'accounts:switch-cancel-pending',
  pending: 'accounts:switch-pending',
  /** statusbar-v2: moves that were dropped (Settings → Accounts shows them in the row with Retry). */
  dropped: 'accounts:switch-dropped',
} as const

/** A move waiting for its agent's next idle boundary (founder.148
 *  move-when-idle): an always-busy coordinator can be moved without anyone
 *  catching it idle. `awaiting-confirm` is an agent's own request the founder
 *  has not yet approved. */
export interface PendingMove {
  /** Preserve the observed model for a filtered account move. */
  model?: string
  paneId: string
  toId: string
  toLabel: string
  requestedAt: number
  expiresAt: number
  requestedBy: 'human' | 'agent'
  /** `moving`: the move is running (released, copying, relaunching) — too late to cancel. */
  status: 'pending' | 'awaiting-confirm' | 'moving'
  /** The judge card the founder confirms on (agent requests only). */
  cardId?: string
  /** Who asked, for the confirmation card (agent requests only). */
  requestedByTitle?: string
  /** Why the last attempt waited (the agent's state, a draft, a subagent). */
  waitingOn?: string
  /** The human confirmed a target with < 10 % of its week left, with this number in front of them. */
  confirmLowQuota?: number
  /** 263: the human asked for the moved agent to be told (otherwise it is only told when it had background work armed). */
  notifyAgent?: true
  /** 263: the batch ("Move all", "Retry all") this move belongs to, for its one summary. */
  batchId?: string
  /** 652 (card 47ecd39f): an agent's move of its OWN agent, queued with no card; the line the moved agent's account
   *  badge carries afterwards ("moved here by <lead>, which started it (no card: N % of the week left)"). */
  placementWhy?: string
  /** 686b: a try failed after the agent was released; the next try waits until this time (epoch ms). */
  retryAfter?: number
}

export type AccountSwitchResult =
  /** `neverStarted`: the pane had never written a conversation, so it started fresh on the new account (193). */
  /** `heldMessages` (644 r2): messages that were waiting for the agent, carried into its relaunched session (ok) or kept
   *  for it on its pane (refused or failed after the release). */
  | { ok: true; paneId: string; sessionId?: string; from: string; to: string; fromId?: string; toId?: string; copied: number; notice: string; neverStarted?: true; dormant?: true; heldMessages?: number; loginStopped?: true }
  /** `draft`: refused only because of unsent composer text; the human may retry with discardDraft. */
  /** `busy`: refused only because the turn has not ended (working, blocked,
   *  starting, monitoring); the human may queue a move-when-idle instead. */
  /** `lowQuota`: refused only because the target has fewer than 10 % of its week
   *  left; the human may retry with `confirmLowQuota: <percentLeft>` after seeing the number.
   *  `resetsAt` (606): the weekly reset in epoch ms, so the dialog says when it refills. */
  /** `code` (686b): what kind of refusal or failure, for callers that decide on it; never read the words. `retryAfter`
   *  (686b r2): with `cooldown` or `released`, when a scheduled move may try again (epoch ms). */
  | { ok: false; error: string; code: AccountSwitchFailCode; retryAfter?: number; draft?: boolean; busy?: boolean; lowQuota?: LowQuotaRefusal; heldMessages?: number }

/** 686b: why a move did not happen, for callers that decide by it (move-when-idle). Every failure has one (686b r2).
 *  Nothing was released and it clears by itself (wait for the next idle moment): `turn` (the agent's turn has not ended),
 *  `draft` (unsent composer text), `subagent` (a subagent it started is running), `in-progress` (a move of this pane is
 *  running), `pane-changed` (the pane woke, slept or changed while the move prepared), `delivering` (a message is being
 *  handed to it).
 *  `cooldown`: a move of this pane failed after its release a short while ago; a scheduled move waits until `retryAfter`.
 *  `released`: the agent WAS released and the move failed after that (brought back where it was, or it could not restart).
 *  `failed`: the move failed without anything being released (an asleep pane: no process to stop).
 *  `refused`: refused before anything changed, and it will not clear by itself (unknown account, no conversation, the
 *  destination already has it, kept alive, low quota). */
export type AccountSwitchFailCode = 'turn' | 'draft' | 'subagent' | 'in-progress' | 'pane-changed' | 'delivering' | 'cooldown' | 'released' | 'failed' | 'refused'

/** Queueing a move for the next idle boundary. `moved` when the agent was
 *  already idle and the move ran at once. */
export type MoveWhenIdleResult =
  | { ok: true; queued: true; paneId: string; pending: PendingMove; notice: string }
  | { ok: true; queued: false; moved: AccountSwitchResult & { ok: true } }
  | { ok: false; error: string; lowQuota?: LowQuotaRefusal }

/** A move refused only by the < 10 % gate: the number to confirm, and when the account refills (606). */
export interface LowQuotaRefusal { percentLeft: number; resetsAt?: number | null }

/** Cancelling a queued move: `too-late` once the move is running. */
export type CancelPendingMoveResult =
  | { ok: true; paneId: string }
  | { ok: false; state: 'too-late' | 'none'; error: string }

export interface PaneAccounts {
  snapshot: AccountsSnapshot
  /** The pane's pinned account (default when it predates accounts), or null for a non-Claude pane. */
  current: string | null
  /** Whether the pane has an identified conversation to move. */
  movable: boolean
  /** Per account: how much of the week is left (provider reading; null = unknown), for the move menu. */
  quota?: Record<string, { weekLeftPercent: number | null; stale: boolean }>
  /** Profiles that are the same Claude account as the pane's current one (itself included): never a move target. */
  sameAccountIds?: string[]
  /** Move targets: one profile per ACCOUNT (a second directory of the same sign-in is not a target), minus the pane's own. */
  targets?: string[]
}

/** Per-account status-bar chips (slice 3). */
export const ACCOUNT_CHIPS_IPC = {
  chips: 'accounts:chips',
  acceptIdentity: 'accounts:accept-identity',
} as const

/**
 * Who a profile's directory is signed in as, from a SALTED HASH only
 * (§9): `verified` matches the first account seen, `changed` means the folder
 * now signs in as a different account (never relabelled automatically),
 * `duplicate` means another profile is the same provider account (shared quota),
 * `signed-out` means no account is signed in there, `unknown` means it could not be read.
 */
export type AccountIdentityState = 'verified' | 'changed' | 'duplicate' | 'signed-out' | 'unknown'

export interface AccountQuotaWindow {
  kind: 'five_hour' | 'seven_day'
  /** 0–100 as reported by Claude Code; `leftPercent` is 100 − used. */
  usedPercent: number
  leftPercent: number
  /** Epoch seconds, or null when Claude Code did not report one. */
  resetsAt: number | null
  expired: boolean
}

export interface AccountChip {
  id: string
  label: string
  isDefault: boolean
  identity: AccountIdentityState
  /** First 4 chars of the fingerprint, to tell accounts apart; never the id. */
  fpShort: string | null
  /** Label of the other profile when `duplicate` (legacy; chips are one per ACCOUNT now, so always null). */
  sameAs: string | null
  /** Every profile directory signed in as this account (canonical first). More than one = the same
   *  account on two directories: one quota, one chip, one row. */
  dirs?: Array<{ id: string; label: string; loginExpired?: { at: number; reason?: FolderLogin['reason'] } }>
  /** Capacity (R5a), when a snapshot exists: burn over the last hour, the wall, the estimated budget. */
  capacity?: { pctPerHour: number | null; wallAt: number | null; budgetTokens: number | null; confidence: 'none' | 'low' | 'medium' | 'high'; text: string; fable?: import('./fable-share').FableShare | null }
  /** PLAN-CAPACITY-ALERTS: the account's level (watch amber, tight/wall red) with what the harness is doing. */
  /** 525 `laneCover`: the account whose room lets new lanes start while this one is tight (null/absent = none). */
  capacityLevel?: { level: 'normal' | 'watch' | 'tight' | 'wall'; why: string; rotated: number; paused: boolean; laneHold: boolean; laneCover?: string | null }
  /** statusbar-v2: who the account is (display only, from the identity file; never logged or persisted) — the chip is
   *  named by the email's local part; null until signed in. */
  email?: string | null
  plan?: string | null
  /** Freshest provider-reported plan reading from a session on this account, or null (never a guess). */
  quota: {
    observedAt: number
    stale: boolean
    windows: AccountQuotaWindow[]
    /** The most constrained unexpired window (highest used), what the chip shows. */
    binding: AccountQuotaWindow | null
  } | null
  /** Latest usage fetch failed and no newer reading has recovered it. Display only, never a routing signal. */
  usageError?: boolean
  workers: { live: number; working: number }
}

/** One plan reading kept for an account's "today" trend (used %, provider-reported). */
export interface AccountTrendSample {
  /** Persisted idle gauge is display/history evidence, never a live routing reading. */
  source?: 'idle-poll'
  at: number
  /** The account (salted fingerprint) the reading belongs to: a re-signed directory never mixes two accounts' trends. */
  fp?: string
  fiveHourUsed: number | null
  sevenDayUsed: number | null
  /** Reset stamps (epoch ms) when the reading carried them — capacity tells a reset from a re-signed directory by them. */
  fiveHourResetsAt?: number | null
  sevenDayResetsAt?: number | null
  /** 576: the `/usage` Fable row (% of the Fable limit, its reset), idle reads only. Kept apart by the history, never in the trend. */
  fableUsed?: number | null
  fableResetsAt?: number | null
}

/** An agent moved between accounts. */
export interface AccountMove {
  at: number
  paneId: string
  title: string
  fromId: string
  toId: string
  /** Why: the human, or an automatic move (limit hit / threshold), or undoing
   *  one, or a queued move that ran at the agent's idle boundary. */
  reason?: 'manual' | 'auto-limit' | 'auto-threshold' | 'undo' | 'when-idle' | 'rebalance'
}

/**
 * Automatic moves between accounts (accounts-auto slice B). OFF by default;
 * only the founder can turn it on, only after accepting the usage-terms notice,
 * and only between accounts they put in the group.
 */
export interface AutoSwitchSettings {
  enabled: boolean
  /** When the founder accepted the policy notice; enabling requires it. */
  policyAcceptedAt: number | null
  /** Accounts the founder marked interchangeable. */
  profileIds: string[]
  /** 652 (founder card 24be0dbd): the group is EVERY signed-in Claude account, ticked or not, as source and as
   *  target (the 10 % floor and headroom order still apply). Founder-only, behind the same notice as `enabled`. */
  allAccounts?: boolean
  /** Used % (either window) at which an account counts as exhausted. */
  thresholdPercent: number
  /** New agents go to the signed-in account with the most of its week left (default on; no move of
   *  running agents is involved, so no policy notice). Off: new agents always use the chosen default. */
  routeNewAgentsByHeadroom?: boolean
  /** 511: 'spread' = a worker an agent spawns goes to the signed-in account with the most room for the next hour,
   *  balanced by the agents already busy there (accounts/placement.ts). Several personal subscriptions used at once for
   *  more throughput is the case the policy notice describes, so 'spread' needs `policyAcceptedAt` like `enabled`.
   *  Founder-only; absent = 'default'. A project can override it (settings `accountPlacement.projects`). */
  placement?: AccountPlacementMode
}

export type AccountPlacementMode = 'default' | 'spread'
/** 511: a project's own choice; 'inherit' follows the global `AutoSwitchSettings.placement`. */
export type ProjectAccountPlacement = 'inherit' | AccountPlacementMode

/** 511: how a Claude pane's account was chosen at spawn (resolveSpawnAccount's rule), pinned on the leaf. Only a
 *  'spread' pane is ever rebalanced; `why` is the one line its account badge shows; `id` matches the placer's
 *  reservation to the pane. */
export interface AccountPlacement {
  /** 'moved': any move but a rebalance (the human, an agent, auto-switch, a queued move) placed it since: never rebalanced.
   *  'rerouted' (518): a SCHEDULED graph node whose pinned account could not take work started here instead.
   *  'fable' (576): a Fable agent placed by its share of the week (accounts/routing.ts `pickFableAccount`). */
  via: 'explicit' | 'resume' | 'lineage' | 'default' | 'spread' | 'moved' | 'rerouted' | 'fable'
  at: number
  why?: string
  id?: string
  /** 'rerouted': the pinned profile id it was moved off. */
  from?: string
  /** 'rerouted': the blocker on that account, in words (`rerouteBlockerWords`). */
  reason?: string
}

/** 518 × 511 (Lena, 28 Oct): what stopped a scheduled node's pinned account taking work when the node was rerouted. */
export type RerouteBlocker =
  | { kind: 'low-week'; weekLeft: number }
  | { kind: 'zero-five-hour' | 'zero-week' | 'limit-stop' | 'terms' | 'login' | 'signed-out' | 'login-expired' }

/** The blocker in words, in brackets after the account it left ("moved off Client Max (<words>)"); Lena, 28 Oct. */
export function rerouteBlockerWords(b: RerouteBlocker): string {
  switch (b.kind) {
    case 'low-week': return `${b.weekLeft} % of its week left`
    case 'zero-five-hour': return '0 % of its 5-hour window left'
    case 'zero-week': return '0 % of its week left'
    case 'limit-stop': return 'stopped at its usage limit'
    case 'terms': return 'waiting at Claude’s new-terms screen'
    case 'login': return 'waiting at Claude’s sign-in screen'
    case 'signed-out': return 'not signed in'
    case 'login-expired': return 'its folder\'s sign-in ran out'
  }
}

/** A scheduled node's placement off its pin (518): nobody named the account it starts on, so it is not 'explicit'.
 *  `weekLeft` is the target's. Never rebalanced (only 'spread' is). */
export function reroutedPlacement(from: { id: string; label?: string | null }, blocker: RerouteBlocker, weekLeft: number, at: number): AccountPlacement {
  const reason = rerouteBlockerWords(blocker)
  return { via: 'rerouted', at, from: from.id, reason, why: `moved off ${from.label ?? from.id} (${reason}). This account has ${weekLeft} % of its week left` }
}

/** 511 S4: the badge's line for a placement with no `why` of its own (every rule but spread and a move names itself). */
const PLACEMENT_VIA_LINE: Record<AccountPlacement['via'], string> = {
  explicit: 'Chosen when it was started',
  resume: 'Resumed on the account it ran on',
  lineage: 'Same account as the agent that started it',
  default: 'The account new agents start on',
  spread: 'Spread across accounts',
  moved: 'Moved here',
  rerouted: 'Started here because the account it was set to use couldn’t take work',
  fable: 'Started here for Fable',
}

/** 511 S4: "why this account", one plain line for the pane's account badge; null when the pane carries no record
 *  (started before 511): a missing fact is left out, never printed. */
export function placementLine(p: Pick<AccountPlacement, 'via' | 'why'> | null | undefined): string | null {
  if (!p) return null
  // A number and its unit never part at a line end ("31 %"): a no-break space before the percent sign.
  const line = (p.why?.trim() || PLACEMENT_VIA_LINE[p.via]).replace(/ %/g, '\u00a0%')
  return line ? line[0].toUpperCase() + line.slice(1) : null
}

/** 511 S4: spread placement as Settings, Project settings and the accounts chips read it. */
export interface PlacementStatus {
  /** The usage-terms notice is accepted: the only way spread can be on. */
  accepted: boolean
  /** The global choice (Settings → Accounts). */
  mode: AccountPlacementMode
  /** The asked project's own choice ('inherit' = the global one); absent when no project was asked. */
  project?: ProjectAccountPlacement
  /** Spread decides for a worker of the asked project (or globally when none was asked). */
  on: boolean
  /** Where the next spread worker would go, unbooked; null when spread is off or no account qualifies. */
  next: { id: string; why: string } | null
}

export const ACCOUNT_PLACEMENT_IPC = { status: 'accounts:placement:status', setProject: 'accounts:placement:set-project' } as const

export const AUTO_SWITCH_DEFAULTS: AutoSwitchSettings = { enabled: false, policyAcceptedAt: null, profileIds: [], thresholdPercent: 95, routeNewAgentsByHeadroom: true, placement: 'default' }

export const AUTO_SWITCH_IPC = { get: 'accounts:auto-switch:get', set: 'accounts:auto-switch:set' } as const

export const AUTO_SWITCH_POLICY_TEXT =
  'Moving work between several personal subscriptions to get more capacity may conflict with the provider’s usage terms. ' +
  'It is off unless you turn it on, and you are responsible for how you use your accounts. ' +
  'Clean alternatives: a Team or Enterprise seat, or a profile billed by API key (Workspace never stores the key).'

export const ACCOUNT_DETAILS_IPC = { details: 'accounts:details' } as const

export interface AccountDetails {
  trend: AccountTrendSample[]
  moves: AccountMove[]
}

export interface AccountChipsSnapshot {
  chips: AccountChip[]
  /** False until the human turns on "Show Claude plan usage" (quota stays empty). */
  planUsageEnabled: boolean
  /** Auto-switch would send a NEW agent to this account instead of the default
   *  (the default is exhausted and this one has fresh headroom). Absent when
   *  auto-switch is off or the default is where new agents go. */
  autoSwitchTarget?: string
}

/** A Claude config directory found on this Mac that is not a profile yet
 *  (accounts-auto slice A). Carries a fingerprint PREFIX only, never an id or email. */
export interface DiscoveredAccount {
  /** Absolute, symlink-resolved directory (a path, not a secret). */
  dir: string
  /** Directory name without the leading dot, the suggested label. */
  name: string
  source: 'home' | 'running-process'
  state: 'signed-in' | 'signed-out' | 'unknown'
  fpShort: string | null
  /** An existing profile signed in as the same account (importing adds nothing new). */
  sameAs: string | null
  /** Another found directory signed in as the same account. */
  duplicateOfFound: string | null
}

export const ACCOUNTS_DISCOVER_IPC = {
  discover: 'accounts:discover',
  importFound: 'accounts:import-found',
} as const

export type AccountsResult = { ok: true; snapshot: AccountsSnapshot; profile?: AccountProfile; tabId?: string; paneId?: string; domainId?: string | null; existing?: boolean } | { ok: false; error: string }

/** Trimmed label, or null when unusable. Labels are the founder's names for
 *  accounts ("Personal Max"), shown on chips; no emails expected or needed. */
export function normalizeAccountLabel(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const label = raw.replace(/\s+/g, ' ').trim()
  return label.length >= 1 && label.length <= 40 ? label : null
}

// ── Capacity (docs/PLAN-CAPACITY.md R5a) ──────────────────────────────────

export const CAPACITY_IPC = { snapshot: 'accounts:capacity:snapshot' } as const

export interface AccountCapacity {
  provider?: 'claude' | 'codex'
  credits?: { hasCredits: boolean | null; unlimited: boolean | null; balance: number | null }

  /** Last computed capacity remains available to synchronous callers during refresh. */
  computedAt?: number
  snapshotStale?: boolean
  /** Last actual gauge and known reset clocks; optional for older persisted snapshots. */
  gauge?: import('./capacity-gauge').CapacityGauge
  /** The canonical profile of the account (two directories of one sign-in are one entry). */
  id: string
  label: string
  fpShort: string | null
  profileIds: string[]
  /** 551: labels of the OTHER profiles signed in as this same login (shared fingerprint); empty when none. */
  sameLoginAs?: string[]
  /** 726: labels of this account's folders whose own sign-in is known expired (agents there stop at /login). */
  signInExpired?: string[]
  weekLeftPercent: number | null
  fiveHourLeftPercent: number | null
  /** Provider readings used (5-minute trend samples, 24 h). */
  samples: number
  /** Effective weekly budget in weighted tokens (input 1×, cache write 1.25×, cache read 0.1×, output 5×). */
  budget: { tokens: number | null; low: number | null; high: number | null; intervals: number; r2: number | null; confidence: 'none' | 'low' | 'medium' | 'high' }
  burn: { pctPerHour15: number | null; pctPerHour60: number | null; tokensPerMinute15: number | null; tokensPerMinute60: number | null }
  /** When the week hits 100 % at the 60-minute burn; null = not burning, unknown, or resets first. */
  wallAt: number | null
  fiveHourFillsAt: number | null
  tokensLeft: number | null
  /** R5a r2: the 5-hour window's budget by the same model (resets often → checkable soon). */
  budget5h: { tokens: number | null; low: number | null; high: number | null; intervals: number; confidence: 'none' | 'low' | 'medium' | 'high' }
  /** 576: how much of the week went on Fable, against its 50 % share; absent on Codex rows and older snapshots. */
  fable?: import('./fable-share').FableShare
  /** R5a r2: the estimate checked against the last known reset of each window: predicted vs actual used %, error in points. */
  checks: Array<{ window: 'week' | 'fiveHour'; resetAt: number; at: number; tokens: number; predictedPercent: number; actualPercent: number; error: number }>
  /** One human line: "~2.1M weighted tokens per week (1.9M–2.4M) · medium confidence · burn 1.8 %/h · wall in 2 d 3 h". */
  text: string
}

export interface CapacitySnapshot {
  at: number
  accounts: AccountCapacity[]
  /** The hourly-brief line. */
  line: string
  /** R5c: fleet pressure — `exhausting` = every account hits its wall before it resets at the current burn (tighten WIP). */
  pressure: { level: 'ok' | 'tight' | 'exhausting' | 'unknown'; soonestWallAt: number | null; reason: string }
}
