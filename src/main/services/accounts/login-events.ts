import type { AccountProfile } from '../../../shared/accounts'
import type { ClaudeIdentity } from './identity'

/**
 * Login isolation, slice 1 (tmp/next157/login-isolation/BRIEF.md, DRYRUN.md):
 * noticing that a `/login` re-signed a SHARED config directory, and telling
 * the human what it did to the agents on it — without touching a credential.
 *
 * The signal is the fingerprint Claude Code's `.claude.json` carries for the
 * directory (identity.ts: salted HMAC, never the raw id or email) against the
 * one the profile store first saw there. A change is a LOGIN EVENT. Nothing
 * is restored silently: the provider's tokens live in the Keychain, one item
 * per directory, and Workspace never reads or writes them (T4.5). What the
 * human can do instead, from one Needs-you card:
 *   - keep the new account on this directory (accept the identity);
 *   - move the directory's agents back to a profile that is still signed in
 *     as the previous account, when each is idle (context-preserving move);
 *   - sign the previous account in again on a new profile of its own.
 * Pure: profiles, identities and panes in, events out.
 */

export const LOGIN_CHOICE_KEEP = 'keep'
export const LOGIN_CHOICE_MOVE_BACK = 'move-back'
export const LOGIN_CHOICE_NEW_PROFILE = 'new-profile'
export type LoginChoiceKind = typeof LOGIN_CHOICE_KEEP | typeof LOGIN_CHOICE_MOVE_BACK | typeof LOGIN_CHOICE_NEW_PROFILE

/** Below this much of the week left an outcome that lands agents there is disabled (account-headroom). */
export const LOGIN_LOW_QUOTA_PERCENT = 10

export interface LoginPane {
  paneId: string
  title: string
  accountProfileId: string
}

/** What the human knows an account by, plus its headroom. Null quota = unknown, never a guess. */
export interface LoginAccountFacts {
  email: string | null
  plan: string | null
  weekLeftPercent: number | null
  resetsAt: number | null
  stale: boolean
}

export interface LoginChoice {
  /** The button text: an outcome with its consequence, never a directory or a hash. */
  label: string
  kind: LoginChoiceKind
  /** Why it cannot be taken right now (shown on the disabled button), or null. */
  disabled: string | null
  /** Which panes it affects (tooltip). */
  affects: string
}

export interface LoginEvent {
  /** Stable per transition: one card per (profile, old → new). */
  key: string
  profileId: string
  profileLabel: string
  /** Null = Claude's default directory. */
  configDir: string | null
  oldFp: string
  newFp: string
  /** Every agent pane on this profile: all of them now run on the new account. */
  panes: LoginPane[]
  /** A profile still signed in as the previous account, to move the agents back to. */
  returnTo: { id: string; label: string } | null
  /** Another profile already signed in as the NEW account (the login made a duplicate of it). */
  duplicateOf: { id: string; label: string } | null
  /** The card, in the human's terms (BRIEF incident item 5). */
  card: LoginCard
}

export interface LoginTile extends LoginAccountFacts {
  id: string
  label: string
  agents: number
  signedInJustNow: boolean
  signedInNowhere: boolean
}

export interface LoginCard {
  title: string
  question: string
  fact: string
  from: LoginTile | null
  to: LoginTile
  choices: LoginChoice[]
  /** The recommended outcome (most headroom): ↵ picks it. */
  defaultPick: string
}

export interface DetectInput {
  profiles: AccountProfile[]
  identity(profile: AccountProfile): ClaudeIdentity
  panes: LoginPane[]
  /** Facts about the account NOW signed in on a profile (readings since the change). */
  facts?(profileId: string): LoginAccountFacts | null
  /** Facts about the account that WAS signed in on this profile (readings before the change). */
  previousFacts?(profileId: string): LoginAccountFacts | null
}

export const loginEventKey = (profileId: string, oldFp: string, newFp: string): string => `login:${profileId}:${oldFp}->${newFp}`

/** Short, non-reversible label for an account in LOGS only. */
export const accountTag = (fp: string): string => `account ${fp.slice(0, 4)}`

const NO_FACTS: LoginAccountFacts = { email: null, plan: null, weekLeftPercent: null, resetsAt: null, stale: false }

/** How the human calls the account: its email, else the profile's label. */
export const accountName = (t: Pick<LoginTile, 'email' | 'label'>): string => t.email ?? t.label

export const leftText = (t: Pick<LoginAccountFacts, 'weekLeftPercent' | 'stale'>): string =>
  t.weekLeftPercent === null ? 'quota unknown' : `${t.weekLeftPercent} % left${t.stale ? ' (old reading)' : ''}`

export function detectLoginEvents(input: DetectInput): LoginEvent[] {
  const current = new Map<string, ClaudeIdentity>()
  for (const p of input.profiles) current.set(p.id, input.identity(p))
  const out: LoginEvent[] = []
  for (const p of input.profiles) {
    const id = current.get(p.id)!
    if (!p.fingerprint || id.state !== 'signed-in' || id.fp === p.fingerprint) continue
    const others = input.profiles.filter((o) => o.id !== p.id)
    const signedInAs = (fp: string) => others.find((o) => { const c = current.get(o.id); return c?.state === 'signed-in' && c.fp === fp })
    const back = signedInAs(p.fingerprint)
    const dup = signedInAs(id.fp)
    const panes = input.panes.filter((x) => x.accountProfileId === p.id)
    const paneCount = (profileId: string) => input.panes.filter((x) => x.accountProfileId === profileId).length
    const to: LoginTile = { id: p.id, label: p.label, ...(input.facts?.(p.id) ?? NO_FACTS), agents: panes.length, signedInJustNow: true, signedInNowhere: false }
    const from: LoginTile = back
      ? { id: back.id, label: back.label, ...(input.facts?.(back.id) ?? NO_FACTS), agents: paneCount(back.id), signedInJustNow: false, signedInNowhere: false }
      : { id: `previous:${p.id}`, label: 'the previous account', ...(input.previousFacts?.(p.id) ?? NO_FACTS), agents: 0, signedInJustNow: false, signedInNowhere: true }
    out.push({
      key: loginEventKey(p.id, p.fingerprint, id.fp),
      profileId: p.id, profileLabel: p.label, configDir: p.configDir ?? null,
      oldFp: p.fingerprint, newFp: id.fp, panes,
      returnTo: back ? { id: back.id, label: back.label } : null,
      duplicateOf: dup ? { id: dup.id, label: dup.label } : null,
      card: loginCard({ from, to, panes, hasReturn: !!back }),
    })
  }
  return out
}

/** The card in the human's terms: two accounts, three outcomes with their consequences, the safest one first. */
export function loginCard(input: { from: LoginTile; to: LoginTile; panes: LoginPane[]; hasReturn: boolean }): LoginCard {
  const { from, to, panes } = input
  const n = panes.length
  const agents = `${n} agent${n === 1 ? '' : 's'}`
  const who = panes.slice(0, 12).map((p) => p.title).join(', ') + (n > 12 ? `, +${n - 12} more` : '')
  const low = (t: LoginTile) => t.weekLeftPercent !== null && t.weekLeftPercent < LOGIN_LOW_QUOTA_PERCENT
  const stall = (t: LoginTile) => `${accountName(t)} has ${leftText(t)}: the ${agents} would stall${t.resetsAt ? ` until it resets` : ''}`
  // "Use the new account" moves nobody (the agents are on it already), so it is never disabled — only warned.
  const keep: LoginChoice = { label: `Use ${accountName(to)} · ${leftText(to)}${low(to) ? ', agents may stall' : ''}`, kind: LOGIN_CHOICE_KEEP, disabled: null, affects: n ? `${agents} stay where they are: ${who}` : 'no running agent is affected' }
  const back: LoginChoice = {
    label: `Go back to ${accountName(from)} · ${from.signedInNowhere ? 'signed in nowhere' : leftText(from)}${low(from) ? ', agents will stall' : ''}`,
    kind: LOGIN_CHOICE_MOVE_BACK,
    disabled: from.signedInNowhere ? `${accountName(from)} is not signed in anywhere any more; sign it in first (Settings → Accounts)` : !input.hasReturn ? 'nothing is still signed in as the previous account' : low(from) ? stall(from) : n === 0 ? 'no running agent to move' : null,
    affects: n ? `${agents} move to ${from.label} at their next idle moment, keeping their conversations: ${who}` : 'nothing to move',
  }
  const both: LoginChoice = {
    label: 'Keep both · sign the previous account in separately; agents stay on the new account',
    kind: LOGIN_CHOICE_NEW_PROFILE,
    disabled: low(from) ? stall(from) : null,
    affects: `An empty sign-in is prepared for ${accountName(from)}. ${agents} remain on ${accountName(to)}; signing in there does not move them automatically.`,
  }
  const choices = [keep, back, both]
  // Creating an empty recovery profile does not give the agents its old headroom.
  const enabled = choices.filter((c) => !c.disabled && c.kind !== LOGIN_CHOICE_NEW_PROFILE)
  const headroom = (c: LoginChoice) => (c.kind === LOGIN_CHOICE_KEEP ? to : from).weekLeftPercent ?? -1
  // Most headroom wins; a tie or unknown quota keeps the safe order (use the new account).
  const best = enabled.reduce<LoginChoice | null>((b, c) => (!b || headroom(c) > headroom(b) ? c : b), null) ?? keep
  best.label = `${best.label} (recommended)`
  const fact = `You just signed in to ${accountName(to)} in a pane that ${agents} share.`
  // Title = question: the headline is the question, the fact sits between the tiles (not twice on the card).
  return {
    title: `Which Claude account should these ${agents} use?`,
    question: `Which Claude account should these ${agents} use?`,
    fact, from, to, choices, defaultPick: best.label,
  }
}

/** The card's markdown fallback (details row): the same facts as the tiles, no secrets, no raw ids. */
export function loginEventMarkdown(e: LoginEvent): string {
  const c = e.card
  const tile = (t: LoginTile | null) => t ? `**${accountName(t)}**${t.plan ? ` (${t.plan})` : ''} · ${leftText(t)}${t.resetsAt ? ` · resets ${new Date(t.resetsAt).toLocaleDateString(undefined, { weekday: 'short' })}` : ''} · ${t.agents} agent${t.agents === 1 ? '' : 's'}${t.signedInNowhere ? ' · signed in nowhere' : ''}${t.signedInJustNow ? ' · signed in just now' : ''}` : '—'
  return [
    `# ${c.question}`,
    '',
    c.fact,
    '',
    `- Now: ${tile(c.to)}`,
    `- Before: ${tile(c.from)}`,
    '',
    ...c.choices.map((ch) => `- **${ch.label}**${ch.disabled ? ` — not available: ${ch.disabled}` : ` — ${ch.affects}`}`),
  ].join('\n')
}

/**
 * Accounts, not directories (BRIEF item 3): profiles grouped by the account
 * signed in on them. The canonical profile of a group is the one that saw that
 * account first (earliest `fingerprintSeenAt`), then the oldest profile.
 * Signed-out and unknown profiles are groups of one.
 */
export interface AccountGroup {
  fp: string | null
  canonicalId: string
  profileIds: string[]
}

export function groupProfilesByAccount(profiles: AccountProfile[], identity: (p: AccountProfile) => ClaudeIdentity): AccountGroup[] {
  const groups = new Map<string, AccountProfile[]>()
  const singles: AccountGroup[] = []
  for (const p of profiles) {
    const id = identity(p)
    if (id.state !== 'signed-in') { singles.push({ fp: null, canonicalId: p.id, profileIds: [p.id] }); continue }
    groups.set(id.fp, [...(groups.get(id.fp) ?? []), p])
  }
  const rank = (p: AccountProfile, fp: string) => [p.fingerprint === fp ? p.fingerprintSeenAt ?? Number.MAX_SAFE_INTEGER : Number.MAX_SAFE_INTEGER, p.createdAt ?? 0]
  const out: AccountGroup[] = [...groups].map(([fp, ps]) => {
    const sorted = [...ps].sort((a, b) => { const ra = rank(a, fp), rb = rank(b, fp); return ra[0] - rb[0] || ra[1] - rb[1] })
    return { fp, canonicalId: sorted[0].id, profileIds: sorted.map((p) => p.id) }
  })
  return [...out, ...singles]
}
