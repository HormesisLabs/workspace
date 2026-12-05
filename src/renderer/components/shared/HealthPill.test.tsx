import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { readFileSync } from 'fs'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { HealthFinding, HealthReport } from '../../../shared/workspace-health'
import { workspaceHealthStore } from '../../stores/workspaceHealth'
import { HealthPill } from './HealthPill'

/**
 * The Health pill's contract:
 *   1. green / amber N / red N from main's pushed report — no renderer polling;
 *   2. the panel lists findings with evidence and actions;
 *   3. a mutating action shows its dry run and needs an explicit Confirm.
 */

const finding = (over: Partial<HealthFinding> = {}): HealthFinding => ({
  id: 'graph-health:undelivered-hold:r1:build', invariant: 'graph-health', code: 'undelivered-hold', severity: 'amber',
  title: 'release · build held as NOT DELIVERED for 25m', detail: 'Nothing will move until someone resumes it.',
  evidence: ['held at 11:35Z: waiting on approval'], subject: { runId: 'r1', nodeId: 'build' },
  since: Date.now() - 25 * 60_000, firstSeenAt: Date.now(), lastSeenAt: Date.now(),
  actions: [{ id: 'graph-resume:r1:build', kind: 'graph-resume', label: 'Resume node', mutates: true, params: { runId: 'r1' } }],
  ...over,
})

const report = (findings: HealthFinding[]): HealthReport => ({
  evaluatedAt: Date.now(), durationMs: 12, sourceErrors: [], dismissed: 0, findings,
  status: findings.some((f) => f.severity === 'red') ? 'red' : findings.length ? 'amber' : 'green',
  counts: { red: findings.filter((f) => f.severity === 'red').length, amber: findings.filter((f) => f.severity === 'amber').length },
})

let push: ((r: HealthReport) => void) | null
const api = {
  report: vi.fn(async () => report([])),
  refresh: vi.fn(async () => report([])),
  act: vi.fn(async ({ apply }: { apply?: boolean }) => ({ ok: true, applied: !!apply, summary: apply ? 'resumed build' : 'would resume build' })),
  dismiss: vi.fn(async () => ({ ok: true })),
  onUpdated: vi.fn((cb: (r: HealthReport) => void) => { push = cb; return () => { push = null } }),
}

beforeEach(() => {
  workspaceHealthStore.reset()
  vi.clearAllMocks()
  push = null
  ;(window as unknown as { workspace: Record<string, unknown> }).workspace = { health: api }
})

describe('HealthPill', () => {
  it('reads green until main pushes findings, then amber N and red N', async () => {
    render(<HealthPill />)
    const pill = await screen.findByRole('button', { name: /Workspace health: no problems/ })
    expect(pill.getAttribute('data-status')).toBe('green')
    expect(api.onUpdated).toHaveBeenCalledTimes(1)
    expect(api.report).toHaveBeenCalledTimes(1)

    act(() => push!(report([finding(), finding({ id: 'b', severity: 'amber' })])))
    expect(pill.getAttribute('data-status')).toBe('amber')
    expect(pill.textContent).toContain('2')

    act(() => push!(report([finding(), finding({ id: 'c', severity: 'red' })])))
    expect(pill.getAttribute('data-status')).toBe('red')
    expect(pill.getAttribute('aria-label')).toContain('1 red, 1 amber')
    expect(pill.textContent).toContain('1')
  })

  it('opens the panel with evidence, dry-runs a mutating action and applies only on Confirm', async () => {
    render(<HealthPill />)
    act(() => push!(report([finding()])))
    fireEvent.click(screen.getByRole('button', { name: /Workspace health: 0 red, 1 amber/ }))
    const panel = await screen.findByRole('dialog', { name: 'Workspace health' })
    expect(panel.textContent).toContain('release · build held as NOT DELIVERED')
    expect(panel.textContent).toContain('held at 11:35Z')

    fireEvent.click(screen.getByRole('button', { name: 'Resume node' }))
    await screen.findByText('would resume build')
    expect(api.act).toHaveBeenLastCalledWith({ findingId: 'graph-health:undelivered-hold:r1:build', actionId: 'graph-resume:r1:build', apply: false })

    fireEvent.click(screen.getByRole('button', { name: 'Confirm resume node' }))
    await screen.findByText('resumed build')
    expect(api.act).toHaveBeenLastCalledWith({ findingId: 'graph-health:undelivered-hold:r1:build', actionId: 'graph-resume:r1:build', apply: true })
  })

  it('Confirm applies exactly the previewed plan (R3)', async () => {
    api.act
      .mockImplementationOnce(async () => ({ ok: true, applied: false, summary: 'Close 2 idle agents: a, b', applyWith: { planId: 'gc_1', paneIds: ['a', 'b'] } }) as never)
      .mockImplementationOnce(async () => ({ ok: true, applied: true, summary: 'closed 2 idle pane(s)' }) as never)
    render(<HealthPill />)
    act(() => push!(report([finding({ id: 'terminal-budget:ptmx-budget:app', actions: [{ id: 'archive-idle', kind: 'archive-idle', label: 'Archive idle panes', mutates: true }] })])))
    fireEvent.click(screen.getByRole('button', { name: /Workspace health/ }))
    fireEvent.click(await screen.findByRole('button', { name: 'Archive idle panes' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm archive idle panes' }))
    await screen.findByText('closed 2 idle pane(s)')
    expect(api.act).toHaveBeenLastCalledWith({ findingId: 'terminal-budget:ptmx-budget:app', actionId: 'archive-idle', apply: true, planId: 'gc_1', paneIds: ['a', 'b'] })
  })

  it('runs a non-mutating action at once, and hides a finding on request', async () => {
    render(<HealthPill />)
    act(() => push!(report([finding({ actions: [{ id: 'open-pane:p1', kind: 'open-pane', label: 'Answer in pane', mutates: false }] })])))
    fireEvent.click(screen.getByRole('button', { name: /Workspace health/ }))
    fireEvent.click(await screen.findByRole('button', { name: 'Answer in pane' }))
    await waitFor(() => expect(api.act).toHaveBeenCalledWith({ findingId: expect.any(String), actionId: 'open-pane:p1', apply: false }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Workspace health' })).toBeNull())

    fireEvent.click(screen.getByRole('button', { name: /Workspace health/ }))
    fireEvent.click(await screen.findByRole('button', { name: 'Hide' }))
    expect(api.dismiss).toHaveBeenCalledWith('graph-health:undelivered-hold:r1:build')
  })

  it('styles through classes, not inline style sprawl', () => {
    const src = readFileSync('src/renderer/components/shared/HealthPill.tsx', 'utf8')
    // The only inline style is the panel's measured anchor offset.
    expect(src.match(/style=\{/g)?.length ?? 0).toBe(1)
  })
})

it('545: Health says what Workspace trusts, only once the user has allowed it', async () => {
  const consent = vi.fn(async () => ({ answer: 'declined', secondary: false }))
  ;(window as unknown as { workspace: Record<string, unknown> }).workspace.settings = { getGlobalConfigConsent: consent }
  render(<HealthPill />)
  const pill = await screen.findByRole('button', { name: /Workspace health: no problems/ })
  fireEvent.click(pill)
  await waitFor(() => expect(consent).toHaveBeenCalled())
  expect(screen.queryByTestId('health-folder-trust')).toBeNull()
  fireEvent.click(pill)
  consent.mockResolvedValue({ answer: 'allowed', secondary: false })
  fireEvent.click(pill)
  expect(await screen.findByTestId('health-folder-trust')).toHaveTextContent(/each folder it starts Claude in/)
})

it('577: Trust runs on the one click, with no Confirm step; other mutating actions keep theirs', async () => {
  const f = finding({ actions: [
    { id: 'trust-folder:s1', kind: 'trust-folder', label: 'Trust', mutates: true, humanOnly: true, oneClick: true, params: { sessionId: 's1' } },
    { id: 'graph-resume:r1', kind: 'graph-resume', label: 'Resume run', mutates: true },
  ] })
  const act = api.act
  api.report.mockResolvedValueOnce(report([f]))
  render(<HealthPill />)
  fireEvent.click(await screen.findByRole('button', { name: /Workspace health/ }))
  fireEvent.click(await screen.findByRole('button', { name: 'Trust' }))
  await waitFor(() => expect(act).toHaveBeenCalledWith(expect.objectContaining({ actionId: 'trust-folder:s1', apply: true })))
  expect(screen.queryByRole('button', { name: 'Confirm' })).toBeNull()
  act.mockClear()
  fireEvent.click(screen.getByRole('button', { name: 'Resume run' }))
  await waitFor(() => expect(act).toHaveBeenCalledWith(expect.objectContaining({ actionId: 'graph-resume:r1', apply: false })))
})

it('460: Health separates interruptions from channel routing and shows explicit feedback', async () => {
  render(<HealthPill />)
  const pill = await screen.findByRole('button', { name: /Workspace health: no problems/ })
  act(() => push!({ ...report([]), attention: { interrupts: 3, channels: { now: 3, board: 7, digest: 2, 'next-sitting': 1, mute: 0 }, bySource: { native: 3 }, outcomes: { 'not-needed': 1, acted: 2 }, since: Date.now() - 86400000, auditError: true } }))
  fireEvent.click(pill)
  expect(await screen.findByText('3 interrupts · last 24 hours')).toBeInTheDocument()
  expect(screen.getByText(/7 board.*routed items/)).toBeInTheDocument()
  expect(screen.getByText(/1 marked “Not a question”/)).toBeInTheDocument()
  expect(screen.getByText(/Attention audit is incomplete/)).toBeInTheDocument()
})

it('570: a limit stop offers Dismiss and explains that only a new stop returns', async () => {
  render(<HealthPill />)
  act(() => push!(report([finding({ id: 'stuck-state:usage-limit-stop:s1', invariant: 'stuck-state', code: 'usage-limit-stop', title: 'Agent: usage limit reached', actions: [] })])))
  fireEvent.click(screen.getByRole('button', { name: /Workspace health/ }))
  const button = await screen.findByRole('button', { name: 'Dismiss' })
  expect(button.title).toContain('new stop')
  fireEvent.click(button)
  expect(api.dismiss).toHaveBeenCalledWith('stuck-state:usage-limit-stop:s1')
})

it('579: a hung pane says Dismiss, never Hide, and warns what it hands over', async () => {
  render(<HealthPill />)
  act(() => push!(report([finding({ id: 'stuck-state:agent-hung:s1', invariant: 'stuck-state', code: 'agent-hung', title: 'Agent is hung', actions: [] })])))
  fireEvent.click(screen.getByRole('button', { name: /Workspace health/ }))
  const button = await screen.findByRole('button', { name: 'Dismiss' })
  // 701 (release347 integration, PM ruling): plain words replace the internal 'budget sweep'; the title still warns
  // what Dismiss hands over (the pane keeps running and Workspace may put it to sleep for room).
  expect(button.title).toContain('Leave it running')
  expect(button.title).toMatch(/put it to sleep/)
  expect(button.title).not.toMatch(/budget sweep/)
  expect(screen.queryByRole('button', { name: 'Hide' })).toBeNull()
  fireEvent.click(button)
  expect(api.dismiss).toHaveBeenCalledWith('stuck-state:agent-hung:s1')
})
