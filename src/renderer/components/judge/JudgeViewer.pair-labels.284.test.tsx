import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { JudgeArtifact, JudgeCard } from '../../../shared/judge'
import { pairSideTitle } from './judge-model'
import { JudgeViewer } from './JudgeViewer'

/**
 * 284 (founder, 1 Oct: "before and after always look reversed in the decision pane"). Nothing swapped the pictures; the TAGS
 * did: pinned to the box's corners, pulling the bar toward AFTER filled the box with Before under the AFTER tag (and the other
 * way round), and the author's side labels were dropped or replaced the side's name. Now nothing is drawn on the pictures
 * (284-r3, PM P1): the slider track's ends say BEFORE / AFTER, and every side says BEFORE / AFTER with the author's label after
 * it. The direction (pull toward AFTER, see After) and the pixels are JudgeViewer.slider-direction.284.test.tsx.
 */

const pair = (over: Partial<Extract<JudgeArtifact, { kind: 'pair' }>> = {}): JudgeArtifact => ({ kind: 'pair', label: 'Needs you', before: { source: '/r/b.png', snapshot: '/ud/judge/c284/01-before-b.png' }, after: { source: '/r/a.png', snapshot: '/ud/judge/c284/01-after-a.png' }, ...over })
const card = (over: Partial<JudgeCard> = {}): JudgeCard => ({
  id: 'c284', key: 'pair', version: 1, supersedes: null, supersededBy: null,
  title: 'Needs you rows', question: 'Approve the quieter Needs you?',
  artifacts: [pair()],
  choices: { approve: true, reject: true, pick: [] }, commentRequired: false, blocking: false, expiresAt: null, createdAt: new Date(Date.now() - 60_000).toISOString(),
  provenance: { paneId: 'p1', sessionId: 's1', tabId: 't1', agentName: 'Martin M.', provider: 'claude', group: 'Backend', projectId: 'hw', projectName: 'HormesisWorkspace', runId: null, nodeId: null, cwd: '/r', git: null },
  state: 'pending', decision: null, delivery: { state: 'none' }, viewedAt: null, audit: [], ...over,
})
const api = () => { (window as unknown as { workspace: unknown }).workspace = { judge: { viewed: vi.fn(async () => ({ card: null })), decide: vi.fn() }, readTextFile: vi.fn(async () => ({ ok: true, text: '# doc' })) } }
beforeEach(api)
afterEach(() => { cleanup(); vi.restoreAllMocks() })
const ends = () => [...document.querySelectorAll('.judge-slider-end')].map(b => b.textContent)

describe('284: a pair side always says which side it is', () => {
  it('names: BEFORE / AFTER first, the author label after it; an option pair keeps its labels', () => {
    expect(pairSideTitle('before', {})).toEqual({ word: 'Before', label: null })
    expect(pairSideTitle('after', { afterLabel: '282' })).toEqual({ word: 'After', label: '282' })
    expect(pairSideTitle('before', { beforeLabel: 'before' })).toEqual({ word: 'Before', label: null })
    expect(pairSideTitle('before', { beforeLabel: 'Release view', afterLabel: 'Hold view' }, { pick: ['Release view', 'Hold view'] })).toEqual({ word: null, label: 'Release view' })
    expect(pairSideTitle('after', { afterLabel: 'Draft', afterChoice: 'approve' })).toEqual({ word: null, label: 'Draft' })
  })

  it('the slider shows the author labels on its track ends (they used to be dropped)', () => {
    render(<JudgeViewer card={card({ artifacts: [pair({ beforeLabel: 'release256', afterLabel: '282' })] })} now={Date.now()} onClose={() => {}} onOpenCard={() => {}} />)
    expect(ends()).toEqual(['Before · release256', 'After · 282'])
    expect(within(document.querySelector('.judge-slider-end') as HTMLElement).getByText('Before')).toHaveClass('judge-side-word')
  })

  it('side by side: Before on the left says BEFORE, After on the right says AFTER, even with author labels', () => {
    render(<JudgeViewer card={card({ artifacts: [pair({ format: 'document', beforeLabel: 'release255', afterLabel: '260b', before: { source: '/r/b.md', snapshot: '/ud/b.md' }, after: { source: '/r/a.png', snapshot: '/ud/a.png' } })] })} now={Date.now()} onClose={() => {}} onOpenCard={() => {}} />)
    const heads = [...document.querySelectorAll('.jd-doc')].map(d => [(d as HTMLElement).dataset.side, d.querySelector('.jd-doc-head')?.textContent])
    expect(heads).toEqual([['before', 'Before · release255'], ['after', 'After · 260b']])
    expect(screen.getByAltText('After · 260b')).toBeInTheDocument()
  })

  it('nothing is written on the pictures at any position: the names are on the track only, BEFORE first (PM P1)', () => {
    render(<JudgeViewer card={card({ artifacts: [pair({ beforeLabel: 'release256', afterLabel: '282' })] })} now={Date.now()} onClose={() => {}} onOpenCard={() => {}} />)
    const slider = screen.getByRole('slider', { name: /Before \/ after position/ })
    for (const value of ['100', '50', '0']) {
      fireEvent.change(slider, { target: { value } })
      const box = document.querySelector('.judge-slider') as HTMLElement
      expect(box.textContent, `text on the pictures at ${value}`).toBe('')
      expect(box.querySelector('.judge-slider-tag')).toBeNull()
      expect(ends()).toEqual(['Before · release256', 'After · 282'])
    }
  })
})
