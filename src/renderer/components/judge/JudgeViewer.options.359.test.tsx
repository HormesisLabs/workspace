import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { normalizeJudgeRequest, type JudgeArtifact, type JudgeCard } from '../../../shared/judge'
import { JudgeViewer } from './JudgeViewer'
import { compareScale } from './judge-model'

/**
 * 359 (founder, 7 Oct: "they'll show me 5 images and ask option a b c, hard to track which is which"): an option card shows
 * one tile per option, its own picture with the letter and label printed ON it and its pick under it; Context apart;
 * compare mode side by side at one scale. A card with plain string picks renders exactly as before.
 */

const LABELS = ['Two columns', 'Dense grid', 'Cards with headers', 'One column']
const shot = (n: number, label?: string): JudgeArtifact => ({ kind: 'image', source: `/r/layout-${n}.png`, snapshot: `/ud/judge/o1/0${n}.png`, ...(label ? { label } : {}) })
/** Choices exactly as main stores them (the real normalization), with the card's artifacts. */
const posted = (artifacts: unknown[], choices: unknown) => {
  const v = normalizeJudgeRequest({ title: 'Home layout', artifacts, choices })
  if (!v.ok) throw new Error(v.error)
  return v.value
}
const base = (over: Partial<JudgeCard>): JudgeCard => ({
  id: 'o1', key: 'home-layout', version: 1, supersedes: null, supersededBy: null,
  title: 'Home layout', question: 'Which home layout ships?', artifacts: [], choices: { approve: false, reject: false, pick: [] },
  commentRequired: false, blocking: false, expiresAt: null, createdAt: new Date(Date.now() - 60_000).toISOString(),
  provenance: { paneId: 'p1', sessionId: 's1', tabId: 't1', agentName: 'Ada F.', provider: 'claude', group: 'Frontend', projectId: 'hw', projectName: 'Workspace', runId: null, nodeId: null, cwd: '/r', git: null },
  state: 'pending', decision: null, delivery: { state: 'none' }, viewedAt: null, audit: [], ...over,
})
/** Four layouts, bound in a different order than posted (C's picture is artifact 0), plus one Context screenshot. */
const optionCard = (over: Partial<JudgeCard> = {}) => {
  const v = posted([1, 2, 3, 4, 5].map(n => ({ kind: 'image', path: `/r/layout-${n}.png` })), {
    pick: [
      { label: LABELS[0], artifact: 1, note: 'More room per card' },
      { label: LABELS[1], artifact: 2 },
      { label: LABELS[2], artifact: 0, recommended: true },
      { label: LABELS[3], artifact: 3 },
    ],
  })
  return base({ artifacts: [shot(1), shot(2), shot(3), shot(4), shot(5, 'Today')], choices: v.choices, ...over })
}

let decide: ReturnType<typeof vi.fn>
beforeEach(() => {
  decide = vi.fn(async () => ({ ok: true as const, card: optionCard({ state: 'picked' }) }))
  ;(window as unknown as { workspace: unknown }).workspace = {
    readTextFile: vi.fn(async () => ({ ok: true, text: 'x', size: 1 })),
    judge: { decide, viewed: vi.fn(async () => ({ card: null })) },
  }
})
const view = (c: JudgeCard, size?: 'large') => render(<JudgeViewer card={c} now={Date.now()} size={size} onClose={() => {}} onOpenCard={() => {}} />)
const tiles = () => [...document.querySelectorAll('.jd-options > .jd-opt')] as HTMLElement[]

describe('359 · option tiles', () => {
  it('one tile per option, in pick order: ITS picture, the letter and label printed on the picture, its pick button on the tile', () => {
    view(optionCard())
    expect(tiles()).toHaveLength(4)
    const pictures = ['/ud/judge/o1/02.png', '/ud/judge/o1/03.png', '/ud/judge/o1/01.png', '/ud/judge/o1/04.png']
    tiles().forEach((t, i) => {
      const letter = 'ABCD'[i]
      const pic = t.querySelector('.jd-opt-pic') as HTMLElement
      // the picture IS the option's own artifact
      expect(pic.querySelector('img')).toHaveAttribute('src', `hw-file://local${pictures[i]}`)
      expect(pic.querySelector('img')).toHaveAttribute('alt', `${letter}: ${LABELS[i]}`)
      // the letter and the label are printed ON the picture (inside its box), not in a list somewhere else
      const tag = pic.querySelector('.jd-opt-tag') as HTMLElement
      expect(tag.querySelector('.jd-opt-letter')).toHaveTextContent(letter)
      expect(tag.querySelector('.jd-opt-name')).toHaveTextContent(LABELS[i])
      // 359-r2 (founder: "pick under image"): the pick is DIRECTLY under its picture, with the label on it
      const pick = within(t).getByRole('button', { name: LABELS[i] })
      expect(pick).toHaveTextContent(`Pick ${letter} · ${LABELS[i]}`)
      expect(pic.nextElementSibling).toBe(pick)
      // and the picture says it opens large
      expect(pic.querySelector('.jd-opt-zoom')).not.toBeNull()
    })
    // the footer no longer repeats the picks away from their pictures
    const foot = document.querySelector('.jd-foot') as HTMLElement
    expect(within(foot).queryByRole('button', { name: LABELS[0] })).toBeNull()
    expect(within(foot).getByRole('textbox', { name: 'Answer or note' })).toBeInTheDocument()
    // the old strip of unlabelled thumbnails is gone
    expect(document.querySelector('.jd-strip')).toBeNull()
  })

  it('the recommendation is marked on its tile and takes ↵; its note shows under the picture', async () => {
    view(optionCard())
    const [a, , c] = tiles()
    expect(c).toHaveAttribute('data-recommended')
    expect(within(c).getByText('Recommended')).toBeInTheDocument()
    expect(within(c).getByRole('button', { name: LABELS[2] })).toHaveTextContent('↵')
    expect(within(a).getByText('More room per card')).toHaveClass('jd-opt-note')
    await act(async () => { fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Enter' }) })
    expect(decide).toHaveBeenLastCalledWith(expect.objectContaining({ choice: 'pick', pick: LABELS[2] }))
  })

  it('a tile\'s pick and the number keys decide by the label; the chosen tile is marked, the rest fade', async () => {
    view(optionCard())
    await act(async () => { fireEvent.click(within(tiles()[1]).getByRole('button', { name: LABELS[1] })) })
    expect(decide).toHaveBeenLastCalledWith(expect.objectContaining({ choice: 'pick', pick: LABELS[1] }))
    expect(tiles()[1]).toHaveAttribute('data-chosen')
    expect(tiles()[0]).toHaveAttribute('data-faded')
  })

  it('a picture no option takes renders apart, labelled Context', () => {
    view(optionCard())
    const ctx = screen.getByRole('group', { name: 'Context' })
    expect(ctx).toHaveTextContent('Context')
    expect(within(ctx).getByRole('button', { name: 'Context: Today' }).querySelector('img')).toHaveAttribute('src', 'hw-file://local/ud/judge/o1/05.png')
    // Context is never inside an option tile
    expect(tiles().some(t => t.innerHTML.includes('05.png'))).toBe(false)
  })

  it('clicking a picture zooms it (343\'s viewer) and the zoomed picture still says which option it is', () => {
    view(optionCard())
    fireEvent.click(screen.getByRole('button', { name: `Enlarge B: ${LABELS[1]}` }))
    const zoom = screen.getByRole('dialog', { name: 'Zoomed picture' })
    expect(zoom.querySelector('.jd-zoom-stage img')).toHaveAttribute('src', 'hw-file://local/ud/judge/o1/03.png')
    expect(zoom.querySelector('.jd-zoom-tag')).toHaveTextContent(`B${LABELS[1]}`)
    // 343's bar is there (zoom levels, Preview)
    expect(within(zoom).getByRole('button', { name: /Open in Preview/ })).toBeInTheDocument()
    fireEvent.keyDown(screen.getAllByRole('dialog')[0], { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'Zoomed picture' })).toBeNull()
    // a Context picture zooms too, tagged Context
    fireEvent.click(screen.getByRole('button', { name: 'Context: Today' }))
    expect(screen.getByRole('dialog', { name: 'Zoomed picture' }).querySelector('.jd-zoom-tag')).toHaveTextContent('Context')
  })

  it('359-r2: the opened picture keeps its option\'s Pick (decide while zoomed); a pick there lands back on the card', async () => {
    view(optionCard())
    fireEvent.click(screen.getByRole('button', { name: `Enlarge D: ${LABELS[3]}` }))
    const zoom = screen.getByRole('dialog', { name: 'Zoomed picture' })
    const pick = within(zoom.querySelector('.jd-zoom-pick') as HTMLElement).getByRole('button', { name: LABELS[3] })
    expect(pick).toHaveTextContent(`Pick D · ${LABELS[3]}`)
    // the opened view still pans and zooms (343's bar), and the tag says which option it is
    expect(within(zoom).getByRole('button', { name: 'Zoom in' })).toBeInTheDocument()
    expect(zoom.querySelector('.jd-zoom-tag')).toHaveTextContent(`D${LABELS[3]}`)
    await act(async () => { fireEvent.click(pick) })
    expect(decide).toHaveBeenLastCalledWith(expect.objectContaining({ choice: 'pick', pick: LABELS[3] }))
    expect(screen.queryByRole('dialog', { name: 'Zoomed picture' })).toBeNull()
    expect(screen.getByRole('status')).toHaveTextContent(`Picked ${LABELS[3]}`)
    expect(tiles()[3]).toHaveAttribute('data-chosen')
  })

  it('a Context picture opens large with no Pick (it is not an option)', () => {
    view(optionCard())
    fireEvent.click(screen.getByRole('button', { name: 'Context: Today' }))
    expect(screen.getByRole('dialog', { name: 'Zoomed picture' }).querySelector('.jd-zoom-pick')).toBeNull()
  })

  it('an option with no picture on purpose gets a tile that says so, still with its letter and label', () => {
    const v = posted([{ kind: 'image', path: '/r/a.png' }, { kind: 'image', path: '/r/b.png' }], { pick: [{ label: 'Two columns', artifact: 0 }, { label: 'Dense grid', artifact: 1 }, { label: "Keep today's", artifact: null }] })
    view(base({ artifacts: [shot(1), shot(2)], choices: v.choices }))
    const c = tiles()[2]
    expect(within(c).getByText('No picture')).toBeInTheDocument()
    expect(c.querySelector('.jd-opt-tag')).toHaveTextContent("CKeep today's")
    expect(within(c).getByRole('button', { name: "Keep today's" })).toHaveTextContent('Pick C')
  })
})

describe('359 · compare mode', () => {
  const natural = (img: HTMLImageElement, w: number, h: number) => {
    Object.defineProperty(img, 'naturalWidth', { configurable: true, value: w })
    Object.defineProperty(img, 'naturalHeight', { configurable: true, value: h })
    fireEvent.load(img)
  }

  it('C (or Compare) shows all 4 options side by side at ONE scale, labels always on the pictures, picks under them', async () => {
    // the row is 1000 × 600: four cells of (1000 - 3 × 16) / 4 = 238 px
    const cw = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) { return this.classList.contains('jd-compare-row') ? 1000 : 0 })
    const ch = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) { return this.classList.contains('jd-compare-row') ? 600 : 0 })
    try {
      view(optionCard())
      fireEvent.keyDown(screen.getByRole('dialog'), { key: 'c' })
      const cmp = screen.getByRole('dialog', { name: 'Compare the options' })
      const pics = [...cmp.querySelectorAll('.jd-compare-pic')] as HTMLElement[]
      expect(pics).toHaveLength(4)
      pics.forEach((p, i) => {
        expect(p.querySelector('.jd-opt-letter')).toHaveTextContent('ABCD'[i])
        expect(p.querySelector('.jd-opt-name')).toHaveTextContent(LABELS[i])
      })
      // pictures of different sizes: one scale for all — the one that fits the widest (1904 px into 238 → 12.5 %)
      const sizes = [[952, 600], [1904, 1200], [476, 300], [952, 1800]]
      pics.forEach((p, i) => natural(p.querySelector('img')!, sizes[i][0], sizes[i][1]))
      const drawn = pics.map(p => [parseInt(p.style.width), parseInt(p.style.height)])
      expect(drawn).toEqual([[119, 75], [238, 150], [60, 38], [119, 225]])
      expect(cmp).toHaveTextContent('Compare · 4 options at the same scale (13 %)')
      // the picks are there, one per option, in order
      expect(within(cmp.querySelector('.jd-compare-picks') as HTMLElement).getAllByRole('button').map(b => b.getAttribute('aria-label'))).toEqual(LABELS)
      // Esc leaves compare first, the card stays
      fireEvent.keyDown(screen.getAllByRole('dialog')[0], { key: 'Escape' })
      expect(screen.queryByRole('dialog', { name: 'Compare the options' })).toBeNull()
      expect(screen.getByRole('dialog', { name: /Which home layout ships/ })).toBeInTheDocument()
      // the Compare button opens it too
      fireEvent.click(screen.getByRole('button', { name: /Side by side/ }))
      expect(screen.getByRole('dialog', { name: 'Compare the options' })).toBeInTheDocument()
    } finally {
      cw.mockRestore(); ch.mockRestore()
    }
  })

  it('a pick in compare decides that option', async () => {
    view(optionCard())
    fireEvent.click(screen.getByRole('button', { name: /Side by side/ }))
    const cmp = screen.getByRole('dialog', { name: 'Compare the options' })
    await act(async () => { fireEvent.click(within(cmp).getByRole('button', { name: LABELS[3] })) })
    expect(decide).toHaveBeenLastCalledWith(expect.objectContaining({ choice: 'pick', pick: LABELS[3] }))
  })
})

describe('359 · cards before 359 are unchanged', () => {
  it('plain string picks with one picture: the picture as before, the picks as footer buttons, no tiles, no Compare', () => {
    const v = posted([{ kind: 'image', path: '/r/a.png' }], { pick: ['Ship', 'Hold'] })
    view(base({ artifacts: [shot(1)], choices: v.choices }))
    expect(document.querySelector('.jd-options')).toBeNull()
    expect(screen.queryByRole('button', { name: /Side by side/ })).toBeNull()
    const foot = document.querySelector('.jd-foot') as HTMLElement
    expect(within(foot).getAllByRole('button', { name: /Ship|Hold/ }).map(b => b.textContent)).toEqual(['Ship1', 'Hold2'])
    expect(document.querySelector('.jd-picture img')).toHaveAttribute('src', 'hw-file://local/ud/judge/o1/01.png')
    // C does nothing on such a card
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'c' })
    expect(screen.queryByRole('dialog', { name: 'Compare the options' })).toBeNull()
  })

  it('a stored card with several pictures and plain picks (posted before 359) still renders the old way', () => {
    view(base({ artifacts: [shot(1), shot(2)], choices: { approve: false, reject: false, pick: ['A', 'B'] } }))
    expect(document.querySelector('.jd-options')).toBeNull()
    expect(document.querySelectorAll('.jd-strip .jd-thumb')).toHaveLength(2)
    expect(within(document.querySelector('.jd-foot') as HTMLElement).getByRole('button', { name: 'A' })).toBeInTheDocument()
  })
})

describe('359: compareScale (compare mode draws every option at one scale)', () => {
  it('the largest scale at which every picture fits its cell, never above 100 %', () => {
    expect(compareScale({ w: 300, h: 400 }, [{ w: 600, h: 400 }, { w: 300, h: 800 }])).toBe(0.5)
    expect(compareScale({ w: 1000, h: 1000 }, [{ w: 200, h: 100 }])).toBe(1)
  })
  it('null until the cell and every picture have a size', () => {
    expect(compareScale({ w: 0, h: 400 }, [{ w: 1, h: 1 }])).toBeNull()
    expect(compareScale({ w: 300, h: 400 }, [{ w: 600, h: 400 }, undefined])).toBeNull()
    expect(compareScale({ w: 300, h: 400 }, [])).toBeNull()
  })
})
