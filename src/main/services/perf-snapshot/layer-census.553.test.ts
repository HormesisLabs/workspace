import { describe, expect, it, vi } from 'vitest'
import { layerOwnerLabel, PERF_LAYER_SAMPLE } from '../../../shared/perf-snapshot'
import { LAYER_COMMAND_MS, takeLayerCensus, WHERE_FUNCTION, whereOf, type CensusDebugger } from './layer-census'

/** 553: the Health snapshot's layer census over a mocked DevTools protocol (no Electron). */
type Listener = (...args: unknown[]) => void
function fakeDebugger(opts: { attached?: boolean; layers?: unknown[] | null; failOn?: string; where?: (objectId: string) => unknown } = {}) {
  const calls: string[] = []
  const listeners = new Set<Listener>()
  const detachListeners = new Set<Listener>()
  let attached = !!opts.attached
  const nodes: Record<number, unknown> = {
    11: { localName: 'span', attributes: ['class', 'sidebar-state-glyph animate-pulse w-[12px]', 'title', 'Agent 7: working — secret task text', 'data-testid', 'glyph'] },
    12: { localName: 'div', attributes: ['id', 'sidebar', 'class', 'sb-level hover:bg-x', 'aria-label', 'private label'] },
  }
  const dbg: CensusDebugger & { calls: string[]; attachedNow: () => boolean } = {
    calls,
    attachedNow: () => attached,
    isAttached: () => attached,
    attach: () => { calls.push('attach'); attached = true },
    // Electron emits 'detach' when the session ends (DevTools took it, the window closed); modelled on every detach.
    detach: () => { calls.push('detach'); attached = false; for (const l of [...detachListeners]) l({}, 'target closed') },
    on: (e, l) => { (e === 'detach' ? detachListeners : listeners).add(l) },
    removeListener: (e, l) => { (e === 'detach' ? detachListeners : listeners).delete(l) },
    sendCommand: async (method, params) => {
      calls.push(method)
      if (method === opts.failOn) throw new Error(`${method} failed`)
      if (method === 'LayerTree.enable' && opts.layers !== null) {
        setTimeout(() => { for (const l of listeners) l({}, 'LayerTree.layerTreeDidChange', { layers: opts.layers ?? [] }) }, 1)
      }
      if (method === 'LayerTree.compositingReasons') {
        const id = (params as { layerId: string }).layerId
        return { compositingReasonIds: id === 'a' ? ['ActiveOpacityAnimation'] : id === 'b' || id === 'c' ? ['Overlap'] : [] }
      }
      if (method === 'DOM.describeNode') return { node: nodes[(params as { backendNodeId: number }).backendNodeId] }
      if (method === 'DOM.resolveNode') return { object: { objectId: `obj-${(params as { backendNodeId: number }).backendNodeId}` } }
      if (method === 'Runtime.callFunctionOn') {
        const id = (params as { objectId: string }).objectId
        if (opts.where) return { result: { value: opts.where(id) } }
        return { result: { value: id === 'obj-11'
          ? { container: 'grid-tab', tabHidden: true, tabId: 'tab-a', inXterm: true, visible: false, rects: 1, text: 'secret pane text' }
          : { container: 'nav/aside', tabHidden: null, tabId: null, inXterm: false, visible: true, rects: 1 } } }
      }
      return {}
    },
  }
  return dbg
}
const LAYERS = [
  { layerId: 'a', backendNodeId: 11, width: 12, height: 12, drawsContent: true },
  { layerId: 'b', backendNodeId: 12, width: 200, height: 20, drawsContent: true },
  { layerId: 'c', backendNodeId: 12, width: 200, height: 20, drawsContent: false },
  { layerId: 'd', width: 1400, height: 900, drawsContent: false },
]

describe('takeLayerCensus', () => {
  it('counts layers by owner and reason, keeps only tag/id/class/data-testid, and detaches', async () => {
    const dbg = fakeDebugger({ layers: LAYERS })
    const c = await takeLayerCensus(dbg, { waitMs: 500 })
    expect(c.layers).toBe(4)
    expect(c.inspected).toBe(4)
    expect(c.drawsContent).toBe(2)
    expect(c.byReason).toEqual([{ reason: 'Overlap', layers: 2 }, { reason: 'ActiveOpacityAnimation', layers: 1 }, { reason: '(none)', layers: 1 }])
    expect(c.byOwner[0]).toEqual({ owner: 'div#sidebar.sb-level', reasons: ['Overlap'], layers: 2, area: 8000 })
    expect(c.byOwner.map((o) => o.owner)).toContain('span.sidebar-state-glyph.animate-pulse[data-testid=glyph]')
    expect(c.byOwner.map((o) => o.owner)).toContain('(no element)')
    // Never text or other attributes: the title and aria-label above must not reach the snapshot.
    expect(JSON.stringify(c)).not.toMatch(/secret|private|Agent 7/)
    expect(dbg.calls[0]).toBe('attach')
    expect(dbg.calls.at(-1)).toBe('detach')
    expect(dbg.attachedNow()).toBe(false)
  })

  it('leaves an attached debugger alone (DevTools open): skipped with a note, never attached or detached', async () => {
    const dbg = fakeDebugger({ attached: true, layers: LAYERS })
    const c = await takeLayerCensus(dbg)
    expect(c.error).toMatch(/already attached/)
    expect(c.layers).toBe(0)
    expect(dbg.calls).toEqual([])
    expect(dbg.attachedNow()).toBe(true)
  })

  it('no layer tree in time: a note, and still detaches', async () => {
    const dbg = fakeDebugger({ layers: null })
    const c = await takeLayerCensus(dbg, { waitMs: 20 })
    expect(c.error).toMatch(/no layer tree/)
    expect(dbg.attachedNow()).toBe(false)
  })

  it('a failing command ends the census with a note and detaches at once (no awaited disable first)', async () => {
    const dbg = fakeDebugger({ layers: LAYERS, failOn: 'DOM.getDocument' })
    const c = await takeLayerCensus(dbg, { waitMs: 50 })
    expect(c.error).toMatch(/DOM.getDocument failed/)
    expect(dbg.calls.at(-1)).toBe('detach')
    expect(dbg.attachedNow()).toBe(false)
  })

  it('stops at the time budget and says how many it looked at', async () => {
    let t = 0
    const dbg = fakeDebugger({ layers: LAYERS })
    // The budget covers the whole census (r1): it runs out partway through the layers.
    const c = await takeLayerCensus(dbg, { waitMs: 500, budgetMs: 60, now: () => (t += 6) })
    expect(c.layers).toBe(4)
    expect(c.inspected).toBeGreaterThan(0)
    expect(c.inspected).toBeLessThan(4)
    expect(c.error).toMatch(/budget/)
    expect(dbg.attachedNow()).toBe(false)
  })
})

describe('layerOwnerLabel', () => {
  it('drops utility classes with brackets, colons or slashes and caps lengths', () => {
    expect(layerOwnerLabel({ localName: 'DIV', attributes: ['class', 'a hover:b w-[1px] c/2 d e f'] })).toBe('div.a.d.e')
    expect(layerOwnerLabel(null)).toBe('(no element)')
    expect(layerOwnerLabel({ nodeName: 'CANVAS', attributes: ['id', 'x'.repeat(80)] })).toBe(`canvas#${'x'.repeat(40)}`)
  })
})

// Codex r1 (P1) probes, adapted: the census gives its attachment back within its own budget whatever the page does,
// and never touches a session it no longer owns.
describe('553 r1: debugger lifetime', () => {
  it.each(['DOM.enable', 'LayerTree.compositingReasons'])('a command that never answers (%s) ends the census and detaches within the budget', async (hungMethod) => {
    vi.useFakeTimers()
    const dbg = fakeDebugger({ layers: LAYERS })
    const original = dbg.sendCommand
    dbg.sendCommand = (method, params) => method === hungMethod ? new Promise(() => {}) : original(method, params)
    try {
      const job = takeLayerCensus(dbg, { waitMs: 500 })
      await vi.advanceTimersByTimeAsync(LAYER_COMMAND_MS + 600)
      const c = await job
      expect(c.error).toMatch(/no answer/)
      expect(dbg.attachedNow(), 'released though the command never answered').toBe(false)
    } finally { vi.useRealTimers() }
  })

  it('cleanup sends nothing it must wait for: release is the detach itself', async () => {
    const dbg = fakeDebugger({ layers: LAYERS })
    await takeLayerCensus(dbg, { waitMs: 500 })
    expect(dbg.calls.filter((m) => /disable/.test(m))).toEqual([])
    expect(dbg.attachedNow()).toBe(false)
  })

  it('does not detach a newer owner after losing its own session, and sends nothing more', async () => {
    const dbg = fakeDebugger({ layers: LAYERS })
    const original = dbg.sendCommand
    let entered!: () => void, release!: (v: unknown) => void
    const reached = new Promise<void>((r) => { entered = r })
    const held = new Promise((r) => { release = r })
    dbg.sendCommand = (method, params) => {
      if (method === 'LayerTree.compositingReasons') { entered(); return held }
      return original(method, params)
    }
    const job = takeLayerCensus(dbg, { waitMs: 500 })
    await reached
    dbg.detach() // DevTools takes the session ('detach' event)
    dbg.attach('1.3') // another tool now owns the debugger
    const before = dbg.calls.length
    release({ compositingReasonIds: [] })
    const c = await job
    expect(c.error).toMatch(/took its debugger back/)
    expect(dbg.attachedNow(), 'the newer session survives').toBe(true)
    expect(dbg.calls.slice(before), 'nothing sent on the newer session').toEqual([])
  })

  it('a plain id or data-testid is kept; a path, an e-mail or free text is not', () => {
    expect(layerOwnerLabel({ localName: 'div', attributes: ['id', '/Users/alice/private-project', 'data-testid', 'customer@example.com', 'class', 'row a.b'] })).toBe('div.row')
    expect(layerOwnerLabel({ localName: 'div', attributes: ['id', 'sidebar-list', 'data-testid', 'glyph_1'] })).toBe('div#sidebar-list[data-testid=glyph_1]')
  })
})

// v2 (559): where each owner lives, and an even sample above PERF_LAYER_SAMPLE layers.
describe('553 v2: byContainer and even sampling', () => {
  it('counts layers by container × shown × reason, counts grid tabs without naming them, and keeps no text', async () => {
    const dbg = fakeDebugger({ layers: LAYERS })
    const c = await takeLayerCensus(dbg, { waitMs: 500 })
    expect(c.byContainer).toEqual(expect.arrayContaining([
      { container: 'nav/aside', visible: 'visible', reason: 'Overlap', layers: 2 },
      { container: 'grid-tab (hidden tab) › xterm', visible: 'not visible', reason: 'ActiveOpacityAnimation', layers: 1 },
      { container: '(no element)', visible: '-', reason: '(none)', layers: 1 },
    ]))
    expect(c.tabs).toBe(1)
    expect(JSON.stringify(c)).not.toMatch(/tab-a|secret/)
    expect(c.sampling).toBeUndefined()
    expect(dbg.calls.filter((m) => m === 'Runtime.callFunctionOn')).toHaveLength(3)
  })

  it('a page answer of an unexpected shape is dropped (unresolved), never copied', async () => {
    const dbg = fakeDebugger({ layers: LAYERS, where: () => ({ container: 'anything', text: 'x' }) })
    const c = await takeLayerCensus(dbg, { waitMs: 500 })
    expect(c.byContainer!.map((x) => x.container)).toEqual(expect.arrayContaining(['(unresolved)']))
    expect(JSON.stringify(c)).not.toMatch(/anything/)
  })

  it('above PERF_LAYER_SAMPLE layers it reads one layer per run of k at a seeded random place; totals stay exact', async () => {
    const many = Array.from({ length: PERF_LAYER_SAMPLE * 2 + 5 }, (_, i) => ({ layerId: i % 2 ? 'b' : 'a', backendNodeId: i % 2 ? 12 : 11, width: 1, height: 1, drawsContent: i % 5 !== 0 }))
    const c = await takeLayerCensus(fakeDebugger({ layers: many }), { waitMs: 500, seed: 7 })
    expect(c.sampling).toEqual({ method: 'stratified-random', every: 3, seed: 7 })
    expect(c.inspected).toBe(Math.ceil(many.length / 3))
    expect(c.layers).toBe(many.length)
    expect(c.drawsContent, 'exact, from the full list').toBe(many.filter((l) => l.drawsContent).length)
    // Weighted by each run's real size: the estimates sum to the population, the last partial run included.
    expect(c.byReason.reduce((n, r) => n + r.layers, 0)).toBe(many.length)
    expect(c.byOwner.map((o) => o.owner).sort()).toEqual(['div#sidebar.sb-level', 'span.sidebar-state-glyph.animate-pulse[data-testid=glyph]'])
    // The same seed draws the same sample.
    const again = await takeLayerCensus(fakeDebugger({ layers: many }), { waitMs: 500, seed: 7 })
    expect(again.byReason).toEqual(c.byReason)
  })

  // Codex r2 (Quill Z.) probes.
  it('a period that matches k cannot alias: 800 alternating layers give both reasons near 400 each', async () => {
    const alt = Array.from({ length: 800 }, (_, i) => ({ layerId: i % 2 ? 'b' : 'a', backendNodeId: i % 2 ? 12 : 11, width: 1, height: 1, drawsContent: true }))
    for (const seed of [1, 2, 3]) {
      const c = await takeLayerCensus(fakeDebugger({ layers: alt }), { waitMs: 500, seed })
      expect(c.sampling?.every).toBe(2)
      const of = (r: string) => c.byReason.find((x) => x.reason === r)?.layers ?? 0
      expect(of('Overlap') + of('ActiveOpacityAnimation')).toBe(800)
      expect(of('Overlap'), `seed ${seed}`).toBeGreaterThan(300)
      expect(of('ActiveOpacityAnimation'), `seed ${seed}`).toBeGreaterThan(300)
    }
  })

  it('401 content layers: drawsContent is exact and never above the total', async () => {
    const odd = Array.from({ length: 401 }, () => ({ layerId: 'a', backendNodeId: 11, width: 1, height: 1, drawsContent: true }))
    const c = await takeLayerCensus(fakeDebugger({ layers: odd }), { waitMs: 500, seed: 5 })
    expect(c.drawsContent).toBe(401)
    expect(c.byReason.reduce((n, r) => n + r.layers, 0)).toBe(401)
  })

  it('a container that is not exactly one of the strings is dropped (["other"] is not "other")', async () => {
    const dbg = fakeDebugger({ layers: [LAYERS[0]], where: () => ({ container: ['other'], text: 'PRIVATE-CONTENT' }) })
    const c = await takeLayerCensus(dbg, { waitMs: 500 })
    expect(c.byContainer?.[0].container).toBe('(unresolved)')
    expect(JSON.stringify(c)).not.toMatch(/PRIVATE/)
    expect(whereOf({ container: 'other', tabHidden: 'yes', tabId: 7, inXterm: 1, visible: 'no', rects: '3' })).toEqual({ container: 'other', tabHidden: null, tabId: null, inXterm: false, visible: null, rects: 0 })
  })

  it('the page function reads only DOM metadata: no text, no writes', () => {
    const el: Record<string, unknown> = { nodeType: 1, closest: (sel: string) => (sel === '[data-grid-tab]' ? el : null), getAttribute: (name: string) => (name === 'aria-hidden' ? 'true' : 'PRIVATE-TAB-ID'), checkVisibility: () => false, getClientRects: () => [{}] }
    for (const key of ['textContent', 'innerHTML', 'innerText', 'outerHTML']) Object.defineProperty(el, key, { get() { throw new Error('text read') } })
    const guarded = new Proxy(el, { set() { throw new Error('page mutation') } })
    const value = Function(`return (${WHERE_FUNCTION})`)().call(guarded)
    expect(value).toEqual({ container: 'grid-tab', tabHidden: true, tabId: 'PRIVATE-TAB-ID', inXterm: false, visible: false, rects: 1 })
  })
})
