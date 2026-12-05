import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HealthReport } from '../../../shared/workspace-health'
import type { HostBar } from '../../../shared/host-bar'
import { EMPTY_HEALTH_REPORT } from '../../../shared/workspace-health'
import { workspaceHealthStore } from '../../stores/workspaceHealth'
import { __resetAgentPaneStates } from '../../stores/agentPaneStates'
import { notificationCenter } from '../../stores/notificationCenter'
import { StatusBar } from './StatusBar'
// Founder surfaces: these render in a founder build (FEATURES.founderTools, flipped on by founder-build.mjs).
vi.mock('../../../shared/feature-flags', async (orig) => {
  const m = await orig<typeof import('../../../shared/feature-flags')>()
  return { ...m, FEATURES: { ...m.FEATURES, founderTools: true } }
})


/**
 * 201 (founder: "host health should also be in the bottom"): the bottom bar has a Host chip with the machine's
 * real numbers, coloured by severity, separate from — and named differently than — the Workspace (harness) health.
 */
const GB = 1024 ** 3
const host: HostBar = { level: 'amber', load1: 7.3, cores: 12, freeDisk: 29.4 * GB, availableMem: 6 * GB, reclaimableBytes: 0, deletableBytes: 0,
  preview: [], lastRun: null, incomplete: false, totalMem: 64 * GB, swapUsed: 9.3 * GB, swapTotal: 10 * GB, memPressure: 'normal',
  top: [{ name: 'node vitest run src', cpu: 180, rss: 2 * GB, where: 'pane “Zoe D.”' }] }
const report = (h: HostBar | null): HealthReport => ({ ...EMPTY_HEALTH_REPORT, evaluatedAt: Date.now(), status: 'green', host: h })

beforeEach(() => {
  notificationCenter.reset(); __resetAgentPaneStates()
  ;(window as unknown as { workspace: Record<string, unknown> }).workspace = { agentPanes: vi.fn(async () => []) }
})
afterEach(() => act(() => workspaceHealthStore.set(EMPTY_HEALTH_REPORT)))

describe('Host chip (201)', () => {
  it('shows load/cores, swap and disk free, coloured by the worst reading, with the words on hover', () => {
    act(() => workspaceHealthStore.set(report(host)))
    render(<StatusBar />)
    const chip = screen.getByRole('button', { name: /^Host · load 7\.3 on 12 cores/ })
    expect(chip.getAttribute('data-tone')).toBe('amber')
    expect(chip.querySelector('[data-part="load"]')?.textContent).toBe('7.3/12')
    expect(chip.querySelector('[data-part="mem"]')?.textContent).toBe('9.3 GB')
    expect(chip.querySelector('[data-part="disk"]')?.textContent).toBe('29 GB')
    expect(chip.querySelector('[data-part="disk"]')?.closest('.host-chip-part')?.getAttribute('data-level')).toBe('amber')
    expect(chip.getAttribute('title')).toMatch(/29 GB free on disk \(df Avail\).*top: node vitest run src 180% CPU/)
  })

  it('is absent before the governor has sampled, never a row of zeros', () => {
    act(() => workspaceHealthStore.set(report(null)))
    render(<StatusBar />)
    expect(screen.queryByRole('button', { name: /^Host ·/ })).toBeNull()
  })

  it('says which pill is the host and which is the workspace: two names, two surfaces', () => {
    act(() => workspaceHealthStore.set(report(host)))
    render(<StatusBar />)
    expect(screen.getByRole('button', { name: /^Host ·/ }).textContent).toMatch(/^Host/)
    expect(screen.getByRole('button', { name: /^Workspace health/ }).textContent).toMatch(/^Workspace/)
  })

  it('a click opens the health panel, where the host finding and the janitor live', () => {
    act(() => workspaceHealthStore.set(report(host)))
    render(<StatusBar />)
    fireEvent.click(screen.getByRole('button', { name: /^Host ·/ }))
    expect(screen.getByRole('dialog', { name: 'Workspace health' })).toBeTruthy()
  })
})
