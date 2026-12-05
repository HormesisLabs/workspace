import { configure, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { ConsentUpdateDialog } from './ConsentUpdateDialog'
import { GlobalConfigConsent } from './GlobalConfigConsent'
import type { GlobalConfigConsentState } from '../../../shared/global-config-consent'

configure({ testIdAttribute: 'data-test' })

/**
 * G2b (357 pre-release). A14: "Connected" names only a CLI that is installed; files written for a missing one read
 * "configured". A8: an Allow names the files the screen listed, and a Codex found after a Claude-only Allow is asked
 * about once, in the update dialog, with its own reason.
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

function stub(first: Partial<GlobalConfigConsentState>) {
  let state: GlobalConfigConsentState = { answer: 'allowed', at: 1, secondary: false, codexPresent: false, changes: claudeFiles, ...first }
  const calls = {
    allow: vi.fn(async (_a?: unknown) => { state = { ...state, answer: 'allowed', uncovered: undefined, askUpdate: undefined }; return { ok: true } }),
    decline: vi.fn(async (_a?: unknown) => ({ ok: true })),
  }
  Object.assign(window.workspace, {
    settings: { getGlobalConfigConsent: vi.fn(async () => state), allowGlobalConfig: calls.allow, declineGlobalConfig: calls.decline, removeGlobalConfig: vi.fn(async () => ({ ok: true })) },
  })
  return calls
}

/** The panel's first line (selected by place, so the same query reads the base's panel too). */
const connection = async (): Promise<string> => {
  await screen.findByTestId('global-config-consent')
  return document.querySelector('.gcc-state > span:last-child')?.textContent ?? ''
}

describe('A14: the Connected label comes from the CLI being installed', () => {
  it('Codex only: the label does not say Claude is connected; Claude\'s files read "configured"', async () => {
    stub({ codexPresent: true, changes: [...claudeFiles, ...codexFiles], cli: { claude: false, codex: true } })
    render(<GlobalConfigConsent />)
    const text = await connection()
    expect(text).toBe('Connected to Codex. Configured for Claude: Claude Code isn’t installed')
    expect(text).not.toMatch(/Connected to Claude/)
  })

  it('neither CLI installed: nothing reads as connected', async () => {
    stub({ cli: { claude: false, codex: false } })
    render(<GlobalConfigConsent />)
    expect(await connection()).toBe('Configured for Claude: Claude Code isn’t installed')
    expect(document.querySelector('.gcc-state .onb-dot')?.getAttribute('data-tone')).toBeNull()
  })

  it('a Codex settings folder with no Codex program: Claude connected, Codex configured', async () => {
    stub({ codexPresent: true, changes: [...claudeFiles, ...codexFiles], cli: { claude: true, codex: false } })
    render(<GlobalConfigConsent />)
    expect(await connection()).toBe('Connected to Claude. Configured for Codex: Codex isn’t installed')
  })

  it('both installed: as before', async () => {
    stub({ codexPresent: true, changes: [...claudeFiles, ...codexFiles], cli: { claude: true, codex: true } })
    render(<GlobalConfigConsent />)
    expect(await connection()).toBe('Connected to Claude and Codex')
    expect(document.querySelector('.gcc-state .onb-dot')?.getAttribute('data-tone')).toBe('ok')
  })
})

describe('A8: an Allow names what it was shown; a Codex found later is asked about once', () => {
  it('Allow sends the paths the screen listed', async () => {
    const user = userEvent.setup()
    const calls = stub({ answer: 'unasked', at: null, cli: { claude: true, codex: false } })
    render(<GlobalConfigConsent />)
    await user.click(await screen.findByTestId('global-config-allow'))
    await waitFor(() => expect(calls.allow).toHaveBeenCalledWith({ shown: claudeFiles.map((c) => c.path) }))
  })

  it('Settings over a Claude-only Allow: Codex is not called connected, its files are listed, and Allow is offered', async () => {
    const user = userEvent.setup()
    const calls = stub({ codexPresent: true, changes: [...claudeFiles, ...codexFiles], uncovered: ['codex'], cli: { claude: true, codex: true } })
    render(<GlobalConfigConsent />)
    expect(await connection()).toBe('Connected to Claude. Codex isn’t connected: Workspace hasn’t changed its files.')
    expect(screen.getByTestId('global-config-codex-new').textContent).toMatch(/^Codex is installed now\. When you allowed this setup, the list didn’t include Codex’s files/)
    expect(screen.getByTestId('global-config-changes').textContent).toContain('.codex/config.toml')
    expect(screen.getByTestId('global-config-remove')).toBeTruthy()
    await user.click(screen.getByTestId('global-config-allow'))
    await waitFor(() => expect(calls.allow).toHaveBeenCalledWith({ shown: [...claudeFiles, ...codexFiles].map((c) => c.path) }))
  })

  it('the update dialog asks about Codex with its own reason; Not now and Allow answer that question', async () => {
    const user = userEvent.setup()
    const calls = stub({ codexPresent: true, changes: [...claudeFiles, ...codexFiles], uncovered: ['codex'], askUpdate: true, cli: { claude: true, codex: true } })
    render(<ConsentUpdateDialog onDone={() => {}} />)
    await screen.findByTestId('global-config-codex-new')
    expect(screen.getByText('Codex was set up after you allowed this, so Workspace asks before it changes Codex’s files.')).toBeTruthy()
    expect(screen.queryByTestId('global-config-earlier')).toBeNull()
    expect(screen.getByTestId('global-config-not-now-note')).toBeTruthy()
    await user.click(screen.getByTestId('global-config-decline'))
    await waitFor(() => expect(calls.decline).toHaveBeenCalledWith({ update: 2, shown: [...claudeFiles, ...codexFiles].map((c) => c.path) }))
  })

  it('an earlier Allow (R2) keeps its own reason line in the dialog', async () => {
    stub({ earlierAllow: true, askUpdate: true, cli: { claude: true, codex: false } })
    render(<ConsentUpdateDialog onDone={() => {}} />)
    await screen.findByTestId('global-config-earlier')
    expect(screen.getByText('Workspace was updated, and one of its changes needs your answer.')).toBeTruthy()
    expect(await connection()).toBe('Connected to Claude. Folder trust is off until you allow the list below.')
  })
})
