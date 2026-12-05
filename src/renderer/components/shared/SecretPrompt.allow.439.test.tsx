import { act, fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SecretPromptMeta } from '../../../shared/secrets'
import { SecretPrompt } from './SecretPrompt'

/**
 * 439 slice 1: the dialog's allow choice for a shared key (main opens it from the card's Details… or any 433 surface).
 * Nothing is typed: Allow / Decline / Later, and "Share with all projects and allow". Made-up names only.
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
  requestId: 'req-1', name: 'ELEVENLABS_API_KEY', kind: 'allow', projectName: 'BirdBite', purpose: 'trailer voiceover', requestedBy: 'Zoe',
  scope: 'project', destinations: ['exec'], expiresAt: '2026-10-18T08:00:00.000Z', ...over,
})

describe('439 SecretPrompt: allow a shared key', () => {
  it('asks to allow, with no value field; Allow answers for that project only', async () => {
    render(<SecretPrompt />)
    act(() => open!(meta()))
    expect(screen.getByRole('dialog')).toHaveTextContent('Shared key ELEVENLABS_API_KEY')
    expect(screen.getByRole('dialog')).toHaveTextContent('Zoe asks to use it in BirdBite: trailer voiceover')
    expect(document.querySelector('input')).toBeNull()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Allow for BirdBite' })) })
    expect(secrets.allow).toHaveBeenCalledWith({ requestId: 'req-1' })
    expect(secrets.submit).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('"Share with all projects and allow" widens the share; Decline declines; an error stays on screen', async () => {
    render(<SecretPrompt />)
    act(() => open!(meta()))
    secrets.allow.mockResolvedValueOnce({ ok: false, error: 'ELEVENLABS_API_KEY is no longer shared with BirdBite.' })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Allow for BirdBite' })) })
    expect(screen.getByRole('alert')).toHaveTextContent('no longer shared')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Share with all projects and allow' })) })
    expect(secrets.allow).toHaveBeenLastCalledWith({ requestId: 'req-1', shareAll: true })
    act(() => open!(meta({ requestId: 'req-2' })))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Decline' })) })
    expect(secrets.decline).toHaveBeenCalledWith({ requestId: 'req-2' })
  })

  it('the founder\'s own rotation of a shared key keeps the masked input and says every project gets the new value', () => {
    render(<SecretPrompt />)
    act(() => open!(meta({ kind: 'rotate', org: true, projectName: 'Hormesis Labs', purpose: 'ElevenLabs TTS for voiceovers', requestedBy: 'you' })))
    expect(screen.getByRole('dialog')).toHaveTextContent('New value for ELEVENLABS_API_KEY')
    expect(screen.getByRole('dialog')).toHaveTextContent('Every project allowed to use this shared key gets the new value on its next use.')
    expect(screen.getByRole('dialog')).not.toHaveTextContent('you asks')
    expect(document.querySelector('input[type="password"]')).not.toBeNull()
  })
})
