import { render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ClaudePlanUsageToggle } from './ClaudePlanUsageToggle'
import { __resetInstanceInfoForTest } from '../../lib/instance-info'

/** F4-r2: a secondary instance (a demo) offers no control that would write the shared Claude statusLine. */

const REASON = 'This is a separate Workspace instance (e.g. a demo). Claude/Codex setup, hooks, skills and accounts belong to your main Workspace.'
afterEach(() => __resetInstanceInfoForTest())

it('in a secondary instance, shows the one-line reason instead of the toggle', async () => {
  __resetInstanceInfoForTest()
  const set = vi.fn()
  Object.assign(window.workspace, {
    instance: { info: vi.fn(async () => ({ secondary: true, reason: REASON })) },
    claudePlanUsageStatus: vi.fn(async () => ({ enabled: true, install: 'installed' as const, chained: false })),
    setClaudePlanUsage: set,
  })
  render(<ClaudePlanUsageToggle />)
  expect(await screen.findByText(REASON)).toBeTruthy()
  await waitFor(() => expect(screen.queryByRole('checkbox')).toBeNull())
  expect(set).not.toHaveBeenCalled()
})

it('in the primary, the toggle is there as before', async () => {
  __resetInstanceInfoForTest()
  Object.assign(window.workspace, {
    instance: { info: vi.fn(async () => ({ secondary: false, reason: null })) },
    claudePlanUsageStatus: vi.fn(async () => ({ enabled: false, install: 'not-installed' as const, chained: false })),
  })
  render(<ClaudePlanUsageToggle />)
  expect(await screen.findByRole('checkbox', { name: 'Show Claude plan usage' })).toBeTruthy()
})
