import { fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { beforeEach, expect, it, vi } from 'vitest'
import { TerminalTabs } from './TerminalTabs'
import { useTerminalStore, type TerminalTab } from '../../stores/terminalStore'

vi.mock('../../lib/agent-availability', () => ({ useAgentAvailable: () => true }))
vi.mock('../../lib/show-groups-in-strip', () => ({ useShowGroupsInTabStrip: () => false }))

const rename = vi.fn(async () => {})
const tab: TerminalTab = {
  id: 'tab', title: 'Codex working', cwd: '/repo', domainId: null,
  activePaneId: 'pane', tree: { kind: 'leaf', id: 'pane', sessionId: 'session', paneKind: 'codex' },
}
const props = { activeId: 'tab', onSelect: vi.fn(), onClose: vi.fn() }
beforeEach(() => {
  rename.mockClear()
  useTerminalStore.setState({ renameTabByUser: rename })
  Element.prototype.scrollIntoView = vi.fn()
})

it('preserves an in-progress rename across automatic title updates', () => {
  const { rerender } = render(<TerminalTabs {...props} tabs={[tab]} />)
  fireEvent.doubleClick(screen.getByText(tab.title))
  const input = screen.getByRole('textbox')
  fireEvent.change(input, { target: { value: 'My release' } })
  rerender(<TerminalTabs {...props} tabs={[{ ...tab, title: 'Running tests' }]} />)
  expect(input).toHaveValue('My release')
  expect(input).toHaveFocus()
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(rename).toHaveBeenCalledExactlyOnceWith('tab', 'My release')
})

it('claims a human title even when it matches the automatic title', () => {
  render(<TerminalTabs {...props} tabs={[tab]} />)
  fireEvent.doubleClick(screen.getByText(tab.title))
  fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' })
  expect(rename).toHaveBeenCalledExactlyOnceWith('tab', tab.title)
})

it('Escape cancels without saving the draft', () => {
  render(<TerminalTabs {...props} tabs={[tab]} />)
  fireEvent.doubleClick(screen.getByText(tab.title))
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Discard me' } })
  fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' })
  expect(rename).not.toHaveBeenCalled()
})

it('498: archive-tier metadata and fresh parent callbacks do not render or measure the tab strip', () => {
  const read = vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(100)
  const oldSelect = vi.fn(), nextSelect = vi.fn()
  const { rerender } = render(<TerminalTabs {...props} onSelect={oldSelect} tabs={[tab]} />)
  read.mockClear()
  for (let i = 0; i < 40; i++) {
    const tree = { ...tab.tree, archived: { at: 1, reason: 'manual' as const, archivedTierAt: i + 1 } }
    rerender(<TerminalTabs {...props} onSelect={nextSelect} onClose={() => {}} tabs={[{ ...tab, tree }]} />)
  }
  expect(read).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText(tab.title))
  expect(nextSelect).toHaveBeenCalledWith('tab')
  expect(oldSelect).not.toHaveBeenCalled()
  read.mockRestore()
})
