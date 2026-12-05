import { beforeEach, describe, expect, it, vi } from 'vitest'
import { drawerChipShown, resetDrawerSeenForTests } from './drawer-seen'

/** 557: a brand-new workspace's top row has no "0 tasks · 0 open"; a chip appears at its list's first row and stays. */
const spec = (id: string, count: number, rows = 0, listed?: number) => ({ id, count, listed, groups: rows ? [{ key: 'p', head: 'p', rows: Array.from({ length: rows }, (_, i) => ({ id: `${i}`, text: '', node: null })) }] : [] })

beforeEach(() => { localStorage.clear(); resetDrawerSeenForTests() })

describe('557 drawerChipShown', () => {
  it('a list that has never had anything: no chip', () => {
    expect(drawerChipShown(spec('tasks', 0))).toBe(false)
    expect(drawerChipShown(spec('requests', 0))).toBe(false)
  })

  it('the first row shows it, and it stays at 0 afterwards (no coming and going with the count)', () => {
    expect(drawerChipShown(spec('requests', 1, 1))).toBe(true)
    expect(drawerChipShown(spec('requests', 0))).toBe(true)
  })

  it('remembered across restarts (this viewer\'s storage)', () => {
    drawerChipShown(spec('tasks', 2, 2))
    resetDrawerSeenForTests()
    expect(drawerChipShown(spec('tasks', 0))).toBe(true)
    expect(drawerChipShown(spec('requests', 0)), 'per drawer').toBe(false)
  })

  it('an unseen drawer reads storage once, not on every render', () => {
    const reads = vi.spyOn(localStorage, 'getItem')
    try {
      for (let i = 0; i < 50; i++) drawerChipShown(spec('requests', 0))
      expect(reads.mock.calls.filter(([k]) => k === 'hw.home.drawer.seen.requests')).toHaveLength(1)
    } finally { reads.mockRestore() }
  })

  it('a closed-only list (tasks done) counts as having had something', () => {
    expect(drawerChipShown(spec('tasks', 0, 1, 0))).toBe(true)
  })

  it('storage that throws: decided by the list alone', () => {
    const get = Storage.prototype.getItem, set = Storage.prototype.setItem
    Storage.prototype.getItem = () => { throw new Error('denied') }
    Storage.prototype.setItem = () => { throw new Error('denied') }
    try {
      expect(drawerChipShown(spec('tasks', 0))).toBe(false)
      expect(drawerChipShown(spec('tasks', 3, 3))).toBe(true)
    } finally { Storage.prototype.getItem = get; Storage.prototype.setItem = set }
  })
})
