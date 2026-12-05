import { describe, it, expect } from 'vitest'
import { tabsFor, withReportsTab } from './SettingsOverlay'

/**
 * The tab list is a FUNCTION of the licensing flag, not a module-level
 * constant computed at import time. That distinction is the whole point of
 * this file: as a constant, the flag-off behaviour was untestable — the array
 * was already built before any test could mock the flag — and a founder build
 * would have shipped whatever the checked-in value happened to be.
 */
describe('tabsFor', () => {
  it('offers the License tab when licensing is on', () => {
    expect(tabsFor(true)).toContain('license')
  })

  it('shows exactly the old settings in a founder build', () => {
    const tabs = tabsFor(false)
    expect(tabs).not.toContain('license')
    expect(tabs).toEqual(['general', 'appearance', 'workspace', 'notifications', 'railway', 'mcp', 'accounts', 'storage'])
  })

  it('adds the License tab last, so no existing tab moves', () => {
    // Tab order is muscle memory; licensing must append, never insert.
    expect(tabsFor(true).slice(0, tabsFor(false).length)).toEqual(tabsFor(false))
    expect(tabsFor(true).at(-1)).toBe('license')
  })

  it('a public build (founderTools off, accounts on) offers Accounts but never Railway (302)', () => {
    expect(tabsFor(false, false, true)).toEqual(['general', 'appearance', 'workspace', 'notifications', 'mcp', 'accounts', 'storage'])
    expect(tabsFor(true, false, true)).not.toContain('railway')
  })

  it('Accounts follows its own flag, not founderTools', () => {
    expect(tabsFor(false, true, false)).toEqual(['general', 'appearance', 'workspace', 'notifications', 'railway', 'mcp', 'storage'])
    expect(tabsFor(false, false, false)).toEqual(['general', 'appearance', 'workspace', 'notifications', 'mcp', 'storage'])
  })

  it('338: Reports appends after the existing tabs and before License, only with its flag', () => {
    expect(withReportsTab(tabsFor(false, true, true), true)).toEqual(['general', 'appearance', 'workspace', 'notifications', 'railway', 'mcp', 'accounts', 'storage', 'reports'])
    expect(withReportsTab(tabsFor(true, true, true), true).slice(-2)).toEqual(['reports', 'license'])
    expect(withReportsTab(tabsFor(true), false)).not.toContain('reports')
  })
})
