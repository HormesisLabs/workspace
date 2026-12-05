import { act, fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Surface } from '../../../shared/surfaces'
import { BUILTIN_VIEWERS } from '../../../shared/surfaces'
import { SurfacesHost } from './SurfacesHost'

/** P-V3: an agent's `surfaces.open(id, { size: 'large' })` shows that one surface in full view, with a close. */

const surface = (over: Partial<Surface> = {}): Surface => ({
  id: 's1', viewer: 'release-notes', kind: 'document', title: 'Savings proposal', key: 'proposal', version: 1, supersedes: null, supersededBy: null,
  primary: false, live: false, content: { file: { source: '/w/proposal.md', snapshot: '/ud/surfaces/s1/v1/01-proposal.md', format: 'md' } }, history: [],
  provenance: { paneId: 'p1', sessionId: 's', tabId: 't1', agentName: 'Sales', provider: 'claude', group: 'Sales', projectId: 'pay', projectName: 'Payments', runId: null, nodeId: null, cwd: '/w', git: null },
  createdAt: '2026-09-25T18:34:00.000Z', updatedAt: '2026-09-25T18:34:00.000Z', seenAt: 't', ...over,
})

let push: ((p: { surfaceId: string; size?: 'default' | 'large' }) => Promise<void>) | null
beforeEach(() => {
  push = null
  ;(window as unknown as { workspace: Record<string, unknown> }).workspace = {
    readTextFile: vi.fn(async () => ({ ok: true, text: '# Proposal\n\nSave ==$412 / month==.', size: 10 })),
    surfaces: {
      list: vi.fn(async () => ({ surfaces: [surface(), surface({ id: 's2', title: 'Other', key: 'other' })] })),
      get: vi.fn(async () => ({ surface: surface() })),
      viewers: vi.fn(async () => ({ viewers: BUILTIN_VIEWERS })),
      seen: vi.fn(async () => ({ surface: surface() })),
      counts: vi.fn(async () => ({ unseen: {}, total: {} })),
      onUpdated: vi.fn(() => () => {}),
      onOpen: vi.fn((cb: typeof push) => { push = cb; return () => {} }),
    },
  }
})

describe('SurfacesHost full view (P-V3)', () => {
  it("size 'large': the centred dialog is marked large, shows the surface with its highlight, and has a close", async () => {
    render(<SurfacesHost />)
    await act(async () => { await push?.({ surfaceId: 's1', size: 'large' }) })
    const dialog = await screen.findByRole('dialog')
    expect(dialog).toHaveAttribute('data-size', 'large')
    expect((await screen.findByText('$412 / month')).tagName).toBe('MARK')
    expect(screen.getByRole('button', { name: 'Close' })).toBeInTheDocument()
  })
  it('an agent opening it large takes focus from where the founder was typing, so Escape closes it at once (Verifier C, 215)', async () => {
    const typing = document.createElement('textarea'); document.body.appendChild(typing); typing.focus()
    render(<SurfacesHost />)
    await act(async () => { await push?.({ surfaceId: 's1', size: 'large' }) })
    const dialog = await screen.findByRole('dialog')
    expect(dialog.contains(document.activeElement)).toBe(true)
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    typing.remove()
  })
  it('no size: the pop-out opens as before (not large)', async () => {
    render(<SurfacesHost />)
    await act(async () => { await push?.({ surfaceId: 's1' }) })
    expect(await screen.findByRole('dialog')).not.toHaveAttribute('data-size')
  })
})
