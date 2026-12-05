/** K12, ruled by the founder 24 Sep ("Everything scales down"): the map zooms like Figma. An agent's representation is
 *  the same at every zoom stop — no card → chip → dot for anyone. Only group-resize compression (`home-compress`, its
 *  owner's rules) may reduce a member, and it does so identically at every zoom. */
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { homeContainers } from '../home-containers'
import { mount, scene, NOW } from '../home-layout-invariants.fixtures'
import { useLodScene } from './useLodScene'

afterEach(() => { cleanup(); localStorage.clear() })
const cast = ['a', 'b', 'c', 'd', 'e', 'f'].map((paneId, i) => ({ paneId, sessionId: paneId, title: paneId, group: 'Backend', projectId: 'p', projectName: 'P', state: i < 2 ? 'working' : 'idle', lastOutputAt: NOW }))

describe('K12: one representation at every zoom', () => {
  it('every agent is the same place (rep, anchor, size) at every zoom from 0.1 to 3, and that place is its Near card', () => {
    const s = scene({ agents: cast, runs: [], receipts: [] }), f = mount(s), containers = homeContainers(f.model, s.layout.sizes)
    const agents = f.model.nodes.filter((n) => n.kind === 'agent')
    const { result, rerender } = renderHook(({ zoom }) => useLodScene(f.model, containers, zoom, NOW), { initialProps: { zoom: 1 } })
    const near = agents.map((n) => result.current.place(n.id))
    expect(near.every((p) => p?.rep === 'card' && p.hold === undefined)).toBe(true)
    for (const zoom of [3, 1.25, 0.8, 0.6, 0.45, 0.3, 0.2, 0.12, 0.1, 0.45, 1]) {
      rerender({ zoom })
      expect(agents.map((n) => result.current.place(n.id)), `z ${zoom}`).toEqual(near)
      expect(result.current.renderStop, `z ${zoom}`).toBe(0)
      expect(result.current.renderZoom, `z ${zoom}`).toBe(zoom)
    }
  })
})
