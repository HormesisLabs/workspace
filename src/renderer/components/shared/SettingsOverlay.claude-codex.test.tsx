import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

// The Claude & Codex tab (first run F1, r2 N4). Public build: the consent panel is the only way to change the
// user's CLI config. Founder build: the same panel, plus the one-click repair buttons exactly as before.

const flags = vi.hoisted(() => ({ founderTools: false, hostHealth: true }))
vi.mock('../../../shared/feature-flags', async (orig) => {
  const m = await orig<typeof import('../../../shared/feature-flags')>()
  return { ...m, FEATURES: new Proxy(m.FEATURES, { get: (t, k) => (k === 'founderTools' || k === 'hostHealth' ? flags[k] : t[k as keyof typeof t]) }) }
})

import { SettingsOverlay } from './SettingsOverlay'

function stub() {
  Object.assign(window.workspace, {
    projects: { scanRootInfo: async () => ({ root: '/Users/sam/Work', exists: false }) },
    settings: {
      get: async () => ({ general: {}, railway: { hasToken: false, hasWebhookSecret: false }, notifications: { nativeEnabled: true, minSeverity: 'info', muteAll: false } }),
      getMcpPaths: async () => ({ appPath: '/app', mcpEntry: '/app/server.js', mcpEntryDev: '/dev/server.js', nodeExecutable: '/usr/bin/node' }),
      getClaudeInstallStatus: async () => ({ mcp: 'not-installed', hooks: 'not-installed' }),
      getCodexInstallStatus: async () => ({ codexPresent: true, mcp: 'not-installed', notify: 'not-installed' }),
      getGlobalConfigConsent: async () => ({ answer: 'unasked', at: null, secondary: false, codexPresent: true, changes: [{ path: '/Users/sam/.claude.json', change: 'Adds one MCP server' }] }),
    },
  })
}

afterEach(() => { cleanup(); flags.founderTools = false; flags.hostHealth = true })

describe('Settings → Claude & Codex', () => {
  it('public build: the consent panel, and no one-click install that would skip it', async () => {
    stub()
    render(<SettingsOverlay onClose={() => {}} initialTab="mcp" />)
    expect(await screen.findByText('Allow these changes')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Install MCP only/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /Install MCP \+ hooks/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /Install into Codex/ })).toBeNull()
  })

  it('founder build keeps its repair buttons beside the panel (N4)', async () => {
    flags.founderTools = true
    stub()
    render(<SettingsOverlay onClose={() => {}} initialTab="mcp" />)
    expect(await screen.findByRole('button', { name: /Install MCP only/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: /Install MCP \+ hooks/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: /Install into Codex/ })).toBeTruthy()
    expect(await screen.findByText('Allow these changes')).toBeTruthy()
  })

  it('public build copy sends the user to Workspace Health only while its pill is there (N2; 381: hostHealth)', async () => {
    stub()
    render(<SettingsOverlay onClose={() => {}} initialTab="workspace" />)
    await screen.findByText(/After a restart, every agent/)
    // 381: the Workspace pill ships in the public build, and its panel lists the agents a restart cut off.
    expect(document.body.textContent).toMatch(/Anything that cannot be continued is listed in Workspace Health/)
    cleanup()

    flags.hostHealth = false
    render(<SettingsOverlay onClose={() => {}} initialTab="workspace" />)
    await screen.findByText(/After a restart, every agent/)
    expect(document.body.textContent).not.toMatch(/Workspace Health/)
    expect(document.body.textContent).toMatch(/stays marked Interrupted, with its Continue button/)
  })
})
