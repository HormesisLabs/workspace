/**
 * Claude Code (and codex) animate the terminal title while an agent works: a
 * braille spinner frame (⠋ ⠙ ⠹ …) or a status glyph (✳ ✶ ·) leads the text
 * and changes several times a second, and the pane title feeds the tab title.
 *
 * Any ORDER or IDENTITY derived from the raw title therefore churns exactly
 * when agents are busy — which is how the "stable" Recent list rearranged
 * itself while the human typed: the words held still, the spinner didn't, and
 * localeCompare saw a different string every frame.
 *
 * So keys built from titles strip the leading decoration: everything up to
 * the first letter or number. The visible title keeps its spinner — this is
 * for comparison only. A REAL rename (the words changing) still moves the row,
 * which is correct; a spinner frame never does.
 */
export function stableTitleKey(title: string): string {
  return title.replace(/^[^\p{L}\p{N}]+/u, '').toLowerCase()
}

/** `user@host`: no spaces, slashes or brackets on either side. */
const USER_HOST = String.raw`[^\s@/\\\[\]]+@[^\s:@/\\\[\]]+`
/** Whole-title shapes a shell sets (211b-r2, verifier D's required fix):
 *  - `user@host`, `user@host:~/p`, `user@host: /p`, `user@host ~/p` (sigil optional);
 *  - `user@host` + [:\s] + one token (a path or a bare dir: zsh's `%n@%m %1~ %#`) + optional ` (branch)` + a sigil;
 *  - `[user@host dir]$` (bash on Fedora/RHEL);
 *  - one bare path with no spaces, optionally after `PS ` (`~`, `/Users/x`, `C:\Users\x>`, `PS C:\>`). */
const SHELL_PROMPT = [
  new RegExp(String.raw`^${USER_HOST}(?:(?::\s?|\s)[~/]\S*)?\s*[$%#>]?$`),
  new RegExp(String.raw`^${USER_HOST}(?:[:\s]\s*\S+)?(?:\s+\([^()\s]*\))?\s*[$%#>]$`),
  new RegExp(String.raw`^\[${USER_HOST}\s+\S+\]\s*[$%#>]$`),
  /^(?:PS\s+)?[~/]\S*$/,
  /^(?:PS\s+)?[A-Za-z]:\\\S*>?$/,
]

/** 211: a terminal title that is the SHELL describing itself, not an agent's work: only when the WHOLE title is one of
 *  the shapes above. A title that merely STARTS like one ("user@example.com onboarding", "~ cleanup plan",
 *  "/rename support") is an agent's words and passes. */
export function isShellPromptTitle(title: string | undefined | null): boolean {
  const t = title?.trim()
  if (!t) return false
  return SHELL_PROMPT.some((re) => re.test(t))
}

/** 410 (alpha audit S4: a LEAD's card and tab titled "Hormesis Workspace worker role guide"; B saw "Hormesis workspace
 *  worker guide"). Workspace appends its role guide to a spawned pane's first brief (agent-handbook.ts `firstBriefBlock`), and
 *  the CLI names its session by summarising that first prompt: in 2 of 5 audit runs it summarised the guide, not the task.
 *  A title that is the guide's own name is never a pane's title; the pane keeps the one it had until the CLI names the work.
 *  Only the whole shape "[Hormesis] Workspace <role> [role] guide" after any leading glyphs: "Write the workspace guide for
 *  workers" is a task and passes. */
export function isRoleGuideTitle(title: string | undefined | null): boolean {
  return /^[^\p{L}\p{N}]*(?:hormesis\s+)?workspace\s+(?:worker|lead|checker|monitor)s?\s+(?:role\s+)?guide[^\p{L}\p{N}]*$/iu.test(title?.trim() ?? '')
}

/** One pane's title, shortened for use as a FRAGMENT of a composite tab title.
 *  Drops the spinner decoration (same rule as stableTitleKey — it leads, so
 *  stripping it also makes the composite hold still while agents work) and cuts
 *  on a word boundary rather than mid-word: two readable words beat three
 *  truncated ones in a strip this narrow. No ellipsis — the `·` separators and
 *  the `+N` already say the title is abbreviated. */
export function shortPaneLabel(title: string, max = 16): string {
  const clean = title.replace(/^[^\p{L}\p{N}]+/u, '').trim()
  if (clean.length <= max) return clean
  const cut = clean.slice(0, max)
  const space = cut.lastIndexOf(' ')
  return (space > 4 ? cut.slice(0, space) : cut).trim()
}

/**
 * Title for a tab holding SEVERAL agents.
 *
 * A tab with three agents in it does not have one title, so it must not wear
 * one — borrowing the active pane's made the tab strip claim, as unqualified
 * fact, whatever the last pane to paint happened to be doing. The composite is
 * the honest form: it names more than one agent, so it reads as a container,
 * and it still DIFFERS between two such tabs, which is the whole reason the
 * human looks at the strip.
 *
 * Two labels then `+N`: three fragments overflow the strip and each gets short
 * enough to stop distinguishing anything.
 */
export function composeSplitTabTitle(labels: string[], shown = 2): string {
  const parts = labels.map((l) => shortPaneLabel(l)).filter(Boolean)
  if (parts.length === 0) return ''
  const head = parts.slice(0, shown)
  const extra = parts.length - head.length
  return extra > 0 ? `${head.join(' · ')} +${extra}` : head.join(' · ')
}
