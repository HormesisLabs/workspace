import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { homeContainers } from '../home-containers'
import { mount, scene, NOW } from '../home-layout-invariants.fixtures'
import type { HomeMapModel } from '../home-map-model'
import { useLodScene } from './useLodScene'

afterEach(() => { cleanup(); localStorage.clear() })
const cast = ['a', 'b', 'c'].map(paneId => ({ paneId, sessionId: paneId, title: paneId, group: 'Backend', projectId: 'p', projectName: 'P', state: 'working', lastOutputAt: NOW }))
const fixture = () => {
  const s = scene({ agents: cast, runs: [], receipts: [] }), f = mount(s)
  const containers = homeContainers(f.model, s.layout.sizes).map(c => ({ ...c, right: c.left + 1400, bottom: c.top + 900 }))
  return { model: f.model, containers }
}
const activity = (model: HomeMapModel, state: string, now: number): HomeMapModel => ({ ...model, nodes: model.nodes.map(n => n.kind !== 'agent' ? n : ({ ...n, state, work: state === 'working' ? 'working' : 'idle', agent: { ...n.agent!, state, lastOutputAt: state === 'working' ? now : now - 86400000 } })) })
const places = (view: ReturnType<typeof useLodScene>, model: HomeMapModel) => model.nodes.filter(n => n.kind === 'agent').map(n => [n.id, view.place(n.id)])

it.each([1, .6, .3])('keeps painted placement at fixed zoom %s across sustained activity changes', zoom => {
  const f = fixture()
  const { result, rerender } = renderHook(({ model, now }) => useLodScene(model, f.containers, zoom, now), { initialProps: { model: f.model, now: NOW } })
  const before = structuredClone(places(result.current, f.model))
  for (const [i, state] of ['idle', 'working', 'waiting', 'working'].entries()) {
    const now = NOW + (i + 1) * 40000
    rerender({ model: activity(f.model, state, now), now })
    rerender({ model: activity(f.model, state, now + 10000), now: now + 10000 })
    expect(places(result.current, f.model), state).toEqual(before)
  }
})

it('keeps explicit sizing effective and activity-independent, and restores geometry after a zoom roundtrip', () => {
  const f = fixture()
  const { result, rerender } = renderHook(({ model, zoom, ratio, now }) => useLodScene(model, f.containers, zoom, now, undefined, undefined, () => ratio ? { ratio } : undefined), { initialProps: { model: f.model, zoom: .6, ratio: 0, now: NOW } })
  const original = structuredClone(places(result.current, f.model))
  rerender({ model: f.model, zoom: .6, ratio: .8, now: NOW + 1000 })
  const pinned = structuredClone(places(result.current, f.model))
  // K12 ("everything scales down"): there is no per-stop pack for a pin to re-rank, so the place is the Near card either way.
  expect(pinned).toEqual(original)
  for (const state of ['idle', 'working']) {
    rerender({ model: activity(f.model, state, NOW + 50000), zoom: .6, ratio: .8, now: NOW + 50000 })
    expect(places(result.current, f.model)).toEqual(pinned)
  }
  rerender({ model: f.model, zoom: .3, ratio: .8, now: NOW + 60000 })
  rerender({ model: f.model, zoom: .6, ratio: .8, now: NOW + 61000 })
  expect(places(result.current, f.model)).toEqual(pinned)
  rerender({ model: f.model, zoom: .6, ratio: 0, now: NOW + 62000 })
  expect(places(result.current, f.model)).toEqual(original)
})
