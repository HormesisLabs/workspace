/** C1 (founder.150 composition review): the Inspector's Pinned / Locked switches must reach the layout engine.
 *  Same surface simulation as HomeLayoutMenu.test.tsx. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HomeActivityMap } from '../HomeActivityMap'
import { birdBite, NOW, saveLooseMap } from '../home-layout-invariants.fixtures'
import { constraintKeyOfLayoutKey, isLockedByConstraint, isPinnedByConstraint, lockedReason, publishHomeConstraints, unlockFromAction, useHomeConstraints } from './constraints-store'
import { HOME_LAYOUT_KEY } from '../home-layout'
import { kbd } from '../../lib/platform'
// 223: Arrange and Reset are items of the Layout ▾ menu (data-layout-action), not toolbar buttons.

let surfaceWidth = 1440
const observers: Array<(entries: Array<{ contentRect: { width: number; height: number } }>) => void> = []
beforeEach(() => {
  surfaceWidth = 1440; observers.length = 0; localStorage.clear()
  useHomeConstraints.setState({ locked: new Set(), pinned: new Set() })
  vi.stubGlobal('PointerEvent', MouseEvent)
  vi.stubGlobal('ResizeObserver', class { constructor(cb: typeof observers[number]) { observers.push(cb) } observe() {} disconnect() {} })
  vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
  const zero = HTMLElement.prototype.getBoundingClientRect
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('home-map-surface') ? ({ x: 0, y: 0, left: 0, top: 0, width: surfaceWidth, height: 900, right: surfaceWidth, bottom: 900, toJSON() {} } as DOMRect) : zero.call(this)
  })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

// A2 (358): a fresh map now opens arranged (slotted groups); these interactions are on a map saved before slots (`saveLooseMap`).
function mount() {
  const s = birdBite()
  if (!localStorage.getItem(HOME_LAYOUT_KEY)) saveLooseMap(s)
  localStorage.setItem('home-collapsed-groups', JSON.stringify([]))
  render(<HomeActivityMap runs={s.runs} agents={s.agents} receipts={s.receipts} recent={s.options.recent ?? {}} now={NOW} query="" onAgent={vi.fn()} onRun={vi.fn()} onInspect={vi.fn()} />)
}
const svg = () => screen.getByLabelText('Workspace activity map')
type Box = [number, number, number, number]
function geometry(): Map<string, Box> {
  const out = new Map<string, Box>()
  for (const e of svg().querySelectorAll('.home-container-boundary[data-container-key]')) out.set(e.getAttribute('data-container-key')!, ['x', 'y', 'width', 'height'].map(k => Number(e.getAttribute(k))) as Box)
  return out
}
const PROJECT = 'header:["project","birdbite"]'

describe('constraints reach the layout engine', () => {
  it('maps layout keys to constraint keys', () => {
    expect(constraintKeyOfLayoutKey(PROJECT)).toBe('project:birdbite')
    expect(constraintKeyOfLayoutKey('header:["group","birdbite::Marketing"]')).toBe('group:birdbite::Marketing')
    expect(constraintKeyOfLayoutKey('node:["pane","bb-lead"]')).toBe('pane:bb-lead')
    expect(constraintKeyOfLayoutKey('node:["run","r1"]')).toBeUndefined()
    expect(constraintKeyOfLayoutKey('ephemeral:x')).toBeUndefined()
    publishHomeConstraints({ locked: ['project:hw'], pinned: ['group:birdbite::Marketing'] })
    expect(isPinnedByConstraint('header:["group","birdbite::Marketing"]')).toBe(true)
    expect(isPinnedByConstraint('header:["project","hw"]')).toBe(true) // locked counts as pinned
    expect(isLockedByConstraint('header:["project","hw"]')).toBe(true)
    expect(isLockedByConstraint('header:["group","birdbite::Marketing"]')).toBe(false)
  })

  it('Auto-arrange leaves a pinned project where it is while a free sibling moves', () => {
    mount()
    const before = geometry()
    const other = [...before.keys()].find(k => k.startsWith('header:["project"') && k !== PROJECT)!
    expect(other).toBeTruthy()
    act(() => publishHomeConstraints({ pinned: ['project:birdbite'] }))
    fireEvent.click((() => { fireEvent.click(screen.getByRole('button', { name: 'Layout' })); return document.querySelector('[data-layout-action="arrange"]') as HTMLElement })())
    const after = geometry()
    expect(after.get(PROJECT)).toEqual(before.get(PROJECT))
    expect(after.get(other)).not.toEqual(before.get(other))
  })

  it('without the pin the same arrange moves that project (the control)', () => {
    // L7: a fresh layout already is the tree, so arranging it moves nothing. The control: arrange around the pin (the
    // others pack around it), then drop the pin — the next arrange moves the project into the tree.
    mount()
    // L7: a fresh layout already is the tree, so arranging it as-is moves nothing. Change the content (collapse a group)
    // and arrange: the unpinned project re-trees around the change (its box changes); pinned, it would not.
    const before = geometry()
    fireEvent.click(screen.getAllByRole('button', { name: /Collapse group$/ })[0])
    fireEvent.click((() => { fireEvent.click(screen.getByRole('button', { name: 'Layout' })); return document.querySelector('[data-layout-action="arrange"]') as HTMLElement })())
    expect(geometry().get(PROJECT)).not.toEqual(before.get(PROJECT))
  })

  it('Arrange keeps a pinned container\'s user size and fit mode, not just its position', () => {
    mount()
    const GROUP = 'header:["group","birdbite::Marketing"]'
    // Give Marketing a Fixed size through the Layout menu, then pin it.
    fireEvent.click(screen.getByRole('button', { name: 'Select group Marketing' }))
    fireEvent.click(screen.getByRole('button', { name: 'Layout' }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Fit content to container/ }))
    expect(JSON.parse(localStorage.getItem(HOME_LAYOUT_KEY)!).fit).toEqual({ [GROUP]: 'content-to-container' })
    const before = geometry().get(GROUP)
    act(() => publishHomeConstraints({ pinned: ['group:birdbite::Marketing'] }))
    fireEvent.click((() => { fireEvent.click(screen.getByRole('button', { name: 'Layout' })); return document.querySelector('[data-layout-action="arrange"]') as HTMLElement })())
    expect(geometry().get(GROUP)).toEqual(before)
    const saved = JSON.parse(localStorage.getItem(HOME_LAYOUT_KEY)!)
    expect(saved.fit).toEqual({ [GROUP]: 'content-to-container' })
    expect(saved.sizes?.[`${GROUP}:expanded`]).toBeTruthy()
  })

  it('Fit to content on a locked container changes nothing and says why; Unlock from the toast lifts the lock', () => {
    mount()
    const GROUP = 'header:["group","birdbite::Marketing"]'
    fireEvent.click(screen.getByRole('button', { name: 'Select group Marketing' }))
    fireEvent.click(screen.getByRole('button', { name: 'Layout' }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Fit content to container/ }))
    const before = geometry().get(GROUP), savedBefore = localStorage.getItem(HOME_LAYOUT_KEY)
    act(() => publishHomeConstraints({ locked: ['group:birdbite::Marketing'] }))
    const toasts: Array<{ title: string; actions?: Array<{ action: string }> }> = []
    window.addEventListener('workspace-local-toast', e => toasts.push((e as CustomEvent).detail))
    fireEvent.click(screen.getByRole('button', { name: 'Layout' }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Fit container to content/ }))
    expect(geometry().get(GROUP)).toEqual(before)
    expect(localStorage.getItem(HOME_LAYOUT_KEY)).toBe(savedBefore)
    expect(toasts[0]?.title).toBe(lockedReason('Marketing', 'fit').title)
    expect(unlockFromAction(toasts[0].actions![0].action)).toBe(true)
    expect(isLockedByConstraint(GROUP)).toBe(false)
  })

  it('a locked project never starts a move gesture, and the refusal is shown with the way out', () => {
    const toasts: Array<{ title: string; detail?: string }> = []
    window.addEventListener('workspace-local-toast', e => toasts.push((e as CustomEvent).detail))
    mount()
    act(() => publishHomeConstraints({ locked: ['project:birdbite'] }))
    const before = geometry()
    const header = svg().querySelector(`[data-layout-key='${PROJECT}']`)!
    fireEvent.pointerDown(header, { button: 0, clientX: 100, clientY: 100, pointerId: 1 })
    fireEvent.pointerMove(header, { clientX: 260, clientY: 220, pointerId: 1 })
    fireEvent.pointerUp(header, { clientX: 260, clientY: 220, pointerId: 1 })
    expect(svg().getAttribute('data-home-gesture')).toBeNull()
    expect(geometry().get(PROJECT)).toEqual(before.get(PROJECT))
    expect(toasts.map(t => t.title)).toContain("Can't move: Birdbite is locked.") // the fixture's project title
    expect(toasts[0].detail).toContain(kbd('⇧⌘L'))
    expect(svg().querySelector(`.home-container-control[data-container-key='${PROJECT}']`)).toHaveAttribute('data-locked', 'true')
  })
})
