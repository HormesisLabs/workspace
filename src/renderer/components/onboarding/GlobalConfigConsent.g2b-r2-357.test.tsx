import { configure, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { GlobalConfigConsent } from './GlobalConfigConsent'
import { connectionLabel, type GlobalConfigConsentState } from '../../../shared/global-config-consent'

configure({ testIdAttribute: 'data-test' })

/**
 * G2b round 2 (357, Codex review item 4). The CLI lookup behind "Connected" can fail (`which` itself fails or times out,
 * or it missed without the login PATH). Main sends `null` for such a CLI: unknown. The panel never says "Connected" over
 * it and never turns the dot green, and it does not say "isn't installed" either.
 */
const claudeFiles = [
  { path: '/home/u/.claude.json', change: 'Adds one MCP server' },
  { path: '/home/u/.claude/settings.json', change: 'Adds hooks' },
  { path: '/home/u/.claude/skills/hormesis-workspace/SKILL.md', change: 'Adds a skill' },
]
const codexFiles = [
  { path: '/home/u/.codex/config.toml', change: 'Adds the same MCP server' },
  { path: '/home/u/.codex/hooks.json', change: 'Adds hooks' },
  { path: '/home/u/.agents/skills/hormesis-workspace/SKILL.md', change: 'Adds the Workspace skill for Codex.' },
]

function stub(first: Partial<GlobalConfigConsentState>): void {
  const state: GlobalConfigConsentState = { answer: 'allowed', at: 1, secondary: false, codexPresent: false, changes: claudeFiles, ...first }
  Object.assign(window.workspace, {
    settings: { getGlobalConfigConsent: vi.fn(async () => state), allowGlobalConfig: vi.fn(), declineGlobalConfig: vi.fn(), removeGlobalConfig: vi.fn() },
  })
}

const connection = async (): Promise<string> => {
  await screen.findByTestId('global-config-consent')
  return document.querySelector('.gcc-state > span:last-child')?.textContent ?? ''
}
const dotTone = (): string | null => document.querySelector('.gcc-state .onb-dot')?.getAttribute('data-tone') ?? null

describe('Codex 4: a CLI lookup that failed reads as unknown, never as installed', () => {
  it('Claude unknown: not "Connected", not "isn’t installed", and the dot stays grey', async () => {
    stub({ cli: { claude: null, codex: null } })
    render(<GlobalConfigConsent />)
    const text = await connection()
    expect(text).toBe('Configured for Claude: Workspace couldn’t check that Claude Code is installed')
    expect(text).not.toMatch(/Connected/)
    expect(dotTone()).toBeNull()
  })

  it('Claude installed, Codex unknown: Claude connected, Codex only configured', async () => {
    stub({ codexPresent: true, changes: [...claudeFiles, ...codexFiles], cli: { claude: true, codex: null } })
    render(<GlobalConfigConsent />)
    expect(await connection()).toBe('Connected to Claude. Configured for Codex: Workspace couldn’t check that Codex is installed')
    expect(dotTone()).toBe('ok')
  })

  it('the label: one missing and one unknown say each, in that order', () => {
    expect(connectionLabel(['claude', 'codex'], { claude: false, codex: null }))
      .toBe('Configured for Claude: Claude Code isn’t installed. Configured for Codex: Workspace couldn’t check that Codex is installed')
    expect(connectionLabel(['claude', 'codex'], { claude: null, codex: null }))
      .toBe('Configured for Claude and Codex: Workspace couldn’t check that Claude Code and Codex are installed')
    // Unchanged from A14:
    expect(connectionLabel(['claude', 'codex'], { claude: true, codex: true })).toBe('Connected to Claude and Codex')
    expect(connectionLabel(['claude', 'codex'], { claude: false, codex: false })).toBe('Configured for Claude and Codex: neither is installed')
  })
})
