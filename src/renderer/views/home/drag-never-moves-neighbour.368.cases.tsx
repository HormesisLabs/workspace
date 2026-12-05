/** 368 item 5 (founder, 8 Oct: "And once again I moved one project and another moved on its own."), as 458 rules it (founder,
 *  22 Oct: "I can't move the lower ones up"; PM ruling 3): a project dropped onto another lands WHERE IT WAS DROPPED and the
 *  neighbours it covers make way along the drag, in that one write (named in its toast); a project the drop does not reach
 *  never moves, not at the drop, not at the render after it, not at a reload. (368 sent the dragged project to the nearest free
 *  spot instead, up to 500 px from the pointer.) Driven through the real map (HomeActivityMap → useHomeLayout: reconcile,
 *  arrange, compress, the guarded write, the saved document) and a remount from storage — the app path, not the fixtures mount. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HomeActivityMap } from '../HomeActivityMap'
import { HOME_LAYOUT_KEY, headerLayoutKey } from '../home-layout'
import { guardProjectWrite, setLayoutJournalSink } from './project-position'

// Scoped: this file runs inside nothing-moves.368.guard.test.ts with the other cases (its hooks must not reach theirs).
describe('368 item 5 · drags', () => {

  const team = (project: string, group: string, n: number) => Array.from({ length: n }, (_, i) => ({ paneId: `${project}-${group}-${i}`, sessionId: `s-${project}-${group}-${i}`, title: `${group} ${i}`, state: 'idle', projectId: project, projectName: project[0].toUpperCase() + project.slice(1), group }))
  const agents = [...team('alpha', 'Dev', 3), ...team('alpha', 'Ops', 2), ...team('beta', 'Dev', 4), ...team('gamma', 'Dev', 2), ...team('gamma', 'Ops', 3)]
  const props = { runs: [] as never, agents: agents as never, receipts: [], query: '', now: Date.now(), onAgent: vi.fn(), onRun: vi.fn(), onInspect: vi.fn() }
  const P = (id: string) => headerLayoutKey('project', id)
  const svg = () => screen.getByLabelText('Workspace activity map')
  const keyed = (selector: string, attribute: string, key: string) => [...svg().querySelectorAll(selector)].find(e => e.getAttribute(attribute) === key)
  type Box = { left: number; top: number; right: number; bottom: number }
  const box = (key: string): Box => { const e = keyed('.home-container-boundary', 'data-container-key', key)!; const x = +e.getAttribute('x')!, y = +e.getAttribute('y')!; return { left: x, top: y, right: x + +e.getAttribute('width')!, bottom: y + +e.getAttribute('height')! } }
  const boxes = () => Object.fromEntries(['alpha', 'beta', 'gamma'].map(p => [p, box(P(p))]))
  const saved = () => (JSON.parse(localStorage.getItem(HOME_LAYOUT_KEY)!) as { positions: Record<string, unknown> }).positions
  /** A project's saved anchor and every anchor under it, as stored bytes. */
  const subtree = (positions: Record<string, unknown>, project: string) => JSON.stringify(Object.entries(positions).filter(([k, e]) => k === P(project) || (e as { parents?: string[] }).parents?.[0] === P(project)).sort(([a], [b]) => a < b ? -1 : 1))
  /** Drag a project by its header, ⌘ held (free: no snap), `d` in screen px at zoom 1. */
  const drag = (project: string, d: { x: number; y: number }, free = true) => {
    const grab = keyed('foreignObject[data-layout-group]', 'data-layout-key', P(project))!.firstElementChild!
    fireEvent.pointerDown(grab, { button: 0, pointerId: 1, clientX: 100, clientY: 100 })
    fireEvent.pointerMove(svg(), { pointerId: 1, metaKey: free, clientX: 100 + d.x / 2, clientY: 100 + d.y / 2 })
    fireEvent.pointerMove(svg(), { pointerId: 1, metaKey: free, clientX: 100 + d.x, clientY: 100 + d.y })
    fireEvent.pointerUp(svg(), { pointerId: 1, metaKey: free, clientX: 100 + d.x, clientY: 100 + d.y })
  }
  const overlap = (a: Box, b: Box) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > .5 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > .5

  /** The layout journal: a drop that TRIED to move another project shows up here as a refused (blocked) move, even when the
   *  write point put it back — the drop itself must not try. */
  const journal: string[] = []
  let restoreSink: ReturnType<typeof setLayoutJournalSink> | undefined
  const tried = (projects: string[]) => journal.filter(l => projects.some(p => l.includes(`"project":"${p}"`)) && l.includes('blocked'))
  beforeEach(() => {
    journal.length = 0; restoreSink = setLayoutJournalSink(line => journal.push(line))
    vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
    // A measured surface, as in the app: only then is the map the authoritative writer (membership, settle, the drawn baseline).
    const zero = HTMLElement.prototype.getBoundingClientRect
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('home-map-surface') ? ({ x: 0, y: 0, left: 0, top: 0, width: 1440, height: 900, right: 1440, bottom: 900, toJSON() {} } as DOMRect) : zero.call(this)
    })
    localStorage.clear(); localStorage.setItem(HOME_LAYOUT_KEY, JSON.stringify({ version: 1, positions: {}, viewport: { x: 0, y: 0, zoom: 1 } }))
  })
  afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); if (restoreSink) setLayoutJournalSink(restoreSink) })

  /** Mount, settle every project as hand-placed where it is drawn (a zero-net drag each), return the mounted map. */
  function placedMap() {
    const mounted = render(<HomeActivityMap {...props} />)
    for (const p of ['alpha', 'beta', 'gamma']) { drag(p, { x: 40, y: 0 }); drag(p, { x: -40, y: 0 }) }
    return mounted
  }

  describe('458 · a project dropped onto another lands there; the other makes way', () => {
    // Where alpha is dropped, relative to beta's drawn box: onto it, half over it, its right edge 30 px into it, and from below.
    const CASES: Array<[string, (a: Box, b: Box) => { x: number; y: number }]> = [
      ['onto B (centres meet)', (a, b) => ({ x: (b.left + b.right) / 2 - (a.left + a.right) / 2, y: (b.top + b.bottom) / 2 - (a.top + a.bottom) / 2 })],
      ['edge 30 px into B, same row', (a, b) => ({ x: b.left + 30 - a.right, y: b.top - a.top })],
      ['top-left 40 px inside B', (a, b) => ({ x: b.left + 40 - a.left, y: b.top + 40 - a.top })],
      ['next to B, 4 px overlap (a snap sliver)', (a, b) => ({ x: b.left + 4 - a.right, y: b.top - a.top })],
    ]
    it.each(CASES)('%s: A lands where it was dropped, B makes way, nothing overlaps; the write point refuses nothing; a reload redraws it', (_name, where) => {
      const mounted = placedMap()
      const b0 = boxes()
      const d = where(b0.alpha, b0.beta)
      drag('alpha', d)
      const b1 = boxes(), s1 = saved()
      expect([b1.alpha.left - b0.alpha.left, b1.alpha.top - b0.alpha.top].map(Math.round), 'alpha is where it was dropped').toEqual([d.x, d.y].map(Math.round))
      expect(b1.beta, 'beta made way').not.toEqual(b0.beta)
      for (const [p, q] of [['alpha', 'beta'], ['alpha', 'gamma'], ['beta', 'gamma']]) expect(overlap(b1[p], b1[q]), `${p} clear of ${q}`).toBe(false)
      // A project the drop never reached does not move.
      if (!overlap({ ...b0.alpha, left: b0.alpha.left + d.x, right: b0.alpha.right + d.x, top: b0.alpha.top + d.y, bottom: b0.alpha.bottom + d.y }, b0.gamma) && !overlap(b1.beta, b0.gamma)) expect(b1.gamma, 'gamma untouched').toEqual(b0.gamma)
      expect(tried(['beta', 'gamma']).join('\n'), 'the write point refused nothing: the plan and the guard agree').toBe('')
      mounted.unmount()
      render(<HomeActivityMap {...props} />)
      const b2 = boxes(), s2 = saved()
      expect(b2, 'after a reload, everything is drawn where the drop left it').toEqual(b1)
      for (const p of ['alpha', 'beta', 'gamma']) expect(subtree(s2, p), `${p} saved anchors after a reload`).toBe(subtree(s1, p))
    })
  })

  /** mulberry32: seeded, so a failure names its seed and replays exactly. */
  const rng = (seed: number) => () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296 }

  describe('368 · guard: random project drags (any project, any direction, onto or between others, snapped or free)', () => {
    it.each([368, 8, 1008])('seed %s: every drag lands where dropped (free) or snapped, never over another project; only what it reached moved; a reload redraws the last state exactly', seed => {
      const r = rng(seed), names = ['alpha', 'beta', 'gamma']
      const mounted = placedMap()
      for (let step = 0; step < 10; step++) {
        const p = names[Math.floor(r() * 3)], others = names.filter(n => n !== p)
        const b0 = boxes(), s0 = saved(), on = b0[others[Math.floor(r() * 2)]], me = b0[p]
        // Half the drags aim at another project (somewhere over it), half go anywhere within ±600.
        const d = r() < .5 ? { x: Math.round(on.left + r() * (on.right - on.left) - me.left), y: Math.round(on.top + r() * (on.bottom - on.top) - me.top) } : { x: Math.round((r() - .5) * 1200), y: Math.round((r() - .5) * 1200) }
        const free = r() < .5
        drag(p, d, free)
        const b1 = boxes(), s1 = saved(), why = `seed ${seed} step ${step}: ${p} by ${JSON.stringify(d)}`
        if (free) expect([b1[p].left - me.left, b1[p].top - me.top].map(Math.round), `${why}: ${p} where it was dropped`).toEqual([d.x, d.y])
        for (const [a, b] of [[names[0], names[1]], [names[0], names[2]], [names[1], names[2]]]) expect(overlap(b1[a], b1[b]), `${why}: ${a} clear of ${b}`).toBe(false)
        // What the landing (and what it pushed) never reached keeps its drawn box and saved anchors.
        for (const o of others) if (!others.some(q => overlap(b1[p], b0[q])) && !others.some(q => q !== o && overlap(b1[q], b0[o]))) {
          expect(b1[o], `${why}: ${o} drawn`).toEqual(b0[o])
          expect(subtree(s1, o), `${why}: ${o} saved`).toBe(subtree(s0, o))
        }
        expect(tried(others).join('\n'), why).toBe('')
      }
      const last = boxes(), lastSaved = saved()
      mounted.unmount()
      render(<HomeActivityMap {...props} />)
      expect(boxes(), `seed ${seed}: reload`).toEqual(last)
      for (const n of names) expect(subtree(saved(), n), `seed ${seed}: ${n} saved after reload`).toBe(subtree(lastSaved, n))
    }, 120_000)
  })

  describe('368 · the write point: an `only` write moves no project outside its subjects', () => {
    const entry = (x: number, y: number, parents: string[] = [], manual = true) => ({ x, y, parents, manual })
    const card = 'node:["pane","b1"]'
    const before = { version: 1 as const, positions: { [P('a')]: entry(0, 0), [P('b')]: entry(900, 0, [], false), [card]: entry(950, 80, [P('b')], false), [P('c')]: entry(0, 900) } }
    const write = { cause: 'user-drag' as const, event: 'Moved A', subjects: new Set([P('a')]), only: true as const }
    it('refuses a push of an automatic or hand-placed neighbour, down included, subtree put back, journaled as a rule break', () => {
      const next = { ...before, positions: { ...before.positions, [P('a')]: entry(400, 0), [P('b')]: entry(900, 330, [], false), [card]: entry(950, 410, [P('b')], false), [P('c')]: entry(0, 1200) } }
      const { layout, moves } = guardProjectWrite(before, next, write, new Map([[P('b'), { x: 900, y: 0 }], [P('c'), { x: 0, y: 900 }]]))
      expect(layout.positions[P('a')]).toMatchObject({ x: 400, y: 0 })
      expect(layout.positions[P('b')]).toMatchObject({ x: 900, y: 0 })
      expect(layout.positions[card]).toMatchObject({ x: 950, y: 80 })
      expect(layout.positions[P('c')]).toMatchObject({ x: 0, y: 900 })
      expect(moves.map(m => [m.project, m.ruleBreak, m.blocked])).toEqual([['b', true, { x: 0, y: 330 }], ['c', true, { x: 0, y: 300 }]])
    })
    it('saving a neighbour where it is already drawn (settled drift) is not a move', () => {
      const next = { ...before, positions: { ...before.positions, [P('a')]: entry(400, 0), [P('b')]: entry(900, 40, [], false) } }
      expect(guardProjectWrite(before, next, write, new Map([[P('b'), { x: 900, y: 40 }]])).layout.positions[P('b')]).toMatchObject({ y: 40 })
      // Without a drawn baseline nothing can say it is drawn there: refused.
      expect(guardProjectWrite(before, next, write).layout.positions[P('b')]).toMatchObject({ y: 0 })
    })
    it('without `only` the 313 rules hold as before (an automatic project may move)', () => {
      const next = { ...before, positions: { ...before.positions, [P('b')]: entry(900, 330, [], false) } }
      const { only: _only, ...plain } = write
      expect(guardProjectWrite(before, next, plain).layout.positions[P('b')]).toMatchObject({ y: 330 })
    })
  })
})
