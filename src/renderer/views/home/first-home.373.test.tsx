/** 373 (369's fresh-install test, screenshot 08): a new user's first Home — one project, one agent — showed three pieces of
 *  internal vocabulary: a "Keep the map still · Arrange now / Not now" card, the project labelled "no lead", and the only
 *  agent under "Other agents". Each now waits until it means something: the card once there is more than one group to keep
 *  still, "no lead" once the project has more than one agent to lead, "Other agents" once the project has other groups
 *  (alone, they are just "Agents"). Rendered like SlotsIntro.331.test.tsx. */
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HomeActivityMap } from '../HomeActivityMap'
import { agent, NOW, scene, type Scene } from '../home-layout-invariants.fixtures'

const observers: Array<(entries: Array<{ contentRect: { width: number; height: number } }>) => void> = []
beforeEach(() => {
  observers.length = 0; localStorage.clear()
  vi.stubGlobal('PointerEvent', MouseEvent)
  vi.stubGlobal('ResizeObserver', class { constructor(cb: typeof observers[number]) { observers.push(cb) } observe() {} disconnect() {} })
  vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
  const zero = HTMLElement.prototype.getBoundingClientRect
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('home-map-surface') ? ({ x: 0, y: 0, left: 0, top: 0, width: 1440, height: 900, right: 1440, bottom: 900, toJSON() {} } as DOMRect) : zero.call(this)
  })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

function mountScene(s: Scene) {
  render(<HomeActivityMap runs={s.runs} agents={s.agents} receipts={s.receipts} recent={{}} now={NOW} query="" onAgent={vi.fn()} onRun={vi.fn()} onInspect={vi.fn()} />)
  act(() => { for (const cb of observers) cb([{ contentRect: { width: 1440, height: 900 } }]) })
}
const groupNames = () => [...document.querySelectorAll('.home-map-group-name')].map(e => e.textContent)
const noLead = () => document.querySelector('.home-project-no-lead')
const intro = () => screen.queryByRole('region', { name: 'Keep the map still' })

// The new user: one project, Claude on its sign-in screen, no group chosen.
const firstHome = () => scene({ runs: [], receipts: [], agents: [agent('nora', 'myfirst', null, 'blocked', { displayName: 'Nora C.', dialog: 'login' })] })

describe('373: the first Home speaks plainly', () => {
  it('one project, one agent: no "Keep the map still" card, no "no lead", and its group is "Agents"', () => {
    mountScene(firstHome())
    expect(intro()).toBeNull()
    expect(noLead()).toBeNull()
    expect(groupNames()).toEqual(['Agents'])
  })

  it('the words come back when they mean something: a second agent → "no lead"; a second group → "Other agents" and the card', () => {
    mountScene(scene({ runs: [], receipts: [], agents: [agent('nora', 'myfirst', null), agent('ravi', 'myfirst', null)] }))
    expect(noLead()?.textContent).toBe('no lead')
    expect(groupNames()).toEqual(['Agents'])
    // A2 (358): each is its own first Home (the first open now saves an arranged document with slots), and a first Home is
    // arranged, so the one-time "Keep the map still" card has nothing to offer there (it stays for maps saved before slots).
    cleanup(); localStorage.clear()
    mountScene(scene({ runs: [], receipts: [], agents: [agent('nora', 'myfirst', null), agent('ravi', 'myfirst', 'Backend')] }))
    expect(groupNames()).toEqual(expect.arrayContaining(['Other agents', 'Backend']))
    expect(intro()).toBeNull()
  })
})
