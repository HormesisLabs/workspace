/** 235 r2: the menu's path, end to end. useHomeLayout.arrangeSelection (Layout ▸ "Arrange <project>" = Tidy, "Arrange 2
 *  selected" = pack) is driven through the REAL hook on a seeded saved layout (verifier F's hook probe, as assertions):
 *  after the first click, no later click writes — no commit, no undo entry, no toast — as placed and after a fractional
 *  nudge; and every commit undoes in one step. */
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { HOME_LAYOUT_KEY, headerLayoutKey } from './home-layout'
import { drag, FIXTURES, mount, rawModel, type Scene } from './home-layout-invariants.fixtures'
import { useHomeLayout } from './useHomeLayout'

const AREA = { width: 1272, height: 845 }
afterEach(() => { cleanup(); localStorage.clear() })

/** Seed the scene's layout as the saved document, mount the hook, select `keys`, click Arrange `clicks` times. */
function clicksThroughHook(s: Scene, keys: string[], mode: 'tidy' | 'arrange', clicks = 5) {
  localStorage.setItem(HOME_LAYOUT_KEY, JSON.stringify(s.layout))
  const raw = rawModel(s)
  const { result } = renderHook(() => useHomeLayout(raw, true))
  for (const key of keys) act(() => result.current.toggleSelected(key))
  const commits: boolean[] = []
  for (let n = 1; n <= clicks; n++) {
    const before = result.current.lastAction?.id
    act(() => result.current.arrangeSelection(mode, AREA))
    commits.push(result.current.lastAction?.id !== before)
  }
  let undos = 0
  while (result.current.canUndo && undos < 20) { act(() => result.current.undo()); undos++ }
  return { commits, undos }
}

const NUDGES: Array<{ x: number; y: number } | null> = [null, { x: 0.3, y: 0.2 }, { x: 21.25, y: -9.5 }]
const projects = (s: Scene) => rawModel(s).groups.filter(g => g.kind === 'project').map(g => headerLayoutKey('project', g.key))

describe('235 r2: Arrange through the hook writes once, then never again', () => {
  const cases = FIXTURES.flatMap(f => NUDGES.map(n => [f.name, n] as [string, { x: number; y: number } | null]))
  it.each(cases)('%s (nudge %o): Tidy the first project ×5 — clicks 2–5 commit nothing', (name, nudge) => {
    const f = FIXTURES.find(x => x.name === name)!
    let s = f.build(); const m = mount(s)
    const key = projects(s)[0]
    if (nudge) { s = drag(s, m.model, key, nudge); mount(s) }
    const { commits, undos } = clicksThroughHook(s, [key], 'tidy')
    expect(commits.slice(1), `commits per click ${JSON.stringify(commits)}`).toEqual([false, false, false, false])
    expect(undos).toBe(commits.filter(Boolean).length)
  })
  it.each(FIXTURES.map(f => [f.name] as [string]))('%s: Arrange two selected projects ×5 — clicks 2–5 commit nothing', name => {
    const s = FIXTURES.find(x => x.name === name)!.build(); mount(s)
    const keys = projects(s).slice(0, 2)
    if (keys.length < 2) return
    const { commits, undos } = clicksThroughHook(s, keys, 'arrange')
    expect(commits.slice(1), `commits per click ${JSON.stringify(commits)}`).toEqual([false, false, false, false])
    expect(undos).toBe(commits.filter(Boolean).length)
  })
})
