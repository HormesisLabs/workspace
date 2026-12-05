import { describe, it, expect } from 'vitest'
import type { AccountProfile } from '../../../shared/accounts'
import { JUDGE_LIMITS, normalizeJudgeRequest } from '../../../shared/judge'
import { AccountHistory } from './history'
import type { ClaudeIdentity } from './identity'
import { detectLoginEvents, groupProfilesByAccount, loginCard, loginEventKey, loginEventMarkdown, LOGIN_CHOICE_KEEP, LOGIN_CHOICE_MOVE_BACK, LOGIN_CHOICE_NEW_PROFILE, type LoginAccountFacts, type LoginEvent, type LoginTile } from './login-events'
import { LoginEventsWatcher, type LoginEventsDeps } from './login-events-host'

/**
 * Login isolation slice 1 (tmp/next157/login-isolation): a /login that re-signs a
 * shared directory becomes one Needs-you card; nothing touches credentials.
 * Fixture profiles and fingerprints only — no real directory is read.
 */

const profile = (id: string, over: Partial<AccountProfile> = {}): AccountProfile => ({ id, label: id, provider: 'claude', configDir: `/fx/${id}`, createdAt: 1, ...over })
const signedIn = (fp: string): ClaudeIdentity => ({ state: 'signed-in', fp, orgFp: null })

describe('detectLoginEvents', () => {
  const profiles = [
    profile('acct_default_claude', { label: 'Default Claude', configDir: null, fingerprint: 'bbbbbbbbbb', fingerprintSeenAt: 10 }),
    profile('acct_max2aaaa', { label: 'Claude MAX2', fingerprint: 'bbbbbbbbbb', fingerprintSeenAt: 5 }),
    profile('acct_other111', { label: 'Other', fingerprint: 'cccccccccc', fingerprintSeenAt: 7 }),
  ]
  const panes = [
    { paneId: 'p1', title: 'Orchestrator', accountProfileId: 'acct_default_claude' },
    { paneId: 'p2', title: 'Nils Y.', accountProfileId: 'acct_default_claude' },
    { paneId: 'p3', title: 'Priya Z.', accountProfileId: 'acct_max2aaaa' },
  ]
  const facts = (over: Record<string, LoginAccountFacts>) => (id: string) => over[id] ?? null
  const fresh: LoginAccountFacts = { email: 'new@example.com', plan: 'Hormesis Labs', weekLeftPercent: 95, resetsAt: 1_800_000_000_000, stale: false }
  const empty: LoginAccountFacts = { email: 'old@example.com', plan: null, weekLeftPercent: 0, resetsAt: 1_800_000_000_000, stale: false }

  it('a re-signed shared dir is one event: every agent on it, a profile to move back to, and a duplicate of an existing account', () => {
    const ids: Record<string, ClaudeIdentity> = { acct_default_claude: signedIn('cccccccccc'), acct_max2aaaa: signedIn('bbbbbbbbbb'), acct_other111: signedIn('cccccccccc') }
    const [e, ...rest] = detectLoginEvents({ profiles, identity: (p) => ids[p.id], panes })
    expect(rest).toEqual([])
    expect(e).toMatchObject({
      key: loginEventKey('acct_default_claude', 'bbbbbbbbbb', 'cccccccccc'), profileId: 'acct_default_claude', configDir: null,
      oldFp: 'bbbbbbbbbb', newFp: 'cccccccccc', returnTo: { id: 'acct_max2aaaa', label: 'Claude MAX2' }, duplicateOf: { id: 'acct_other111', label: 'Other' },
    })
    expect(e.panes.map((p) => p.paneId)).toEqual(['p1', 'p2'])
    expect(e.card.choices.map((c) => c.kind)).toEqual([LOGIN_CHOICE_KEEP, LOGIN_CHOICE_MOVE_BACK, LOGIN_CHOICE_NEW_PROFILE])
  })

  it('the card names ACCOUNTS with their quota (incident item 1/5): title, two tiles, outcomes with consequences, most headroom recommended and default', () => {
    const ids: Record<string, ClaudeIdentity> = { acct_default_claude: signedIn('cccccccccc'), acct_max2aaaa: signedIn('bbbbbbbbbb'), acct_other111: signedIn('zzzzzzzzzz') }
    const [e] = detectLoginEvents({ profiles, identity: (p) => ids[p.id], panes, facts: facts({ acct_default_claude: fresh, acct_max2aaaa: empty }) })
    const c = e.card
    expect(c.question).toBe('Which Claude account should these 2 agents use?')
    expect(c.title).toBe(c.question)
    expect(c.fact).toBe('You just signed in to new@example.com in a pane that 2 agents share.')
    expect(c.to).toMatchObject({ id: 'acct_default_claude', email: 'new@example.com', plan: 'Hormesis Labs', weekLeftPercent: 95, agents: 2, signedInJustNow: true })
    expect(c.from).toMatchObject({ id: 'acct_max2aaaa', email: 'old@example.com', weekLeftPercent: 0, agents: 1, signedInJustNow: false, signedInNowhere: false })
    const [keep, back, both] = c.choices
    expect(keep).toMatchObject({ kind: LOGIN_CHOICE_KEEP, label: 'Use new@example.com · 95 % left (recommended)', disabled: null })
    expect(back.label).toBe('Go back to old@example.com · 0 % left, agents will stall')
    expect(back.disabled).toMatch(/old@example.com has 0 % left: the 2 agents would stall/)
    expect(both.disabled).toMatch(/would stall/)
    expect(c.defaultPick).toBe(keep.label)
    expect(keep.affects).toContain('Orchestrator, Nils Y.')
    // No hashes, no profile/dir jargon on the card.
    const shown = [c.title, c.question, c.fact, ...c.choices.flatMap((ch) => [ch.label, ch.disabled ?? '', ch.affects]), JSON.stringify(c.from), JSON.stringify(c.to)].join('\n')
    expect(shown.match(/.{0,40}(bbbb|cccc|profile|directory|~\/).{0,40}/)?.[0] ?? null).toBeNull()
  })

  it('the previous account has the headroom: "Go back" is recommended and the default; the new one is only warned, never disabled', () => {
    const ids: Record<string, ClaudeIdentity> = { acct_default_claude: signedIn('cccccccccc'), acct_max2aaaa: signedIn('bbbbbbbbbb'), acct_other111: signedIn('zzzzzzzzzz') }
    const [e] = detectLoginEvents({ profiles, identity: (p) => ids[p.id], panes, facts: facts({ acct_default_claude: { ...fresh, weekLeftPercent: 4 }, acct_max2aaaa: { ...empty, weekLeftPercent: 80 } }) })
    const [keep, back] = e.card.choices
    expect(keep).toMatchObject({ label: 'Use new@example.com · 4 % left, agents may stall', disabled: null })
    expect(back).toMatchObject({ label: 'Go back to old@example.com · 80 % left (recommended)', disabled: null })
    expect(e.card.defaultPick).toBe(back.label)
  })

  it('unknown quota is said, not guessed; no profile still on the old account → "Go back" is offered disabled with the reason and a "signed in nowhere" tile', () => {
    const [only] = detectLoginEvents({ profiles: [profiles[2]], identity: () => signedIn('eeeeeeeeee'), panes, previousFacts: () => ({ ...empty, email: 'gone@example.com', weekLeftPercent: 0 }) })
    expect(only.returnTo).toBeNull()
    const [keep, back] = only.card.choices
    expect(keep.label).toBe('Use Other · quota unknown (recommended)')
    expect(only.card.from).toMatchObject({ signedInNowhere: true, email: 'gone@example.com', agents: 0 })
    expect(back.label).toBe('Go back to gone@example.com · signed in nowhere, agents will stall')
    expect(back.disabled).toMatch(/not signed in anywhere/)
  })

  it('the card is a valid judge request: outcome labels fit the pick cap, disabled reasons and the default survive normalisation', () => {
    const ids: Record<string, ClaudeIdentity> = { acct_default_claude: signedIn('cccccccccc'), acct_max2aaaa: signedIn('bbbbbbbbbb'), acct_other111: signedIn('zzzzzzzzzz') }
    const [e] = detectLoginEvents({ profiles, identity: (p) => ids[p.id], panes, facts: facts({ acct_default_claude: fresh, acct_max2aaaa: empty }) })
    for (const c of e.card.choices) expect(c.label.length, c.label).toBeLessThanOrEqual(JUDGE_LIMITS.pickLabel)
    const disabled: Record<string, string> = {}
    for (const c of e.card.choices) if (c.disabled) disabled[c.label] = c.disabled
    const text = loginEventMarkdown(e)
    const v = normalizeJudgeRequest({ title: e.card.title, question: e.card.question, artifacts: [{ kind: 'accounts', from: e.card.from, to: e.card.to, fact: e.card.fact }, { kind: 'markdown', text, label: 'Details' }], choices: { approve: false, reject: false, pick: e.card.choices.map((c) => c.label), disabled, defaultPick: e.card.defaultPick }, key: e.key })
    expect(v.ok).toBe(true)
    if (!v.ok) return
    expect(v.value.choices.pick).toEqual(e.card.choices.map((c) => c.label))
    expect(Object.keys(v.value.choices.disabled ?? {})).toHaveLength(2)
    expect(v.value.choices.defaultPick).toBe(e.card.defaultPick)
    expect(v.value.artifacts[0]).toMatchObject({ kind: 'accounts', to: { email: 'new@example.com', weekLeftPercent: 95 } })
    expect(text).not.toContain('bbbbbbbbbb')
    expect(text).toContain('new@example.com')
    expect(text).toContain('Orchestrator, Nils Y.')
  })
})

describe('groupProfilesByAccount (dedupe)', () => {
  it('one group per account; canonical = first to see it, then the oldest; signed-out profiles stand alone', () => {
    const ps = [
      profile('acct_default_claude', { configDir: null, createdAt: 0, fingerprint: 'bbbbbbbbbb', fingerprintSeenAt: 50 }),
      profile('acct_max2aaaa', { createdAt: 3, fingerprint: 'bbbbbbbbbb', fingerprintSeenAt: 20 }),
      profile('acct_twin2222', { createdAt: 4 }),
      profile('acct_off33333', { createdAt: 5 }),
    ]
    const ids: Record<string, ClaudeIdentity> = { acct_default_claude: signedIn('bbbbbbbbbb'), acct_max2aaaa: signedIn('bbbbbbbbbb'), acct_twin2222: signedIn('bbbbbbbbbb'), acct_off33333: { state: 'signed-out' } }
    expect(groupProfilesByAccount(ps, (p) => ids[p.id])).toEqual([
      { fp: 'bbbbbbbbbb', canonicalId: 'acct_max2aaaa', profileIds: ['acct_max2aaaa', 'acct_default_claude', 'acct_twin2222'] },
      { fp: null, canonicalId: 'acct_off33333', profileIds: ['acct_off33333'] },
    ])
  })
})

describe('LoginEventsWatcher', () => {
  const panes = [{ paneId: 'p1', title: 'Orchestrator', accountProfileId: 'acct_default_claude' }, { paneId: 'p2', title: 'Nils Y.', accountProfileId: 'acct_default_claude' }]
  const to: LoginTile = { id: 'acct_default_claude', label: 'Default Claude', email: 'new@example.com', plan: null, weekLeftPercent: 95, resetsAt: null, stale: false, agents: 2, signedInJustNow: true, signedInNowhere: false }
  const from: LoginTile = { id: 'acct_max2aaaa', label: 'Claude MAX2', email: 'old@example.com', plan: null, weekLeftPercent: 60, resetsAt: null, stale: false, agents: 1, signedInJustNow: false, signedInNowhere: false }
  const event = (over: Partial<LoginEvent> = {}): LoginEvent => ({
    key: 'login:acct_default_claude:bbbb->cccc', profileId: 'acct_default_claude', profileLabel: 'Default Claude', configDir: null, oldFp: 'bbbbbbbbbb', newFp: 'cccccccccc',
    panes, returnTo: { id: 'acct_max2aaaa', label: 'Claude MAX2' }, duplicateOf: null, card: loginCard({ from, to, panes, hasReturn: true }), ...over,
  })
  /** The button label for an outcome kind — what the human's pick carries. */
  const pickFor = (kind: string) => event().card.choices.find((c) => c.kind === kind)!.label
  function deps(events: LoginEvent[], decideKind: string | null) {
    const decide = decideKind === null ? null : pickFor(decideKind)
    const log = { posts: [] as string[], kept: [] as string[], moves: [] as string[], created: [] as string[], notes: [] as string[] }
    const d: LoginEventsDeps = {
      detect: () => events,
      post: async (e) => { log.posts.push(e.key); return { ok: true, id: `card-${log.posts.length}`, decided: Promise.resolve(decide) } },
      keep: (e) => { log.kept.push(e.newFp) },
      moveWhenIdle: async (paneId, to) => { log.moves.push(`${paneId}->${to}`); return paneId === 'p2' ? { ok: false, error: 'already moving' } : { ok: true } },
      createProfile: async (label) => { log.created.push(label); return { ok: true, label } },
      notify: (t, detail) => { log.notes.push(`${t} | ${detail}`) },
      log: { info: () => {}, warn: () => {} },
    }
    return { d, log }
  }
  const settle = () => new Promise((r) => setTimeout(r, 0))

  it('posts one card per transition, however many ticks see it', async () => {
    const { d, log } = deps([event()], null)
    const w = new LoginEventsWatcher(d)
    await w.tick(); await w.tick(); await w.tick()
    expect(log.posts).toEqual(['login:acct_default_claude:bbbb->cccc'])
  })

  it('Keep accepts the new identity; nothing moves', async () => {
    const { d, log } = deps([event()], LOGIN_CHOICE_KEEP)
    await new LoginEventsWatcher(d).tick(); await settle()
    expect(log.kept).toEqual(['cccccccccc']); expect(log.moves).toEqual([])
  })

  it('Move back queues every agent on the dir for an idle move to the old account, and reports the ones it could not queue', async () => {
    const { d, log } = deps([event()], LOGIN_CHOICE_MOVE_BACK)
    await new LoginEventsWatcher(d).tick(); await settle()
    expect(log.moves).toEqual(['p1->acct_max2aaaa', 'p2->acct_max2aaaa'])
    expect(log.kept).toEqual(['cccccccccc']) // the dir is settled on the new account: no card after a restart
    expect(log.notes[0]).toMatch(/1 agent moves? back to old@example.com when idle \| Not queued: Nils Y\.: already moving/)
  })

  it('New profile creates an empty profile for the previous account and says where to sign in; an expired card changes nothing', async () => {
    const a = deps([event()], LOGIN_CHOICE_NEW_PROFILE)
    await new LoginEventsWatcher(a.d).tick(); await settle()
    expect(a.log.created).toEqual(['Default Claude (previous account)'])
    expect(a.log.kept).toEqual(['cccccccccc'])
    expect(a.log.notes[0]).toMatch(/Settings → Accounts → Sign in/)
    const b = deps([event()], null)
    expect(await new LoginEventsWatcher(b.d).apply(event(), null)).toBe('undecided')
    expect([...b.log.kept, ...b.log.moves, ...b.log.created]).toEqual([])
  })

  it('343: a text-only answer settles the directory (no card after a restart) but moves nothing and makes no profile', async () => {
    const { d, log } = deps([event()], null)
    d.post = async (e) => { log.posts.push(e.key); return { ok: true, id: 'card-1', decided: Promise.resolve({ answered: 'leave it, I switched on purpose' }) } }
    const w = new LoginEventsWatcher(d)
    await w.tick(); await settle(); await w.tick()
    expect(log.posts).toHaveLength(1)
    expect(log.kept).toEqual(['cccccccccc'])
    expect([...log.moves, ...log.created]).toEqual([])
    expect(await w.apply(event(), { answered: 'x' })).toBe('answered')
  })

  it('a card that fails to post is retried on the next tick', async () => {
    const { d, log } = deps([event()], null)
    let fail = true
    const post = d.post
    d.post = async (e) => { if (fail) { fail = false; log.posts.push('failed'); return { ok: false, error: 'db busy' } } return post(e) }
    const w = new LoginEventsWatcher(d)
    await w.tick(); await w.tick()
    expect(log.posts).toEqual(['failed', 'login:acct_default_claude:bbbb->cccc'])
  })
})

describe('per-account trend (keyed by fingerprint)', () => {
  it('a re-signed profile starts a fresh trend; legacy samples count only while the identity is unchanged', () => {
    let now = 1_000_000
    const h = new AccountHistory({ now: () => now })
    h.observe('acct_default_claude', { at: now, fiveHourUsed: 10, sevenDayUsed: 1 })
    now += 6 * 60_000
    h.observe('acct_default_claude', { at: now, fiveHourUsed: 20, sevenDayUsed: 2, fp: 'bbbbbbbbbb' })
    now += 6 * 60_000
    h.observe('acct_default_claude', { at: now, fiveHourUsed: 70, sevenDayUsed: 40, fp: 'cccccccccc' })
    expect(h.trend('acct_default_claude', 'bbbbbbbbbb', true).map((s) => s.fiveHourUsed)).toEqual([10, 20])
    expect(h.trend('acct_default_claude', 'cccccccccc', false).map((s) => s.fiveHourUsed)).toEqual([70])
    expect(h.trend('acct_default_claude').map((s) => s.fiveHourUsed)).toEqual([10, 20, 70])
  })
})
