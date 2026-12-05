import { loginStopWords, type LoginStopReason } from '../../../shared/login-stop'

/**
 * 685 item 3: ONE notice per Claude account whose agents stopped because a folder's sign-in ran out (before: each pane
 * stopped on its own "Please run /login", and its lead was told per pane). Pure: the host gathers the panes.
 *
 * Primary action: move them to the same account's folder whose sign-in still works (no sign-in needed: the account is
 * the same, only the folder's Keychain sign-in differs). Without one: sign the folder in, from one of its stopped panes
 * (one /login renews that folder for every pane on it).
 */
export interface StoppedPane { paneId: string; sessionId: string; title: string; profileId: string; lastActivityMs: number }
export interface ExpiredFolder { profileId: string; label: string; at: number; reason?: LoginStopReason }
export interface LoginNoticeInput {
  expired: ExpiredFolder[]
  stopped: StoppedPane[]
  working: { profileId: string; label: string } | null
}
export interface LoginNotice {
  title: string
  detail: string
  move: { target: string; label: string } | null
  signIn: { profileId: string; label: string; paneId: string; sessionId: string; paneTitle: string }
  paneIds: string[]
}

const names = (xs: string[]) => xs.length <= 3 ? xs.join(', ') : `${xs.slice(0, 3).join(', ')} and ${xs.length - 3} more`
const andList = (xs: string[]) => xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`

export function planLoginNotice(input: LoginNoticeInput): LoginNotice | null {
  const folders = input.expired.filter((f) => input.stopped.some((p) => p.profileId === f.profileId))
  if (!folders.length) return null
  const stopped = input.stopped.filter((p) => folders.some((f) => f.profileId === p.profileId))
  const n = stopped.length
  const agents = n === 1 ? '1 agent' : `${n} agents`
  // Sign in where most agents wait; ties: the folder whose stop came first, then its label.
  const count = (id: string) => stopped.filter((p) => p.profileId === id).length
  const signFolder = [...folders].sort((a, b) => count(b.profileId) - count(a.profileId) || a.at - b.at || a.label.localeCompare(b.label))[0]
  const signPane = stopped.filter((p) => p.profileId === signFolder.profileId).sort((a, b) => b.lastActivityMs - a.lastActivityMs || a.title.localeCompare(b.title))[0]
  const labels = folders.map((f) => f.label)
  const reasons = [...new Set(folders.map((f) => loginStopWords(f.reason)))]
  // The title names the folder(s); the detail stays within the card's three lines.
  const cap = (t: string) => t.charAt(0).toUpperCase() + t.slice(1)
  const why = folders.length === 1 ? `${cap(reasons[0])}.` : `${andList(labels)}: ${andList(reasons)}.`
  const after = input.working
    ? `${input.working.label} is the same account and still works.`
    : `One /login in ${signPane.title} signs ${signFolder.label} in again for all of them.`
  return {
    title: `Sign-in ran out on ${andList(labels)} · ${agents} stopped`,
    detail: `${names(stopped.map((p) => p.title))}. ${why} ${after}`,
    move: input.working ? { target: input.working.profileId, label: input.working.label } : null,
    signIn: { profileId: signFolder.profileId, label: signFolder.label, paneId: signPane.paneId, sessionId: signPane.sessionId, paneTitle: signPane.title },
    paneIds: stopped.map((p) => p.paneId).sort(),
  }
}

export function loginNoticeActions(notice: LoginNotice, enc: { move: (target: string) => string; signIn: (paneId: string) => string; dismiss: string }): Array<{ label: string; action: string; accent?: boolean }> {
  const n = notice.paneIds.length
  const actions: Array<{ label: string; action: string; accent?: boolean }> = []
  if (notice.move) actions.push({ label: `Move ${n === 1 ? 'it' : `all ${n}`} to ${notice.move.label}`, action: enc.move(notice.move.target), accent: true })
  actions.push({ label: `Sign in ${notice.signIn.label}`, action: enc.signIn(notice.signIn.paneId), ...(notice.move ? {} : { accent: true }) })
  actions.push({ label: 'Dismiss', action: enc.dismiss })
  return actions
}
