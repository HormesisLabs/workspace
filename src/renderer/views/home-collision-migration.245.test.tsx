import { act, cleanup, renderHook } from '@testing-library/react'
import { createHash } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { agent, mount, rawModel, scene } from './home-layout-invariants.fixtures'
import { arrangeHome, HOME_LAYOUT_KEY, headerLayoutKey, nodeLayoutKey, saveLayout } from './home-layout'
import { homeContainers } from './home-containers'
import { useHomeLayout } from './useHomeLayout'

// An old document with real saved card reserves. Hashes below were recorded on 240,
// before r2: compare the entire serialized document, not just its migration flag.
function legacy() {
  const s = scene({ runs: [], receipts: [], options: { collapsedGroups: ['workspace::Docs'] }, agents: [agent('infra', 'workspace', 'Infra', 'idle'), agent('backend', 'workspace', 'Backend', 'idle'), agent('docs', 'workspace', 'Docs', 'idle')] })
  mount(s)
  for (const n of rawModel(s).nodes) {
    const p = s.layout.positions[nodeLayoutKey(n)]
    if (p) p.detailHeight = 32
  }
  s.layout.fit = { [headerLayoutKey('project', 'workspace')]: 'content-to-container' }
  for (const p of Object.values(s.layout.positions)) p.manual = true
  delete s.layout.geometry
  arrangeHome(rawModel(s), s.layout)
  saveLayout(s.layout)
  return s
}
afterEach(() => { cleanup(); localStorage.clear(); vi.restoreAllMocks(); vi.useRealTimers() })

it.each(['membership', 'collapse', 'membership then collapse'] as const)('245-r3: %s keeps the old document byte-identical to 240', change => {
  vi.useFakeTimers()
  const s = legacy()
  const hook = renderHook(({ raw }) => useHomeLayout(raw, true), { initialProps: { raw: rawModel(s) } })
  act(() => vi.advanceTimersByTime(600))
  const writes = vi.spyOn(localStorage, 'setItem')
  if (change.includes('membership')) {
    s.agents = s.agents.map(a => a.group === 'Infra' ? { ...a, group: 'Backend' } : a)
    hook.rerender({ raw: rawModel(s) })
    act(() => vi.advanceTimersByTime(600))
  }
  if (change.includes('collapse')) {
    s.options = { ...s.options, collapsedGroups: ['workspace::Backend'] }
    hook.rerender({ raw: rawModel(s) })
    act(() => vi.advanceTimersByTime(600))
  }
  const doc = localStorage.getItem(HOME_LAYOUT_KEY)!
  expect(JSON.parse(doc).geometry.paintedCollisions).toBeUndefined()
  expect({ bytes: createHash('sha256').update(doc).digest('hex'), writes: writes.mock.calls.filter(([k]) => k === HOME_LAYOUT_KEY).length }).toMatchSnapshot()
  hook.unmount()
})

it.each(['group', 'project'] as const)('245-r3: an explicit %s resize migrates in one write and undoes exactly', kind => {
  vi.useFakeTimers()
  const s = legacy(), raw = rawModel(s)
  const { result } = renderHook(() => useHomeLayout(raw, true))
  act(() => vi.advanceTimersByTime(600))
  const before = localStorage.getItem(HOME_LAYOUT_KEY)
  const box = homeContainers(result.current.model, result.current.sizes).find(c => c.kind === kind)!
  const writes = vi.spyOn(localStorage, 'setItem')
  act(() => result.current.resizeContainer(box.sizeKey, box.right - box.left + 40, box.bottom - box.top + 40))
  expect(JSON.parse(localStorage.getItem(HOME_LAYOUT_KEY)!).geometry.paintedCollisions).toBe(true)
  expect(writes.mock.calls.filter(([k]) => k === HOME_LAYOUT_KEY)).toHaveLength(1)
  act(() => result.current.undo())
  expect(localStorage.getItem(HOME_LAYOUT_KEY)).toBe(before)
})
