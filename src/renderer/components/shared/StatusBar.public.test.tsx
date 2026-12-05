import { act, fireEvent, render, screen } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HealthReport } from '../../../shared/workspace-health'
import type { HostBar } from '../../../shared/host-bar'
import { EMPTY_HEALTH_REPORT, publicHealthReport } from '../../../shared/workspace-health'
import { workspaceHealthStore } from '../../stores/workspaceHealth'
import { __resetAgentPaneStates } from '../../stores/agentPaneStates'
import { notificationCenter } from '../../stores/notificationCenter'
import { StatusBar } from './StatusBar'

// First run F2 (tmp/launch/first-run/FINDINGS.md): a stranger's first boot showed the founder's
// host governor — a red "Host overloaded" ALARM listing other apps' processes. 381 (founder card
// 64fc6ac6, 8 Oct): host health ships in the public build — the Host chip and the Workspace pill,
// fed main's publicHealthReport (plain wording, no path, no cleanup action). The alarm toasts and
// the founder's panel extras stay behind founderTools.
//
// Build-mode independent (r3): founder-build flips founderTools ON in feature-flags.ts before its
// gate runs this suite, so the rendering test pins the PUBLIC flags itself, and the "ships with"
// check reads the flags' source instead of the (possibly rewritten) module.

const flags = vi.hoisted(() => ({ hostHealth: true }))
vi.mock('../../../shared/feature-flags', async (orig) => {
  const m = await orig<typeof import('../../../shared/feature-flags')>()
  const pub = { ...m.FEATURES, founderTools: false, licensing: false, accounts: true }
  return { ...m, FEATURES: new Proxy(pub, { get: (t, k) => (k === 'hostHealth' ? flags.hostHealth : t[k as keyof typeof t]) }) }
})

const GB = 1024 ** 3
const red: HostBar = { level: 'red', load1: 33, cores: 12, freeDisk: 15 * GB, availableMem: 2 * GB, reclaimableBytes: 0, deletableBytes: 0,
  preview: [], lastRun: null, incomplete: false, totalMem: 32 * GB, swapUsed: 9 * GB, swapTotal: 10 * GB, memPressure: 'warn',
  top: [{ name: 'python r14_leg.py --out /Users/me/runs', exe: 'python r14_leg.py', cpu: 80, rss: 2 * GB, where: 'outside Workspace' }] }

beforeEach(() => {
  notificationCenter.reset(); __resetAgentPaneStates()
  ;(window as unknown as { workspace: Record<string, unknown> }).workspace = { agentPanes: vi.fn(async () => []) }
})
afterEach(() => { flags.hostHealth = true; act(() => workspaceHealthStore.set(EMPTY_HEALTH_REPORT)) })

/** The literal value of `flag` in src/shared/feature-flags.ts. */
function flagInSource(flag: string): boolean {
  const src = readFileSync(resolve(__dirname, '../../../shared/feature-flags.ts'), 'utf8')
  const m = src.match(new RegExp(`\\n\\s*${flag}:\\s*(true|false),`))
  if (!m) throw new Error(`${flag} not found in feature-flags.ts`)
  return m[1] === 'true'
}

describe('public build status bar', () => {
  it('ships with the founder tools off and licensing off (founder-build may flip founderTools on for its own build only)', () => {
    // founder-build's gate is the one run that sees its rewrite (scripts/founder-build.mjs sets FOUNDER_GATE_RUN_FILE for
    // it): there founderTools must be exactly the founder value. Everywhere else the committed default is checked.
    const underFounderBuild = !!process.env.FOUNDER_GATE_RUN_FILE
    expect(flagInSource('founderTools')).toBe(underFounderBuild)
    expect(flagInSource('licensing')).toBe(false)
    // 302: multiple Claude accounts are a public feature, on in the committed file (founder-build never touches it).
    expect(flagInSource('accounts')).toBe(true)
    // 381: host health is a public feature too.
    expect(flagInSource('hostHealth')).toBe(true)
  })

  it('shows the Host chip and the Workspace pill (381), with the machine\'s numbers and no path or cleanup text', () => {
    const report: HealthReport = publicHealthReport({ ...EMPTY_HEALTH_REPORT, evaluatedAt: Date.now(), status: 'green', host: red })
    act(() => workspaceHealthStore.set(report))
    render(<StatusBar />)
    const chip = screen.getByRole('button', { name: /^Host ·/ })
    expect(chip.getAttribute('data-tone')).toBe('red')
    expect(chip.textContent).toContain('33/12')
    expect(chip.textContent).toContain('9 GB')
    expect(chip.textContent).toContain('15 GB')
    const title = chip.getAttribute('title')!
    expect(title).toContain('python r14_leg.py 80% CPU')
    expect(title).not.toMatch(/janitor|\/Users|df Avail/)
    expect(screen.getByRole('button', { name: 'Workspace health: no problems found' })).toBeTruthy()
    expect(screen.queryByText(/Trial/)).toBeNull()
  })

  it('the public panel lists the finding in its plain wording, without the founder\'s Context row', async () => {
    const contextCaps = { snapshot: vi.fn(async () => ({ top: [{ paneId: 'p1', name: 'Ada', role: 'worker', contextPerTurn: 90_000, tokensPerHour: null, level: 'ok' }], proposals: [] })) }
    ;(window as unknown as { workspace: Record<string, unknown> }).workspace = { agentPanes: vi.fn(async () => []), contextCaps }
    const now = Date.now()
    act(() => workspaceHealthStore.set(publicHealthReport({ ...EMPTY_HEALTH_REPORT, evaluatedAt: now, status: 'red', counts: { red: 1, amber: 1 }, host: red, findings: [
      { id: 'stuck-state:working-no-output:s1', invariant: 'stuck-state', code: 'working-no-output', severity: 'amber', title: 'Ada reads "working" with no output for 40m',
        detail: 'A working state with a silent pane is usually a lifecycle event that never arrived.', evidence: ['last agent output 11:20Z'], subject: { label: 'Ada' },
        since: now, firstSeenAt: now, lastSeenAt: now, actions: [{ id: 'reevaluate:s1', kind: 'reevaluate', label: 'Re-evaluate', mutates: false }],
        plain: { detail: 'The agent shows as working but has printed nothing for a while.', evidence: ['last output 11:20Z'] } },
      { id: 'scratch-disk:low-disk-copies:app', invariant: 'scratch-disk', code: 'low-disk-copies', severity: 'red', title: '15 GB free — the 2 biggest lane copies hold 8 GB',
        detail: 'Registered lane copies go on their own.', evidence: ['4 GB /private/tmp/hw-381-x'], subject: { label: 'Disk' }, since: now, firstSeenAt: now, lastSeenAt: now,
        actions: [{ id: 'scratch-clean-copies', kind: 'scratch-clean-copies', label: 'Clean 2 copies (8 GB)', mutates: true, humanOnly: true }] },
    ] })))
    render(<StatusBar />)
    fireEvent.click(screen.getByRole('button', { name: 'Workspace health: 0 red, 1 amber — click for details' }))
    const panel = await screen.findByRole('dialog', { name: 'Workspace health' })
    expect(panel.textContent).toContain('The agent shows as working but has printed nothing for a while.')
    expect(screen.getByRole('button', { name: 'Check again' })).toBeTruthy()
    expect(panel.textContent).not.toMatch(/lane|lifecycle|Clean 2 copies|\/private/)
    expect(contextCaps.snapshot).not.toHaveBeenCalled()
    expect(screen.queryByTestId('health-context-top')).toBeNull()
  })

  it('an empty public panel says so in plain words', async () => {
    act(() => workspaceHealthStore.set(publicHealthReport({ ...EMPTY_HEALTH_REPORT, evaluatedAt: Date.now(), host: red })))
    render(<StatusBar />)
    fireEvent.click(screen.getByRole('button', { name: 'Workspace health: no problems found' }))
    const panel = await screen.findByRole('dialog', { name: 'Workspace health' })
    expect(panel.textContent).toContain('No problems found.')
    expect(panel.textContent).not.toMatch(/harness/)
  })

  it('with hostHealth off neither pill renders, whatever the governor reads', () => {
    flags.hostHealth = false
    act(() => workspaceHealthStore.set({ ...EMPTY_HEALTH_REPORT, evaluatedAt: Date.now(), status: 'red', host: red }))
    render(<StatusBar />)
    expect(screen.queryByRole('button', { name: /^Host ·/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /^Workspace health/ })).toBeNull()
  })

  it('shows the Claude account chips (302) beside a red host and its pills', async () => {
    const chip = { id: 'acct_b', label: 'work', isDefault: true, identity: 'verified', fpShort: 'abcd', sameAs: null, email: 'work@example.com', plan: 'Claude Max', quota: null, workers: { live: 1, working: 1 } }
    const chips = vi.fn(async () => ({ planUsageEnabled: false, chips: [chip] }))
    ;(window as unknown as { workspace: Record<string, unknown> }).workspace = { agentPanes: vi.fn(async () => []), accounts: { chips, capacity: vi.fn(async () => null) } }
    act(() => workspaceHealthStore.set({ ...EMPTY_HEALTH_REPORT, evaluatedAt: Date.now(), status: 'red', host: red }))
    render(<StatusBar />)
    expect(await screen.findByRole('group', { name: 'Claude accounts' })).toBeTruthy()
    expect(chips).toHaveBeenCalled()
    expect(screen.getByRole('button', { name: /^Host ·/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: /^Workspace health/ })).toBeTruthy()
  })
})
