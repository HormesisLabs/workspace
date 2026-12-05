import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { normalizeJudgeRequest, type JudgeCard } from '../../../shared/judge'
import { JudgeViewer } from './JudgeViewer'
import { cardHeadline } from './judge-deck-model'

/**
 * 234 · the founder's "Rotate the agent" card (founder.png, release210): "No picture attached" over a card that carried its
 * explanation as inline markdown; picks AND Approve/Reject (three ways to say one thing, two of them on ↵); a headline cut
 * at the initial "M." with the account's profile name as a second line.
 */
const ROTATE = 'Rotate: hand-off note → fresh session, same name/role', LEAVE = 'Leave: keep context'
const QUESTION = 'Nora F. is over its context cap: ~412k/turn · compacted 2× · rotate with its hand-off note?'
const md = { kind: 'markdown', label: 'Over the threshold', source: 'inline', snapshot: '/ud/judge/r1/01-inline.md' } as const
/** Choices exactly as main stores them (the real normalization). */
const choices = (raw: unknown) => {
  const v = normalizeJudgeRequest({ title: 't', question: 'q', artifacts: [{ kind: 'markdown', text: 'x' }], choices: raw })
  if (!v.ok) throw new Error(v.error)
  return v.value.choices
}
const card = (over: Partial<JudgeCard> = {}): JudgeCard => ({
  id: 'r1', key: 'context-caps:rotate:acct', version: 35, supersedes: null, supersededBy: null,
  title: QUESTION, question: QUESTION, artifacts: [md as never],
  choices: choices({ pick: [ROTATE, LEAVE], defaultPick: LEAVE }), commentRequired: false, blocking: false, expiresAt: null, createdAt: new Date(Date.now() - 9_000).toISOString(),
  provenance: { paneId: null, sessionId: null, tabId: null, agentName: 'Workspace · context caps · alexmo@mail.test', provider: null, group: null, projectId: null, projectName: null, runId: null, nodeId: null, cwd: null, git: null },
  state: 'pending', decision: null, delivery: { state: 'none' }, viewedAt: null, audit: [], ...over,
} as JudgeCard)

let decide: ReturnType<typeof vi.fn>
beforeEach(() => {
  decide = vi.fn(async () => ({ ok: true as const, card: card({ state: 'picked' }) }))
  ;(window as unknown as { workspace: unknown }).workspace = {
    readTextFile: vi.fn(async () => ({ ok: true, text: '**Default Claude** is at **watch**.\n\n- **Nora F.** · ~412k/turn · over its 350k cap', size: 10 })),
    judge: { decide, viewed: vi.fn(async () => ({ card: null })) },
  }
})
const view = (c: JudgeCard) => render(<JudgeViewer card={c} now={Date.now()} onClose={() => {}} onOpenCard={() => {}} />)

describe('234 · pick cards are pick-only', () => {
  it('N1 · a card that offers picks and does not ask for Approve/Reject gets neither (the lane rule, now enforced)', () => {
    expect(choices({ pick: ['A', 'B'] })).toMatchObject({ approve: false, reject: false, pick: ['A', 'B'] })
    // Asking explicitly still works, and a plain approve card is untouched.
    expect(choices({ pick: ['A', 'B'], reject: true })).toMatchObject({ approve: false, reject: true })
    expect(choices({ approve: true, reject: true })).toMatchObject({ approve: true, reject: true, pick: [] })
    expect(choices({})).toMatchObject({ approve: true, reject: true })
  })

  it('V1 · the rotation card shows its two picks and nothing else; 1 / 2 pick, ↵ takes the default (one ↵ on screen)', () => {
    view(card())
    const foot = screen.getByRole('dialog').querySelector('.jd-foot') as HTMLElement
    expect(within(foot).queryByRole('button', { name: 'Approve' })).toBeNull()
    expect(within(foot).queryByRole('button', { name: /Reject/ })).toBeNull()
    expect(within(foot).getAllByRole('button', { name: /Rotate|Leave/ }).map(b => b.getAttribute('aria-label'))).toEqual([ROTATE, LEAVE])
    expect([...foot.querySelectorAll('kbd')].filter(k => k.textContent === '↵')).toHaveLength(1)
    fireEvent.keyDown(screen.getByRole('dialog'), { key: '1' })
    expect(decide).toHaveBeenLastCalledWith(expect.objectContaining({ choice: 'pick', pick: ROTATE }))
  })

  it('V2 · a card that DOES offer Approve beside picks shows ↵ only on Approve (that is what ↵ does)', () => {
    view(card({ choices: choices({ pick: [ROTATE, LEAVE], defaultPick: LEAVE, approve: true }) }))
    const foot = screen.getByRole('dialog').querySelector('.jd-foot') as HTMLElement
    const enters = [...foot.querySelectorAll('kbd')].filter(k => k.textContent === '↵')
    expect(enters).toHaveLength(1)
    expect(enters[0].closest('button')?.getAttribute('aria-label')).toBe('Approve')
  })
})

describe('234 · never a placeholder', () => {
  it('V3 · inline markdown is shown in the media area (the founder\'s 210 lacked this; 226 added it — pinned)', async () => {
    view(card())
    await waitFor(() => expect(screen.getByRole('dialog').querySelector('.jd-media .jd-inline-text')?.textContent).toMatch(/over its 350k cap/))
    expect(screen.queryByText('No picture attached')).toBeNull()
  })

  it('V4 · a card with no picture and no text: no placeholder — the media area is not there at all', () => {
    view(card({ artifacts: [], choices: choices({ approve: true, reject: true }) }))
    expect(screen.queryByText('No picture attached')).toBeNull()
    expect(screen.getByRole('dialog').querySelector('.jd-media')).toBeNull()
  })
})

describe('234 · the headline', () => {
  it('H1 · the rotation card reads as one line: the question whole, no second line', () => {
    expect(cardHeadline(card())).toEqual({ headline: QUESTION, why: null })
  })

  it('H2 · an initial ("Nora F.") does not end the sentence', () => {
    expect(cardHeadline({ title: 'x', question: 'Rotate Nora F. at their next boundary, or leave them?' }).headline).toBe('Rotate Nora F. at their next boundary, or leave them?')
    // A real sentence end still splits.
    expect(cardHeadline({ title: '', question: 'Ship the build now. It passed every gate.' })).toEqual({ headline: 'Ship the build now.', why: 'It passed every gate.' })
  })
})
