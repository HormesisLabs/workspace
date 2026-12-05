/**
 * The 281 verdict's merge rules for 270 + 281 (281-on-270 v3), pinned. Written by the merge verifier (VERDICT-merge.md,
 * Finding 1), where a one-line mutation of each was shown to go RED here while the lanes' own tests stayed green.
 *  F1 — the 36-px asleep variant is derived from 270's glyph: a SUSPENDED card that last said working is variant asleep.
 *  F2 — selecting the card at a link's far end makes the owner's port hot (both ends show their port).
 *  F4 — no per-card inline layout style on the metadata or status rows (CSS variables only).
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HomeActivityMap } from '../HomeActivityMap'
import { CARD_VARIANT_H } from './card-width'

const NOW = 1_800_000_000_000
const P = { projectId: 'hw', projectName: 'HormesisWorkspace' }
const latest = { latest: { provider: 'claude' as const, toolName: 'Edit', observedAt: NOW - 30_000 }, active: [] }
const agents = [
  { ...P, paneId: 'lead', sessionId: 's-lead', tabId: 't-lead', title: 'Hormesis Workpace PM', state: 'working', group: 'Lead', activity: latest },
  { ...P, paneId: 'w1', sessionId: 's-w1', tabId: 't-w1', title: 'Grace G. — Agent', state: 'working', group: 'Lanes', activity: latest },
  { ...P, paneId: 'n1', sessionId: 's-n1', tabId: 't-n1', title: 'Uma E. — Agent', state: 'blocked', group: 'Lanes', activity: latest },
  { ...P, paneId: 's1', sessionId: 's-s1', tabId: 't-s1', title: 'Kip L. — Agent', state: 'working', availability: 'suspended', group: 'Lanes', activity: latest },
  { ...P, paneId: 'z1', sessionId: 's-z1', tabId: 't-z1', title: 'Jules D. — Agent', state: 'asleep', asleep: true, group: 'Lanes' },
]
const who = (a: typeof agents[number]) => ({ sessionId: a.sessionId, paneId: a.paneId, tabId: a.tabId, projectId: 'hw', title: a.title, cwd: '/w' })
const receipts = agents.slice(1, 3).map((a, i) => ({ id: `d${i}`, kind: 'delegation', status: 'delivered', source: who(agents[0]), target: who(a), text: `lane ${i}`, at: NOW - (i + 1) * 60_000, updatedAt: NOW - (i + 1) * 60_000, truncated: false }))

beforeEach(() => {
  localStorage.clear()
  vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

const mount = () => { render(<HomeActivityMap runs={[]} agents={agents as never} receipts={receipts as never} recent={{}} now={NOW} query="" onAgent={vi.fn()} onRun={vi.fn()} onInspect={vi.fn()} />); return screen.getByLabelText('Workspace activity map') }
const tile = (svg: Element, id: string) => svg.querySelector<SVGGElement>(`g.home-agent-tile[data-layout-key='node:${JSON.stringify(['pane', id])}']`)!

describe('270 + 281 merge rules (281 verdict F1, F2, F4)', () => {
  it('F1: a suspended card that last reported working is the moon AND the 36-px asleep variant, with no live styling or Wake', () => {
    const svg = mount(), g = tile(svg, 's1')
    expect(g.getAttribute('data-work')).toBe('asleep')
    expect(g.querySelector('.home-tile-content')?.getAttribute('data-variant')).toBe('asleep')
    expect(Number(g.getAttribute('data-world-h'))).toBe(CARD_VARIANT_H.asleep)
    expect(g.hasAttribute('data-beat')).toBe(false)
    expect(g.querySelector('.home-lod-glow')).toBeNull()
    expect(g.querySelector('[data-lod-working]')).toBeNull()
    expect(g.querySelector('.home-tile-wake')).toBeNull()
    // The archived one agrees, and a live working card is not asleep.
    expect(tile(svg, 'z1').querySelector('.home-tile-content')?.getAttribute('data-variant')).toBe('asleep')
    expect(tile(svg, 'w1').querySelector('.home-tile-content')?.getAttribute('data-variant')).not.toBe('asleep')
  })

  it("F2: selecting a link's far card makes the owner's port hot", () => {
    const svg = mount()
    const marks = () => [...svg.querySelectorAll('[data-port-mark][data-owner="lead"]')]
    expect(marks().length).toBeGreaterThan(0)
    expect(marks().some(m => m.hasAttribute('data-hot'))).toBe(false)
    fireEvent.click(tile(svg, 'w1'))
    expect(marks().some(m => m.hasAttribute('data-hot')), 'lead port hot when its peer Grace is selected').toBe(true)
  })

  it('F4: no card carries an inline style on its metadata or status row (CSS variables on the content only)', () => {
    const svg = mount()
    const rows = [...svg.querySelectorAll('.home-card-metadata, .home-tile-state')]
    expect(rows.length).toBeGreaterThan(4)
    for (const r of rows) expect(r.getAttribute('style'), r.className).toBeNull()
  })
})
