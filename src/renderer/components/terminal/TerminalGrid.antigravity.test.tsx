import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { TerminalGrid } from './TerminalGrid'
import { useTerminalStore } from '../../stores/terminalStore'

vi.mock('../../lib/agent-availability', () => ({
  useAgentAvailable: vi.fn((name: string) => name === 'antigravity'),
}))

import { useAgentAvailable } from '../../lib/agent-availability'

describe('TerminalGrid Antigravity entry points', () => {
  const domain = {
    id: 'dom-agy',
    name: 'Ferrous',
    projectPath: '/tmp/ferrous',
    color: '#6ea8fe',
    order: 0,
  } as unknown as Parameters<typeof TerminalGrid>[0]['domain']

  beforeEach(() => {
    useTerminalStore.setState({ tabs: {}, tabsByDomain: {}, activeTabByDomain: {} })
    vi.mocked(useAgentAvailable).mockImplementation((name: string) => name === 'antigravity')
    Object.assign(window.workspace, {
      getPath: vi.fn(async () => '/tmp'),
      createTerminal: vi.fn(async () => 'sess-agy-1'),
      tabs: { setActiveTab: vi.fn(async () => undefined) },
    })
  })

  it('shows New Antigravity in empty state and spawns an agy pane when clicked', async () => {
    const user = userEvent.setup()
    const addTab = vi.spyOn(useTerminalStore.getState(), 'addTab').mockResolvedValue(undefined)

    render(<TerminalGrid domain={domain} visible />)
    const btn = await screen.findByRole('button', { name: /New Antigravity/i })
    expect(btn).not.toBeDisabled()

    await user.click(btn)
    await waitFor(() => {
      expect(window.workspace.createTerminal).toHaveBeenCalledWith(
        expect.objectContaining({
          cwd: '/tmp/ferrous',
          domainId: 'dom-agy',
          kind: 'antigravity',
          autoCommand: 'agy',
          deferAutoCommand: true,
        }),
      )
    })
    addTab.mockRestore()
  })

  it('disables New Antigravity when agy is not found on PATH', async () => {
    vi.mocked(useAgentAvailable).mockReturnValue(false)
    render(<TerminalGrid domain={domain} visible />)
    const btn = await screen.findByRole('button', { name: /New Antigravity/i })
    expect(btn).toBeDisabled()
    expect(btn).toHaveAttribute('title', 'Antigravity CLI not found on PATH')
  })
})
