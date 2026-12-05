import { useSyncExternalStore } from 'react'
import type { ChipIssue } from './statusbar-v2-model'

/**
 * 444 (founder, 18 Oct: "can't see all the accounts used"): every account the status bar shows — Claude's chips and
 * Codex's — as ONE list, so the fit's fold step (statusbar-fit.ts, f1) can turn them into one "Accounts · N" chip
 * that names the most urgent account and opens a popover listing them all. AccountChips and CodexUsageChips publish
 * what they render; nothing here fetches.
 */
export interface FoldAccount {
  /** Unique across providers: `claude:<chip id>` / `codex:<home dir>`. */
  key: string
  provider: 'claude' | 'codex'
  /** What the chip says (the founder's label, else the email's local part). */
  name: string
  /** The whole identity: the label and the email when they differ ("Claude MAX2 · moss@example-labs.com"). */
  full: string
  /** % left in the window the chip shows, or null with no current reading. */
  left: number | null
  /** The chip's own text: "80% left", "—", "unknown". */
  pct: string
  tone: 'normal' | 'watch' | 'tight' | 'wall'
  stale: boolean
  /** When that window resets ("Tue 14:00", "↻ 2 d 14 h"), or null. */
  reset: string | null
  /** The agents on it, by name. */
  agents: string[]
  /** 576: its share of the week on Fable ("Fable 12%") and level, when known: the bar folds on the founder's real layout. */
  fable?: string
  fableLevel?: 'normal' | 'amber' | 'red'
  /** 510: nobody uses it — no agents on it and not the default for new agents (a used-up previous account). */
  idle?: boolean
  /** 510 r3: no usage to show, and why (`chipIssue`, `chipDashWhy`): the fold chip draws the icon, not words. */
  issue?: ChipIssue
  why?: string | null
}

const lists: Record<FoldAccount['provider'], FoldAccount[]> = { claude: [], codex: [] }
const keys: Record<FoldAccount['provider'], string> = { claude: '[]', codex: '[]' }
let all: FoldAccount[] = []
const listeners = new Set<() => void>()

/** A provider's accounts as its chips show them now; a repeat of the same list notifies nobody. */
export function publishFoldAccounts(provider: FoldAccount['provider'], accounts: FoldAccount[]): void {
  const key = JSON.stringify(accounts)
  if (keys[provider] === key) return
  keys[provider] = key
  lists[provider] = accounts
  all = [...lists.claude, ...lists.codex]
  for (const l of listeners) l()
}

export function useFoldAccounts(): FoldAccount[] {
  return useSyncExternalStore((l) => { listeners.add(l); return () => { listeners.delete(l) } }, () => all, () => all)
}

/** The most urgent account: the lowest % left (a reading beats none; the first on a tie). Never the one folded away:
 *  the fold chip names it. 510 (founder, 26 Oct: "Accounts · 5 alexmo@gma… 0% left" read as his new default; card
 *  a19d7128, the agent's recommendation): an idle account (no agents, not the default) is nothing he can act on, so it
 *  heads the chip only when every account is idle; it stays in the popover. */
export function mostUrgent(accounts: readonly FoldAccount[]): FoldAccount | null {
  const used = accounts.filter((a) => !a.idle)
  let best: FoldAccount | null = null
  for (const a of used.length ? used : accounts) if (!best || (a.left !== null && (best.left === null || a.left < best.left))) best = a
  return best
}

/** "Claude MAX2 · moss@example-labs.com"; a label that is the email's own local part adds nothing: the email alone. */
export function fullName(label: string | null, email: string | null | undefined): string {
  const l = label?.trim() || '', e = email?.trim() || ''
  if (l && e && l !== e && !e.startsWith(`${l}@`)) return `${l} · ${e}`
  return e || l
}

/** 444 r2 (ruling 3): the name at the bar's minimum — its first 6 characters + "…" ("alexis…"); a name of 7 or fewer
 *  stays whole. */
export function shortName(name: string): string {
  const chars = Array.from(name)
  return chars.length > 7 ? `${chars.slice(0, 6).join('')}…` : name
}

/**
 * 444 r2 (ruling 1): a chip's popover whose chip the fit hides (the accounts fold, or unfold, on a resize) closes, and
 * the focus it held goes to the first account chip still shown, else the bar itself — never left in a dialog anchored
 * to nothing. Showing the chip again does not reopen it. Call while the popover is open.
 */
export function closeWhenHidden(trigger: HTMLElement, panel: () => HTMLElement | null, close: () => void): () => void {
  // `checkVisibility`: hidden by any ancestor's `display: none` (the fit hides the chip's group, not the chip).
  const shown = (e: HTMLElement) => typeof e.checkVisibility !== 'function' || e.checkVisibility()
  let frame = 0
  // Decide two frames on, after the bar's refit (statusbar-fit.ts), so a small resize that keeps the chip never closes
  // its popover.
  const check = () => { if (!frame && !shown(trigger)) frame = requestAnimationFrame(() => { frame = requestAnimationFrame(settle) }) }
  const settle = () => {
    frame = 0
    if (shown(trigger)) return
    const active = document.activeElement, p = panel()
    const held = active === trigger || active === document.body || (!!p && !!active && p.contains(active))
    close()
    if (!held) return
    const bar = trigger.closest<HTMLElement>('footer')
    const next = bar && Array.from(bar.querySelectorAll<HTMLElement>('.account-chip')).find((c) => c !== trigger && shown(c))
    ;(next ?? bar)?.focus()
  }
  const seen = typeof ResizeObserver === 'function' ? new ResizeObserver(check) : null
  seen?.observe(trigger)
  window.addEventListener('resize', check)
  return () => { seen?.disconnect(); window.removeEventListener('resize', check); if (frame) cancelAnimationFrame(frame) }
}

/** Test seam: forget what was published. */
export function resetFoldAccounts(): void {
  lists.claude = []; lists.codex = []; keys.claude = '[]'; keys.codex = '[]'; all = []
  for (const l of listeners) l()
}
