import { describe, expect, it } from 'vitest'
import type { HomeLayout } from '../home-layout'
import { layoutScope, resetHomeScope } from './layout-scope'

const P = 'header:["project","bb"]', G = 'header:["group","bb::Testing"]', N = 'node:["pane","p1"]', OTHER = 'header:["project","hw"]'
const layout: HomeLayout = {
  version: 1,
  positions: { [P]: { x: 0, y: 0, parents: [], manual: true }, [G]: { x: 10, y: 10, parents: [P], manual: true }, [N]: { x: 20, y: 20, parents: [P, G], manual: true }, [OTHER]: { x: 900, y: 0, parents: [], manual: true } },
  sizes: { [`${P}:expanded`]: { width: 600, height: 400 }, [`${OTHER}:expanded`]: { width: 500, height: 300 } },
  fit: { [G]: 'content-to-container', [OTHER]: 'content-to-container' },
}

describe('layoutScope (§16: the chip and the tooltips say what Arrange / Reset act on)', () => {
  it('nothing selected → the map; one → its name; several → the count', () => {
    expect(layoutScope([], () => undefined)).toEqual({ kind: 'map', label: 'map', keys: [] })
    expect(layoutScope([P], k => (k === P ? 'BirdBite' : undefined))).toEqual({ kind: 'one', label: 'BirdBite', keys: [P] })
    expect(layoutScope([P, OTHER], () => 'x')).toEqual({ kind: 'many', label: '2 selected', keys: [P, OTHER] })
  })
})

describe('resetHomeScope', () => {
  it('clears manual anchors, sizes and fit inside the selection only', () => {
    const next = resetHomeScope(layout, [P])
    expect(next.positions[P].manual).toBe(false); expect(next.positions[G].manual).toBe(false); expect(next.positions[N].manual).toBe(false)
    expect(next.positions[OTHER].manual).toBe(true)
    expect(next.sizes).toEqual({ [`${OTHER}:expanded`]: { width: 500, height: 300 } })
    expect(next.fit).toEqual({ [OTHER]: 'content-to-container' })
    expect(layout.positions[P].manual).toBe(true) // pure
  })
})
