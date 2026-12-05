/** §15 addendum: `ui.sidebarAutoCollapse` accordion — which rows fold when one is expanded. */
import { beforeEach, describe, expect, it } from 'vitest'
import { accordionGroups, foldsFor, useSidebarAccordion } from './sidebar-accordion'

describe('sidebar accordion', () => {
  beforeEach(() => useSidebarAccordion.setState({ on: false, opened: null }))
  it('off by default: nothing folds', () => {
    useSidebarAccordion.getState().open('root', 'a')
    const { on, opened } = useSidebarAccordion.getState()
    expect(on).toBe(false); expect(foldsFor(opened, on, 'root', 'b')).toBe(false)
  })
  it('on: an expanded sibling under the same parent folds; the opened row, other parents and repeats behave', () => {
    const s = useSidebarAccordion.getState(); s.setOn(true); s.open('root', 'a')
    const { on, opened } = useSidebarAccordion.getState()
    expect(foldsFor(opened, on, 'root', 'b')).toBe(true)
    expect(foldsFor(opened, on, 'root', 'a')).toBe(false)
    expect(foldsFor(opened, on, 'folder-1', 'c')).toBe(false)
    useSidebarAccordion.getState().open('root', 'a')
    expect(useSidebarAccordion.getState().opened!.seq).toBe(opened!.seq + 1)
  })
  it('expanding a group collapses every other named group of the project and opens that one', () => {
    expect([...accordionGroups(new Set(['Backend', 'Old']), ['Backend', 'Frontend', 'Testing'], 'Backend')].sort()).toEqual(['Frontend', 'Old', 'Testing'])
  })
})
