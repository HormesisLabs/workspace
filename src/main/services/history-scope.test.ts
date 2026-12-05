import { describe, it, expect, afterEach } from 'vitest'
import { inHistoryScope, claudeFolderMayBeInScope, setHistoryScopeRoots, claudeProjectFolderName, historyIsScoped } from './history-scope'

const SECONDARY = { HORMESIS_SECONDARY_INSTANCE: '1', HORMESIS_USERDATA_OVERRIDE: '/tmp/demo', HORMESIS_API_PORT: '7120' }
const set = (roots: string[]) => setHistoryScopeRoots(() => roots)
afterEach(() => setHistoryScopeRoots(null))

describe('history scope (F4c)', () => {
  it('the primary shows everything', () => {
    set([])
    expect(historyIsScoped({})).toBe(false)
    expect(inHistoryScope('/Users/founder/Work/BirdBite', {})).toBe(true)
    expect(claudeFolderMayBeInScope('-Users-founder-Work-BirdBite', {})).toBe(true)
  })

  it('a secondary shows only conversations under its registered project folders', () => {
    set(['/demo/halverin'])
    expect(inHistoryScope('/demo/halverin', SECONDARY)).toBe(true)
    expect(inHistoryScope('/demo/halverin/sub/dir', SECONDARY)).toBe(true)
    expect(inHistoryScope('/Users/founder/Work/BirdBite', SECONDARY)).toBe(false)
  })

  it('a sibling that shares a prefix is not in scope (/demo/halverin-x is not /demo/halverin)', () => {
    set(['/demo/halverin'])
    expect(inHistoryScope('/demo/halverin-x', SECONDARY)).toBe(false)
    expect(inHistoryScope('/demo/halverinx', SECONDARY)).toBe(false)
  })

  it('an unknown cwd, or no registry, shows nothing in a secondary', () => {
    set(['/demo/halverin'])
    expect(inHistoryScope(null, SECONDARY)).toBe(false)
    expect(inHistoryScope('', SECONDARY)).toBe(false)
    setHistoryScopeRoots(() => { throw new Error('db closed') })
    expect(inHistoryScope('/demo/halverin', SECONDARY)).toBe(false)
  })

  it('folder pre-filter matches Claude\'s encoding (records are still checked by cwd)', () => {
    set(['/demo/halverin.pay'])
    expect(claudeProjectFolderName('/demo/halverin.pay')).toBe('-demo-halverin-pay')
    expect(claudeFolderMayBeInScope('-demo-halverin-pay', SECONDARY)).toBe(true)
    expect(claudeFolderMayBeInScope('-demo-halverin-pay-sub', SECONDARY)).toBe(true)
    expect(claudeFolderMayBeInScope('-Users-founder-Work-BirdBite', SECONDARY)).toBe(false)
  })
})
