import { describe, expect, it } from 'vitest'
import { holdFold, idleRollUp } from './idle-roll-up'
import type { TerminalTab } from '../../stores/terminalStore'

const tab = (id: string, kind: 'claude' | 'shell' = 'claude'): TerminalTab => ({ id, domainId: 'd', cwd: '/w', title: id, tree: { kind: 'leaf', id: `${id}-p`, sessionId: `${id}-s`, paneKind: kind } as TerminalTab['tree'], activePaneId: `${id}-p` })
const tabs = ['sam', 'nora', 'kip', 'mia', 'rex', 'ada'].map(n => tab(n))
const states = { 'sam-s': 'working', 'nora-s': 'blocked', 'kip-s': 'idle', 'mia-s': 'idle', 'rex-s': 'idle', 'ada-s': 'unknown' } as const

describe('idleRollUp', () => {
  it('keeps every row that could want the person and folds the other idle ones onto the first idle row', () => {
    const r = idleRollUp(tabs, states, {})
    expect(r.shown.map(t => t.id)).toEqual(['sam', 'nora', 'kip', 'ada'])
    expect(r.hidden).toBe(2)
    expect(r.foldedOn).toBe('kip')
  })
  it('never folds the active tab, the return-hint tab or a non-agent tab', () => {
    const withShell = [...tabs, tab('term', 'shell')]
    const r = idleRollUp(withShell, states, { activeTabId: 'rex', returnHintTabId: 'mia' })
    expect(r.shown.map(t => t.id)).toEqual(['sam', 'nora', 'kip', 'mia', 'rex', 'ada', 'term'])
    expect(r.hidden).toBe(0)
    expect(r.foldedOn).toBeNull()
  })
  it('shows everything when unfolded, and folds nothing with one idle member', () => {
    expect(idleRollUp(tabs, states, { open: true }).shown).toHaveLength(6)
    const r = idleRollUp(tabs.slice(0, 3), states, {})
    expect(r.hidden).toBe(0)
    expect(r.foldedOn).toBeNull()
  })
})

describe('holdFold', () => {
  const busy = { ...states, 'kip-s': 'working' } as const
  it('keeps the shown fold while held and applies the new one when released', () => {
    const before = idleRollUp(tabs, states, {})
    const after = idleRollUp(tabs, busy, {})
    expect(after.shown.map(t => t.id)).toEqual(['sam', 'nora', 'kip', 'mia', 'ada'])
    const held = holdFold(before, after, true, tabs)
    expect(held.shown.map(t => t.id)).toEqual(before.shown.map(t => t.id))
    expect(held.foldedOn).toBe('kip')
    expect(holdFold(before, after, false, tabs)).toBe(after)
  })
  it('drops a tab that closed even while held, and never shows a stale row', () => {
    const before = idleRollUp(tabs, states, {})
    const remaining = tabs.filter(t => t.id !== 'nora')
    const held = holdFold(before, idleRollUp(remaining, states, {}), true, remaining)
    expect(held.shown.map(t => t.id)).toEqual(['sam', 'kip', 'ada'])
    expect(held.hidden).toBe(2)
  })
})
