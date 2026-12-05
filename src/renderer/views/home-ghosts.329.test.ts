/** 329 (audit 325-layout 2): departed cards and projects ("ghosts") are carried in the saved geometry from capture to capture
 *  and only an Arrange ended them, so the document grew ~290 B per departure without bound: past 2 000 ghost entries
 *  `readGeometry` rejects the whole geometry, and past the 1.9 MB budget `saveLayout` drops it — either way the next launch
 *  re-settles. Lane churn (a worker closes, another starts; a side project comes and goes) for 300 rounds. */
import { describe, expect, it } from 'vitest'
import { arrangeHomeLayout } from './home-layout-engine'
import { loadLayout, saveLayout } from './home-layout'
import { agent, frame, mount, rawModel, scene } from './home-layout-invariants.fixtures'

/** At most this many of each kind (home/geometry-document GHOST_LIMIT). */
const GHOST_LIMIT = 200

describe('329-2: ghosts are bounded', () => {
  it('300 departures + 30 departed projects: ghosts stay within the limit, the newest are kept, and the document round-trips', () => {
    const s = scene({ runs: [], receipts: [], agents: Array.from({ length: 12 }, (_, i) => agent(`w-${i}`, 'hw', i < 2 ? 'Lead' : 'Backend', 'working')) })
    s.layout = arrangeHomeLayout(rawModel(s), s.layout, { width: 1440, height: 900 }, { mode: 'tree' }).layout
    mount(s)
    let id = 100, departed = ''
    for (let round = 0; round < 300; round++) {
      departed = s.agents[s.agents.length - 1].paneId!
      s.agents = s.agents.filter(a => a.paneId !== departed)
      s.agents.push(agent(`w-${id++}`, 'hw', 'Backend', 'working'))
      frame(s)
      if (round % 10 === 0) { s.agents.push(agent(`side-${round}`, `side-${round}`, null, 'working')); frame(s); s.agents = s.agents.filter(a => !a.paneId?.startsWith('side-')); frame(s) }
    }
    const g = s.layout.geometry!.ghosts!
    expect(Object.keys(g.nodes).length).toBeLessThanOrEqual(GHOST_LIMIT)
    expect(Object.keys(g.containers).length).toBeLessThanOrEqual(GHOST_LIMIT)
    expect(Object.keys(g.headers).length).toBeLessThanOrEqual(GHOST_LIMIT)
    // The most recent departure is the one that still holds room.
    expect(Object.keys(g.nodes)).toContain(`node:${JSON.stringify(['pane', departed])}`)
    localStorage.clear()
    expect(saveLayout(s.layout)).toBe(true)
    expect(loadLayout().geometry?.ghosts).toBeDefined()
  }, 120_000)
})
