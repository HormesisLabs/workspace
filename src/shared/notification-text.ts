/**
 * Text shaping for OS-level notifications.
 *
 * macOS Notification Center clips a banner body to roughly two lines no matter
 * what you pass it, and Windows/Linux have their own limits. That is not
 * something to fight — it is the medium. What we control is WHICH text lands in
 * those two lines, and today it's the raw detail, so a long message gets cut
 * mid-word with the important part off the end.
 *
 * So: front-load, trim at a boundary, and put the project where it can't be
 * clipped. The IN-APP card is unaffected — it wraps and clamps by line count
 * (see ToastContainer) and still receives the full text.
 *
 * Platform-neutral on purpose: `subtitle` is macOS-only in Electron, so a
 * project name that lives only there disappears on Windows and Linux. One
 * function decides the title for every platform.
 */

/** Roughly two lines in macOS Notification Center at typical widths. Windows
 *  toasts allow a little more; this is the tighter of the two, so one value
 *  works everywhere. */
export const OS_NOTIFICATION_BODY_CHARS = 110

/** Titles are a single line everywhere and get clipped hard. */
export const OS_NOTIFICATION_TITLE_CHARS = 60

const ELLIPSIS = '…'

/**
 * Shorten a notification body to something that survives the OS clip.
 *
 * Prefers a natural boundary, in order: a complete first sentence that fits,
 * then the last sentence end within the budget, then the last word break.
 * Only ever hard-cuts if a single "word" is longer than the whole budget.
 */
export function summarizeNotificationBody(
  detail: string | undefined | null,
  maxChars: number = OS_NOTIFICATION_BODY_CHARS,
): string {
  const text = (detail ?? '').replace(/\s+/g, ' ').trim()
  if (!text) return ''
  if (text.length <= maxChars) return text

  const budget = text.slice(0, maxChars)

  // A complete sentence is the best possible summary: it front-loads the
  // actionable part and reads as finished rather than truncated.
  const sentenceEnd = /[.!?](\s|$)/g
  let lastSentence = -1
  for (let m = sentenceEnd.exec(budget); m; m = sentenceEnd.exec(budget)) {
    lastSentence = m.index + 1
  }
  // Only worth it if the sentence carries real content, not just "OK."
  if (lastSentence >= Math.floor(maxChars * 0.4)) {
    return budget.slice(0, lastSentence).trim()
  }

  const lastSpace = budget.lastIndexOf(' ')
  if (lastSpace > 0) return budget.slice(0, lastSpace).trimEnd() + ELLIPSIS
  return budget.trimEnd() + ELLIPSIS
}

/**
 * The OS notification title. The project goes HERE, not in the body: the title
 * is short, always visible, and never clipped mid-thought, whereas a body that
 * opens with the project name spends its two lines saying where before it says
 * what.
 *
 * `subtitle` would be the natural home on macOS, but Electron only supports it
 * there — so on Windows and Linux the project would silently vanish.
 */
export function osNotificationTitle(
  title: string,
  projectName?: string | null,
  maxChars: number = OS_NOTIFICATION_TITLE_CHARS,
): string {
  const project = projectName?.trim()
  const composed = project ? `${project} · ${title}` : title
  if (composed.length <= maxChars) return composed
  // Keep the project (it's the part that tells you WHERE) and trim the rest.
  if (project && project.length + 3 < maxChars) {
    const room = maxChars - project.length - 3
    return `${project} · ${title.slice(0, Math.max(1, room - 1)).trimEnd()}${ELLIPSIS}`
  }
  return composed.slice(0, maxChars - 1).trimEnd() + ELLIPSIS
}

/**
 * The body, but only if it says something the title doesn't.
 *
 * macOS gives one title line and roughly two body lines. Spending a body line
 * restating the title wastes a third of the space — an EMPTY second line is
 * better than a redundant one. This is applied where the notification is
 * constructed rather than as a post-hoc trim, because the two fields should
 * come from different information in the first place: the title is who + what,
 * the body is the thing you cannot already infer (the prompt text, the error,
 * what finished).
 *
 * Returns undefined when the detail adds nothing: empty, identical to the
 * title, or the title with only punctuation/case differences.
 */
export function distinctBody(
  title: string,
  detail: string | undefined | null,
): string | undefined {
  const body = (detail ?? '').replace(/\s+/g, ' ').trim()
  if (!body) return undefined
  const norm = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
  const t = norm(title)
  const b = norm(body)
  if (!b || b === t) return undefined
  // Also catch a body that is just the title again with punctuation/case
  // differences, or a TRUNCATION of it ("Claude needs yo…") — nothing new
  // either way. A body that STARTS with the title but continues past it is
  // kept: "Restore failed" → "Restore failed for three panes because…" is a
  // summary followed by the detail, which is how prose works, not the echo
  // this guards against.
  if (t.startsWith(b)) return undefined
  return body
}

/**
 * The whole shape of an OS notification, decided in ONE place.
 *
 * We don't control macOS's layout, but we control the text — and "aligned"
 * there means every notification has the SAME STRUCTURE, so a stack of them in
 * Notification Center reads as a set rather than a pile of ad-hoc strings:
 *
 *   title     <source> · <event>      always, never sometimes-prefixed
 *   subtitle  <tab>                   when the tab adds something (macOS only)
 *   body      <detail>                only when it isn't the title again
 *
 * The source is the project when there is one, the tab when there isn't, and
 * the app name for genuinely app-level notices (updates, restore failures).
 * That last fallback is deliberate: the alternative is a title that is
 * sometimes prefixed and sometimes bare, which is exactly the raggedness this
 * exists to remove.
 */
export function shapeOsNotification(input: {
  title: string
  detail?: string | null
  projectName?: string | null
  tabName?: string | null
  appName: string
}): { title: string; subtitle?: string; body: string } {
  const project = input.projectName?.trim() || null
  const tab = input.tabName?.trim() || null
  const source = project || tab || input.appName
  return {
    title: osNotificationTitle(input.title, source),
    // Only when it says something the source line didn't.
    subtitle: tab && tab !== source ? tab : undefined,
    body: summarizeNotificationBody(distinctBody(input.title, input.detail)),
  }
}
