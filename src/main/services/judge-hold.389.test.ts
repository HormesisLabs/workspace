import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import * as store from './judge-store'
import * as judge from '../../shared/judge'

/**
 * 389: the judge store's record of a card held by its agent's lead. The card stays `pending` (the agent's await and
 * gate are unchanged), carries who holds it, and the audit says when it went and when it came back. Only a pending
 * card can be held or returned. On the 285 base neither function exists: the cases fail on what the card shows.
 */
const { __setJudgeStorePathsForTest, createJudgeCard, decideJudgeCard, getJudgeCard } = store
const setJudgeHolder: typeof store.setJudgeHolder = (store as any).setJudgeHolder ?? (() => null)
const awaitsFounder = (c: judge.JudgeCard): boolean => ((judge as any).judgeAwaitsFounder ?? ((x: judge.JudgeCard) => x.state === 'pending'))(c)

describe('389 · judge store: a card held by the lead', () => {
  let dir: string, userData: string, img: string
  const ud = () => userData
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'hw-judge-389-'))
    userData = join(dir, 'userData'); mkdirSync(join(dir, 'repo'), { recursive: true }); mkdirSync(join(dir, 'home'), { recursive: true }); mkdirSync(userData, { recursive: true })
    __setJudgeStorePathsForTest(join(userData, 'judge-cards.json'), join(userData, 'judge'))
    img = join(dir, 'repo', 'after.png'); writeFileSync(img, 'PNG')
  })
  afterEach(() => { __setJudgeStorePathsForTest(null, null); rmSync(dir, { recursive: true, force: true }) })
  const post = () => createJudgeCard(ud, {
    title: 'Export menu', question: 'Approve the new export menu?', artifacts: [{ kind: 'image', path: img }],
    choices: { approve: true, reject: true, pick: [] }, commentRequired: false, blocking: false, key: null, supersedes: null, expiresAt: null,
    provenance: { paneId: 'felix', sessionId: 'felix-s', tabId: 't', agentName: 'Felix D.', provider: 'claude', group: 'Ops', projectId: 'birdbite', projectName: 'BirdBite', runId: null, nodeId: null, cwd: join(dir, 'repo'), git: null },
    scope: { roots: [join(dir, 'repo')], home: join(dir, 'home'), userData }, now: '2026-10-09T08:00:00.000Z',
  }).card

  it('held: still pending, not the founder\'s, audited; returned: his again, audited with the reason', () => {
    const card = post()
    expect(awaitsFounder(card)).toBe(true)
    const heldCard = setJudgeHolder(ud, card.id, { paneId: 'lead', name: 'Ada Z.' }, '2026-10-09T09:00:00.000Z')
    expect(heldCard).toMatchObject({ state: 'pending', heldBy: { paneId: 'lead', name: 'Ada Z.', at: '2026-10-09T09:00:00.000Z' } })
    expect(awaitsFounder(getJudgeCard(ud, card.id)!)).toBe(false)
    expect(getJudgeCard(ud, card.id)!.audit.at(-1)).toMatchObject({ event: 'handed-to-lead', detail: 'Ada Z.' })
    const back = setJudgeHolder(ud, card.id, null, '2026-10-09T09:30:00.000Z', 're-raised by Ada Z.: a design call')
    expect(back?.heldBy).toBeUndefined()
    expect(awaitsFounder(getJudgeCard(ud, card.id)!)).toBe(true)
    expect(getJudgeCard(ud, card.id)!.audit.at(-1)).toMatchObject({ event: 'returned-to-founder', detail: 're-raised by Ada Z.: a design call' })
  })

  it('the lead\'s text answer decides a held card (state answered); a decided card can no longer be held', () => {
    const card = post()
    setJudgeHolder(ud, card.id, { paneId: 'lead', name: 'Ada Z.' }, '2026-10-09T09:00:00.000Z')
    const r = decideJudgeCard(ud, card.id, { choice: 'answer', comment: '[decided by Ada Z., this agent\'s lead] Keep the old menu' }, 'api', '2026-10-09T09:10:00.000Z')
    expect(r.ok && r.card).toMatchObject({ state: 'answered', decision: { choice: 'answer', source: 'api' } })
    expect(awaitsFounder(getJudgeCard(ud, card.id)!)).toBe(false)
    expect(setJudgeHolder(ud, card.id, { paneId: 'lead', name: 'Ada Z.' }, '2026-10-09T09:20:00.000Z')).toBeNull()
    expect(setJudgeHolder(ud, 'no-such-card', null, '2026-10-09T09:20:00.000Z')).toBeNull()
  })
})
