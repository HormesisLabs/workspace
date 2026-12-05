import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CodexUsageChips } from './CodexUsageChip'
import type { CodexUsageHome } from '../../../shared/codex-usage'

/**
 * 206 (PM ruling): the Codex chip names its account the way `codex login status` does — the email when the CLI
 * gives one (212: main adds the id_token's email for a ChatGPT login), else "Codex · ChatGPT login". The mark says
 * "Codex" on the chip's face.
 */
const now = Date.now()
const home = (login?: CodexUsageHome['login'], label = 'codex'): CodexUsageHome => ({ label, dir: `~/.${label}`, ...(login ? { login } : {}),
  reading: { ok: true, source: 'codex-rollout-undocumented', observedAt: now - 60_000, stale: false, planType: 'pro', limitId: 'codex',
    windows: [{ windowMinutes: 10080, usedPercent: 38, resetsAt: Math.floor(now / 1000) + 86400, expired: false }] } })
const show = (homes: CodexUsageHome[]) => {
  ;(window as unknown as { workspace: unknown }).workspace = { codexUsage: vi.fn(async () => ({ checkedAt: now, homes })) }
  render(<CodexUsageChips rows={[]} />)
}

afterEach(cleanup)

describe('Codex chip account (206)', () => {
  it('a ChatGPT login with no email reads "ChatGPT login" beside the mark, "Codex · ChatGPT login" on hover', async () => {
    show([home({ kind: 'chatgpt' })])
    const chip = await waitFor(() => screen.getByRole('button', { name: /^Codex · ChatGPT login · / }))
    expect(chip.querySelector('[data-provider-mark]')?.getAttribute('data-provider-mark')).toBe('codex')
    expect(chip.querySelector('.account-chip-name')?.textContent).toBe('ChatGPT login')
    expect(chip.getAttribute('title')).toMatch(/^Codex · ChatGPT login · Codex \(~\/\.codex\)/)
  })

  it('the email, when the CLI names it', async () => {
    show([home({ kind: 'email', email: 'alexmo@mail.test' })])
    const chip = await waitFor(() => screen.getByRole('button', { name: /^Codex · alexmo@mail\.test · / }))
    expect(chip.querySelector('.account-chip-name')?.textContent).toBe('alexmo') // 264: the local part; the email leads the hover
  })

  it('nothing known (the CLI failed): no invented name — the default home shows its mark alone', async () => {
    show([home({ kind: 'unknown' }), home(undefined, 'codex-work')])
    await waitFor(() => expect(screen.getAllByRole('button')).toHaveLength(2))
    const [main, work] = screen.getAllByRole('button')
    expect(main.querySelector('.account-chip-name')).toBeNull()
    expect(main.getAttribute('title')).toMatch(/^Codex \(~\/\.codex\)/)
    expect(work.querySelector('.account-chip-name')?.textContent).toBe('codex-work')
  })
})
