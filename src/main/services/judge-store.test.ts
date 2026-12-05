import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  __setJudgeStorePathsForTest,
  ackJudgeCard,
  createJudgeCard,
  decideJudgeCard,
  expireDueJudgeCards,
  expireIfDue,
  getJudgeCard,
  JudgeArtifactError,
  JudgeSupersedeError,
  listJudgeCards,
  markJudgeDelivery,
  markJudgeViewed,
  undeliveredJudgeCards,
  type ArtifactScope,
} from './judge-store'
import { formatJudgeLine, judgeChoiceLabels, judgeGateStatus, normalizeJudgeRequest, type JudgeProvenance } from '../../shared/judge'

/**
 * The judge store is the founder's decision record. These tests lock what
 * matters for trust: artifacts are snapshotted (later edits can't change
 * what was judged), history is never deleted, a superseded or expired
 * version can't be decided late, and the delivery ledger is monotonic.
 */

const prov = (over: Partial<JudgeProvenance> = {}): JudgeProvenance => ({
  paneId: 'pane-1', sessionId: 'sess-1', tabId: 'tab-1', agentName: 'Ada F.', provider: 'claude', group: 'Frontend',
  projectId: 'birdbite', projectName: 'BirdBite', runId: null, nodeId: null, cwd: '/w/birdbite',
  git: { branch: 'main', head: 'abc123', dirty: true }, ...over,
})

describe('judge-store', () => {
  let dir: string, repo: string, home: string, userData: string
  const ud = () => userData
  let before: string, after: string
  let scope: ArtifactScope

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'hw-judge-'))
    repo = join(dir, 'repo'); home = join(dir, 'home'); userData = join(dir, 'userData')
    mkdirSync(join(repo, 'tmp', 'judge'), { recursive: true }); mkdirSync(home, { recursive: true }); mkdirSync(userData, { recursive: true })
    __setJudgeStorePathsForTest(join(userData, 'judge-cards.json'), join(userData, 'judge'))
    before = join(repo, 'tmp', 'judge', 'before.png'); after = join(repo, 'tmp', 'judge', 'after.png')
    writeFileSync(before, 'PNG-before'); writeFileSync(after, 'PNG-after')
    scope = { roots: [repo], home, userData }
  })
  afterEach(() => {
    __setJudgeStorePathsForTest(null, null)
    rmSync(dir, { recursive: true, force: true })
  })

  const post = (over: Partial<Parameters<typeof createJudgeCard>[1]> = {}) => createJudgeCard(ud, {
    title: 'Export menu', question: 'Approve the new export menu?',
    artifacts: [{ kind: 'pair', before, after, label: 'Export menu' }],
    choices: { approve: true, reject: true, pick: [] }, commentRequired: false, blocking: false,
    key: null, supersedes: null, expiresAt: null, provenance: prov(), scope, now: '2026-09-15T10:00:00.000Z', ...over,
  })

  it('judge-pick: the request form [{ pick: { options: ["A","B"] } }] posts, offers A and B only, and decides as pick "A"', () => {
    const v = normalizeJudgeRequest({ title: 'Home render A/B', artifacts: [{ kind: 'image', path: before }], choices: [{ pick: { options: ['A', 'B'] } }] })
    expect(v.ok).toBe(true)
    if (!v.ok) return
    const { card } = post({ choices: v.value.choices })
    expect(card.choices).toEqual({ approve: false, reject: false, pick: ['A', 'B'] })
    expect(judgeChoiceLabels(card.choices)).toEqual(['A', 'B']) // the viewer's two buttons
    expect(decideJudgeCard(ud, card.id, { choice: 'approve' }, 'viewer', '2026-09-15T10:05:00.000Z')).toMatchObject({ ok: false })
    expect(decideJudgeCard(ud, card.id, { choice: 'pick', pick: 'C' }, 'viewer', '2026-09-15T10:05:00.000Z')).toMatchObject({ ok: false })
    const r = decideJudgeCard(ud, card.id, { choice: 'pick', pick: 'A' }, 'viewer', '2026-09-15T10:05:00.000Z')
    expect(r.ok && r.card).toMatchObject({ state: 'picked', decision: { choice: 'pick', pick: 'A' } })
    expect(r.ok && formatJudgeLine(r.card)).toContain('decision=pick pick="A"')
  })

  it('343 (founder, 6 Oct): a pick-only card takes a TEXT answer: state answered, the text is the comment, the agent\'s line carries it, a gate does not pass', () => {
    const { card } = post({ choices: { approve: false, reject: false, pick: ['Ship now', 'Wait'] } })
    expect(decideJudgeCard(ud, card.id, { choice: 'answer', comment: '   ' }, 'viewer', '2026-09-15T10:05:00.000Z')).toMatchObject({ ok: false, error: 'an answer needs text (comment)' })
    const r = decideJudgeCard(ud, card.id, { choice: 'answer', comment: 'Ship Venus first,\nMercur after the 20th.' }, 'viewer', '2026-09-15T10:05:00.000Z')
    expect(r.ok && r.card).toMatchObject({ state: 'answered', decision: { choice: 'answer', comment: 'Ship Venus first,\nMercur after the 20th.' } })
    expect(r.ok && formatJudgeLine(r.card)).toContain('decision=answer comment="Ship Venus first,\\nMercur after the 20th."')
    expect(r.ok && judgeGateStatus(r.card)).toBe('answered')
    expect(getJudgeCard(ud, card.id)?.audit.at(-1)).toMatchObject({ event: 'decided', detail: 'answer' })
    // a pick still carries a note
    const { card: c2 } = post({ choices: { approve: false, reject: false, pick: ['Ship now', 'Wait'] }, key: 'k2' })
    const r2 = decideJudgeCard(ud, c2.id, { choice: 'pick', pick: 'Wait', comment: 'until the hub page is live' }, 'viewer', '2026-09-15T10:05:00.000Z')
    expect(r2.ok && r2.card).toMatchObject({ state: 'picked', decision: { choice: 'pick', pick: 'Wait', comment: 'until the hub page is live' } })
  })

  it('snapshots artifacts into the card folder so later edits cannot change what was judged', () => {
    const { card } = post()
    const a = card.artifacts[0]
    expect(a.kind).toBe('pair')
    if (a.kind !== 'pair') return
    expect(a.before.snapshot.startsWith(join(userData, 'judge', card.id))).toBe(true)
    expect(readFileSync(a.after.snapshot, 'utf8')).toBe('PNG-after')
    writeFileSync(after, 'PNG-edited-later')
    expect(readFileSync(a.after.snapshot, 'utf8')).toBe('PNG-after')
    expect(a.after.source).toBe(after)
  })

  it('P-V5: a DOCUMENT pair is snapshotted with its format, side labels and choice links; an image pair stays as it was', () => {
    const ticket = join(repo, 'tmp', 'judge', 'ticket.txt'), draft = join(repo, 'tmp', 'judge', 'draft.md')
    writeFileSync(ticket, 'Where is my payout?'); writeFileSync(draft, 'Your payout lands ==Friday==.')
    const v = normalizeJudgeRequest({ title: 'Send this reply?', artifacts: [{ kind: 'pair', before: ticket, after: draft, beforeLabel: 'Ticket', afterLabel: 'Draft reply', afterChoice: 'approve' }], choices: { approve: true, reject: true } })
    expect(v.ok).toBe(true)
    if (!v.ok) return
    const { card } = post({ artifacts: v.value.artifacts })
    const a = card.artifacts[0]
    expect(a).toMatchObject({ kind: 'pair', format: 'document', beforeLabel: 'Ticket', afterLabel: 'Draft reply', afterChoice: 'approve', before: { source: ticket }, after: { source: draft } })
    expect(a.kind === 'pair' && readFileSync(a.after.snapshot, 'utf8')).toBe('Your payout lands ==Friday==.')
    expect(a.kind === 'pair' && a.after.snapshot.endsWith('.md')).toBe(true)
    expect(Object.keys(post().card.artifacts[0])).not.toContain('format')
    // An image next to a document (founder, on the 214 card) is side by side too — whichever side the image is on.
    expect(post({ artifacts: [{ kind: 'pair', before, after: draft }] }).card.artifacts[0]).toMatchObject({ format: 'document' })
    expect(post({ artifacts: [{ kind: 'pair', before: draft, after }] }).card.artifacts[0]).toMatchObject({ format: 'document' })
  })

  it('an INLINE markdown artifact ({kind:"markdown", text}) is snapshotted from the text with nothing to fence (no roots needed)', () => {
    const { card } = post({ artifacts: [{ kind: 'markdown', text: '# Move request\n\n- To: **MAX2**', label: 'The request' }], scope: { roots: [], home, userData } })
    expect(card.artifacts).toEqual([{ kind: 'markdown', label: 'The request', source: 'inline', snapshot: join(userData, 'judge', card.id, '01-inline.md') }])
    expect(readFileSync(join(userData, 'judge', card.id, '01-inline.md'), 'utf8')).toBe('# Move request\n\n- To: **MAX2**')
  })

  it('refuses a missing artifact and leaves the store untouched', () => {
    expect(() => post({ artifacts: [{ kind: 'image', path: join(repo, 'nope.png') }] })).toThrow(JudgeArtifactError)
    expect(existsSync(join(userData, 'judge-cards.json'))).toBe(false)
    expect(listJudgeCards(ud)).toEqual([])
  })

  describe('artifact fence (R3)', () => {
    it('refuses a file outside the posting agent\'s roots, and copies nothing for the whole post', () => {
      const outside = join(dir, 'elsewhere.png'); writeFileSync(outside, 'x')
      expect(() => post({ artifacts: [{ kind: 'image', path: before }, { kind: 'image', path: outside }] })).toThrow(/outside the posting agent's project/)
      expect(existsSync(join(userData, 'judge'))).toBe(false)
    })
    it('resolves a symlink before the check: cute.png → ~/.ssh/id_rsa is refused', () => {
      mkdirSync(join(home, '.ssh'), { recursive: true })
      const key = join(home, '.ssh', 'id_rsa'); writeFileSync(key, 'PRIVATE')
      const link = join(repo, 'cute.png'); symlinkSync(key, link)
      expect(() => post({ artifacts: [{ kind: 'image', path: link }] })).toThrow(/credential folder/)
    })
    it('refuses .env, credentials and key material even inside the repo', () => {
      for (const name of ['.env', '.env.local', 'credentials.json', 'id_ed25519', 'server.pem', '.npmrc']) {
        const f = join(repo, name); writeFileSync(f, 'secret')
        expect(() => post({ artifacts: [{ kind: 'file', path: f }] })).toThrow(/deny rule/)
      }
    })
    it('refuses an executable and a directory', () => {
      const exe = join(repo, 'run.sh'); writeFileSync(exe, '#!/bin/sh'); chmodSync(exe, 0o755)
      expect(() => post({ artifacts: [{ kind: 'file', path: exe }] })).toThrow(/executable/)
      expect(() => post({ artifacts: [{ kind: 'file', path: join(repo, 'tmp') }] })).toThrow(/not a regular file/)
    })
    it('refuses the workspace\'s own data folder and a file: url that breaks the fence', () => {
      const own = join(userData, 'settings.json'); writeFileSync(own, '{}')
      expect(() => post({ artifacts: [{ kind: 'file', path: own }] })).toThrow(/own data folder/)
      expect(() => post({ artifacts: [{ kind: 'url', url: `file://${own}` }] })).toThrow(/own data folder/)
    })
    it('with no roots recorded, no file can be posted', () => {
      expect(() => post({ scope: { roots: [], home, userData } })).toThrow(/no project or cwd recorded/)
    })
    it('accepts a plain document inside the repo', () => {
      const md = join(repo, 'tmp', 'judge', 'JUDGE.md'); writeFileSync(md, '# hi')
      const { card } = post({ artifacts: [{ kind: 'markdown', path: md }] })
      expect(card.artifacts[0].kind).toBe('markdown')
    })
  })

  it('records the decision once and refuses a second one', () => {
    const { card } = post()
    const r = decideJudgeCard(ud, card.id, { choice: 'reject', comment: 'old one looks better' }, 'viewer', '2026-09-15T10:05:00.000Z')
    expect(r.ok).toBe(true)
    const got = getJudgeCard(ud, card.id)!
    expect(got.state).toBe('rejected')
    expect(got.decision).toMatchObject({ choice: 'reject', comment: 'old one looks better', source: 'viewer' })
    expect(got.audit.map(a => a.event)).toEqual(['posted', 'decided'])
    const again = decideJudgeCard(ud, card.id, { choice: 'approve' }, 'viewer', '2026-09-15T10:06:00.000Z')
    expect(again.ok).toBe(false)
    expect(getJudgeCard(ud, card.id)!.state).toBe('rejected')
  })

  it('pick records the option; an option off the card is refused', () => {
    const { card } = post({ choices: { approve: false, reject: false, pick: ['A', 'B'] } })
    expect(decideJudgeCard(ud, card.id, { choice: 'pick', pick: 'C' }, 'viewer', 't').ok).toBe(false)
    expect(decideJudgeCard(ud, card.id, { choice: 'approve' }, 'viewer', 't').ok).toBe(false)
    const r = decideJudgeCard(ud, card.id, { choice: 'pick', pick: 'B' }, 'viewer', 't')
    expect(r.ok && r.card.state).toBe('picked')
    expect(r.ok && r.card.decision?.pick).toBe('B')
  })

  it('a required comment blocks a bare reject, never an approve', () => {
    const { card } = post({ commentRequired: true })
    expect(decideJudgeCard(ud, card.id, { choice: 'reject' }, 'viewer', 't').ok).toBe(false)
    expect(decideJudgeCard(ud, card.id, { choice: 'approve' }, 'viewer', 't').ok).toBe(true)
  })

  it('same key in the same project supersedes the open card and bumps the version', () => {
    const v1 = post({ key: 'export-menu' }).card
    const { card: v2, superseded } = post({ key: 'export-menu', now: '2026-09-15T11:00:00.000Z' })
    expect(v2.version).toBe(2)
    expect(v2.supersedes).toBe(v1.id)
    expect(superseded.map(c => c.id)).toEqual([v1.id])
    const old = getJudgeCard(ud, v1.id)!
    expect(old.state).toBe('superseded')
    expect(old.supersededBy).toBe(v2.id)
    // History stays: the old card and its snapshots are still there.
    expect(listJudgeCards(ud, { key: 'export-menu' }).length).toBe(2)
    const a = old.artifacts[0]
    expect(a.kind === 'pair' && existsSync(a.before.snapshot)).toBe(true)
    // A superseded version can't be decided late.
    expect(decideJudgeCard(ud, v1.id, { choice: 'approve' }, 'viewer', 't').ok).toBe(false)
  })

  it('a new version voids an APPROVED earlier one for gates, keeping its state for history (R4)', () => {
    const v1 = post({ key: 'k' }).card
    decideJudgeCard(ud, v1.id, { choice: 'approve' }, 'viewer', 't')
    const { card: v2, superseded } = post({ key: 'k' })
    expect(superseded.map(c => c.id)).toEqual([v1.id])
    expect(v2.version).toBe(2)
    expect(v2.supersedes).toBe(v1.id)
    const old = getJudgeCard(ud, v1.id)!
    expect(old.state).toBe('approved')
    expect(old.supersededBy).toBe(v2.id)
    expect(judgeGateStatus(old)).toBe('superseded')
    // v3 voids v2 only; v1 is already marked.
    const v3 = post({ key: 'k' })
    expect(v3.superseded.map(c => c.id)).toEqual([v2.id])
    expect(v3.card.version).toBe(3)
  })

  it('explicit supersedes must exist and belong to the same project (R6)', () => {
    expect(() => post({ supersedes: 'nope' })).toThrow(JudgeSupersedeError)
    const other = post({ provenance: prov({ projectId: 'other' }) }).card
    expect(() => post({ supersedes: other.id })).toThrow(/another project/)
    const mine = post({ key: 'a' }).card
    expect(() => post({ key: 'b', supersedes: mine.id })).toThrow(/has key a/)
    const { card: v2 } = post({ supersedes: mine.id })
    expect(v2.version).toBe(2)
    expect(v2.key).toBe('a')
    expect(getJudgeCard(ud, mine.id)!.state).toBe('superseded')
  })

  it('same key in another project is a different decision', () => {
    post({ key: 'k' })
    const { card, superseded } = post({ key: 'k', provenance: prov({ projectId: 'other' }) })
    expect(card.version).toBe(1)
    expect(superseded).toEqual([])
  })

  it('expires pending cards past expiresAt, once, and they can no longer be decided', () => {
    const { card } = post({ expiresAt: '2026-09-15T12:00:00.000Z' })
    expect(expireDueJudgeCards(ud, '2026-09-15T11:59:00.000Z')).toEqual([])
    const expired = expireDueJudgeCards(ud, '2026-09-15T12:00:01.000Z')
    expect(expired.map(c => c.id)).toEqual([card.id])
    expect(expireDueJudgeCards(ud, '2026-09-15T12:00:02.000Z')).toEqual([])
    expect(decideJudgeCard(ud, card.id, { choice: 'approve' }, 'viewer', 't').ok).toBe(false)
    expect(getJudgeCard(ud, card.id)!.audit.at(-1)?.event).toBe('expired')
  })

  it('delivery ledger only moves forward: inbox → typed → acknowledged; retries do not spam the audit', () => {
    const { card } = post()
    decideJudgeCard(ud, card.id, { choice: 'approve' }, 'viewer', 't1')
    expect(undeliveredJudgeCards(ud, 'pane-1').map(c => c.id)).toEqual([card.id])
    markJudgeDelivery(ud, card.id, 'inbox', 't2', 'item 1')
    markJudgeDelivery(ud, card.id, 'inbox', 't3', 'item 1')
    markJudgeDelivery(ud, card.id, 'inbox', 't4', 'item 1')
    expect(getJudgeCard(ud, card.id)!.audit.filter(a => a.event === 'parked').length).toBe(1)
    expect(undeliveredJudgeCards(ud, 'pane-1').length).toBe(1) // a restart must be able to retry it
    markJudgeDelivery(ud, card.id, 'typed', 't5')
    expect(getJudgeCard(ud, card.id)!.delivery.state).toBe('typed')
    // A late inbox/parked mark never downgrades a delivered line (no second send).
    markJudgeDelivery(ud, card.id, 'inbox', 't6', 'again')
    markJudgeDelivery(ud, card.id, 'hook', 't6', 'again')
    expect(getJudgeCard(ud, card.id)!.delivery.state).toBe('typed')
    expect(undeliveredJudgeCards(ud, 'pane-1')).toEqual([])
    expect(ackJudgeCard(ud, card.id, 't7').ok).toBe(true)
    markJudgeDelivery(ud, card.id, 'parked', 't8', 'late retry')
    expect(getJudgeCard(ud, card.id)!.delivery.state).toBe('acknowledged')
  })

  it('expiry is also computed lazily on read', () => {
    const { card } = post({ expiresAt: '2026-09-15T12:00:00.000Z' })
    expect(expireIfDue(ud, getJudgeCard(ud, card.id), '2026-09-15T11:00:00.000Z')!.state).toBe('pending')
    expect(expireIfDue(ud, getJudgeCard(ud, card.id), '2026-09-15T12:00:01.000Z')!.state).toBe('expired')
  })

  it('ack before a decision is refused', () => {
    const { card } = post()
    expect(ackJudgeCard(ud, card.id, 't').ok).toBe(false)
  })

  it('viewed is recorded once', () => {
    const { card } = post()
    markJudgeViewed(ud, card.id, 't1')
    markJudgeViewed(ud, card.id, 't2')
    const got = getJudgeCard(ud, card.id)!
    expect(got.viewedAt).toBe('t1')
    expect(got.audit.filter(a => a.event === 'viewed').length).toBe(1)
  })

  it('survives a reload from disk with everything intact', () => {
    const { card } = post({ key: 'k' })
    decideJudgeCard(ud, card.id, { choice: 'approve', comment: 'ship it' }, 'viewer', 't')
    __setJudgeStorePathsForTest(join(userData, 'judge-cards.json'), join(userData, 'judge'))
    const got = getJudgeCard(ud, card.id)!
    expect(got.decision?.comment).toBe('ship it')
    expect(got.provenance.git?.head).toBe('abc123')
  })

  it('list filters by project, state and pane, newest first', () => {
    const a = post({ now: '2026-09-15T10:00:00.000Z' }).card
    const b = post({ now: '2026-09-15T11:00:00.000Z', provenance: prov({ paneId: 'pane-2', projectId: 'other' }) }).card
    decideJudgeCard(ud, a.id, { choice: 'approve' }, 'viewer', 't')
    expect(listJudgeCards(ud).map(c => c.id)).toEqual([b.id, a.id])
    expect(listJudgeCards(ud, { projectId: 'birdbite' }).map(c => c.id)).toEqual([a.id])
    expect(listJudgeCards(ud, { state: 'pending' }).map(c => c.id)).toEqual([b.id])
    expect(listJudgeCards(ud, { paneId: 'pane-2' }).map(c => c.id)).toEqual([b.id])
  })
})
