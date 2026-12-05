import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { StorageSettings } from './StorageSettings'
it('exposes saved automatic cleanup and an off switch; failed writes keep the saved state', async () => {
  const status = { enabled: false, scannedAt: 1, candidateBytes: 2e9, lastRun: { at: 1, freedBytes: 1e9, deleted: 4 } }
  const setEnabled = vi.fn(async (enabled: boolean) => ({ ...status, enabled }))
  window.workspace = { storage: { status: async () => status, setEnabled } } as never
  render(<StorageSettings />)
  const toggle = await screen.findByRole('switch')
  await screen.findByText(/1.00 GB/)
  expect(toggle.getAttribute('aria-checked')).toBe('false')
  fireEvent.click(toggle)
  await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('true'))
  expect(setEnabled).toHaveBeenLastCalledWith(true)
  setEnabled.mockRejectedValueOnce(new Error('settings unavailable'))
  fireEvent.click(toggle)
  await screen.findByRole('alert')
  expect(toggle.getAttribute('aria-checked')).toBe('true')
  fireEvent.click(toggle)
  await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('false'))
})
