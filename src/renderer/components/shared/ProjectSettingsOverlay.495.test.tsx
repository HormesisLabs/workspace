import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { Domain } from '../../../shared/types'
// The work drive is a founder surface (B-8); founder-build.mjs flips founderTools on.
vi.mock('../../../shared/feature-flags', async (orig) => {
  const m = await orig<typeof import('../../../shared/feature-flags')>()
  return { ...m, FEATURES: { ...m.FEATURES, founderTools: true } }
})
vi.mock('./ProjectSecretsTab', () => ({ ProjectSecretsTab: () => null }))
vi.mock('../../lib/toast', () => ({ toast: vi.fn(), toastError: vi.fn() }))
import { toastError } from '../../lib/toast'

it.each([
  ['settings bridge absent', {}],
  ['workspace bridge absent', undefined],
  ['work-drive reader throws', { settings: { getWorkVolume: () => { throw new Error('bridge unavailable') } } }],
])('495 settings stays usable with %s', async (_label, bridge) => {
  window.workspace = bridge as unknown as typeof window.workspace
  const onClose = vi.fn()
  render(<ProjectSettingsOverlay domain={{ id: 'offline', name: 'Offline bridge' } as Domain} onClose={onClose} />)
  fireEvent.click(screen.getByRole('button', { name: 'behavior' }))
  const select = await screen.findByLabelText('Work drive') as HTMLSelectElement
  expect(select.disabled).toBe(true)
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(onClose).toHaveBeenCalledOnce()
})
import { ProjectSettingsOverlay } from './ProjectSettingsOverlay'
it('495 project work-volume switch starts internal and saves only the selected project', async () => {
  const setWorkVolume = vi.fn(async (_id: string, volume: string) => volume)
  window.workspace = { settings: { getWorkVolume: async () => 'internal', setWorkVolume,
    getWorkerTreesMode: async () => ({ mode: 'worktree' }), getSubagentsAllowed: async () => ({ allowed: false }) } } as unknown as typeof window.workspace
  render(<ProjectSettingsOverlay domain={{ id: 'billy', name: 'BirdBite', projectPath: '/repo' } as Domain} onClose={() => {}} />)
  fireEvent.click(screen.getByRole('button', { name: 'behavior' }))
  const select = await screen.findByLabelText('Work drive') as HTMLSelectElement
  await waitFor(() => expect(select.disabled).toBe(false))
  expect(select.value).toBe('internal')
  expect(setWorkVolume).not.toHaveBeenCalled()
  fireEvent.change(select, { target: { value: 'ssd' } })
  await waitFor(() => expect(setWorkVolume).toHaveBeenCalledWith('billy', 'ssd'))
  expect(select.value).toBe('ssd')
})

it('495 a failed preference write retains the saved drive and reports the error', async () => {
  const error = new Error('disk write failed')
  window.workspace = { settings: { getWorkVolume: async () => 'internal', setWorkVolume: vi.fn(async () => { throw error }),
    getWorkerTreesMode: async () => ({ mode: 'worktree' }), getSubagentsAllowed: async () => ({ allowed: false }) } } as unknown as typeof window.workspace
  render(<ProjectSettingsOverlay domain={{ id: 'billy', name: 'BirdBite', projectPath: '/repo' } as Domain} onClose={() => {}} />)
  fireEvent.click(screen.getByRole('button', { name: 'behavior' }))
  const select = await screen.findByLabelText('Work drive') as HTMLSelectElement
  await waitFor(() => expect(select.disabled).toBe(false))
  fireEvent.change(select, { target: { value: 'ssd' } })
  await waitFor(() => expect(toastError).toHaveBeenCalledWith('Failed to save work drive', error))
  await waitFor(() => expect(select.disabled).toBe(false))
  expect(select.value).toBe('internal')
})
