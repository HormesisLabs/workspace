import { DEFAULT_CLAUDE_ACCOUNT_ID } from '../../../shared/accounts'
import { getLogger } from '../logger'
import { tabStore } from '../tab-store'
import { accountStore } from './profiles'
import { claudeJsonFor, identityReader } from './identity-host'
import { detectLoginEvents, LOGIN_CHOICE_KEEP, LOGIN_CHOICE_MOVE_BACK, LOGIN_CHOICE_NEW_PROFILE, loginEventMarkdown, accountTag, accountName, type LoginAccountFacts, type LoginEvent, type LoginPane, type LoginTile } from './login-events'
import { quotaInputs } from './chips-host'
import { displayIdentityOf } from './account-facts'
import { headroomOf } from './account-headroom'
import type { JudgeAccountTile } from '../../../shared/judge'

/**
 * Live side of login isolation slice 1: every LOGIN_TICK_MS, compare each
 * profile directory's signed-in fingerprint with the one the store first saw
 * (IdentityReader re-reads `.claude.json` only when its mtime changed, so a
 * tick is a stat per profile). A change posts ONE Needs-you card per
 * transition (judge pattern, pick choices) and applies the human's choice.
 * Credentials are never read, copied or restored (T4.5).
 */

const logger = getLogger('accounts')
export const LOGIN_TICK_MS = 15_000
const CARD_TTL_MS = 7 * 24 * 3600_000

export interface LoginEventsDeps {
  /** `since`: readings at or after this moment belong to the NEW account, earlier ones to the previous. */
  detect(since: number): LoginEvent[]
  /** `decided`: the picked label, `{ answered }` for a text-only reply (343), or null (expired). */
  post(e: LoginEvent): Promise<{ ok: true; id: string; decided: Promise<string | { answered: string } | null> } | { ok: false; error: string }>
  keep(e: LoginEvent): void
  moveWhenIdle(paneId: string, toProfileId: string): Promise<{ ok: boolean; error?: string }>
  createProfile(label: string): Promise<{ ok: boolean; label?: string; error?: string }>
  notify(title: string, detail: string): void
  log: { info(m: string): void; warn(m: string): void }
}

/** One watcher: remembers which transitions already have a card (per session; the card key dedupes across restarts). */
export class LoginEventsWatcher {
  private posted = new Set<string>()
  constructor(private readonly d: LoginEventsDeps) {}

  /** When each transition was first seen: the boundary between the previous account's readings and the new one's. */
  private seenAt = new Map<string, number>()

  async tick(now: number = Date.now()): Promise<LoginEvent[]> {
    // First pass with "everything is new" only to learn the keys; the card is composed with the real boundary.
    const keys = this.d.detect(Number.MAX_SAFE_INTEGER).map((e) => e.key).filter((k) => !this.posted.has(k))
    for (const k of keys) if (!this.seenAt.has(k)) this.seenAt.set(k, now)
    const fresh = keys.length ? this.d.detect(Math.min(...keys.map((k) => this.seenAt.get(k) ?? now))).filter((e) => keys.includes(e.key)) : []
    for (const e of fresh) {
      this.posted.add(e.key)
      const card = await this.d.post(e)
      if (!card.ok) { this.d.log.warn(`login event ${e.key}: card not posted: ${card.error}`); this.posted.delete(e.key); continue }
      this.d.log.info(`login event on ${e.profileId}: ${accountTag(e.oldFp)} → ${accountTag(e.newFp)}, ${e.panes.length} agent(s); card ${card.id}`)
      void card.decided.then((choice) => this.apply(e, choice)).catch((err) => this.d.log.warn(`login event ${e.key}: ${err}`))
    }
    return fresh
  }

  async apply(e: LoginEvent, pick: string | { answered: string } | null): Promise<string> {
    // 343: a text-only reply is a decision, not a hold: it settles the directory like any decision (no card again after a
    // restart) but authorizes nothing: no agent moves and no profile is made. The text is kept in the log.
    if (pick !== null && typeof pick === 'object') {
      this.d.keep(e)
      this.d.log.info(`login event ${e.key}: answered in text, nothing moved: ${pick.answered}`)
      return 'answered'
    }
    // The pick is a button label (an outcome); map it back to what it does. A disabled label is refused by
    // the judge store, so it never reaches here.
    const choice = pick === null ? null : e.card.choices.find((c) => c.label === pick)?.kind ?? null
    // Any decision settles the directory: it IS on the new account now (nothing restores the old sign-in),
    // so the change is accepted and the card never comes back after a restart. Undecided leaves it open.
    if (choice === LOGIN_CHOICE_KEEP || choice === LOGIN_CHOICE_MOVE_BACK || choice === LOGIN_CHOICE_NEW_PROFILE) this.d.keep(e)
    if (choice === LOGIN_CHOICE_KEEP) {
      return 'kept'
    }
    if (choice === LOGIN_CHOICE_MOVE_BACK && e.returnTo) {
      let queued = 0
      const failed: string[] = []
      for (const p of e.panes) {
        // The card only offered this when the target had headroom; the gate re-checks the live number at queue time.
        const r = await this.d.moveWhenIdle(p.paneId, e.returnTo.id)
        if (r.ok) queued++
        else failed.push(`${p.title}: ${r.error ?? 'refused'}`)
      }
      const fromName = e.card.from ? accountName(e.card.from) : e.returnTo.label
      this.d.notify(`${queued} agent${queued === 1 ? '' : 's'} move back to ${fromName} when idle`, failed.length ? `Not queued: ${failed.slice(0, 5).join('; ')}` : `New agents on "${e.profileLabel}" use ${accountName(e.card.to)}.`)
      return `moving ${queued}`
    }
    if (choice === LOGIN_CHOICE_NEW_PROFILE) {
      const r = await this.d.createProfile(`${e.profileLabel} (previous account)`)
      const fromName = e.card.from ? accountName(e.card.from) : 'the previous account'
      this.d.notify(r.ok ? `Profile "${r.label}" created` : 'Could not create the profile', r.ok ? `Sign ${fromName} in there from Settings → Accounts → Sign in, then move agents to it.` : r.error ?? '')
      return r.ok ? 'profile-created' : 'failed'
    }
    // Expired or dismissed: the chip keeps showing the change until it is accepted.
    return 'undecided'
  }
}

function livePanes(): LoginPane[] {
  return tabStore.listActiveAgentPanes()
    .filter((p) => p.kind === 'claude')
    .map((p) => ({ paneId: p.paneId, title: p.title || p.displayName || p.tabTitle, accountProfileId: p.accountProfileId ?? DEFAULT_CLAUDE_ACCOUNT_ID }))
}

/** The account's facts from readings on one side of `since`: the profile's own sessions, provider-reported. */
function factsFor(profileId: string, side: 'new' | 'previous', since: number): LoginAccountFacts | null {
  const inputs = quotaInputs()
  const profile = inputs.profiles.find((p) => p.id === profileId)
  if (!profile) return null
  // Readings are gated by identity in accountQuotaReadings (a `changed` profile shows none); split them by time here.
  const mine = inputs.profileForQuota ? inputs.panes : inputs.panes.filter((p) => p.accountProfileId === profileId)
  let freshest: ReturnType<typeof inputs.quotaFor> = null
  for (const pane of mine) {
    const q = pane.claudeSessionId ? inputs.quotaFor(pane.claudeSessionId) : null
    if (!q || !q.windows.length || (inputs.profileForQuota && inputs.profileForQuota(q) !== profileId)) continue
    if (side === 'new' ? q.observedAt < since : q.observedAt >= since) continue
    if (!freshest || q.observedAt > freshest.observedAt) freshest = q
  }
  const h = headroomOf(freshest)
  const display = side === 'new' ? displayIdentityOf(profile) : null
  return { email: display?.email ?? null, plan: display?.plan ?? null, weekLeftPercent: h.weekLeftPercent, resetsAt: h.resetsAt, stale: h.stale }
}

const tile = (t: LoginTile | null): JudgeAccountTile | null => t && ({ id: t.id, label: t.label, email: t.email, plan: t.plan, weekLeftPercent: t.weekLeftPercent, resetsAt: t.resetsAt, stale: t.stale, agents: t.agents, signedInJustNow: t.signedInJustNow, signedInNowhere: t.signedInNowhere })

const liveDeps: LoginEventsDeps = {
  detect: (since) => detectLoginEvents({
    profiles: accountStore().snapshot().profiles,
    identity: (p) => identityReader().read(claudeJsonFor(p)),
    panes: livePanes(),
    facts: (id) => factsFor(id, 'new', since),
    previousFacts: (id) => factsFor(id, 'previous', since),
  }),
  post: async (e) => {
    const { postJudgeCard, awaitJudge } = await import('../judge-service')
    const disabled: Record<string, string> = {}
    for (const c of e.card.choices) if (c.disabled) disabled[c.label] = c.disabled
    const posted = await postJudgeCard({
      title: e.card.title,
      question: e.card.question,
      artifacts: [
        { kind: 'accounts', from: tile(e.card.from), to: tile(e.card.to)!, fact: e.card.fact, label: 'Accounts' },
        { kind: 'markdown', text: loginEventMarkdown(e), label: 'Details' },
      ],
      choices: { approve: false, reject: false, pick: e.card.choices.map((c) => c.label), disabled, defaultPick: e.card.defaultPick },
      key: e.key,
      expiresAt: new Date(Date.now() + CARD_TTL_MS).toISOString(),
    }, { paneId: null, tabId: null, projectId: null, cwd: null, agentName: 'Workspace · accounts' })
    if (!posted.ok) return { ok: false, error: posted.error }
    const decided = awaitJudge(posted.card.id, CARD_TTL_MS + 60_000).then((c) => (c?.state === 'picked' ? c.decision?.pick ?? null : c?.state === 'answered' ? { answered: c.decision?.comment ?? '' } : null))
    return { ok: true, id: posted.card.id, decided }
  },
  keep: (e) => accountStore().acceptFingerprint(e.profileId, e.newFp),
  moveWhenIdle: async (paneId, to) => {
    const { queueMoveWhenIdle } = await import('./move-when-idle-host')
    const r = await queueMoveWhenIdle({ paneId, account: to, caller: null })
    return r.ok ? { ok: true } : { ok: false, error: 'error' in r ? String(r.error) : 'refused' }
  },
  createProfile: async (label) => {
    const { accountsHost } = await import('./accounts-ipc')
    const r = await accountsHost.create(label)
    return r.ok ? { ok: true, label: r.profile?.label ?? label } : { ok: false, error: r.error }
  },
  notify: (title, detail) => { void import('../toast').then(({ pushToast }) => pushToast({ severity: 'info', title, detail })) },
  log: { info: (m) => logger.info(m), warn: (m) => logger.warn(m) },
}

let watcher: LoginEventsWatcher | null = null
let timer: ReturnType<typeof setInterval> | null = null

export function startLoginEvents(): void {
  if (timer) return
  void import('./login-intercept-host').then(({ installLoginIntercept }) => installLoginIntercept()).catch((err) => logger.warn(`login intercept not installed: ${err}`))
  watcher = new LoginEventsWatcher(liveDeps)
  timer = setInterval(() => { void watcher!.tick().catch((err) => logger.warn(`login-events tick failed: ${err}`)) }, LOGIN_TICK_MS)
  timer.unref?.()
}

export function stopLoginEvents(): void {
  if (timer) clearInterval(timer)
  timer = null
}
