/** 266c r2 (verifier, VERDICT-266c): on the founder's REAL saved layout (release255, 1 Oct 09:12), the second
 *  Layout → Arrange click wrote again: 656 positions moved and his biggest project went 903×1346 → 1344×810. The
 *  hand-placed container refit (266c) measures a container from its drawn rect, so the rect the first pack left packed
 *  differently once more. Arrange now writes its fixed point: one click, and a second writes nothing. The shape is his,
 *  anonymised (home-captured-266c.data.ts: saved anchors, sizes and fit modes of the 41 visible panes). Real hook
 *  (`useHomeLayout.autoArrange`, with its pins/holds), real render between the clicks. r3: Re-arrange all too (below). */
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { HOME_LAYOUT_KEY, loadLayout, readLayout } from './home-layout'
import { agent, mount, rawModel, scene, type Scene } from './home-layout-invariants.fixtures'
import { homeCompress } from './home-compress'
import { arrangeHome } from './home-layout'
import { containerViolations } from './home/container-invariants'
import { captured266c } from './home-captured-266c.data'
import { useHomeLayout } from './useHomeLayout'

afterEach(() => { cleanup(); localStorage.clear() })
const AREA = { width: 1272, height: 845 }

/** His 41 visible panes, rebuilt from the saved membership (a lead stays in its saved leads group). */
function founder(state: (i: number) => string): Scene {
  const { layout, membership, projects } = captured266c
  const agents = membership.map(([key, project, group], i) => agent(JSON.parse(key.slice('node:'.length))[1], project, (layout.positions[key]?.parents ?? []).some(p => p.includes('::@leadership')) ? 'Lead' : group || null, state(i), { title: `Agent ${i}`, projectName: projects[project] ?? project }))
  return scene({ runs: [], agents, receipts: [], options: { layoutWidth: 1272 }, layout: readLayout(JSON.stringify(layout)) })
}

it.each([['idle', () => 'idle'], ['mixed', (i: number) => i % 3 ? 'idle' : 'working']] as const)('his real layout (%s): the first Arrange writes, a second Arrange writes nothing and every container holds', (_name, state) => {
  const s = founder(state)
  mount(s)
  localStorage.setItem(HOME_LAYOUT_KEY, JSON.stringify(s.layout))
  const raw = rawModel(s), { result } = renderHook(() => useHomeLayout(raw, true))
  const click = () => { const id = result.current.lastAction?.id; act(() => result.current.autoArrange(AREA)); return id !== result.current.lastAction?.id }
  expect(click(), 'the first Arrange writes').toBe(true)
  const after = { ...s, layout: loadLayout() }; mount(after)
  expect(containerViolations(homeCompress(arrangeHome(raw, after.layout), after.layout).model, after.layout)).toEqual([])
  const bytes = localStorage.getItem(HOME_LAYOUT_KEY)
  expect(click(), 'a second Arrange writes nothing').toBe(false)
  expect(localStorage.getItem(HOME_LAYOUT_KEY)).toBe(bytes)
})

/** 266c r3 (VERDICT-266c-r2 F2): Re-arrange all had no settle loop, so a second click could still move things (up to 56 px on
 *  his layouts). Real hook, real render between the clicks: the second Re-arrange all is "Nothing to re-arrange", no write. */
it.each([['idle', () => 'idle'], ['mixed', (i: number) => i % 3 ? 'idle' : 'working']] as const)('his real layout (%s): a second Re-arrange all writes nothing, and an Arrange after it neither', (_name, state) => {
  const s = founder(state)
  mount(s)
  localStorage.setItem(HOME_LAYOUT_KEY, JSON.stringify(s.layout))
  const raw = rawModel(s), { result } = renderHook(() => useHomeLayout(raw, true))
  const written = (fn: () => void) => { const id = result.current.lastAction?.id; act(fn); return id !== result.current.lastAction?.id }
  expect(written(() => result.current.rearrangeAll(AREA)), 'the first Re-arrange all writes').toBe(true)
  const bytes = localStorage.getItem(HOME_LAYOUT_KEY)
  expect(written(() => result.current.rearrangeAll(AREA)), 'a second Re-arrange all writes nothing').toBe(false)
  expect(result.current.arrangeNotice?.message).toBe('Nothing to re-arrange: the map is already arranged.')
  expect(written(() => result.current.autoArrange(AREA)), 'nor does an Arrange after it').toBe(false)
  expect(localStorage.getItem(HOME_LAYOUT_KEY)).toBe(bytes)
})
