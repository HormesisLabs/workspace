/** 275 r4 (VERDICT-r3 G2): the status bar's "N need you" chip opens Needs you ITSELF. Before, it only revealed the Work
 *  rail as last left: scoped to one agent (1 row under "3 need you") or with the Needs-you group closed. Now the chip
 *  dispatches its own event; Home clears the Work scope and opens the rail on the Needs-you group (other groups as left).
 *  A plain Work reveal (an agent's "Open Work", which sets a scope) keeps its scope. */
import { act, cleanup, render, renderHook, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { needsYouRevealPreferences, useNeedsYouReveal } from './needs-you'
import { HOME_NEEDS_YOU_REVEAL_EVENT, HOME_WORK_REVEAL_EVENT, revealHomeNeedsYou, revealHomeWork } from '../../lib/home-work-slot'
import { StatusBar } from '../../components/shared/StatusBar'
import { notificationCenter } from '../../stores/notificationCenter'
import type { WorkGroup } from '../home-work-model'

afterEach(() => { cleanup(); notificationCenter.reset() })

describe('the chip opens Needs you, unscoped and open (275 r4, G2)', () => {
  it('pure: the rail opens and only the Needs-you group is reopened', () => {
    expect(needsYouRevealPreferences({ closedGroups: ['Needs you', 'Done today', 'Waiting'] })).toEqual({ collapsed: false, closedGroups: ['Done today', 'Waiting'] })
    expect(needsYouRevealPreferences({ closedGroups: [] })).toEqual({ collapsed: false, closedGroups: [] })
  })

  it('Home\'s hook: the Needs-you reveal clears the scope and reopens the group; a plain Work reveal does neither', () => {
    const update = vi.fn(), clearScope = vi.fn()
    const closed: WorkGroup[] = ['Needs you', 'Done today']
    const { rerender, unmount } = renderHook(({ c }) => useNeedsYouReveal({ closedGroups: c }, update, clearScope), { initialProps: { c: closed } })
    act(() => revealHomeWork())
    expect(clearScope).not.toHaveBeenCalled()
    expect(update).not.toHaveBeenCalled()
    act(() => revealHomeNeedsYou())
    expect(clearScope).toHaveBeenCalledTimes(1)
    expect(update).toHaveBeenLastCalledWith({ collapsed: false, closedGroups: ['Done today'] })
    // It reads the preferences as they are now, not as they were at mount.
    rerender({ c: ['Needs you', 'Waiting'] })
    act(() => revealHomeNeedsYou())
    expect(update).toHaveBeenLastCalledWith({ collapsed: false, closedGroups: ['Waiting'] })
    unmount()
    act(() => revealHomeNeedsYou())
    expect(clearScope).toHaveBeenCalledTimes(2)
  })

  it('the chip dispatches the Needs-you reveal (and the Work reveal that opens the rail\'s slot)', () => {
    ;(window as unknown as { workspace: Record<string, unknown> }).workspace = { agentPanes: vi.fn(async () => []) }
    act(() => { notificationCenter.record({ id: 'n', severity: 'warn', title: 'q', pending: true, createdAt: Date.now(), attentionKey: 'k', intendedResponder: { kind: 'human', basis: 'direct-user', reason: 'r' } } as never) })
    const needs = vi.fn(), work = vi.fn()
    window.addEventListener(HOME_NEEDS_YOU_REVEAL_EVENT, needs); window.addEventListener(HOME_WORK_REVEAL_EVENT, work)
    render(<StatusBar />)
    act(() => screen.getByRole('button', { name: '1 need you — open Needs you' }).click())
    expect(needs).toHaveBeenCalledTimes(1)
    expect(work).toHaveBeenCalledTimes(1)
    window.removeEventListener(HOME_NEEDS_YOU_REVEAL_EVENT, needs); window.removeEventListener(HOME_WORK_REVEAL_EVENT, work)
  })

  it('source: Home wires the hook to its Work scope and rail preferences', () => {
    const src = readFileSync(join(__dirname, '../HomeActivityMap.tsx'), 'utf8')
    expect(src).toMatch(/useNeedsYouReveal\(workPreferences\.value, workPreferences\.update, \(\) => setWorkScope\(undefined\)\)/)
  })
})
