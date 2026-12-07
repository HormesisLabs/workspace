import { displayStateOf } from '../../lib/display-state'
import { gaugeAge } from '../../../shared/capacity-gauge'
import { fableLeftText, fableShareText } from '../../../shared/fable-share'
import type { AccountChip, AccountQuotaWindow } from '../../../shared/accounts'
import type { AgentPaneRow } from '../../stores/agentPaneStates'

/**
 * statusbar-v2 (tmp/next165/capacity/STATUSBAR-BRIEF.md): the pure text of the
 * bar — what a chip is named, what its bar shows, what the fleet chip counts.
 * Shared by the status bar and Settings → Accounts so both say the same thing.
 */

export type ChipLevel = 'normal' | 'watch' | 'tight' | 'wall'

/** "alexmo" for alexmo@example.com; the profile label when the account has no email (not signed in). */
export function chipName(chip: Pick<AccountChip, 'email' | 'label'>): string {
  const local = chip.email?.split('@')[0]?.trim()
  return local || chip.label
}

export function windowOf(chip: Pick<AccountChip, 'quota'>, kind: AccountQuotaWindow['kind']): AccountQuotaWindow | null {
  return chip.quota?.windows.find((w) => w.kind === kind && !w.expired) ?? null
}

/** "2 d 14 h" / "3 h 20 m" / "40 m" until an epoch-seconds reset; null when unknown or past. */
export function untilText(resetsAtSeconds: number | null, now: number = Date.now()): string | null {
  if (resetsAtSeconds === null) return null
  const ms = resetsAtSeconds * 1000 - now
  if (ms <= 0) return null
  const minutes = Math.round(ms / 60_000)
  const h = Math.floor(minutes / 60), m = minutes % 60
  if (h >= 24) return `${Math.floor(h / 24)} d ${h % 24} h`
  if (h >= 1) return `${h} h ${m} m`
  return `${Math.max(1, minutes)} m`
}

/** "in 18 h" / "in 2 d 3 h" for an epoch-ms wall. */
export function wallText(wallAt: number | null, now: number = Date.now()): string | null {
  if (wallAt === null) return null
  const t = untilText(wallAt / 1000, now)
  return t ? `in ${t}` : null
}

export function levelOf(chip: Pick<AccountChip, 'capacityLevel'>): ChipLevel { return chip.capacityLevel?.level ?? 'normal' }

/**
 * 264: the chip's short name — the email's local part ("moss"), so four chips fit and still say WHICH account.
 * Two chips on the same local part (moss@gmail / moss@work) keep their whole emails; the hover always leads with it.
 */
export function chipShortName(chip: Pick<AccountChip, 'email' | 'label'>, all: ReadonlyArray<Pick<AccountChip, 'email' | 'label'>> = []): string {
  const name = chipName(chip)
  return chip.email && all.some((o) => o !== chip && o.email !== chip.email && chipName(o) === name) ? chip.email : name
}

/** 444: a label Workspace made up — the implicit default ("Default Claude") or a re-login's "… (previous account)" — not
 *  one the founder chose. */
export function isGeneratedLabel(label: string): boolean {
  const l = label.trim()
  return !l || l === 'Default Claude' || /\(previous account\)$/.test(l)
}

/** 444 (founder: "ar…", "moss"; ruling 3): the status-bar chip's name is the founder's own label ("Claude MAX2"); a
 *  label Workspace made up gives way to the email's local part (the whole email when two share it, 264). */
export function chipLabel(chip: Pick<AccountChip, 'email' | 'label' | 'dirs'>, all: ReadonlyArray<Pick<AccountChip, 'email' | 'label'>> = []): string {
  const primary = isGeneratedLabel(chip.label) ? chipShortName(chip, all) : chip.label.trim()
  // One quota per account, but never silently lose a name after /login joins two profiles.
  const aliases = (chip.dirs ?? []).map((d) => d.label.trim()).filter((label) => !isGeneratedLabel(label) && label !== chip.label.trim())
  return [...new Set([primary, ...aliases])].join(' / ')
}

/** 264: "0% left" — the percent always says what it counts (the founder read "0%" as used). "—" with no week reading. */
export function chipPercentText(chip: Pick<AccountChip, 'quota' | 'usageError'>): string {
  if (chip.usageError) return "can't read usage — sign in again"
  const week = windowOf(chip, 'seven_day')
  return week ? `${Math.round(week.leftPercent)}% left${chip.quota?.stale ? ' · stale' : ''}` : '—'
}

/** 510 r3 (founder, card a19d7128: "can't read usage sign in again should be communicated more shortly or through
 *  icons"): why the status-bar chip has no %, as an icon in its place: `sign-in` when the folder is not signed in,
 *  `unreadable` when the usage read failed. The sentence and what to do are the icon's label and the chip's hover
 *  (`chipDashWhy`); Settings and the lists keep `chipPercentText`'s words. */
export type ChipIssue = 'unreadable' | 'sign-in'
export function chipIssue(chip: Pick<AccountChip, 'quota' | 'identity' | 'usageError'>): ChipIssue | null {
  if (!chip.usageError && windowOf(chip, 'seven_day')) return null
  return chip.identity === 'signed-out' ? 'sign-in' : chip.usageError ? 'unreadable' : null
}

/** 264: why a chip shows "—", for its hover. null when it shows a percent. */
export function chipDashWhy(chip: Pick<AccountChip, 'quota' | 'identity' | 'usageError'>): string | null {
  const signIn = 'not signed in — Settings → Accounts → Sign in'
  if (chip.usageError) return chip.identity === 'signed-out' ? signIn : "can't read usage — Workspace retries within the hour; Settings → Accounts → Sign in again if it keeps failing"
  if (windowOf(chip, 'seven_day')) return null
  if (chip.identity === 'signed-out') return signIn
  if (chip.quota?.stale) return 'no current week reading: the last one is stale'
  return 'no plan reading yet — Claude Code reports the week after a turn on this account'
}

/** 264: the reset, long and short ("↻ 6 d 2 h" / "↻ 6d"), shown at watch or worse; the status bar shortens, then drops it. */
export function chipResetText(chip: Pick<AccountChip, 'quota' | 'capacityLevel'>, now: number = Date.now()): { long: string; short: string } | null {
  const week = windowOf(chip, 'seven_day')
  if (!week || levelOf(chip) === 'normal') return null
  const until = untilText(week.resetsAt, now)
  if (!until) return null
  return { long: `↻ ${until}`, short: `↻ ${until.split(' ').slice(0, 2).join('')}` }
}

/**
 * 264 (founder: "94%" in red): the chip's colour. Red only when the week is actually low (the shared quota thresholds:
 * under 10 % left) or used up; a policy level reached by PROJECTION alone (burning fast, lots left) shows as watch
 * (amber) — the hover says why. The policy itself (rotation, WIP drop, pause) is main's and unchanged.
 */
export function chipTone(chip: Pick<AccountChip, 'quota' | 'capacityLevel'>): ChipLevel {
  const level = levelOf(chip)
  if (level === 'normal' || level === 'watch') return level
  const week = windowOf(chip, 'seven_day')
  return week && week.leftPercent >= 10 ? 'watch' : level
}

/** The chip's line in words (the move-target list, Settings): "93% left · ↻ 6 d 2 h". */
export function chipLeftText(chip: Pick<AccountChip, 'quota' | 'capacityLevel' | 'usageError'>, now: number = Date.now()): string {
  const reset = chipResetText(chip, now)
  return reset ? `${chipPercentText(chip)} · ${reset.long}` : chipPercentText(chip)
}

const LEVEL_TEXT: Record<ChipLevel, string> = {
  normal: 'normal',
  watch: 'watch — over-cap agents rotate at their next boundary; new agents go to the account with headroom',
  tight: 'tight — no new lane starts on it, running lanes finish; idle agents move to accounts with headroom',
  wall: 'wall — new turns are paused except the lead\'s and the running lanes\'; one card asks whether to let them finish or pause now',
}

/** The hover: who, plan, level in words, wall, agents, what a click does. */
/** 576/700: the chip's own Fable mark, "Fable 88% left" as its week reads "93% left"; null with no share. */
export function chipFableText(chip: AccountChip): string | null {
  const percent = fableLeftText(chip.capacity?.fable)
  return percent === null ? null : `Fable ${percent.replace(' %', '%')} left`
}

/** 685: Claude keeps one sign-in per profile folder. The line that says which of this account's folders ran out (its
 *  agents stop at "Please run /login") and which still works; null when none ran out. */
export function chipLoginLine(chip: AccountChip): string | null {
  const dirs = chip.dirs ?? []
  const out = dirs.filter((d) => d.loginExpired)
  if (!out.length) return null
  const names = out.map((d) => d.label).join(', ')
  const working = dirs.find((d) => !d.loginExpired)
  return working
    ? `Sign-in ran out in ${names}: agents there stop at /login. ${working.label} is the same account and still works.`
    : `Sign-in ran out in ${names}: agents there stop at /login until you sign in again.`
}

export function chipTooltip(chip: AccountChip, now: number = Date.now()): string {
  const parts: string[] = []
  parts.push(`${chip.email ?? chip.label}${chip.plan ? ` · ${chip.plan}` : ''}${chip.isDefault ? ' · default for new agents' : ''}${chip.dirs && chip.dirs.length > 1 ? ` · ${chip.dirs.length} profile folders` : ''}`)
  if (chip.dirs && chip.dirs.length > 1) parts.push(`profiles: ${chip.dirs.map((d) => d.label).join(', ')}`)
  const login = chipLoginLine(chip)
  if (login) parts.push(login)
  const week = windowOf(chip, 'seven_day'), five = windowOf(chip, 'five_hour')
  if (week) parts.push(`week: ${Math.round(week.leftPercent)}% left${untilText(week.resetsAt, now) ? `, resets in ${untilText(week.resetsAt, now)}` : ''}`)
  if (five) parts.push(`5-hour: ${Math.round(five.leftPercent)}% left${untilText(five.resetsAt, now) ? `, resets in ${untilText(five.resetsAt, now)}` : ''}`)
  if (!week) parts.push(`week: ${chipDashWhy(chip)}`)
  if (chip.quota?.stale) parts.push(`as of ${gaugeAge(chip.quota.observedAt, now)} · stale`)
  const level = levelOf(chip)
  // 525: a tight account another account covers has no lane hold; the hover says new lanes still start, and where.
  const covered = level === 'tight' && chip.capacityLevel && !chip.capacityLevel.laneHold
  const levelText = covered ? `tight — new lanes still start: ${chip.capacityLevel!.laneCover ?? 'another account'} has room until this account resets; running lanes finish; idle agents move to accounts with headroom` : LEVEL_TEXT[level]
  if (level !== 'normal' && chip.capacityLevel) parts.push(`${levelText}${chip.capacityLevel.why ? ` (${chip.capacityLevel.why})` : ''}`)
  const wall = wallText(chip.capacity?.wallAt ?? null, now)
  if (wall) parts.push(`wall ${wall} at the current burn`)
  const fable = fableShareText(chip.capacity?.fable)
  if (fable) parts.push(`${fable}${chip.capacity?.fable?.source === 'estimate' ? ' (estimate, low confidence)' : ''}`)
  parts.push(`${chip.workers.live} agent${chip.workers.live === 1 ? '' : 's'}, ${chip.workers.working} working`)
  parts.push('click: capacity, move all agents, set as default')
  return parts.join(' · ')
}

/** The fleet chip: agents working / monitoring / needing you, from the live pane rows and the hand set.
 *  416: the shared display state (lib/display-state.ts). `waiting` is a pane with a Needs-you row he can act on now;
 *  `onAgents` is a pane stopped on an ask with no row (its lead or owner holds it, or it is not his now); monitoring is
 *  its own count, never working (founder's pick, card fc90687e). */
/** `items`: how many actionable items wait on him (the app-level hand set, Reviewer r1 P2-3). `waiting` counts ITEMS (two
 *  questions from one pane are 2, as in Needs you); without it, the panes with a row. */
export function fleetCounts(rows: readonly AgentPaneRow[], hasRow: (row: AgentPaneRow) => boolean = () => false, items?: number): { working: number; monitoring: number; waiting: number; onAgents: number; claude: number; codex: number; antigravity: number } {
  let working = 0, monitoring = 0, waiting = 0, onAgents = 0, claude = 0, codex = 0, antigravity = 0
  for (const r of rows) {
    if (r.provider === 'codex') codex++
    else if (r.provider === 'antigravity') antigravity++
    else claude++
    const d = displayStateOf(r, hasRow(r))
    if (d === 'working') working++
    else if (d === 'monitoring') monitoring++
    else if (d === 'needs-you') waiting++
    else if (d === 'waiting') onAgents++
  }
  return { working, monitoring, waiting: items ?? waiting, onAgents, claude, codex, antigravity }
}

/** Sparkline points (0–1) from a tokens/min history, newest last. The shape is the history against its peak (a dip is as
 *  deep as it was); N4 (359, founder on founder.358: "this is misaligned"): the drawn line's extent is centred in the 10 px
 *  box, so its middle is the bar's centre line, as every glyph and count is. Drawn from the bottom of the box, a fleet near
 *  its peak drew along the top: 3.75 px above the counts in his screenshot, 4 px for a level line. */
export function sparkPoints(history: readonly number[]): string {
  if (history.length < 2) return ''
  const max = Math.max(1, ...history)
  const w = 40, h = 10
  const ys = history.map(v => h - (v / max) * (h - 1))
  const shift = h / 2 - (Math.min(...ys) + Math.max(...ys)) / 2
  return history.map((_, i) => `${((i / (history.length - 1)) * w).toFixed(1)},${(ys[i] + shift).toFixed(1)}`).join(' ')
}

export function formatTokensPerMin(n: number | null): string {
  if (n === null) return '—'
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M tok/min`
  if (n >= 1_000) return `${Math.round(n / 1_000)}k tok/min`
  return `${Math.round(n)} tok/min`
}
