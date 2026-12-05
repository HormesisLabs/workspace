import { creditsText, hasUsableCredits } from '../../../shared/codex-credits'
import { CODEX_USAGE_STALE_MS } from '../../../shared/codex-usage'
import type { CodexUsageHome, CodexUsageWindow } from '../../../shared/codex-usage'
import { quotaLeft, quotaLevel } from './ThroughputInstruments'
import type { ChipLevel } from './statusbar-v2-model'
import { untilText } from './statusbar-v2-model'

/**
 * The Codex usage chip's text, beside the Claude account chips and in their
 * visual language: bar = % LEFT, colour = the shared quota thresholds. Pure,
 * so the honesty rules (stale says its age, unknown never guesses) are tested
 * without a DOM.
 */

/** "week", "5-hour", "day", else hours/days as reported. */
export function windowName(minutes: number): string {
  if (minutes === 10080) return 'week'
  if (minutes === 1440) return 'day'
  if (minutes % 1440 === 0) return `${minutes / 1440}-day`
  if (minutes % 60 === 0) return `${minutes / 60}-hour`
  return `${minutes}-minute`
}

/** The window closest to its limit (a 5-hour window at 90% outranks a week at 60%); ties go to the longer window. Expired windows never count. */
export function tightestWindow(windows: readonly CodexUsageWindow[]): CodexUsageWindow | null {
  let best: CodexUsageWindow | null = null
  for (const w of windows) {
    if (w.expired) continue
    if (!best || w.usedPercent > best.usedPercent || (w.usedPercent === best.usedPercent && w.windowMinutes > best.windowMinutes)) best = w
  }
  return best
}

export function ageText(ms: number): string {
  const m = Math.floor(Math.max(0, ms) / 60_000)
  if (m < 1) return 'just now'
  if (m < 60) return `${m} m ago`
  const h = Math.floor(m / 60)
  return h < 48 ? `${h} h ago` : `${Math.floor(h / 24)} d ago`
}

const LEVEL: Record<'ok' | 'low' | 'critical', ChipLevel> = { ok: 'normal', low: 'watch', critical: 'tight' }
/** The Claude chip's level words for a % left, from the shared quota thresholds. */
export const levelFor = (left: number): ChipLevel => LEVEL[quotaLevel(left)]

export interface CodexChipView {
  name: string
  onCredits: boolean
  /** null → the bar is empty (no current reading). */
  leftPercent: number | null
  level: ChipLevel
  stale: boolean
  text: string
  /** 264: the chip face split for the fit steps — "34% left", then the droppable tail ("5-hour", a stale age). */
  pct: string
  tail: string | null
  title: string
}

export const UNKNOWN_WHY = {
  'no-reading': 'no Codex session here has reported usage yet',
  'no-limits': 'Codex reported no plan limits (API-key login?)',
  unparsable: 'Codex wrote rate_limits in a shape this version does not know',
} as const

/**
 * 206 (PM ruling): the account a Codex home is signed in with, in words — the email when the CLI names it,
 * else how it is signed in ("ChatGPT login"). null: nothing known (not asked, or the CLI could not say).
 */
export function codexAccountText(login: CodexUsageHome['login']): string | null {
  switch (login?.kind) {
    case 'email': return login.email
    case 'chatgpt': return 'ChatGPT login'
    case 'api-key': return 'API key'
    case 'signed-out': return 'signed out'
    default: return null
  }
}

export function codexChipView(home: CodexUsageHome, now: number = Date.now()): CodexChipView {
  const where = `Codex (${home.dir})`
  const source = 'Source: Codex\'s own session logs (rate_limits) — undocumented by OpenAI. Usage elsewhere (another Mac, the web) shows only after Codex here runs a turn.'
  const r = home.reading
  if (!r.ok) {
    const at = r.observedAt === null ? '' : ` (${ageText(now - r.observedAt)})`
    return { name: home.label, onCredits: false, leftPercent: null, level: 'normal', stale: true, text: 'unknown', pct: 'unknown', tail: null, title: `${where} · usage unknown: ${UNKNOWN_WHY[r.why]}${at} · ${source}` }
  }
  const age = ageText(now - r.observedAt)
  const parts = [`${where}${r.planType ? ` · ${r.planType}` : ''}${r.limitId && r.limitId !== 'codex' ? ` · limit ${r.limitId}` : ''}`]
  for (const w of r.windows) {
    const until = untilText(w.resetsAt, now)
    parts.push(w.expired
      ? `${windowName(w.windowMinutes)}: window reset — no reading since`
      : `${windowName(w.windowMinutes)}: ${Math.round(w.usedPercent)}% used, ${quotaLeft(w)}% left${until ? `, resets in ${until}` : ''}`)
  }
  parts.push(r.stale ? `as of ${age} — not current` : `read ${age}`)
  const creditLabel = creditsText(r.credits)
  if (creditLabel) parts.push(creditLabel)
  parts.push(source)
  const tight = tightestWindow(r.windows)
  if (!tight) return { name: home.label, onCredits: false, leftPercent: null, level: 'normal', stale: true, text: `reset · ${age}`, pct: 'reset', tail: age, title: parts.join(' · ') }
  const left = quotaLeft(tight)
  const onCredits = left === 0 && !r.stale && r.observedAt <= now && now - r.observedAt <= CODEX_USAGE_STALE_MS && hasUsableCredits(r.credits)
  if (onCredits) parts.push('running on credits')
  const label = tight.windowMinutes === 10080 ? '' : ` · ${windowName(tight.windowMinutes)}`
  // 264: "34% left" — the percent says what it counts; the window and a stale age are the droppable tail.
  return {
    name: home.label, onCredits, leftPercent: left, level: onCredits ? 'normal' : levelFor(left), stale: r.stale,
    text: `${left}% left${onCredits ? ' · running on credits' : ''}${label}${r.stale ? ` · ${age}` : ''}`,
    pct: `${left}% left`, tail: `${onCredits ? ' · running on credits' : label}${r.stale ? ` · ${age}` : ''}`.replace(/^ · /, '') || null,
    title: parts.join(' · '),
  }
}
