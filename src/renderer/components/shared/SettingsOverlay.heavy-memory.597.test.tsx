import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { SettingsOverlay } from './SettingsOverlay'
const save = vi.fn(async (_patch: unknown) => ({ ok: true }))
function mount() {
  Object.assign(window.workspace, { projects: { scanRootInfo: async () => ({ root: '/example', exists: true }) }, settings: {
    getMcpPaths: async () => ({ appPath: '/app', mcpEntry: '/app/server.js', mcpEntryDev: '/dev/server.js', nodeExecutable: '/usr/bin/node' }),
    getClaudeInstallStatus: async () => ({ mcp: 'not-installed', hooks: 'not-installed' }),
    getCodexInstallStatus: async () => ({ codexPresent: true, mcp: 'not-installed', notify: 'not-installed' }),
    get: async () => ({ general: {}, railway: {}, notifications: { nativeEnabled: true, minSeverity: 'info', muteAll: false }, performance: { liveAgentBudget: 0, idleSuspendMinutes: 30, scrollbackMB: 16, heavyMemoryFloorPercent: 15 } }),
    setPerformance: save,
  } })
  return render(<SettingsOverlay onClose={() => {}} initialTab="workspace" />)
}
afterEach(() => { cleanup(); save.mockClear() })
it('captures the real Workspace settings markup for before/after stills', async () => {
  mount()
  await screen.findByText('Live agent budget')
  await waitFor(() => expect((screen.getByLabelText(/Live agent budget/) as HTMLInputElement).value).toBe('0'))
  if (process.env.HW597_CAPTURE) {
    const { writeFileSync } = await import('node:fs')
    const { appCss } = await import('../../views/home/chromium-page.testutil')
    const markup = document.body.innerHTML
    writeFileSync(process.env.HW597_CAPTURE, '<!doctype html><meta charset="utf-8"><style>' + await appCss(markup) + '</style>' + markup)
  }
})
it('edits the percentage without saving an incomplete value, then persists on blur', async () => {
  mount()
  const input = await screen.findByRole('spinbutton', { name: 'Free memory required for heavy runs' })
  await waitFor(() => expect((input as HTMLInputElement).value).toBe('15'))
  expect(input.getAttribute('min')).toBe('1'); expect(input.getAttribute('max')).toBe('40')
  fireEvent.change(input, { target: { value: '' } })
  expect(save).not.toHaveBeenCalled()
  fireEvent.change(input, { target: { value: '25' } })
  fireEvent.blur(input)
  await waitFor(() => expect(save).toHaveBeenCalledWith({ heavyMemoryFloorPercent: 25 }))
})
it('shows a failed save and allows retry', async () => {
  save.mockRejectedValueOnce(Error('disk unavailable'))
  mount()
  const input = await screen.findByRole('spinbutton', { name: 'Free memory required for heavy runs' })
  await waitFor(() => expect((input as HTMLInputElement).value).toBe('15'))
  fireEvent.change(input, { target: { value: '20' } }); fireEvent.blur(input)
  await screen.findByRole('alert')
  await waitFor(() => expect((input as HTMLInputElement).disabled).toBe(false))
  fireEvent.blur(input)
  await waitFor(() => expect(save).toHaveBeenCalledTimes(2))
})
