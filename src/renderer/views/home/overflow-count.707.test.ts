/** 707 A r4: the chip's count equals the list behind it — the hidden members the model sends to the drawer (`::@listed`, the
 *  Find view) or to the group's pages — for loose and strict slots, a 1×1 box and bigger ones, Find on and off. */
import { describe, expect, it } from 'vitest'
import { homeMapModel, type HomeAgent } from '../home-map-model'
const w = (i: number): HomeAgent => ({ paneId: `w${i}`, sessionId: `s${i}`, tabId: `t${i}`, title: `Worker ${i}`, projectId: 'p', projectName: 'P', group: 'Backend', state: 'idle' })
describe('707 r4 · chip count = list length', () => {
  for (const strict of [false, true]) for (const [cols, rows] of [[1, 1], [2, 1], [2, 2], [3, 2]]) for (const n of [2, 4, 9]) for (const find of [undefined, 'w1', `w${n - 1}`]) {
    it(`${strict ? 'strict' : 'loose'} ${cols}×${rows}, ${n} workers, Find ${find ?? 'off'}`, () => {
      const agents = Array.from({ length: n }, (_, i) => w(i))
      const m = homeMapModel([], agents, [], { slotOf: g => g === 'p::Backend' ? { cols, rows } : undefined, compactOf: () => strict, ...(find ? { findMatch: (a: HomeAgent) => a.paneId === find } : {}) })
      const g = m.groups.find(x => x.key === 'p::Backend')!
      const hidden = Object.entries(m.cappedIn ?? {}).filter(([, k]) => k === 'p::Backend' || k === 'p::Backend::@listed')
      expect(g.overflow?.n ?? 0, 'count = everyone held back').toBe(hidden.length)
      expect(hidden.length + m.nodes.filter(x => x.kind === 'agent').length, 'every worker is drawn or held back').toBe(n)
      if (find && g.overflow?.pages) {
        const listedKeys = hidden.filter(([, k]) => k.endsWith('::@listed')).length
        // A match already on the page shown leaves the ordinary paging (the chip turns pages); a match held back puts the
        // Find view up, whose header chip opens the drawer: that list is exactly what the chip counts.
        expect(g.overflow.listed ?? 0, 'the chip knows its list').toBe(listedKeys)
        if (listedKeys) expect(listedKeys, 'Find view: the drawer lists exactly the count').toBe(g.overflow.n)
      }
    })
  }
})
