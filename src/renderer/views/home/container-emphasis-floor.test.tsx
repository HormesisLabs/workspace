/** 193 (card rules S1, R1): selecting a container emphasises its members; a container's resize floor is its contents
 *  plus padding, never where the arrange spread them. Founder 24 Sep: a selected Leads band dimmed its own two leads,
 *  and would not shrink past the 164 px inset the tree's lead spread gave its first card. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HomeActivityMap } from '../HomeActivityMap'
import { HOME_LAYOUT_KEY, arrangeHome, headerLayoutKey } from '../home-layout'
import { compressBounds, homeCompress, homeContainerBox, homeLayoutTree, reflowHomeContainer, resetHomeLayout } from '../home-layout-engine'
import { legacyLeadsBand } from './legacy-leads-band.fixture'
import { homeContainers } from '../home-containers'
import { GROUP_HUG_MIN_RIGHT, contentBox } from '../home-traffic'
import { TREE_GAPS } from '../home-tree-metrics'
import { agent as fleetAgent, rawModel, scene } from '../home-layout-invariants.fixtures'

const svg = () => screen.getByLabelText('Workspace activity map')
const keyed = (sel: string, attr: string, key: string) => [...svg().querySelectorAll(sel)].find(e => e.getAttribute(attr) === key)!
beforeEach(() => { vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} }); vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null); localStorage.clear() })
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('S1: selecting a container emphasises its members', () => {
  const a = (paneId: string, group: string, projectId = 'hw') => ({ paneId, sessionId: `s-${paneId}`, title: paneId, state: 'working', projectId, projectName: projectId === 'hw' ? 'HormesisWorkspace' : 'Other', group })
  const agents = [a('hw-lead', 'Lead'), a('pm-lead', 'Lead'), a('sam', 'Backend'), a('kip', 'Backend'), a('ola', 'Docs', 'other'), a('eve', 'Docs', 'other')]
  const props = { runs: [] as never, agents: agents as never, receipts: [], query: '', now: Date.now(), onAgent: vi.fn(), onRun: vi.fn(), onInspect: vi.fn() }
  const dim = () => Object.fromEntries([...svg().querySelectorAll('[data-home-agent]')].map(e => [e.getAttribute('data-layout-key')!.replace(/^node:\["pane","|"\]$/g, ''), e.getAttribute('data-selection-dim')]))
  const select = (key: string) => fireEvent.click(keyed('[data-home-move]', 'data-home-move', key))

  it.each([
    ['the Leads band', headerLayoutKey('group', 'hw::@leadership'), ['hw-lead', 'pm-lead'], ['sam', 'kip', 'ola', 'eve']],
    ['a plain group', headerLayoutKey('group', 'hw::Backend'), ['sam', 'kip'], ['hw-lead', 'pm-lead', 'ola', 'eve']],
    ['a project (members at depth 2)', headerLayoutKey('project', 'hw'), ['hw-lead', 'pm-lead', 'sam', 'kip'], ['ola', 'eve']],
  ])('%s: its members stay undimmed; only cards outside it dim', (_name, key, inside, outside) => {
    render(<HomeActivityMap {...props} />)
    select(key)
    const state = dim()
    for (const k of inside) expect(state[k], `${k} is inside the selected container`).not.toBe('true')
    // Non-vacuous: the selection does dim — just not what it contains.
    for (const k of outside) expect(state[k], `${k} is outside the selected container`).toBe('true')
  })
})

describe('R1: a container\'s floor is its contents plus padding', () => {
  // The founder's shape: a Leads band of two leads above groups; the tree spreads the leads over the row.
  const groups = { Backend: 3, Frontend: 3, Testing: 2, Docs: 2, Design: 2, Ops: 2 }
  const s = scene({ runs: [], agents: [fleetAgent('hw-lead', 'hw', 'Lead'), fleetAgent('pm-lead', 'hw', 'Lead'), ...Object.entries(groups).flatMap(([g, n]) => Array.from({ length: n }, (_, i) => fleetAgent(`${g}-${i}`, 'hw', g)))], receipts: [] })
  // 266c r4: as saved before the leads hug (`legacyLeadsBand`): an arrange now hugs, a saved band still spreads its leads.
  const raw = rawModel(s), layout = legacyLeadsBand(raw, resetHomeLayout(raw, { x: 0, y: 0, zoom: 1 }, { width: 1800, height: 1100 }, { mode: 'tree' }), 'hw')
  const key = headerLayoutKey('group', 'hw::@leadership'), pad = TREE_GAPS.cardPad
  const model = arrangeHome(raw, structuredClone(layout))
  const band = homeContainers(model, layout.sizes).find(c => c.key === key)!
  const leads = model.nodes.filter(n => n.leadership).map(contentBox), L = Math.min(...leads.map(b => b.left))
  /** Contents + padding, from the rule's words (R1 with R-FLOOR, PM ruling 196): packed from the padding at the card gap;
   *  leads are important, so both stay full cards side by side — nothing of theirs compresses. */
  const footprint = pad + leads.reduce((w, b) => w + b.right - b.left, 0) + TREE_GAPS.cardGap * (leads.length - 1) + pad

  it('the fixture carries the spread the founder saw (the first lead sits well inside the band)', () => {
    expect(leads).toHaveLength(2)
    expect(L - band.left).toBeGreaterThan(4 * pad)
  })

  it('the floor is the footprint from the padding, not from where the arrange placed the first card', () => {
    const floor = compressBounds(model, key, layout.sizes, layout)!
    // Non-vacuous: the cards, not the header strip, set this floor.
    expect(footprint).toBeGreaterThan(GROUP_HUG_MIN_RIGHT - 16)
    expect(floor.minRight - floor.left).toBeCloseTo(footprint, 6)
  })

  it('a grip drag past the floor lands on it, and every card is drawn inside the box at full size, none left of the padding', () => {
    const tree = homeLayoutTree(raw, layout)
    const r = reflowHomeContainer(raw, layout, tree, key, { right: band.left + 1, bottom: band.bottom })
    expect(r.min!.width).toBeCloseTo(footprint, 6)
    const box = homeContainerBox(raw, r.layout, key)!
    expect(box.right - box.left).toBeCloseTo(footprint, 6)
    const shown = homeCompress(arrangeHome(raw, structuredClone(r.layout)), r.layout), drawn = shown.model.nodes.filter(n => n.leadership).map(contentBox)
    // R-FLOOR: a lead never steps down, even at the floor.
    expect(shown.compression.size).toBe(0)
    for (const b of drawn) {
      const w = b.right - b.left
      expect(b.left).toBeGreaterThanOrEqual(box.left + pad - 1e-6)
      expect(b.left + w).toBeLessThanOrEqual(box.right - pad + 1e-6)
    }
  })

  it('a shrink that still holds the cards at their arranged place moves nothing (the inset is spent before cards scale)', () => {
    const tree = homeLayoutTree(raw, layout), right = Math.max(...leads.map(b => b.right)) + pad
    const r = reflowHomeContainer(raw, layout, tree, key, { right, bottom: band.bottom })
    const shown = homeCompress(arrangeHome(raw, structuredClone(r.layout)), r.layout)
    expect(shown.compression.size).toBe(0)
    expect(shown.model.nodes.filter(n => n.leadership).map(contentBox)).toEqual(leads)
  })

  it('a shrink past the arranged place slides the cards toward the padding at full size before any compresses', () => {
    const tree = homeLayoutTree(raw, layout), span = Math.max(...leads.map(b => b.right)) - L
    const r = reflowHomeContainer(raw, layout, tree, key, { right: band.left + pad + span + pad, bottom: band.bottom })
    const shown = homeCompress(arrangeHome(raw, structuredClone(r.layout)), r.layout)
    expect(shown.compression.size).toBe(0)
    expect(Math.min(...shown.model.nodes.filter(n => n.leadership).map(contentBox).map(b => b.left))).toBeCloseTo(band.left + pad, 6)
  })

  it('persists a grip shrink to the floor through a reload in the rendered map', () => {
    localStorage.setItem(HOME_LAYOUT_KEY, JSON.stringify({ ...layout, version: 1 }))
    const props = { runs: [] as never, agents: s.agents as never, receipts: [], query: '', now: Date.now(), onAgent: vi.fn(), onRun: vi.fn(), onInspect: vi.fn() }
    const m = render(<HomeActivityMap {...props} />)
    fireEvent.click(keyed('[data-home-move]', 'data-home-move', key))
    const hit = keyed('.home-container-grip', 'data-container-key', key).querySelector('[data-handle="e"] .home-container-grip-hit')!
    fireEvent.pointerDown(hit, { button: 0, pointerId: 1, clientX: 1500, clientY: 100 })
    fireEvent.pointerMove(svg(), { pointerId: 1, metaKey: true, clientX: 0, clientY: 100 })
    fireEvent.pointerUp(svg(), { pointerId: 1, metaKey: true, clientX: 0, clientY: 100 })
    const width = () => Number(keyed('.home-container-boundary', 'data-container-key', key).getAttribute('width'))
    expect(width()).toBeCloseTo(footprint, 4)
    m.unmount(); render(<HomeActivityMap {...props} />)
    expect(width()).toBeCloseTo(footprint, 4)
  })
})
