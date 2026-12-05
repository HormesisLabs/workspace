import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { Domain } from '../../../shared/types'
vi.mock('./ProjectSecretsTab', () => ({ ProjectSecretsTab: () => null }))
vi.mock('../../lib/toast', () => ({ toast: vi.fn(), toastError: vi.fn() }))
import { SettingsOverlay } from './SettingsOverlay'
import { ProjectSettingsOverlay } from './ProjectSettingsOverlay'

// T-65DHC7 (founder: "could be even sonnet for permissions"): the approvals helper's model, Sonnet by default, Opus as
// the option, in Settings → Claude & Codex and per project in Project settings → Behavior.
type Helper = { model: 'sonnet' | 'opus'; project: 'sonnet' | 'opus' | null }
function stub(helper?: { get?: () => Promise<Helper>; set?: (...a: unknown[]) => Promise<Helper> }) {
  window.workspace = {
    projects: { scanRootInfo: async () => ({ root: '/Users/sam/Work', exists: false }) },
    settings: {
      get: async () => ({ general: {}, railway: { hasToken: false, hasWebhookSecret: false }, notifications: { nativeEnabled: true, minSeverity: 'info', muteAll: false } }),
      getMcpPaths: async () => ({ appPath: '/app', mcpEntry: '/app/server.js', mcpEntryDev: '/dev/server.js', nodeExecutable: '/usr/bin/node' }),
      getClaudeInstallStatus: async () => ({ mcp: 'not-installed', hooks: 'not-installed' }),
      getCodexInstallStatus: async () => ({ codexPresent: true, mcp: 'not-installed', notify: 'not-installed' }),
      getGlobalConfigConsent: async () => ({ answer: 'unasked', at: null, secondary: false, codexPresent: true, changes: [] }),
      getWorkVolume: async () => 'internal', getWorkerTreesMode: async () => ({ mode: 'worktree' }), getSubagentsAllowed: async () => ({ allowed: false }),
      ...(helper?.get ? { getApprovalHelperModel: helper.get } : {}),
      ...(helper?.set ? { setApprovalHelperModel: helper.set } : {}),
    },
  } as unknown as typeof window.workspace
}
afterEach(() => cleanup())

it('Settings shows Sonnet by default, even from a main process without the setting, and saves Opus', async () => {
  stub()
  render(<SettingsOverlay onClose={() => {}} initialTab="mcp" />)
  expect((await screen.findByLabelText('Approvals helper model') as HTMLSelectElement).value).toBe('sonnet')
  cleanup()
  const set = vi.fn(async (model: unknown) => ({ model: model as 'opus', project: null }))
  stub({ get: async () => ({ model: 'sonnet', project: null }), set })
  render(<SettingsOverlay onClose={() => {}} initialTab="mcp" />)
  const select = await screen.findByLabelText('Approvals helper model') as HTMLSelectElement
  expect([...select.options].map(o => o.textContent)).toEqual(['Sonnet (default)', 'Opus'])
  fireEvent.change(select, { target: { value: 'opus' } })
  await waitFor(() => expect(set).toHaveBeenCalledWith('opus'))
  await waitFor(() => expect(select.value).toBe('opus'))
})

it('a project overrides the default and can go back to following it', async () => {
  const set = vi.fn(async (model: unknown) => ({ model: 'sonnet' as const, project: model as 'opus' | null }))
  stub({ get: async () => ({ model: 'sonnet', project: null }), set })
  render(<ProjectSettingsOverlay domain={{ id: 'billy', name: 'BirdBite', projectPath: '/repo' } as Domain} onClose={() => {}} />)
  fireEvent.click(screen.getByRole('button', { name: 'behavior' }))
  const select = await screen.findByLabelText('Approvals helper model') as HTMLSelectElement
  await waitFor(() => expect(select.disabled).toBe(false))
  expect(select.value).toBe('default')
  expect(select.options[0].textContent).toBe('Default (Sonnet)')
  fireEvent.change(select, { target: { value: 'opus' } })
  await waitFor(() => expect(set).toHaveBeenCalledWith('opus', 'billy'))
  await waitFor(() => expect(select.value).toBe('opus'))
  fireEvent.change(select, { target: { value: 'default' } })
  await waitFor(() => expect(set).toHaveBeenLastCalledWith(null, 'billy'))
  await waitFor(() => expect(select.value).toBe('default'))
})
