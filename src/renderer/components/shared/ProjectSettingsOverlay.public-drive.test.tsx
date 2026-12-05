import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { Domain } from '../../../shared/types'
import { ProjectSettingsOverlay } from './ProjectSettingsOverlay'
vi.mock('./ProjectSecretsTab', () => ({ ProjectSecretsTab: () => null }))
vi.mock('../../lib/toast', () => ({ toast: vi.fn(), toastError: vi.fn() }))
afterEach(cleanup)

// B-8: the shipped flags (no mock) are the public build's.
it('public Project Settings offers no hard-coded volume, even with a saved external choice', async () => {
  window.workspace = { settings: { getWorkVolume: async () => 'ssd' } } as unknown as typeof window.workspace
  const { container } = render(<ProjectSettingsOverlay domain={{ id: 'p', name: 'Project' } as Domain} onClose={() => {}} />)
  fireEvent.click(screen.getByRole('button', { name: 'behavior' }))
  await screen.findByText('Workers in their own worktree')
  const options = Array.from(container.ownerDocument.querySelectorAll('option'), (o) => o.textContent)
  expect(options.filter((o) => /HormesisSSD|external SSD/i.test(o ?? ''))).toEqual([])
  expect(screen.queryByLabelText('Work drive')).toBeNull()
})
