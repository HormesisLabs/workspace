import { act, fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SecretPromptMeta } from '../../../shared/secrets'
import { SecretPrompt } from './SecretPrompt'

/**
 * 661 r2: the dialog for a `grant` ask (a stored secret gains a destination). Nothing is typed: Allow / Decline /
 * Later. Before, a `grant` meta would have fallen through to the value field. Made-up names only.
 */
let open: ((meta: SecretPromptMeta) => void) | undefined
let secrets: { allow: ReturnType<typeof vi.fn>; decline: ReturnType<typeof vi.fn>; submit: ReturnType<typeof vi.fn>; onPrompt: (cb: (m: SecretPromptMeta) => void) => () => void }
beforeEach(() => {
  secrets = {
    allow: vi.fn(async () => ({ ok: true })),
    decline: vi.fn(async () => ({ ok: true })),
    submit: vi.fn(async () => ({ ok: true, name: 'X' })),
    onPrompt: (cb) => { open = cb; return () => { open = undefined } },
  }
  ;(window as unknown as { workspace: Record<string, unknown> }).workspace = { ...(window as unknown as { workspace?: Record<string, unknown> }).workspace, secrets }
})

const meta = (over: Partial<SecretPromptMeta> = {}): SecretPromptMeta => ({
  requestId: 'req-1', name: 'ASC_ISSUER_ID', kind: 'grant', adds: ['env-file'], projectName: 'ToneHill', purpose: 'the review script reads it from .env', requestedBy: 'Will G.',
  scope: 'project', destinations: ['exec', 'env-file'], envFile: '.env', expiresAt: '2026-11-20T08:00:00.000Z', ...over,
})

describe('661 SecretPrompt: allow a stored secret one more use', () => {
  it('shows only what is added, has no value field, and Allow answers through the allow IPC', async () => {
    render(<SecretPrompt />)
    act(() => open!(meta()))
    const dialog = screen.getByRole('dialog')
    expect(dialog).toHaveTextContent('New use for ASC_ISSUER_ID')
    expect(dialog).toHaveTextContent('Will G. asks to also use it this way: the review script reads it from .env')
    expect(dialog).toHaveTextContent('Written into .env in the project (only if git ignores it)')
    expect(dialog).not.toHaveTextContent('Commands an agent runs') // exec is already granted: not listed as new
    expect(dialog).toHaveTextContent('nothing to paste')
    expect(document.querySelector('input')).toBeNull()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Allow' })) })
    expect(secrets.allow).toHaveBeenCalledWith({ requestId: 'req-1' })
    expect(secrets.submit).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('Decline declines; a refusal from main stays on screen', async () => {
    render(<SecretPrompt />)
    act(() => open!(meta()))
    secrets.allow.mockResolvedValueOnce({ ok: false, error: 'ASC_ISSUER_ID is no longer stored for this project.' })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Allow' })) })
    expect(screen.getByRole('alert')).toHaveTextContent('no longer stored')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Decline' })) })
    expect(secrets.decline).toHaveBeenCalledWith({ requestId: 'req-1' })
  })
})
