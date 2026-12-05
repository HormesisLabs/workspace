import { act, render, screen } from '@testing-library/react'
import { readFileSync } from 'node:fs'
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
 * 213 C (founder, 54.png: "Why do we have 2 such icons here?"): the squeezed Host chip was a bare amber dot in a box,
 * and the Workspace pill beside it led with the same amber dot. Two controls, one look. Each now carries its own glyph
 * (a server for the machine, a pulse for the harness) and its own name, and neither is a bare dot in any state.
 */
const GB = 1024 ** 3
const host: HostBar = { level: 'amber', load1: 7.3, cores: 12, freeDisk: 29.4 * GB, availableMem: 6 * GB, reclaimableBytes: 0, deletableBytes: 0,
  preview: [], lastRun: null, incomplete: false, totalMem: 64 * GB, swapUsed: 9.3 * GB, swapTotal: 10 * GB, memPressure: 'normal', top: [] }
const finding = { id: 'f1', invariant: 'handoff', code: 'x', severity: 'amber', title: 'Handoff', detail: '', evidence: [], subject: {}, since: 1, firstSeenAt: 1, lastSeenAt: 1, actions: [] }
const report: HealthReport = { ...EMPTY_HEALTH_REPORT, evaluatedAt: Date.now(), status: 'amber', counts: { red: 0, amber: 41 }, findings: [finding] as never, host }

beforeEach(() => {
  notificationCenter.reset(); __resetAgentPaneStates()
  ;(window as unknown as { workspace: Record<string, unknown> }).workspace = { agentPanes: vi.fn(async () => []) }
})
afterEach(() => act(() => workspaceHealthStore.set(EMPTY_HEALTH_REPORT)))

describe('Host chip vs Workspace pill (213 C)', () => {
  it('never draws two identical dot controls side by side: distinct glyphs, distinct names', () => {
    act(() => workspaceHealthStore.set(report))
    render(<StatusBar />)
    const hostChip = screen.getByRole('button', { name: /^Host · / })
    const pill = screen.getByRole('button', { name: /^Workspace health: / })
    // Neither leads with a bare disc (the 54.png look).
    expect(hostChip.querySelector('.host-chip-dot, .health-dot')).toBeNull()
    expect(pill.querySelector('.health-dot, .host-chip-dot')).toBeNull()
    // Each has its own glyph, and the two glyphs are different drawings.
    const hostMark = hostChip.querySelector('svg[data-host-mark]'), pillMark = pill.querySelector('svg[data-workspace-mark]')
    expect(hostMark).not.toBeNull()
    expect(pillMark).not.toBeNull()
    expect(hostMark!.innerHTML).not.toBe(pillMark!.innerHTML)
    // And its own words: the hover names the machine / the harness.
    expect(hostChip.getAttribute('title')).toMatch(/^Host · /)
    expect(pill.getAttribute('title')).toMatch(/^Workspace health: /)
    expect(pill.textContent).toContain('Workspace')
  })

  it('the squeezed Host chip keeps its glyph (not a dot) — the CSS the fit step turns on', () => {
    const css = readFileSync('src/renderer/components/shared/HostChip.css', 'utf8')
    expect(css).toMatch(/\[data-squeeze\]:not\(\[data-squeeze="1"\]\) \.host-chip-mark \{ display: block; \}/) // 485 A7: not at step 1 (only the zero tallies go there)
    expect(css).toMatch(/\[data-squeeze\]:not\(\[data-squeeze="1"\]\) \.host-chip > :not\(\.host-chip-mark\) \{ display: none; \}/)
    expect(css).not.toMatch(/border-radius: 50%/) // no disc anywhere in the chip
  })
})
