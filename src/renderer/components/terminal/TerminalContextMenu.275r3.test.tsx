/** 275 r3 (VERDICT F3): the terminal's "Move to account" block listed every account twice — "‹account› · 57 % left" and
 *  again "‹account› · 57 % left · when idle" — with no divider, so "Rename pane…" read as part of the list.
 *  Now: one row per account; "when idle" is that row's secondary control (both moves stay reachable); dividers before and
 *  after the block. */
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { TerminalContextMenu, type Action } from './TerminalContextMenu'

afterEach(() => cleanup())
const targets = [
  { id: 'acct-b', label: 'billy@work', quota: { weekLeftPercent: 57, stale: false } },
  { id: 'acct-c', label: 'alexis@home', quota: { weekLeftPercent: 91, stale: false } },
]
const mount = () => {
  const fired: Action[] = []
  render(<TerminalContextMenu x={10} y={10} selection="" moveTargets={targets} onAction={a => fired.push(a)} onClose={() => {}} />)
  return fired
}
const block = () => screen.getByRole('group', { name: 'Move to account' })
const isDivider = (e: Element | null) => !!e && e.classList.contains('h-px') && !e.textContent

describe('275 r3 terminal menu: Move to account', () => {
  it('each account appears on exactly one row', () => {
    mount()
    for (const t of targets) expect(screen.getAllByText(new RegExp(t.label.replace('.', '\\.')))).toHaveLength(1)
  })
  it('the row moves now; its "when idle" control queues the move for the next idle boundary', () => {
    for (const t of targets) {
      let fired = mount()
      fireEvent.click(within(block()).getByRole('button', { name: new RegExp(`^${t.label} · `) }))
      expect(fired).toEqual([{ kind: 'moveToAccount', accountId: t.id, label: t.label }])
      cleanup(); fired = mount()
      fireEvent.click(within(block()).getByRole('button', { name: `Move to ${t.label} when idle` }))
      expect(fired).toEqual([{ kind: 'moveToAccount', accountId: t.id, label: t.label, when: 'idle' }])
      cleanup()
    }
  })
  it('the "when idle" control is secondary text inside the account row, not a row of its own', () => {
    mount()
    const idle = within(block()).getByRole('button', { name: `Move to ${targets[0].label} when idle` })
    expect(idle.textContent).toBe('when idle')
    expect(idle.parentElement!.textContent).toMatch(new RegExp(`^${targets[0].label} · 57 % left`))
  })
  it('the block has a divider before and after it', () => {
    mount()
    expect(isDivider(block().previousElementSibling)).toBe(true)
    expect(isDivider(block().nextElementSibling)).toBe(true)
  })
})
