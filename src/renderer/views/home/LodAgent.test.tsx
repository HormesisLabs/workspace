import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { STOP_FAR, STOP_MID, STOP_NEAR, type LodPlace } from '../../lib/home-lod'
import { LodAgent } from './LodAgent'
import { LodGroupChip } from './LodGroupChip'

const glyph = (x: number, y: number, r: number) => <circle data-glyph cx={x} cy={y} r={r} />
const card = <text>CARD BODY</text>
const STATE_WORDS = /\b(working|idle|needs approval|needs you|starting|waiting|active|unconfirmed)\b/i

function renderAgent(place: LodPlace | undefined, stop: 0 | 1 | 2 | 3, extra: Partial<Parameters<typeof LodAgent>[0]> = {}) {
  return render(<svg><LodAgent id="a" cx={100} cy={100} cardW={224} cardH={88} place={place} stop={stop} zoom={stop === STOP_NEAR ? 1 : 0.3} relevance={0.85} delayMs={0} title="Hormesis Workspace PM" working glyph={glyph} {...extra}>{card}</LodAgent></svg>)
}
const shownText = (c: HTMLElement) => [...c.querySelectorAll('.home-lod-rep[data-shown="true"] text')].map((t) => t.textContent ?? '').join(' | ')

describe('LodAgent (render)', () => {
  it('Near draws the saved card only, untransformed', () => {
    const { container } = renderAgent(undefined, STOP_NEAR)
    expect(container.querySelector('.home-lod-card')?.getAttribute('data-shown')).toBe('true')
    expect(container.querySelector('.home-lod-chip')).toBeNull()
    expect((container.querySelector('.home-lod-move') as SVGGElement).style.transform).toBe('translate(0px, 0px)')
  })

  it('a chip or label shows a word-boundary name and no state words (state is the glyph)', () => {
    for (const [rep, stop] of [['chip', STOP_MID], ['label', STOP_FAR]] as const) {
      const { container, unmount } = renderAgent({ x: 140, y: 90, rep }, stop)
      const text = shownText(container)
      expect(text).not.toMatch(STATE_WORDS)
      expect(text).not.toContain('…')
      expect(container.querySelector(`.home-lod-${rep}[data-shown="true"] [data-glyph]`)).not.toBeNull()
      expect((container.querySelector('.home-lod-move') as SVGGElement).style.transform).toBe('translate(40px, -10px)')
      unmount()
    }
  })

  it('a massed idle group draws one count glyph, at its anchor only', () => {
    const mass = { anchor: 'a', count: 112 }
    const anchor = renderAgent({ x: 100, y: 100, rep: 'mass', mass }, STOP_FAR)
    expect(anchor.container.querySelectorAll('.home-lod-mass').length).toBe(1)
    expect(anchor.container.querySelector('.home-lod-mass [role="img"]')?.getAttribute('aria-label')).toBe('112 idle')
    anchor.unmount()
    const follower = renderAgent({ x: 100, y: 100, rep: 'mass', mass }, STOP_FAR, { id: 'b' })
    expect(follower.container.querySelectorAll('.home-lod-mass').length).toBe(0)
  })
})

describe('LodGroupChip (render)', () => {
  it('name plus icon counts: no prose; a long name ends with an ellipsis (never initials) and is whole on hover', () => {
    const { container } = render(<svg><LodGroupChip x={0} y={0} zoom={0.3} stop={STOP_FAR} title="Launch: licensing review" working={2} idle={50} glyph={(w, x, y, r) => <circle data-work={w} cx={x} cy={y} r={r} />} /></svg>)
    const text = [...container.querySelectorAll('text')].map((t) => t.textContent).join(' ')
    expect(text).not.toMatch(STATE_WORDS)
    expect(container.querySelector('text')!.textContent).toBe('Launch: licensing rev…')
    expect(container.querySelector('title')!.textContent).toBe('Launch: licensing review')
    expect(container.querySelectorAll('[data-work="working"]').length).toBe(1)
    expect(container.querySelector('[role="img"]')?.getAttribute('aria-label')).toBe('Launch: licensing review: 2 working, 50 idle')
  })
})

describe('191 working glow covers the painted card', () => {
  // Measured on 190 (live-1215, Near): a working lead painted 258×136 (104 base + 32 detail reserve) under a 270×116
  // glow, so the card read two-tone with a seam 20 px above its bottom edge. 209 (K13): the card is painted at its class
  // box at every stop (the reserve is layout spacing), so the glow is the class box, 6 px outside every edge.
  it('at Near the glow spans the class box, 6 px outside every edge', () => {
    const { container } = renderAgent(undefined, STOP_NEAR, { cardW: 258, cardH: 104 })
    const r = container.querySelector('.home-lod-glow rect')!
    expect(+r.getAttribute('y')!).toBe(-52 - 6)
    expect(+r.getAttribute('height')!).toBe(104 + 12)
  })
  it('at a packed stop the glow is the scaled class box', () => {
    const { container } = renderAgent({ x: 100, y: 100, rep: 'card', wpx: 224 * 0.3, wPx: 224 * 0.3, hPx: 88 * 0.3 }, STOP_MID)
    const r = container.querySelector('.home-lod-glow rect')!
    const s = container.querySelector('.home-lod-card > g')!.getAttribute('transform')!.match(/scale\(([\d.]+)\)/)![1]
    expect(+r.getAttribute('height')!).toBeCloseTo(88 * +s + 12, 6)
  })
})

describe('K14: data-lod-rep reports what is drawn', () => {
  it('a card squeezed by group-resize compression reports chip / dot, a plain card reports card, and a small rep is never renamed', () => {
    const rep = (c: HTMLElement) => c.querySelector('.home-lod-agent')!.getAttribute('data-lod-rep')
    for (const [squeezed, want] of [[undefined, 'card'], ['chip', 'chip'], ['dot', 'dot']] as const) {
      const { container, unmount } = renderAgent(undefined, STOP_NEAR, { squeezed })
      expect(rep(container), String(squeezed)).toBe(want)
      unmount()
    }
    const { container } = renderAgent({ x: 140, y: 90, rep: 'label' }, STOP_FAR, { squeezed: 'dot' })
    expect(rep(container)).toBe('label')
  })
})
