import { describe, it, expect, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createJudgeCard, decideJudgeCard, expireDueJudgeCards, getJudgeCard, orphanJudgeCard, withdrawJudgeCards } from './judge-store'
import { approveBlocked, judgeAwaitsFounder, normalizeJudgeRequest, ORPHANED_CARD_REFUSAL } from '../../shared/judge'

/** 713 (PM case 5): a permission card whose pane is gone stays his record: nothing can be granted, it never expires, and
 *  only a dismissal (a withdrawal) removes it. The real card store. */
let dir = ''
afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }) })
const post = (channel?: 'permission-hook') => {
  dir = mkdtempSync(join(tmpdir(), 'hw-713-judge-'))
  const v = normalizeJudgeRequest({ title: 'Maya wants to publish', question: 'Allow git push origin main?', artifacts: [{ kind: 'markdown', text: 'git push origin main' }], choices: { approve: true, reject: true }, expiresAt: '2026-11-26T10:00:00.000Z' })
  if (!v.ok) throw new Error(v.error)
  return createJudgeCard(() => dir, { ...v.value, provenance: { paneId: 'maya', sessionId: 's', agentName: 'Maya', projectId: 'p' } as never, scope: { projectId: 'p', roots: [] } as never, now: '2026-11-26T09:00:00.000Z', ...(channel ? { answerChannel: channel } : {}) }).card
}

describe('713 · orphaned permission card', () => {
  it('stays pending and his past its deadline; every decision is refused; dismissal ends it', () => {
    const card = post('permission-hook')
    expect(orphanJudgeCard(() => dir, card.id, '2026-11-26T09:05:00.000Z', 'the agent\'s pane closed')).toBeTruthy()
    expect(expireDueJudgeCards(() => dir, '2026-12-26T00:00:00.000Z')).toEqual([])
    const now = getJudgeCard(() => dir, card.id)!
    expect([now.state, judgeAwaitsFounder(now), now.choices, approveBlocked(now)]).toEqual(['pending', true, { approve: false, reject: false, pick: [] }, ORPHANED_CARD_REFUSAL])
    for (const input of [{ choice: 'approve' }, { choice: 'reject' }, { choice: 'answer', comment: 'yes' }]) {
      expect(decideJudgeCard(() => dir, card.id, input, 'human' as never, '2026-11-26T09:06:00.000Z')).toMatchObject({ ok: false, error: ORPHANED_CARD_REFUSAL })
    }
    expect(withdrawJudgeCards(() => dir, [card.id], '2026-11-26T09:07:00.000Z', 'dismissed by the founder')).toHaveLength(1)
    expect(getJudgeCard(() => dir, card.id)!.state).toBe('expired')
  })

  it('only a permission card can be orphaned: an agent\'s own card keeps its choices', () => {
    const card = post()
    expect(orphanJudgeCard(() => dir, card.id, '2026-11-26T09:05:00.000Z', 'gone')).toBeNull()
    expect(getJudgeCard(() => dir, card.id)!.choices.approve).toBe(true)
  })
})
