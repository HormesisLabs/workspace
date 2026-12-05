import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ProjectSettingsOverlay } from './ProjectSettingsOverlay'
import { sharedLabel } from './ProjectSecretsTab'
import type { Domain } from '../../../shared/types'
import type { FounderSecretRow } from '../../../shared/secrets'

/** 443 r1 (PM rule 5): Project settings → Secrets lists the project's stored secrets by name (never a value), and
 *  "Replace value…" asks main to open the masked dialog for a rotation the founder started. */
const row = (name: string, last4 = ''): FounderSecretRow => ({
  name, last4, createdAt: '2026-10-17T16:41:00Z', updatedAt: '2026-10-18T07:00:00Z', lastUsedAt: null, consumers: [], scope: 'project', destinations: ['exec'], purpose: 'post the ads report',
})
const listForFounder = vi.fn()
const replace = vi.fn()
beforeEach(() => {
  listForFounder.mockReset().mockResolvedValue({ secrets: [row('META_ADS_TOKEN', 'ALUE'), row('FB_PAGE_ACCESS_TOKEN')] })
  replace.mockReset().mockResolvedValue({ ok: true })
  ;(window as unknown as { workspace: unknown }).workspace = { secrets: { listForFounder, replace }, updateDomain: vi.fn(), domains: { update: vi.fn() } }
})
const domain = { id: 'p443', name: 'Roboshop', projectPath: '/tmp/roboshop', muteToasts: false } as unknown as Domain

describe('443 r1: Project settings → Secrets', () => {
  it('lists the stored names (no value), and Replace value… asks main for the founder\'s own rotation', async () => {
    render(<ProjectSettingsOverlay domain={domain} onClose={() => undefined} />)
    fireEvent.click(screen.getByRole('button', { name: 'secrets' }))
    await waitFor(() => expect(screen.getAllByTestId('project-secret-row')).toHaveLength(2))
    expect(listForFounder).toHaveBeenCalledWith({ projectId: 'p443' })
    expect(screen.getByText('META_ADS_TOKEN')).toBeTruthy()
    expect(screen.getByText(/…ALUE/)).toBeTruthy()
    fireEvent.click(screen.getAllByRole('button', { name: 'Replace value…' })[0])
    await waitFor(() => expect(replace).toHaveBeenCalledWith({ projectId: 'p443', name: 'META_ADS_TOKEN' }))
  })

  it('r2: a shared key\'s row says how widely it is shared, and its Replace asks main the same way', async () => {
    listForFounder.mockResolvedValueOnce({ secrets: [{ ...row('META_ADS_TOKEN', 'ALUE'), org: true, shared: 3 }, { ...row('ORG_WIDE', 'WIDE'), org: true, shared: 'all' }, row('OWN')] })
    render(<ProjectSettingsOverlay domain={domain} onClose={() => undefined} />)
    fireEvent.click(screen.getByRole('button', { name: 'secrets' }))
    await waitFor(() => expect(screen.getAllByTestId('project-secret-row')).toHaveLength(3))
    const rows = screen.getAllByTestId('project-secret-row')
    expect(rows[0].textContent).toContain('Shared · 3 projects')
    expect(rows[1].textContent).toContain('Shared · all projects')
    expect(rows[2].textContent).not.toContain('Shared')
    fireEvent.click(screen.getAllByRole('button', { name: 'Replace value…' })[0])
    await waitFor(() => expect(replace).toHaveBeenCalledWith({ projectId: 'p443', name: 'META_ADS_TOKEN' }))
    expect(sharedLabel(1)).toBe('Shared · 1 project')
  })

  it('an empty project and an error say so', async () => {
    listForFounder.mockResolvedValueOnce({ secrets: [] })
    const { unmount } = render(<ProjectSettingsOverlay domain={domain} onClose={() => undefined} />)
    fireEvent.click(screen.getByRole('button', { name: 'secrets' }))
    await screen.findByText('No secrets stored for this project.')
    unmount()
    listForFounder.mockResolvedValueOnce({ error: 'secrets are off: the secret store is locked (x).' })
    render(<ProjectSettingsOverlay domain={domain} onClose={() => undefined} />)
    fireEvent.click(screen.getByRole('button', { name: 'secrets' }))
    expect((await screen.findByRole('alert')).textContent).toContain('locked')
  })
})
