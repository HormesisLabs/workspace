import { HEAVY_MEMORY_FLOOR_DEFAULT, normalizeHeavyMemoryFloor } from '../../shared/heavy-memory-policy'
import { DEFAULT_HELPER_MODEL, DEFAULT_ROLE_MODELS, MODEL_ROLES, isHelperModelChoice, validModel, type HelperModel, type ModelRole, type RoleModels } from '../../shared/agent-model'
import { DEFAULT_CONTEXT_CAPS, normalizeAtCap } from '../../shared/context-caps'
import type { AgentNotificationMode } from '../../shared/agent-notification-policy'
import type { ApprovalAgent, ApprovalMode } from '../../shared/agent-approval'
import { FEATURES } from '../../shared/feature-flags'
import { app, safeStorage } from 'electron'
import { readFile, writeFile, mkdir, stat } from 'fs/promises'
import { existsSync } from 'fs'
import { join, dirname } from 'path'
import { getLogger } from './logger'
import type { AttentionMute } from '../../shared/attention-routing'
import { ATTENTION_DEFAULTS, pruneRules, type AttentionMode, type AttentionOffHours, type AttentionPolicy, type AttentionRule } from '../../shared/attention-policy'
import { RETENTION_DEFAULTS, parsePolicy, type RetentionPolicy } from './scratch-gc/policy'
import { archivePolicy, TRANSCRIPT_ARCHIVE_DEFAULTS, type TranscriptArchivePolicy } from '../../shared/transcript-archive'

/**
 * Workspace settings — small JSON blob at userData/settings.json.
 * Sensitive fields (API tokens) are encrypted with Electron's safeStorage
 * (Keychain on macOS, libsecret on Linux, DPAPI on Windows). The blob
 * stays plaintext for non-sensitive prefs so users can inspect it.
 *
 * Schema is loose by design — new keys can land without a migration.
 * The shape below is documentation; persisted JSON may have additional
 * keys from future code or be missing optional keys.
 */

const logger = getLogger('settings')

export interface Settings {
  transcriptArchive?: Partial<TranscriptArchivePolicy>
  /** SESSION STATE, not preferences: where the workspace was when it closed.
   *  Written on every human project focus; read once at boot so the app
   *  reopens exactly where it was closed. Lives here (main-owned file) rather
   *  than renderer localStorage so the landing choice survives renderer
   *  resets and is one authority, not two. */
  session?: {
    lastFocusedDomainId?: string | null
  }
  railway?: {
    // Encrypted in safeStorage; stored as base64 on disk. Surfaced as
    // plaintext via getRailwayToken() only inside main.
    apiTokenEnc?: string
    webhookSecretEnc?: string
  }
  general?: {
    roleModels?: Partial<RoleModels>
    agentApprovals?: Partial<Record<ApprovalAgent, ApprovalMode>>
    codexAutoReview?: boolean
    /** "Show Claude plan usage". Installs a chained statusLine into the user's
     *  ~/.claude/settings.json, so it is strictly opt-in: absent/anything but
     *  `true` means off. See claude-statusline.ts. */
    claudePlanUsage?: boolean
    /** WS-027 r8: minutes a parked message waits for a quiet pane before it is
     *  delivered anyway (idle redelivery). 0 = never (the r7 behaviour). */
    agentInbox?: { idleRedeliverMin?: number }
    /** Root directory the onboarding wizard scans for projects.
     *  Default is `~/Work`. Plaintext, no need to encrypt. */
    scanRoot?: string
  }
  /** 366: projects whose Workspace panes may use their CLI's built-in subagents (Agent/Task). Absent = none: the
   *  PreToolUse hook refuses them (subagent-guard.ts). Set per project in Project settings → Behavior. */
  subagents?: { allowProjects?: string[] }
  /** New work only; omitted projects keep internal storage. */
  workVolumes?: { projects?: Record<string, 'internal' | 'ssd'> }
  /** T-65DHC7: the approvals helper's model (Settings → Claude & Codex), Sonnet when unset; `projects` holds a project's
   *  override (Project settings → Behavior). Read when a helper is started; a running helper keeps its model. */
  approvalHelper?: { model?: HelperModel; projects?: Record<string, HelperModel> }
  /** 435 S8: worker trees (an agent-spawned worker's own git worktree). On by default for a git project; `projects`
   *  holds the human's per-project choice (Project settings → Behavior). `noticeShownAt`: the one-time notice at the
   *  upgrade that turned them on. */
  workerTrees?: { projects?: Record<string, 'worktree' | 'shared'>; noticeShownAt?: number }
  /** 557: when this install first posted an OS notification. Until then macOS has not asked the human about
   *  notifications, so the first banner brings up its "allow notifications?" prompt (sign-in-banner-hold.ts). */
  osNotifications?: { firstShownAt?: number }
  /** 511: a project's own account placement for the workers agents spawn there ('inherit' follows Settings → Accounts). */
  accountPlacement?: { projects?: Record<string, 'inherit' | 'spread' | 'default'> }
  /** Scratch GC (docs/PLAN-SCRATCH-GC.md). `auto` lets the scheduled pass
   *  delete dead sessions' scratch without a confirm. Default off: the
   *  Health card reports and the human confirms. */
  scratchGc?: {
    /** `false` turns automatic GC off; default on once the first run is confirmed. */
    auto?: boolean
    /** When the human confirmed the first GC after install (brief s2 item 3). Null = passes only report. */
    firstRunConfirmedAt?: number | null
    /** Retention policy overrides (Settings → Storage); missing fields use the defaults. */
    policy?: Partial<RetentionPolicy>
  }
  /** Attention routing mutes (standalone slice): a class of ask, optionally per project / pane, until a time. */
  attention?: {
    mutes?: Array<{ class: string; projectId?: string | null; paneId?: string | null; until: number; note?: string }>
    /** Attention policy (docs/PLAN-ATTENTION.md): rules, mode, off-hours, digest times. */
    rules?: AttentionRule[]
    mode?: AttentionMode
    offHours?: AttentionOffHours
    digestTimes?: string[]
  }
  /** 341: the founder's one-click "Not a question" on a Needs-you item: that agent's items of that kind
   *  (`needs-you-class.needsYouKindKey`) are never asks again. */
  needsYou?: {
    learned?: Array<{ agent: string; kind: string; at: number; label?: string }>
  }
  notifications?: {
    /** Fire OS-level Notification (Notification Center / Action Center /
     *  libnotify) when no workspace window is focused. Default true. */
    nativeEnabled?: boolean
    /** Minimum severity for any toast to surface (in-app OR native).
     *  Anything below is silently dropped. Default 'info' = show
     *  everything. Set to 'warn' to hide success / progress toasts. */
    minSeverity?: 'info' | 'warn' | 'error'
    /** Kill switch — drops every toast on the floor. For when you're
     *  recording a demo / pairing without distractions. */
    agentRelationships?: Record<string, 'user'>
    agentModes?: Record<string, AgentNotificationMode>
    muteAll?: boolean
  }
  performance?: {
    heavyMemoryFloorPercent?: number
    /** Max live agent processes kept resident. Beyond this, the
     *  least-recently-used IDLE agent is suspended to its journal.
     *  Each live `claude` costs ~150-400 MB, so this is the knob that
     *  keeps a 50-tab workspace off swap. 0 disables the budget. */
    liveAgentBudget?: number
    /** Suspend an idle agent after this many minutes even when under
     *  budget. 0 disables idle reclaim (budget-only). */
    idleSuspendMinutes?: number
    /** How much scrollback each pane keeps, in MB. See SCROLLBACK_MB_* for
     *  the bounds and the memory arithmetic behind the default. */
    scrollbackMB?: number
    /** Archive idle, hidden agent panes (no PTY, no process; they resume on
     *  reveal or queued input). Default true. See ArchivePrefs. */
    autoArchive?: boolean
    /** Idle this long before the policy archives a pane (puts it to sleep). Default 45. */
    archiveIdleMinutes?: number
    /** 319: asleep this long, with no open work and no hard keep, before a pane moves to the Archived tier. Default 24. */
    archiveTierHours?: number
  }
  /** Auto-retire (154): agents retire when their work is done — archived plus a ≤ 1 k-token retirement record.
   *  OFF by default for the first release; the founder turns it on from Health after seeing the dry-run table. */
  retire?: {
    enabled?: boolean
    /** Idle this long (no output, no key press) before a pane with no open work retires. Default 45. */
    idleMin?: number
  }
  /** Approve from map (193): Claude permission prompts answered from a card. See permission-approvals.ts. */
  approvals?: {
    /** G1 A9: `modelCalls` lets the approval helper ask a tool-free Claude turn about a command no local rule settles.
     *  Unset: on in the founder build, OFF in public builds; only an explicit `true` turns it on there. */
    proxy?: { model?: 'haiku' | 'sonnet'; digestMs?: number; revoked?: string[]; modelCalls?: boolean }
    /** `false` turns the card path off (every prompt goes to the founder as before). Default on. */
    enabled?: boolean
    /** A lead may ALLOW a worker's prompt outside the founder-only group. Default on (PM ruling 24 Sep). */
    leadMayAllow?: boolean
    /** Minutes the lead has before the founder's card. Default 3, 1–30. */
    leadWindowMin?: number
    /** Minutes the founder's card stays answerable. Default 10, 1–30. */
    cardDeadlineMin?: number
  }
  /** Context caps (165): per-role context caps and boundary-only rotation. Rotation is live only with `rotate: true`. */
  contextCaps?: Partial<import('../../shared/context-caps').ContextCaps> & { rotate?: boolean }
  restore?: {
    /** After a restart, continue every agent whose turn the restart cut off
     *  (D38) without asking. ON by default since 154 (founder: "I should not
     *  need to resume agents on restart"); every Continue guard still applies,
     *  and it goes through the draft inbox, so a draft is never typed over. */
    autoContinueInterrupted?: boolean
    /** 154 migration: who last set autoContinueInterrupted. Before 154 the
     *  default was off and never written, so a stored `false` is only a real
     *  choice when the Settings toggle wrote it ('user'). */
    autoContinueInterruptedSetBy?: 'user'
    /** After a restart, resume the nodes of SCHEDULED graph runs the restart
     *  cut off (D44). On by default: nobody is watching a cron-started run. */
    autoResumeScheduledGraphNodes?: boolean
    /** 428: on AC power, keep the Mac from idle sleep while agents are working, waiting on each other or watching a
     *  task (keep-awake.ts). On by default. Kept in this group because its Settings row sits with these two. */
    keepAwakeOnPower?: boolean
  }
  ui?: {
    /** How many rows the sidebar's Recent list shows without scrolling. The
     *  list stays a SHORTLIST you scan without reading — the backing set is
     *  larger and scrolls behind this window, and the window itself is a fixed
     *  height so Recent can never grow into the project tree's space. */
    recentVisibleRows?: number
    /** Auto-reveal (VS Code's "reveal active file in explorer"): scroll the
     *  sidebar to the tab you just switched to. Opt-in, one flag per list —
     *  the two lists have very different costs, see UI_DEFAULTS. */
    revealActiveInProjects?: boolean
    revealActiveInRecent?: boolean
    /** §15 addendum: accordion sidebar — expanding a project/group collapses its expanded sibling. Off by default. */
    sidebarAutoCollapse?: boolean
    /** How the Recent list is ORDERED — 'stable' | 'interaction' | 'activity'.
     *  A preference, not session state, so it is persisted here rather than in
     *  localStorage. Membership is unaffected in every mode. */
    recentSort?: string
    /** How the Projects tree orders its top-level projects — 'manual' |
     *  'name' | 'activity' | 'attention'. Tabs within a project are never
     *  reordered by any mode. */
    projectsSort?: string
    /** Direction flags — run the chosen sort opposite its natural order. */
    recentSortReversed?: boolean
    projectsSortReversed?: boolean
    /** Draw tab GROUPS in the tab strip, not only in the sidebar tree.
     *  Off by default — see UI_DEFAULTS for why this is a setting at all. */
    showGroupsInTabStrip?: boolean
  }
}

export interface RestorePrefs {
  autoContinueInterrupted: boolean
  autoResumeScheduledGraphNodes: boolean
  keepAwakeOnPower: boolean
}

const RESTORE_DEFAULTS: RestorePrefs = {
  autoContinueInterrupted: true,
  autoResumeScheduledGraphNodes: true,
  keepAwakeOnPower: true,
}

export interface PerformancePrefs {
  /** Optional on older callers; reads always normalize to 15 when absent. */
  heavyMemoryFloorPercent?: number
  liveAgentBudget: number
  idleSuspendMinutes: number
  scrollbackMB: number
}

/**
 * Scrollback retained per pane, in MB — the ceiling on how far back the human
 * can ever scroll, since nothing downstream can recover what was trimmed.
 *
 * DEFAULT 16 MB, chosen from measurement rather than taste. Claude's own
 * transcripts are uncapped, so they show what real sessions actually produce:
 * across 527 of them, p50 was 0.1 MB, p90 1.8 MB, p95 8.5 MB, p99 82 MB. A
 * 16 MB ceiling keeps 96.4% of sessions whole. The previous 2 MB kept ~90% and
 * was demonstrably binding — 20 of 38 live journals were sitting exactly at it.
 *
 * COST, and why this is a setting rather than just a bigger constant: the
 * journal is held as a string per pane in the main process, so the worst case
 * is panes x cap. At 38 panes that is ~600 MB at 16 MB, ~1.2 GB at 32 MB,
 * ~4.8 GB at the 128 MB ceiling. WORST case only — a pane that produced 1 MB
 * holds 1 MB, and today 38 panes hold 50 MB in total. But the multiplication is
 * real, it is invisible from the label, and this workspace runs ~35 panes, so
 * the settings UI states the arithmetic for the human's actual pane count
 * instead of showing a naked number.
 *
 * The floor is low enough to matter on a small machine; the ceiling is high
 * enough to be generous and low enough that a typo cannot eat all of RAM.
 */
export const SCROLLBACK_MB_MIN = 2
export const SCROLLBACK_MB_MAX = 128
export const SCROLLBACK_MB_DEFAULT = 16

export function clampScrollbackMB(n: number | undefined): number {
  if (typeof n !== 'number' || !Number.isFinite(n)) return SCROLLBACK_MB_DEFAULT
  return Math.min(SCROLLBACK_MB_MAX, Math.max(SCROLLBACK_MB_MIN, Math.round(n)))
}

/**
 * NO EVICTION BY DEFAULT. An earlier draft capped this at 8 live agents to keep
 * a large workspace off swap, but that is the wrong trade for this product: a
 * running agent is work in progress, and silently killing one to reclaim memory
 * costs the human far more than the memory is worth. Deciding how many agents
 * to keep alive is the human's call, not the app's — if they want 50 running,
 * the app's job is to make that as cheap as it can, not to overrule them.
 *
 * 0 disables the budget entirely, which is the default. The setting stays so
 * someone on a small machine can opt IN to a cap, and so the knob is documented
 * rather than hidden. The sweep (agent-suspension.ts) never evicts a busy agent.
 * 548: idle sleep IS on by default: a sleeping agent resumes losslessly, so it is
 * not the kill this note argues against.
 *
 * Startup concurrency is a DIFFERENT limit: boot-scheduler's MAX_CONCURRENT
 * paces how many agents resume at once so they don't thrash. That one stays —
 * it delays starts, it never kills anything.
 */
const PERF_DEFAULTS: PerformancePrefs = {
  heavyMemoryFloorPercent: HEAVY_MEMORY_FLOOR_DEFAULT,
  liveAgentBudget: 0,
  // 548: on unless set; matches Settings. An explicit 0 stays off (`??` at the reader).
  idleSuspendMinutes: 30,
  scrollbackMB: SCROLLBACK_MB_DEFAULT,
}

export interface UiPrefs {
  recentVisibleRows: number
  revealActiveInProjects: boolean
  revealActiveInRecent: boolean
  sidebarAutoCollapse: boolean
  recentSort: RecentSortMode
  projectsSort: ProjectsSortMode
  /** Run the chosen sort opposite its natural direction (column-header idiom:
   *  clicking the active mode flips it). Reset to false on every mode change —
   *  a reversal belongs to the ordering it reversed, not to the list. Only
   *  honoured for modes the renderer marks reversible. */
  recentSortReversed: boolean
  projectsSortReversed: boolean
  showGroupsInTabStrip: boolean
}

/** Mirrors lib/recent-sort in the renderer. Duplicated rather than imported
 *  because main must not depend on renderer code; the validator below is what
 *  keeps a hand-edited settings.json from producing an unknown mode. */
export type RecentSortMode = 'stable' | 'interaction' | 'activity'
export const RECENT_SORT_MODES: RecentSortMode[] = ['stable', 'interaction', 'activity']
export function clampRecentSort(v: unknown): RecentSortMode {
  return RECENT_SORT_MODES.includes(v as RecentSortMode) ? (v as RecentSortMode) : 'stable'
}

/** Mirrors lib/projects-sort in the renderer — same duplication rationale. */
export type ProjectsSortMode = 'manual' | 'name' | 'activity' | 'attention'
export const PROJECTS_SORT_MODES: ProjectsSortMode[] = ['manual', 'name', 'activity', 'attention']
export function clampProjectsSort(v: unknown): ProjectsSortMode {
  return PROJECTS_SORT_MODES.includes(v as ProjectsSortMode) ? (v as ProjectsSortMode) : 'manual'
}

/**
 * 7 rows: enough to hold a working set, short enough to scan at a glance.
 *
 * Both auto-reveal flags default ON. Projects was OFF at first — a tree the
 * human arranges, scrolled on every tab switch including agent-caused ones,
 * felt like the sidebar moving on its own — but with dozens of agents across
 * many projects they lose the active tab constantly, and asked for it. What
 * makes ON tolerable is the guard set in lib/auto-reveal: fires only on an
 * active-tab CHANGE, only for HUMAN navigation (agent activateTab and restore
 * never scroll), scrollIntoView 'nearest' (no centring twitch), and a manual
 * scroll wins over any pending reveal.
 *
 * Neither ever collapses anything: revealing must not undo a collapse the
 * human made — that is destroying their arrangement to show them one row.
 */
/**
 * TAB GROUPS IN THE STRIP — off by default, and a setting rather than a verdict.
 *
 * The sidebar draws a group as a folder; the strip drew the same tabs flat, so
 * a project with an open group read as ungrouped up top. Groups were once in
 * the strip and were REMOVED (eeacc54) because the pills ate horizontal width
 * and competed with the tabs — a real objection from someone looking at it.
 *
 * Both positions are right about different things: two surfaces contradicting
 * each other is a genuine cost, and so is spending strip width on chrome. That
 * is what a setting is for. Default OFF preserves the look that was chosen
 * deliberately; turning it on gets the sidebar and the strip agreeing.
 *
 * The strip-side rendering this gates is not on main yet (it lives on
 * earlier-changes, which is 193 commits behind and does not typecheck). The
 * flag lands first so that work has somewhere to arrive without re-opening the
 * argument that removed it — see the issue filed alongside this.
 */
const UI_DEFAULTS: UiPrefs = {
  recentVisibleRows: 7,
  showGroupsInTabStrip: false,
  revealActiveInProjects: true,
  revealActiveInRecent: true,
  sidebarAutoCollapse: false,
  // Stable by default: rows holding their position is what lets the human
  // reach for a PLACE instead of reading the list every time (1736c59).
  recentSort: 'stable',
  // Manual by default for the same reason, doubly so: the tree is an
  // arrangement the human made deliberately.
  projectsSort: 'manual',
  recentSortReversed: false,
  projectsSortReversed: false,
}

/** Bounds, not preferences. A cap is right — Recent is a shortlist, and one
 *  that scrolled to fifty rows would just be a worse project tree. But 3-12 was
 *  too narrow to feel like a control: the drag hit its stop almost immediately.
 *  The range is what the DRAG spans, so it has to have real travel; collapsing
 *  to nothing is reachable separately via the section's collapse toggle. */
export const RECENT_VISIBLE_ROWS_MIN = 2
export const RECENT_VISIBLE_ROWS_MAX = 24

export function clampRecentVisibleRows(n: number | undefined): number {
  if (typeof n !== 'number' || !Number.isFinite(n)) return UI_DEFAULTS.recentVisibleRows
  return Math.min(RECENT_VISIBLE_ROWS_MAX, Math.max(RECENT_VISIBLE_ROWS_MIN, Math.round(n)))
}

export interface NotificationPrefs {
  agentRelationships?: Record<string, 'user' | 'auto'>
  agentModes?: Record<string, AgentNotificationMode>
  nativeEnabled: boolean
  minSeverity: 'info' | 'warn' | 'error'
  muteAll: boolean
}

const NOTIF_DEFAULTS: NotificationPrefs = {
  nativeEnabled: true,
  minSeverity: 'info',
  muteAll: false,
}

function settingsPath(): string {
  return join(app.getPath('userData'), 'settings.json')
}

let cache: Settings | null = null
/** Bumped by every in-app write, so a disk re-read that started before it
 *  cannot put the older file back over it. */
let cacheGeneration = 0

async function load(): Promise<Settings> {
  if (cache) return cache
  const path = settingsPath()
  if (!existsSync(path)) {
    cache = {}
    lastSaved = {}
    return cache
  }
  try {
    const raw = await readFile(path, 'utf8')
    cache = JSON.parse(raw) as Settings
  } catch (err) {
    logger.warn(`failed to read settings.json, starting fresh: ${err}`)
    cache = {}
  }
  lastSaved = cloneSettings(cache)
  return cache
}

/** 435 S8 r2 (Quill Z.): ONE writer for settings.json. Before, two overlapping writes could finish in reverse and put
 *  an older snapshot back on disk: a project choice acknowledged in the app was gone after a restart. Now:
 *    - the cache always holds the newest settings (every reader sees a write at once);
 *    - a write while another is on its way does not start a second one: the running writer writes the NEWEST
 *      snapshot again before it finishes, until every waiting change has been written;
 *    - so the disk always ends with the latest state, in order.
 *  r3 (Quill Z., S8 r2; the agent): EVERY caller gets a promise that resolves only once a write that includes its change
 *  has reached disk, and rejects if that write fails. No early resolve for a coalesced caller. A change made while a
 *  failing write was on its way is not in it, so it waits for the next one. */
/** r4 (Quill Z., S8 r3; the agent): what a save tells its caller. A save whose change a later accepted save overwrote
 *  before any write carried it was never on disk: it is not claimed as written, it says it was superseded and by which
 *  generation. That is not an error (the later value is the setting now); every other save resolves only once a write
 *  carrying its own value is on disk. */
export type SaveResult = { ok: true; superseded?: false } | { ok: true; superseded: true; by: number }

/** r4: one changed leaf of the settings (a path of keys, and the value it was set to; `undefined` = removed). */
type Change = { path: string; value: string }
const pathKey = (keys: string[]): string => JSON.stringify(keys)
const valueKey = (v: unknown): string => (v === undefined ? 'undefined' : JSON.stringify(v))
const isPlain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
/** The leaves that differ between two settings trees (arrays and scalars are leaves). */
function changedLeaves(before: unknown, after: unknown, keys: string[] = [], out: Change[] = []): Change[] {
  if (isPlain(after)) {
    const b = isPlain(before) ? before : {}
    for (const k of new Set([...Object.keys(b), ...Object.keys(after)])) changedLeaves(b[k], after[k], [...keys, k], out)
  } else if (valueKey(before) !== valueKey(after)) {
    out.push({ path: pathKey(keys), value: valueKey(after) })
  }
  return out
}
const valueAt = (tree: unknown, path: string): string => {
  let v: unknown = tree
  for (const k of JSON.parse(path) as string[]) v = isPlain(v) ? v[k] : undefined
  return valueKey(v)
}
/** The settings as of the last save (or load): callers change the cache in place, so a save's change is its diff from this. */
let lastSaved: Settings = {}
const cloneSettings = (s: Settings | null): Settings => JSON.parse(JSON.stringify(s ?? {})) as Settings
/** r4: for each requested path, the generations that set it and to what (recent ones; enough to name who superseded
 *  whom). r5: `by` is the first later generation that set a DIFFERENT value, so an identical request never names
 *  another identical one. */
const touched = new Map<string, { generation: number; value: string }[]>()

let writing = false
const waiting: { generation: number; changes: Change[]; resolve: (r: SaveResult) => void; reject: (err: unknown) => void }[] = []
async function flush(): Promise<void> {
  writing = true
  try {
    while (waiting.length > 0) {
      const generation = cacheGeneration
      const data = JSON.stringify(cache ?? {}, null, 2)
      const written = JSON.parse(data) as Settings
      let failure: { err: unknown } | null = null
      try {
        const path = settingsPath()
        if (!existsSync(dirname(path))) await mkdir(dirname(path), { recursive: true })
        await writeFile(path, data, 'utf8')
      } catch (err) {
        failure = { err }
      }
      // This write carried every change up to `generation`: those callers get its outcome; newer ones wait on. A
      // change this write does not hold (a later save set that path again) was superseded: said so, never "written".
      for (let i = waiting.length - 1; i >= 0; i--) {
        const w = waiting[i]
        if (w.generation > generation) continue
        waiting.splice(i, 1)
        if (failure) { w.reject(failure.err); continue }
        const lost = w.changes.filter((c) => valueAt(written, c.path) !== c.value)
        if (lost.length === 0) { w.resolve({ ok: true }); continue }
        const by = Math.max(...lost.map((c) => (touched.get(c.path) ?? []).find((t) => t.generation > w.generation && t.generation <= generation && t.value !== c.value)?.generation ?? generation))
        w.resolve({ ok: true, superseded: true, by })
      }
    }
  } finally {
    writing = false
  }
}
/** r5 (Quill Z., S8 r4; the agent): a caller that names the leaves it set (`requested`, key paths) keeps THOSE values,
 *  read from `next` now, as its own: a second request for a value still pending is a request too, and resolves
 *  `{ok:true}` only once a written snapshot holds it. A caller that names none (the older setters, which ignore the
 *  result) keeps its diff from the last save. */
function save(next: Settings, requested?: string[][]): Promise<SaveResult> {
  const changes = requested
    ? requested.map((keys) => ({ path: pathKey(keys), value: valueAt(next, pathKey(keys)) }))
    : changedLeaves(lastSaved, next)
  lastSaved = cloneSettings(next)
  cache = next
  const generation = ++cacheGeneration
  for (const c of changes) {
    const gens = touched.get(c.path) ?? []
    gens.push({ generation, value: c.value })
    touched.set(c.path, gens.slice(-32))
  }
  const done = new Promise<SaveResult>((resolve, reject) => waiting.push({ generation, changes, resolve, reject }))
  if (!writing) void flush()
  return done
}

export async function getSettings(): Promise<{
  railway: { hasToken: boolean; hasWebhookSecret: boolean }
  general: { roleModels: RoleModels; scanRoot: string | null; codexAutoReview: boolean; agentApprovals: Record<ApprovalAgent, ApprovalMode>; agentInbox: { idleRedeliverMin: number } }
  notifications: NotificationPrefs
  performance: PerformancePrefs
  /** 319: the sleep and Archived-tier thresholds. */
  archive: ArchivePrefs
  restore: RestorePrefs
  ui: UiPrefs
  session: { lastFocusedDomainId: string | null }
}> {
  const s = await load()
  return {
    railway: {
      hasToken: !!s.railway?.apiTokenEnc,
      hasWebhookSecret: !!s.railway?.webhookSecretEnc,
    },
    general: { roleModels: getRoleModelsSync(), agentApprovals: { claude: s.general?.agentApprovals?.claude ?? 'auto', codex: s.general?.agentApprovals?.codex ?? (s.general?.codexAutoReview === false ? 'manual' : 'auto') }, scanRoot: s.general?.scanRoot ?? null, codexAutoReview: s.general?.codexAutoReview !== false, agentInbox: { idleRedeliverMin: getIdleRedeliverMsSync() / 60_000 } },
    notifications: {
      agentRelationships: s.notifications?.agentRelationships ?? {},
      agentModes: s.notifications?.agentModes ?? {},
      nativeEnabled: s.notifications?.nativeEnabled ?? NOTIF_DEFAULTS.nativeEnabled,
      minSeverity: s.notifications?.minSeverity ?? NOTIF_DEFAULTS.minSeverity,
      muteAll: s.notifications?.muteAll ?? NOTIF_DEFAULTS.muteAll,
    },
    performance: getPerformancePrefsSync(),
    archive: getArchivePrefsSync(),
    restore: getRestorePrefsSync(),
    ui: readUiPrefs(s.ui),
    session: { lastFocusedDomainId: s.session?.lastFocusedDomainId ?? null },
  }
}

/** Stamp the project the human is focused on — the boot landing target. */
export async function setLastFocusedDomain(domainId: string | null): Promise<void> {
  const s = await load()
  s.session = { ...s.session, lastFocusedDomainId: domainId }
  await save(s)
}

/** One reader for both the sync and async paths, so a new flag cannot be
 *  wired into one and forgotten in the other. Exported for its tests: the
 *  defaults are a product decision, not an implementation detail. */
export function readUiPrefs(ui: Settings['ui']): UiPrefs {
  return {
    recentVisibleRows: clampRecentVisibleRows(ui?.recentVisibleRows),
    revealActiveInProjects: ui?.revealActiveInProjects ?? UI_DEFAULTS.revealActiveInProjects,
    revealActiveInRecent: ui?.revealActiveInRecent ?? UI_DEFAULTS.revealActiveInRecent,
    sidebarAutoCollapse: ui?.sidebarAutoCollapse === true,
    recentSort: clampRecentSort(ui?.recentSort),
    projectsSort: clampProjectsSort(ui?.projectsSort),
    showGroupsInTabStrip: ui?.showGroupsInTabStrip ?? UI_DEFAULTS.showGroupsInTabStrip,
    // Strict === true: a hand-edited 'yes'/'1' means natural order, the safe
    // reading (same clamping philosophy as the sort modes).
    recentSortReversed: ui?.recentSortReversed === true,
    projectsSortReversed: ui?.projectsSortReversed === true,
  }
}

/** Synchronous performance-prefs read — the suspension sweep runs on a timer
 *  and can't await. Reads the in-memory cache warmed by warmSettingsCache(). */
export function getPerformancePrefsSync(): PerformancePrefs {
  const p = cache?.performance
  if (!p) return { ...PERF_DEFAULTS }
  return {
    heavyMemoryFloorPercent: normalizeHeavyMemoryFloor(p.heavyMemoryFloorPercent),
    liveAgentBudget: p.liveAgentBudget ?? PERF_DEFAULTS.liveAgentBudget,
    idleSuspendMinutes: p.idleSuspendMinutes ?? PERF_DEFAULTS.idleSuspendMinutes,
    scrollbackMB: clampScrollbackMB(p.scrollbackMB),
  }
}

export function getTranscriptArchivePolicy(): TranscriptArchivePolicy {
  const saved = cache?.transcriptArchive
  // 534: founder-approved default; existing explicit settings and legacy migration retain their choice.
  if (!saved) return { ...TRANSCRIPT_ARCHIVE_DEFAULTS }
  // Wall-clock-era opt-in must not silently enable the active-day archiver.
  return archivePolicy(saved?.usageClock === 1 ? saved : { ...saved, enabled: false, afterActiveDays: 7 })
}
export async function setTranscriptArchivePolicy(patch: Partial<TranscriptArchivePolicy>): Promise<TranscriptArchivePolicy> {
  const s = await load()
  s.transcriptArchive = archivePolicy({ ...getTranscriptArchivePolicy(), ...patch, usageClock: 1 })
  await save(s)
  return getTranscriptArchivePolicy()
}

/**
 * The pane-archive policy (founder.139). Out-of-use panes hold no terminal: an
 * archived pane costs no PTY and no process, and resumes its conversation when
 * revealed or sent input. ON by default — unlike the live-agent budget above,
 * archiving never touches a pane that is working, visible, holding a draft or
 * owed anything (the agent-gc exclusions), and nothing is lost: the pane, its
 * layout and its conversation all stay. What it prevents is real: ~246 panes
 * holding PTYs exhausted kern.tty.ptmx_max and new spawns failed (D27).
 */
export interface ArchivePrefs {
  autoArchive: boolean
  archiveIdleMinutes: number
  /** 319: the Archived tier's window, in hours (asleep this long, nothing keeps it). */
  archiveTierHours: number
}

/** Founder 21 Sep ("sleep is too patient — this should be decreased"): 45 min, not 2 h. Measured on his machine at the
 *  old default: 65 agents live against 21 asleep, with the host swapping. A pane wakes on a click where it left off, so
 *  the cost of sleeping early is one resume; the cost of sleeping late is the whole machine. */
export const ARCHIVE_IDLE_MINUTES_DEFAULT = 45
export const ARCHIVE_IDLE_MINUTES_MIN = 5
export const ARCHIVE_IDLE_MINUTES_MAX = 7 * 24 * 60

export function clampArchiveIdleMinutes(n: unknown): number {
  if (typeof n !== 'number' || !Number.isFinite(n)) return ARCHIVE_IDLE_MINUTES_DEFAULT
  return Math.min(ARCHIVE_IDLE_MINUTES_MAX, Math.max(ARCHIVE_IDLE_MINUTES_MIN, Math.round(n)))
}

/** 319 (founder pick 4 Oct, option B): asleep this long with nothing open moves an agent to its project's Archived section.
 *  674 (PM ruling 2, 20 Nov): 7 days, was 1. Between a day and a week asleep an agent sits behind its project's one
 *  "+N asleep" place (Home's ☾ chip, the sidebar's Asleep row: `renderer/lib/asleep-age.ts`); only past a week is it in
 *  the archive view. A value the human set is kept. */
export const ARCHIVE_TIER_HOURS_DEFAULT = 7 * 24
export const ARCHIVE_TIER_HOURS_MIN = 1
export const ARCHIVE_TIER_HOURS_MAX = 30 * 24

export function clampArchiveTierHours(n: unknown): number {
  if (typeof n !== 'number' || !Number.isFinite(n)) return ARCHIVE_TIER_HOURS_DEFAULT
  return Math.min(ARCHIVE_TIER_HOURS_MAX, Math.max(ARCHIVE_TIER_HOURS_MIN, Math.round(n)))
}

export function getArchivePrefsSync(): ArchivePrefs {
  const p = cache?.performance
  return {
    // Strict: only an explicit false turns the policy off.
    autoArchive: p?.autoArchive !== false,
    archiveIdleMinutes: clampArchiveIdleMinutes(p?.archiveIdleMinutes),
    archiveTierHours: clampArchiveTierHours(p?.archiveTierHours),
  }
}

export async function setArchivePrefs(patch: Partial<ArchivePrefs>): Promise<ArchivePrefs> {
  const s = await load()
  s.performance = { ...s.performance }
  if (typeof patch.autoArchive === 'boolean') s.performance.autoArchive = patch.autoArchive
  if (patch.archiveIdleMinutes !== undefined) s.performance.archiveIdleMinutes = clampArchiveIdleMinutes(patch.archiveIdleMinutes)
  if (patch.archiveTierHours !== undefined) s.performance.archiveTierHours = clampArchiveTierHours(patch.archiveTierHours)
  await save(s)
  return getArchivePrefsSync()
}

export interface RetirePrefs { enabled: boolean; idleMin: number }
export const RETIRE_IDLE_MIN_DEFAULT = 45, RETIRE_IDLE_MIN_MIN = 10, RETIRE_IDLE_MIN_MAX = 24 * 60
export function clampRetireIdleMin(n: unknown): number {
  if (typeof n !== 'number' || !Number.isFinite(n)) return RETIRE_IDLE_MIN_DEFAULT
  return Math.min(RETIRE_IDLE_MIN_MAX, Math.max(RETIRE_IDLE_MIN_MIN, Math.round(n)))
}
/** Sync read for the retire pass. Strict: only `true` enables it (default OFF, BRIEF §4 / Orchestrator 12:20). */
export function getRetirePrefsSync(): RetirePrefs {
  return { enabled: cache?.retire?.enabled === true, idleMin: clampRetireIdleMin(cache?.retire?.idleMin) }
}
export async function setRetirePrefs(patch: Partial<RetirePrefs>): Promise<RetirePrefs> {
  const s = await load()
  s.retire = { ...s.retire }
  if (typeof patch.enabled === 'boolean') s.retire.enabled = patch.enabled
  if (patch.idleMin !== undefined) s.retire.idleMin = clampRetireIdleMin(patch.idleMin)
  await save(s)
  return getRetirePrefsSync()
}

export interface ApprovalPrefs { enabled: boolean; leadMayAllow: boolean; leadWindowMin: number; cardDeadlineMin: number }
export function getApprovalProxyPrefsSync(): { model: 'haiku' | 'sonnet'; modelCalls: boolean; digestMs: number; revoked: string[] } {
  const p = cache?.approvals?.proxy
  return { model: p?.model === 'sonnet' ? 'sonnet' : 'haiku', modelCalls: typeof p?.modelCalls === 'boolean' ? p.modelCalls : FEATURES.founderTools, digestMs: Math.min(clampApprovalMinutes(cache?.approvals?.leadWindowMin, 3) * 30_000, 120_000, Math.max(10_000, Number.isFinite(p?.digestMs) ? p!.digestMs! : 60_000)), revoked: (Array.isArray(p?.revoked) ? p.revoked : []).filter(x => typeof x === 'string') }
}
export async function revokeApprovalProxyRule(rule: string): Promise<void> {
  const s = await load()
  s.approvals ??= {}
  s.approvals.proxy ??= {}
  s.approvals.proxy.revoked = [...new Set([...(s.approvals.proxy.revoked ?? []), rule])]
  await save(s)
}
export const APPROVAL_LEAD_WINDOW_MIN_DEFAULT = 3, APPROVAL_CARD_DEADLINE_MIN_DEFAULT = 10, APPROVAL_MIN_MIN = 1, APPROVAL_MIN_MAX = 30
export function clampApprovalMinutes(n: unknown, fallback: number): number {
  if (typeof n !== 'number' || !Number.isFinite(n)) return fallback
  return Math.min(APPROVAL_MIN_MAX, Math.max(APPROVAL_MIN_MIN, Math.round(n)))
}
/** Both switches default ON: only an explicit `false` turns them off. */
export function getApprovalPrefsSync(): ApprovalPrefs {
  const a = cache?.approvals
  return {
    enabled: a?.enabled !== false,
    leadMayAllow: a?.leadMayAllow !== false,
    leadWindowMin: clampApprovalMinutes(a?.leadWindowMin, APPROVAL_LEAD_WINDOW_MIN_DEFAULT),
    cardDeadlineMin: clampApprovalMinutes(a?.cardDeadlineMin, APPROVAL_CARD_DEADLINE_MIN_DEFAULT),
  }
}
export async function setApprovalPrefs(patch: Partial<ApprovalPrefs>): Promise<ApprovalPrefs> {
  const s = await load()
  s.approvals = { ...s.approvals }
  if (typeof patch.enabled === 'boolean') s.approvals.enabled = patch.enabled
  if (typeof patch.leadMayAllow === 'boolean') s.approvals.leadMayAllow = patch.leadMayAllow
  if (patch.leadWindowMin !== undefined) s.approvals.leadWindowMin = clampApprovalMinutes(patch.leadWindowMin, APPROVAL_LEAD_WINDOW_MIN_DEFAULT)
  if (patch.cardDeadlineMin !== undefined) s.approvals.cardDeadlineMin = clampApprovalMinutes(patch.cardDeadlineMin, APPROVAL_CARD_DEADLINE_MIN_DEFAULT)
  await save(s)
  return getApprovalPrefsSync()
}

export function getAttentionMutesSync(): AttentionMute[] {
  const now = Date.now()
  return (cache?.attention?.mutes ?? []).filter((m) => typeof m.until === 'number' && m.until > now && typeof m.class === 'string') as AttentionMute[]
}

export async function setAttentionMutes(mutes: AttentionMute[]): Promise<void> {
  const s = await load()
  const now = Date.now()
  s.attention = { ...s.attention, mutes: mutes.filter((m) => m.until > now).slice(-50) }
  await save(s)
}

/** 341: learned "Not a question" rules (agent × kind), newest last, at most 500. */
export function getNeedsYouLearnedSync(): Array<{ agent: string; kind: string; at: number; label?: string }> {
  const learned = cache?.needsYou?.learned
  return Array.isArray(learned) ? learned.filter((r) => typeof r?.agent === 'string' && typeof r?.kind === 'string') : []
}

export async function addNeedsYouLearned(rule: { agent: string; kind: string; label?: string }, now = Date.now()): Promise<void> {
  const s = await load()
  const rest = (s.needsYou?.learned ?? []).filter((r) => !(r.agent === rule.agent && r.kind === rule.kind))
  s.needsYou = { ...s.needsYou, learned: [...rest, { ...rule, at: now }].slice(-500) }
  await save(s)
}

/** 489 s2: the founder's Undo in Settings → Notifications. Removes exactly that (agent, kind); false when it was not there. */
export async function removeNeedsYouLearned(rule: { agent: string; kind: string }): Promise<boolean> {
  const s = await load()
  const learned = s.needsYou?.learned ?? []
  const rest = learned.filter((r) => !(r.agent === rule.agent && r.kind === rule.kind))
  if (rest.length === learned.length) return false
  s.needsYou = { ...s.needsYou, learned: rest }
  await save(s)
  return true
}

export function getAttentionPolicySync(): AttentionPolicy {
  const a = cache?.attention ?? {}
  return {
    rules: pruneRules(Array.isArray(a.rules) ? a.rules : [], Date.now()),
    mode: a.mode === 'focus' || a.mode === 'sitting' ? a.mode : 'normal',
    offHours: a.offHours && typeof a.offHours === 'object' ? { ...ATTENTION_DEFAULTS.offHours, ...a.offHours } : ATTENTION_DEFAULTS.offHours,
    digestTimes: Array.isArray(a.digestTimes) && a.digestTimes.every((t) => typeof t === 'string') ? a.digestTimes : ATTENTION_DEFAULTS.digestTimes,
  }
}

export async function setAttentionPolicy(patch: { rules?: AttentionRule[]; mode?: AttentionMode; offHours?: AttentionOffHours; digestTimes?: string[] }): Promise<AttentionPolicy> {
  const s = await load()
  s.attention = { ...s.attention }
  if (patch.rules) s.attention.rules = pruneRules(patch.rules, Date.now())
  if (patch.mode) s.attention.mode = patch.mode
  if (patch.offHours) s.attention.offHours = patch.offHours
  if (patch.digestTimes) s.attention.digestTimes = patch.digestTimes.filter((t) => /^\d{1,2}:\d{2}$/.test(t)).slice(0, 8)
  await save(s)
  return getAttentionPolicySync()
}

export interface ContextCapsPrefs { caps: import('../../shared/context-caps').ContextCaps; rotate: boolean }
/** Sync read for the context-caps tick. Rotation is strict: only `rotate: true` rotates live (default: propose and tell only). */
export function getContextCapsPrefsSync(): ContextCapsPrefs {
  const d = DEFAULT_CONTEXT_CAPS, c = cache?.contextCaps ?? {}
  const num = (v: unknown, dflt: number, min: number, max: number) => typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : dflt
  return {
    caps: {
      // 191: shares of the reported window (0.05–0.95). Per-role token constants of 165 are ignored if still stored.
      compactShare: {
        normal: num(c.compactShare?.normal, d.compactShare.normal, 0.05, 0.95),
        watch: num(c.compactShare?.watch, d.compactShare.watch, 0.05, 0.95),
      },
      hourlyInput: num(c.hourlyInput, d.hourlyInput, 1_000_000, 1_000_000_000),
      hardFactor: num(c.hardFactor, d.hardFactor, 1.1, 5),
      atCap: normalizeAtCap(c.atCap),
      compactAttempts: Math.round(num(c.compactAttempts, d.compactAttempts, 1, 5)),
      minRotationGapMs: num(c.minRotationGapMs, d.minRotationGapMs, 10 * 60_000, 24 * 3600_000),
      freshStart: {
        transcriptBytes: num(c.freshStart?.transcriptBytes, d.freshStart.transcriptBytes, 20_000_000, 100_000_000_000),
        autoLeads: c.freshStart?.autoLeads === true,
      },
      idleBoundaryMs: num(c.idleBoundaryMs, d.idleBoundaryMs, 60_000, 24 * 3600_000),
      includeProtected: c.includeProtected === true,
      enabled: c.enabled !== false,
    },
    rotate: c.rotate === true,
  }
}
export async function setContextCapsPrefs(patch: Partial<ContextCapsPrefs['caps']> & { rotate?: boolean }): Promise<ContextCapsPrefs> {
  const s = await load()
  const prev = s.contextCaps ?? {}
  s.contextCaps = { ...prev, ...patch, compactShare: { ...(prev.compactShare ?? {}), ...(patch.compactShare ?? {}) } as ContextCapsPrefs['caps']['compactShare'], freshStart: { ...(prev.freshStart ?? {}), ...(patch.freshStart ?? {}) } as ContextCapsPrefs['caps']['freshStart'] }
  await save(s)
  return getContextCapsPrefsSync()
}

export interface ScratchGcPrefs {
  /** Automatic deletion runs: not switched off, and the first run after install was confirmed. */
  auto: boolean
  autoSetting: boolean
  firstRunConfirmedAt: number | null
  policy: RetentionPolicy
}

/** Sync read for the scratch GC's scheduled pass. Automatic only after the human confirmed the first run (or set `auto: true` explicitly). */
export function getScratchGcPrefsSync(): ScratchGcPrefs {
  const g = cache?.scratchGc ?? {}
  const autoSetting = g.auto !== false
  const firstRunConfirmedAt = typeof g.firstRunConfirmedAt === 'number' ? g.firstRunConfirmedAt : null
  return { auto: autoSetting && (firstRunConfirmedAt !== null || g.auto === true), autoSetting, firstRunConfirmedAt, policy: { ...RETENTION_DEFAULTS, ...parsePolicy(g.policy) } }
}

export async function setScratchGcPrefs(patch: { auto?: boolean; firstRunConfirmedAt?: number | null; policy?: unknown }): Promise<ScratchGcPrefs> {
  const s = await load()
  s.scratchGc = { ...s.scratchGc }
  if (typeof patch.auto === 'boolean') s.scratchGc.auto = patch.auto
  if (patch.firstRunConfirmedAt !== undefined) s.scratchGc.firstRunConfirmedAt = patch.firstRunConfirmedAt
  if (patch.policy !== undefined) {
    s.scratchGc.policy = { ...(s.scratchGc.policy ?? {}), ...parsePolicy(patch.policy) }
  }
  await save(s)
  return getScratchGcPrefsSync()
}

/** Sync read for the restart-resume service (it runs on boot timers). */
export function getRestorePrefsSync(): RestorePrefs {
  const r = cache?.restore
  return {
    autoContinueInterrupted: readAutoContinue(r),
    // Strict: only an explicit boolean overrides the default (off / on).
    autoResumeScheduledGraphNodes: typeof r?.autoResumeScheduledGraphNodes === 'boolean' ? r.autoResumeScheduledGraphNodes : RESTORE_DEFAULTS.autoResumeScheduledGraphNodes,
    keepAwakeOnPower: typeof r?.keepAwakeOnPower === 'boolean' ? r.keepAwakeOnPower : RESTORE_DEFAULTS.keepAwakeOnPower,
  }
}

/** 154: on unless the human turned it off in Settings. A stored value without
 *  `SetBy: 'user'` predates the flip (or was hand-edited) and reads as the default. */
export function readAutoContinue(r: Settings['restore']): boolean {
  if (r?.autoContinueInterruptedSetBy === 'user' && typeof r.autoContinueInterrupted === 'boolean') return r.autoContinueInterrupted
  return RESTORE_DEFAULTS.autoContinueInterrupted
}

/** The Settings toggle's setter (IPC SETTINGS_SET_RESTORE): a value it writes is the human's choice. */
export async function setRestorePrefs(patch: Partial<RestorePrefs>): Promise<RestorePrefs> {
  const s = await load()
  s.restore = { ...s.restore }
  if (typeof patch.autoContinueInterrupted === 'boolean') { s.restore.autoContinueInterrupted = patch.autoContinueInterrupted; s.restore.autoContinueInterruptedSetBy = 'user' }
  if (typeof patch.autoResumeScheduledGraphNodes === 'boolean') s.restore.autoResumeScheduledGraphNodes = patch.autoResumeScheduledGraphNodes
  if (typeof patch.keepAwakeOnPower === 'boolean') s.restore.keepAwakeOnPower = patch.keepAwakeOnPower
  await save(s)
  return getRestorePrefsSync()
}

export function getUiPrefsSync(): UiPrefs {
  return readUiPrefs(cache?.ui)
}

export async function getUiPrefs(): Promise<UiPrefs> {
  const s = await load()
  return readUiPrefs(s.ui)
}

export async function setUiPrefs(patch: Partial<UiPrefs>): Promise<void> {
  const s = await load()
  s.ui = { ...s.ui, ...patch }
  if (typeof s.ui.recentVisibleRows === 'number') {
    s.ui.recentVisibleRows = clampRecentVisibleRows(s.ui.recentVisibleRows)
  }
  await save(s)
}

export async function setPerformancePrefs(patch: Partial<PerformancePrefs>): Promise<void> {
  const s = await load()
  const before = performanceKey()
  s.performance = { ...s.performance, ...patch }
  if (patch.heavyMemoryFloorPercent !== undefined) {
    s.performance.heavyMemoryFloorPercent = normalizeHeavyMemoryFloor(patch.heavyMemoryFloorPercent)
  }
  if (typeof s.performance.scrollbackMB === 'number') {
    s.performance.scrollbackMB = clampScrollbackMB(s.performance.scrollbackMB)
  }
  await save(s)
  notifyPerformance(before)
}

// ── Live performance prefs (191) ─────────────────────────────────────────
// `liveAgentBudget` was read from a cache filled once at startup: editing it in
// settings.json did nothing until a restart, and the Settings UI path told the
// sweep but never the waiters. Both paths now land here, and whoever enforces
// the budget subscribes once.

type PerformanceListener = (prefs: PerformancePrefs) => void
const performanceListeners = new Set<PerformanceListener>()

export function onPerformancePrefsChange(fn: PerformanceListener): () => void {
  performanceListeners.add(fn)
  return () => { performanceListeners.delete(fn) }
}

const performanceKey = (): string => JSON.stringify(getPerformancePrefsSync())

function notifyPerformance(before: string): void {
  if (performanceKey() === before) return
  const prefs = getPerformancePrefsSync()
  for (const fn of performanceListeners) {
    try { fn(prefs) } catch (err) { logger.warn(`performance prefs listener failed: ${err}`) }
  }
}

/** Re-read settings.json after an edit made outside the app. A file that does
 *  not parse (an editor mid-save, a typo) leaves the loaded settings in force. */
export async function reloadSettingsFromDisk(): Promise<void> {
  const generation = cacheGeneration
  const before = performanceKey()
  let next: Settings
  try {
    next = existsSync(settingsPath()) ? (JSON.parse(await readFile(settingsPath(), 'utf8')) as Settings) : {}
  } catch (err) {
    logger.warn(`settings.json changed on disk but could not be read; keeping the loaded settings: ${err}`)
    return
  }
  // The app wrote while we read: its write is newer than what we read, and the
  // watcher sees that write too.
  if (generation !== cacheGeneration) return
  cache = next
  lastSaved = cloneSettings(next)
  if (performanceKey() !== before) logger.info(`[settings] performance changed on disk: ${performanceKey()}`)
  notifyPerformance(before)
}

export type SettingsWatch = (() => void) & {
  /** Resolves once the baseline is taken and any edit made before it applied:
   *  from here on, every edit is seen by the next poll. */
  ready: Promise<void>
}

/** Watch settings.json for outside edits. Polls by path, because editors save
 *  by rename and an `fs.watch` handle dies with the old inode. Not `watchFile`:
 *  its baseline stat runs on the threadpool after it returns, so an edit that
 *  lands first becomes the baseline and is never reported (203). */
export function watchSettingsFile(intervalMs = 1000): SettingsWatch {
  const path = settingsPath()
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const signature = (): Promise<string> =>
    stat(path).then((s) => `${s.mtimeMs}:${s.size}`, () => 'missing')
  let last = ''
  const poll = async (): Promise<void> => {
    const now = await signature()
    if (stopped) return
    if (now !== last) {
      last = now
      await reloadSettingsFromDisk()
    }
    if (!stopped) timer = setTimeout(() => void poll(), intervalMs).unref()
  }
  const ready = (async () => {
    last = await signature()
    // An edit between the startup load and the baseline would otherwise be missed.
    await reloadSettingsFromDisk()
    if (!stopped) timer = setTimeout(() => void poll(), intervalMs).unref()
  })()
  const stop = (): void => {
    stopped = true
    clearTimeout(timer)
  }
  return Object.assign(stop, { ready })
}

/** Synchronous notification-prefs read for pushToast (which can't await
 *  on the hot path). Reads from in-memory cache populated by load().
 *  Returns defaults if cache hasn't been hydrated yet. */
export function getNotificationPrefsSync(): NotificationPrefs {
  if (!cache?.notifications) return { ...NOTIF_DEFAULTS }
  return {
    agentRelationships: cache.notifications.agentRelationships ?? {},
    agentModes: cache.notifications.agentModes ?? {},
    nativeEnabled: cache.notifications.nativeEnabled ?? NOTIF_DEFAULTS.nativeEnabled,
    minSeverity: cache.notifications.minSeverity ?? NOTIF_DEFAULTS.minSeverity,
    muteAll: cache.notifications.muteAll ?? NOTIF_DEFAULTS.muteAll,
  }
}

export async function setNotificationPrefs(patch: Partial<NotificationPrefs>): Promise<void> {
  const s = await load()
  const { agentModes, agentRelationships, ...rest } = patch
  const modes = { ...s.notifications?.agentModes }
  for (const [key, mode] of Object.entries(agentModes ?? {})) {
    if (!/^(pane|session|run):.+/.test(key) || !['auto', 'follow', 'quiet'].includes(mode)) continue
    if (mode === 'auto') delete modes[key]
    else modes[key] = mode
  }
  const relationships = { ...s.notifications?.agentRelationships }
  for (const [key, relationship] of Object.entries(agentRelationships ?? {})) {
    if (!/^(pane|session):.+/.test(key)) continue
    if (relationship === 'auto') delete relationships[key]
    else if (relationship === 'user') relationships[key] = 'user'
  }
  s.notifications = { ...s.notifications, ...rest, agentModes: modes, agentRelationships: relationships }
  await save(s)
}

/** Warm the cache from disk so `getNotificationPrefsSync` returns real
 *  data immediately. Call once during app boot. */
/** Sync session-state read off the warmed cache — the boot restore decides
 *  which tab starts EAGERLY from this, before any renderer exists. Defaults
 *  to "nowhere" when the cache isn't warm; callers must await
 *  warmSettingsCache() first if they need the real answer. */
export function getSessionStateSync(): { lastFocusedDomainId: string | null } {
  return { lastFocusedDomainId: cache?.session?.lastFocusedDomainId ?? null }
}

export async function warmSettingsCache(): Promise<void> {
  await load()
}

export async function setScanRoot(path: string | null): Promise<void> {
  const s = await load()
  s.general = s.general ?? {}
  if (path == null || path === '') delete s.general.scanRoot
  else s.general.scanRoot = path
  await save(s)
}

/** Persist a Railway API token, encrypted at rest. Pass `null` to clear. */
export async function setRailwayToken(token: string | null): Promise<void> {
  const s = await load()
  s.railway = s.railway ?? {}
  if (token == null || token === '') {
    delete s.railway.apiTokenEnc
  } else if (safeStorage.isEncryptionAvailable()) {
    s.railway.apiTokenEnc = safeStorage.encryptString(token).toString('base64')
  } else {
    // Fallback: plaintext in JSON. We log a warning but don't refuse —
    // the workspace shouldn't be unusable just because Keychain access
    // was denied. Users running with safeStorage disabled know what
    // they're doing.
    logger.warn('safeStorage unavailable; storing Railway token in plaintext')
    s.railway.apiTokenEnc = `plain:${token}`
  }
  await save(s)
}

/** Read the decrypted Railway API token for main-side use. Null when unset. */
export async function getRailwayToken(): Promise<string | null> {
  const s = await load()
  const enc = s.railway?.apiTokenEnc
  if (!enc) return null
  if (enc.startsWith('plain:')) return enc.slice('plain:'.length)
  try {
    return safeStorage.decryptString(Buffer.from(enc, 'base64'))
  } catch (err) {
    logger.warn(`failed to decrypt Railway token: ${err}`)
    return null
  }
}

export async function setRailwayWebhookSecret(secret: string | null): Promise<void> {
  const s = await load()
  s.railway = s.railway ?? {}
  if (secret == null || secret === '') {
    delete s.railway.webhookSecretEnc
  } else if (safeStorage.isEncryptionAvailable()) {
    s.railway.webhookSecretEnc = safeStorage.encryptString(secret).toString('base64')
  } else {
    s.railway.webhookSecretEnc = `plain:${secret}`
  }
  await save(s)
}

export async function getRailwayWebhookSecret(): Promise<string | null> {
  const s = await load()
  const enc = s.railway?.webhookSecretEnc
  if (!enc) return null
  if (enc.startsWith('plain:')) return enc.slice('plain:'.length)
  try {
    return safeStorage.decryptString(Buffer.from(enc, 'base64'))
  } catch {
    return null
  }
}

export function getCodexAutoReviewSync(): boolean { return cache?.general?.codexAutoReview !== false }
export async function setCodexAutoReview(enabled: boolean): Promise<void> {
  if (typeof enabled !== 'boolean') throw new Error('codexAutoReview must be boolean')
  const s = await load()
  s.general = { ...s.general, codexAutoReview: enabled, agentApprovals: { ...s.general?.agentApprovals, codex: enabled ? 'auto' : 'manual' } }
  await save(s)
}

export function getAgentApprovalSync(agent: ApprovalAgent): ApprovalMode {
  return cache?.general?.agentApprovals?.[agent] ?? (agent === 'codex' && cache?.general?.codexAutoReview === false ? 'manual' : 'auto')
}
export async function setAgentApproval(agent: ApprovalAgent, mode: ApprovalMode): Promise<void> {
  if (!['claude', 'codex'].includes(agent) || !['manual', 'auto', 'never'].includes(mode)) throw new Error('Unknown agent approval policy')
  const s = await load()
  s.general = { ...s.general, agentApprovals: { ...s.general?.agentApprovals, [agent]: mode } }
  await save(s)
}

/** 366: may this project's panes use built-in subagents? False (the default) until the human allows it. */
export function getSubagentsAllowedSync(projectId: string): boolean {
  const list = cache?.subagents?.allowProjects
  return Array.isArray(list) && list.includes(projectId)
}
export async function setSubagentsAllowed(projectId: string, allowed: boolean): Promise<void> {
  if (typeof projectId !== 'string' || !projectId || typeof allowed !== 'boolean') throw new Error('subagents: projectId (string) and allowed (boolean) required')
  const s = await load()
  const rest = (s.subagents?.allowProjects ?? []).filter((id) => typeof id === 'string' && id !== projectId)
  s.subagents = { ...s.subagents, allowProjects: allowed ? [...rest, projectId] : rest }
  await save(s)
}

/** 435 S8: this project's worker-tree choice, or undefined (none made: the default, on for a git project). */
export function getWorkerTreesModeSync(projectId: string | null): 'worktree' | 'shared' | undefined {
  const m = projectId ? cache?.workerTrees?.projects?.[projectId] : undefined
  return m === 'worktree' || m === 'shared' ? m : undefined
}
export async function setWorkerTreesMode(projectId: string, mode: 'worktree' | 'shared'): Promise<SaveResult> {
  if (typeof projectId !== 'string' || !projectId || (mode !== 'worktree' && mode !== 'shared')) throw new Error("workerTrees: projectId (string) and mode ('worktree' | 'shared') required")
  const s = await load()
  s.workerTrees = { ...s.workerTrees, projects: { ...s.workerTrees?.projects, [projectId]: mode } }
  return save(s, [['workerTrees', 'projects', projectId]])
}
/** 511: this project's account placement, or undefined (inherit the global setting). */
export function getProjectAccountPlacementSync(projectId: string | null): 'spread' | 'default' | undefined {
  const m = projectId ? cache?.accountPlacement?.projects?.[projectId] : undefined
  return m === 'spread' || m === 'default' ? m : undefined
}
export async function setProjectAccountPlacement(projectId: string, mode: 'inherit' | 'spread' | 'default'): Promise<SaveResult> {
  if (typeof projectId !== 'string' || !projectId || (mode !== 'inherit' && mode !== 'spread' && mode !== 'default')) throw new Error("accountPlacement: projectId (string) and mode ('inherit' | 'spread' | 'default') required")
  const s = await load()
  s.accountPlacement = { ...s.accountPlacement, projects: { ...s.accountPlacement?.projects, [projectId]: mode } }
  return save(s, [['accountPlacement', 'projects', projectId]])
}
/** 435 S8: has the one-time "workers now get their own worktree" notice been shown? Unknown (cache cold) reads as
 *  shown, so a cold read never repeats it. */
export function getWorkerTreesNoticeShownSync(): boolean { return !cache || typeof cache.workerTrees?.noticeShownAt === 'number' }
export async function markWorkerTreesNoticeShown(at: number): Promise<void> {
  const s = await load()
  s.workerTrees = { ...s.workerTrees, noticeShownAt: at }
  await save(s, [['workerTrees', 'noticeShownAt']])
}

/** 557: has this install ever posted an OS notification? `true` until the settings cache is warm, so a doubt never holds a banner. */
export function getOsNotificationShownSync(): boolean { return !cache || typeof cache.osNotifications?.firstShownAt === 'number' }
export async function markOsNotificationShown(at: number): Promise<void> {
  const s = await load()
  if (typeof s.osNotifications?.firstShownAt === 'number') return
  s.osNotifications = { ...s.osNotifications, firstShownAt: at }
  await save(s, [['osNotifications', 'firstShownAt']])
}

/** Opt-in only; false until the settings cache is warm (fails closed). */
export function getClaudePlanUsageSync(): boolean { return cache?.general?.claudePlanUsage === true }
/** WS-027 r8: `agentInbox.idleRedeliverMin` in ms; default 5 min, 0 = never. */
export const IDLE_REDELIVER_DEFAULT_MIN = 5
export function getIdleRedeliverMsSync(): number {
  const min = cache?.general?.agentInbox?.idleRedeliverMin
  const n = typeof min === 'number' && Number.isFinite(min) && min >= 0 ? min : IDLE_REDELIVER_DEFAULT_MIN
  return Math.round(n * 60_000)
}
export async function setIdleRedeliverMin(min: number): Promise<void> {
  if (typeof min !== 'number' || !Number.isFinite(min) || min < 0 || min > 24 * 60) throw new Error('idleRedeliverMin must be minutes between 0 and 1440')
  const s = await load()
  s.general = { ...s.general, agentInbox: { ...s.general?.agentInbox, idleRedeliverMin: min } }
  await save(s)
}
export async function setClaudePlanUsage(enabled: boolean): Promise<void> {
  if (typeof enabled !== 'boolean') throw new Error('claudePlanUsage must be boolean')
  const s = await load()
  s.general = { ...s.general, claudePlanUsage: enabled }
  await save(s)
}

export function getRoleModelsSync(): RoleModels {
  return { ...DEFAULT_ROLE_MODELS, ...cache?.general?.roleModels }
}
export async function setRoleModel(role: ModelRole, model: string): Promise<void> {
  if (!MODEL_ROLES.includes(role) || (model !== '' && !validModel(model))) throw new Error('Invalid role or model name')
  const s = await load()
  s.general = { ...s.general, roleModels: { ...s.general?.roleModels, [role]: model } }
  await save(s)
}

export function getHelperModelSync(projectId?: string | null): HelperModel {
  const own = projectId ? cache?.approvalHelper?.projects?.[projectId] : undefined
  const global = cache?.approvalHelper?.model
  return isHelperModelChoice(own) ? own : isHelperModelChoice(global) ? global : DEFAULT_HELPER_MODEL
}
/** The default and, with `projectId`, that project's override (null: it follows the default). */
export function getHelperModelSettings(projectId?: string | null): { model: HelperModel; project: HelperModel | null } {
  const own = projectId ? cache?.approvalHelper?.projects?.[projectId] : undefined
  return { model: getHelperModelSync(null), project: isHelperModelChoice(own) ? own : null }
}
/** No `projectId`: the default. With one: that project's override; `null` clears it (the project follows the default). */
export async function setHelperModel(model: HelperModel | null, projectId?: string): Promise<SaveResult> {
  if (projectId !== undefined && !/^[A-Za-z0-9_-]{1,64}$/.test(projectId)) throw new Error('approvals helper: valid project id required')
  if (!(isHelperModelChoice(model) || (model === null && projectId !== undefined))) throw new Error('approvals helper: model must be sonnet or opus')
  const s = await load()
  if (projectId === undefined) {
    s.approvalHelper = { ...s.approvalHelper, model: model as HelperModel }
    return save(s, [['approvalHelper', 'model']])
  }
  const projects = { ...s.approvalHelper?.projects }
  if (model === null) delete projects[projectId]
  else projects[projectId] = model
  s.approvalHelper = { ...s.approvalHelper, projects }
  return save(s, [['approvalHelper', 'projects', projectId]])
}

// B-8: the one external drive Workspace knows is the founder's own, so a public build reads every project as internal
// and tracks no external roots. A saved 'ssd' choice stays on disk for a founder build.
export function getWorkVolumeSync(projectId: string | null): 'internal' | 'ssd' {
  return FEATURES.founderTools && projectId && cache?.workVolumes?.projects?.[projectId] === 'ssd' ? 'ssd' : 'internal'
}
export function getWorkVolumeProjectsSync(): string[] { return FEATURES.founderTools ? Object.keys(cache?.workVolumes?.projects ?? {}) : [] }
export async function setWorkVolume(projectId: string, volume: 'internal' | 'ssd'): Promise<SaveResult> {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(projectId) || (volume !== 'internal' && volume !== 'ssd')) throw new Error('work volume: valid project id and internal or ssd required')
  const s = await load()
  s.workVolumes = { ...s.workVolumes, projects: { ...s.workVolumes?.projects, [projectId]: volume } }
  return save(s, [['workVolumes', 'projects', projectId]])
}
