import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Domain } from '../../../shared/types'
import type { PlacementStatus, ProjectAccountPlacement } from '../../../shared/accounts'
vi.mock('./ProjectSecretsTab', () => ({ ProjectSecretsTab: () => null }))
vi.mock('../../lib/toast', () => ({ toast: vi.fn(), toastError: vi.fn() }))
import { toastError } from '../../lib/toast'
import { ProjectSettingsOverlay } from './ProjectSettingsOverlay'

/** Main's rule in small: a project may say 'spread' only under the accepted notice. */
function mock(accepted: boolean, project: ProjectAccountPlacement = 'inherit', withdrawn = false) {
  let mode = project
  let shown = accepted
  const status = (): PlacementStatus => ({ accepted: shown, mode: 'default', project: mode, on: shown && mode === 'spread', next: null })
  const setProject = vi.fn(async (_id: string, next: ProjectAccountPlacement) => {
    if (withdrawn) shown = false
    if (next === 'spread' && !shown) return { ok: false, error: 'accept the usage-terms notice in Settings → Accounts before spreading agents across accounts', status: status() }
    mode = next
    return { ok: true, status: status() }
  })
  window.workspace = { settings: { getWorkVolume: async () => 'internal', getWorkerTreesMode: async () => ({ mode: 'worktree' }), getSubagentsAllowed: async () => ({ allowed: false }) },
    accounts: { placement: { status: vi.fn(async () => status()), setProject } } } as unknown as typeof window.workspace
  return setProject
}
afterEach(() => { vi.mocked(toastError).mockClear() })

async function open() {
  render(<ProjectSettingsOverlay domain={{ id: 'billy', name: 'BirdBite', projectPath: '/repo' } as Domain} onClose={() => {}} />)
  fireEvent.click(screen.getByRole('button', { name: 'behavior' }))
  return within(await screen.findByRole('group', { name: 'Spread workers across accounts' }))
}

describe('511 S4 · Project settings → Behavior: spread workers across accounts', () => {
  it('starts on "As in Settings"; picking Spread saves only this project', async () => {
    const setProject = mock(true)
    const group = await open()
    expect(group.getByRole('button', { name: 'As in Settings' }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(group.getByRole('button', { name: 'Spread' }))
    await waitFor(() => expect(setProject).toHaveBeenCalledWith('billy', 'spread'))
    await waitFor(() => expect(group.getByRole('button', { name: 'Spread' }).getAttribute('aria-pressed')).toBe('true'))
    fireEvent.click(group.getByRole('button', { name: 'Don’t spread' }))
    await waitFor(() => expect(setProject).toHaveBeenLastCalledWith('billy', 'default'))
  })

  it('without the accepted notice, Spread is unavailable and says why; Don’t spread still works', async () => {
    const setProject = mock(false)
    const group = await open()
    const spread = group.getByRole('button', { name: 'Spread' }) as HTMLButtonElement
    expect(spread.disabled).toBe(true)
    expect(spread.title).toBe('Accept the usage-terms notice in Settings → Accounts first')
    fireEvent.click(group.getByRole('button', { name: 'Don’t spread' }))
    await waitFor(() => expect(setProject).toHaveBeenCalledWith('billy', 'default'))
  })

  it('a refusal from main is shown, and the switch keeps the saved choice', async () => {
    const setProject = mock(true, 'inherit', true) // a stale screen: the notice was withdrawn after it rendered
    const group = await open()
    fireEvent.click(group.getByRole('button', { name: 'Spread' }))
    await waitFor(() => expect(setProject).toHaveBeenCalledWith('billy', 'spread'))
    await waitFor(() => expect(toastError).toHaveBeenCalledWith('Could not change where workers start', expect.any(Error)))
    expect(group.getByRole('button', { name: 'As in Settings' }).getAttribute('aria-pressed')).toBe('true')
    expect((group.getByRole('button', { name: 'Spread' }) as HTMLButtonElement).disabled).toBe(true)
  })
})
