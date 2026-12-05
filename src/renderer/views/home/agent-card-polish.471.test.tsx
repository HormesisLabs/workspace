import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { HomeActivityMap } from '../HomeActivityMap'
import { cardVariantH, cardWidth } from './card-width'
import { cardRole, nameRowFit } from './card-name-row'
import { CARD_PX, cardRows, rowsPx } from './card-layout'
import { cardEdgeBox } from './card-edge-box'
import { CardName } from './CardName'
import { appCss, chromiumBinary, inChromium } from './chromium-page.testutil'

beforeEach(() => {
  localStorage.clear()
  vi.stubGlobal('PointerEvent', MouseEvent)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

it('471: the name line contains only the person', () => {
  for (const title of ['Ravi B. (2) — Agent', 'Mila C. — Codex reviewer: 448 study', 'Lena T. — Lead']) {
    const r = render(<CardName title={title} />)
    expect(r.container.textContent).toBe(title.split(' — ')[0])
    r.unmount()
  }
})

it.skipIf(!chromiumBinary)('471: the isolated chip stays inside the bottom content inset at 1512', async () => {
  const now = 1_800_000_000_000
  const agents = [{ paneId: 'ravi', sessionId: 'ravi', tabId: 'ravi', title: 'Ravi B. (2) — Agent', projectId: 'p', projectName: 'HormesisWorkspace', group: 'Frontend', state: 'idle', lastOutputAt: now - 3_600_000,
    isolation: { mode: 'tree', tree: '/t', branch: 'hw/471-polish', baseBranch: 'main', baseSha: 'a'.repeat(40), main: '/repo', at: now } }]
  const r = render(<HomeActivityMap runs={[]} agents={agents as never} receipts={[]} recent={{}} now={now} query="" onAgent={vi.fn()} onRun={vi.fn()} onInspect={vi.fn()} />)
  const html = r.container.innerHTML, css = await appCss(html)
  const [g] = inChromium<{ gap: number; insideContent: boolean; idleStroke: string }>([{ html, css, width: 1512 }], `
    await page.setContent('<html data-theme="dark"><style>'+input.css+'</style><div class="hormesis-home">'+input.html+'</div></html>')
    return page.evaluate(() => {
      const chip = document.querySelector('.home-lane-chip'), tile = chip.closest('.home-agent-tile')
      const surface = tile.querySelector('.home-worker-surface'), card = surface.getBoundingClientRect(), c = chip.getBoundingClientRect()
      const scale = card.height / Number(surface.getAttribute('height'))
      return { gap: (card.bottom-c.bottom)/scale, insideContent: !!chip.closest('.home-tile-content'), idleStroke: getComputedStyle(tile.querySelector('.home-glyph[data-work="idle"]')).stroke }
    })`)
  expect(g.gap).toBeGreaterThanOrEqual(7.9)
  expect(g.insideContent).toBe(true)
  expect(g.idleStroke).not.toBe('none')
}, 120_000)

it('471 A: real roles are faint labels; allocator Agent, Lead and task notes are absent', () => {
  expect(cardRole('Ravi B. — Agent', false)).toBeNull()
  expect(cardRole('Lena T. — Lead', true)).toBeNull()
  expect(cardRole('Mila C. — Codex reviewer: 448 study', false)).toBe('reviewer')
  expect(nameRowFit('Mila C. — Reviewer', 204, 1, 'Reviewer', false, 12).shown.has('role')).toBe(true)
  expect(nameRowFit('Alexandra Margaret — Creative director', 204, 1, 'Creative director', true, 34).shown.has('role')).toBe(false)
  expect(cardWidth('Mila C. — ' + 'long role '.repeat(20), false)).toBe(cardWidth('Mila C.', false))
})

it('471 PM ruling: quiet with a real subject and chip is 96; neither row is shed', () => {
  const budget = { tileScreen: 1, prominent: false, selected: false, subject: true, laneChip: true, contentPx: 96 - 18 }
  const rows = cardRows(budget)
  expect(cardVariantH('quiet', true, true)).toBe(96)
  expect(cardVariantH('quiet', true, false)).toBe(76)
  expect(cardVariantH('quiet', false, false)).toBe(64)
  expect(rows).toMatchObject({ subject: 'line', status: 'line', lane: 'row' })
  expect(rowsPx(budget, rows) - rowsPx(budget, { ...rows, lane: 'none' })).toBe(CARD_PX.laneChip + CARD_PX.gap)
  expect(cardRows({ ...budget, contentPx: 60 })).toMatchObject({ subject: 'line', lane: 'none' })
})

// the agent's stills review: a lead without a subject/chip carries only its three rows.
it('471: bare lead height is its metadata, name and state rows plus seams and insets', () => {
  expect(cardVariantH('lead', false, false)).toBe(10 + 22 + 4 + 18 + 4 + 18 + 8)
  expect(cardVariantH('lead', false, true)).toBe(104)
  expect(cardVariantH('lead', true, false)).toBe(102)
  expect(cardVariantH('lead', true, true)).toBe(122)
})

it('471: connector halo clears the bottom chip at every map zoom', () => {
  for (const zoom of [.4, .8, 1, 1.5, 2]) for (const scale of [.45, 1]) {
    const card = { left: 0, top: 0, right: 224 * scale, bottom: 96 * scale }
    const edge = cardEdgeBox(card, true, zoom, scale, 11)
    const chipBottom = card.bottom - 8 * scale
    expect((edge.bottom - chipBottom) * zoom - 11).toBeGreaterThanOrEqual(1.99)
    expect(cardEdgeBox(card, false, zoom, scale, 11)).toEqual(card)
  }
})
