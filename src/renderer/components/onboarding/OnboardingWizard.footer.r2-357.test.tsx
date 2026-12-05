import { configure, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { OnboardingWizard } from './OnboardingWizard'

configure({ testIdAttribute: 'data-test' })

// WALK-106 §3.1 (walk/r106-nothing-1/04-consent.png): in a 1400×900 window the Connect step showed only Back in its
// footer; Allow these changes and Not now sat under the file list, inside the dialog's own scroll area.
beforeEach(() => {
  localStorage.clear()
  Object.assign(window.workspace, {
    listAgentAdapters: vi.fn(async () => [{ name: 'claude', displayName: 'Claude', available: true, binaryPath: '/usr/local/bin/claude' }]),
    openExternalUrl: vi.fn(async () => undefined),
    settings: {
      getGlobalConfigConsent: vi.fn(async () => ({
        answer: 'unasked', at: null, secondary: false, codexPresent: false,
        changes: [{ path: '/home/u/.claude.json', change: 'Adds one MCP server' }, { path: '/home/u/.claude/settings.json', change: 'Adds hooks' }],
      })),
      allowGlobalConfig: vi.fn(async () => ({ ok: true })),
      declineGlobalConfig: vi.fn(async () => ({ ok: true })),
      removeGlobalConfig: vi.fn(async () => ({ ok: true })),
    },
  })
})

describe('R2: the Connect step answers from the fixed footer', () => {
  it('Allow these changes and Not now sit in the footer beside Back, not in the scrolling body', async () => {
    const user = userEvent.setup()
    render(<OnboardingWizard onDone={() => {}} />)
    await user.click(screen.getByRole('button', { name: 'Next' }))
    await user.click(await screen.findByRole('button', { name: 'Next' }))
    const allow = await screen.findByTestId('global-config-allow')
    const foot = document.querySelector('.onb-foot') as HTMLElement
    expect(foot.contains(allow)).toBe(true)
    expect(foot.contains(screen.getByTestId('global-config-decline'))).toBe(true)
    expect(foot.contains(screen.getByRole('button', { name: 'Back' }))).toBe(true)
    expect((document.querySelector('.onb-body') as HTMLElement).contains(allow)).toBe(false)
  })
})
