import { act, fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PERF_SNAPSHOT_IDLE, type PerfSnapshotStartResult, type PerfSnapshotStatus } from '../../../shared/perf-snapshot'
import { workspaceHealthStore } from '../../stores/workspaceHealth'
import { HealthPanel } from './HealthPill'
import { PerfSnapshotHealth } from './PerfSnapshot'

const flags = vi.hoisted(() => ({ founderTools: true }))
vi.mock('../../../shared/feature-flags', async (orig) => {
  const m = await orig<typeof import('../../../shared/feature-flags')>()
  return { ...m, FEATURES: new Proxy(m.FEATURES, { get: (t, k) => (k === 'founderTools' ? flags.founderTools : t[k as keyof typeof t]) }) }
})

const DIR = '/Users/founder/Library/Application Support/hormesis-workspace/logs/performance-snapshots/2026-10-24-203105'
const status = (over: Partial<PerfSnapshotStatus>): PerfSnapshotStatus => ({ ...PERF_SNAPSHOT_IDLE, ...over })
let push: ((s: PerfSnapshotStatus) => void) | null
let startResult: PerfSnapshotStartResult
const api = {
  status: vi.fn(async () => PERF_SNAPSHOT_IDLE),
  start: vi.fn(async () => startResult),
  reveal: vi.fn(async () => ({ ok: true })),
  onStatus: vi.fn((cb: (s: PerfSnapshotStatus) => void) => { push = cb; return () => { push = null } }),
}

beforeEach(() => {
  vi.clearAllMocks()
  flags.founderTools = true
  push = null
  startResult = { ok: true, status: status({ phase: 'recording', startedAt: 1, dir: DIR }) }
  workspaceHealthStore.reset()
  ;(window as unknown as { workspace: Record<string, unknown> }).workspace = {
    perfSnapshot: api,
    health: { report: vi.fn(async () => ({})), refresh: vi.fn(), act: vi.fn(), dismiss: vi.fn(), onUpdated: vi.fn(() => () => {}) },
  }
})

describe('Save performance snapshot (487)', () => {
  it('one click starts one capture; progress, then the saved folder with Show in Finder', async () => {
    render(<PerfSnapshotHealth />)
    const button = screen.getByRole('button', { name: 'Save performance snapshot' })
    expect(api.start).not.toHaveBeenCalled()
    await act(async () => { fireEvent.click(button) })
    expect(api.start).toHaveBeenCalledTimes(1)
    expect(button).toBeDisabled()

    act(() => push!(status({ phase: 'recording', startedAt: 1, elapsedMs: 12_400, dir: DIR })))
    expect(screen.getByRole('status')).toHaveTextContent('Recording… 12 of 30 s')
    expect(screen.getByRole('progressbar', { name: 'Snapshot progress' })).toHaveAttribute('value', '12400')
    fireEvent.click(button)
    expect(api.start).toHaveBeenCalledTimes(1)

    act(() => push!(status({ phase: 'saving', elapsedMs: 30_000, dir: DIR })))
    expect(screen.getByRole('status')).toHaveTextContent('Saving the trace…')
    expect(button).toBeDisabled()

    act(() => push!(status({ phase: 'done', elapsedMs: 30_000, finishedAt: new Date(2026, 9, 24, 20, 31, 36).getTime(), dir: DIR, files: ['snapshot.json', 'trace.json.gz'] })))
    expect(button).toBeEnabled()
    expect(screen.getByRole('status')).toHaveTextContent(/Saved at (20|08):31/)
    expect(screen.getByText('~/Library/Application Support/hormesis-workspace/logs/performance-snapshots/2026-10-24-203105')).toHaveAttribute('title', DIR)
    fireEvent.click(screen.getByRole('button', { name: /Show in (Finder|folder)/ }))
    expect(api.reveal).toHaveBeenCalledTimes(1)
  })

  it('reopening the panel mid-recording shows main’s progress, not an idle button', async () => {
    api.status.mockResolvedValueOnce(status({ phase: 'recording', startedAt: 1, elapsedMs: 20_000, dir: DIR }))
    render(<PerfSnapshotHealth />)
    expect(await screen.findByText(/Recording… 20 of 30 s/)).toBeVisible()
    expect(screen.getByRole('button', { name: 'Save performance snapshot' })).toBeDisabled()
  })

  it('a failure says why; a partial save still shows its folder', async () => {
    render(<PerfSnapshotHealth />)
    act(() => push!(status({ phase: 'failed', dir: DIR, files: ['snapshot.json'], error: 'The trace wasn’t saved (disk full); CPU and memory samples were.' })))
    expect(screen.getByRole('alert')).toHaveTextContent('The trace wasn’t saved (disk full); CPU and memory samples were.')
    expect(screen.getByRole('status')).toHaveTextContent('Partly saved')
    act(() => push!(status({ phase: 'failed', error: 'Couldn’t start the trace: tracing already in progress' })))
    expect(screen.getByRole('alert')).toHaveTextContent('Couldn’t start the trace: tracing already in progress')
    expect(screen.queryByRole('button', { name: /Show in/ })).toBeNull()
    expect(screen.getByRole('button', { name: 'Save performance snapshot' })).toBeEnabled()
  })

  it('a refusal (busy, founder-only) is shown in words, never a silent no-op', async () => {
    startResult = { ok: false, reason: 'busy', message: 'A performance snapshot is already being recorded.', status: status({ phase: 'recording', elapsedMs: 3_000 }) }
    render(<PerfSnapshotHealth />)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save performance snapshot' })) })
    expect(screen.getByRole('alert')).toHaveTextContent('A performance snapshot is already being recorded.')
    expect(screen.getByRole('status')).toHaveTextContent('Recording… 3 of 30 s')
  })

  it('lives in Workspace Health only in a founder build', async () => {
    const { unmount } = render(<HealthPanel anchor={null} onClose={() => {}} />)
    expect(screen.getByRole('region', { name: 'Performance snapshot' })).toBeVisible()
    unmount()
    flags.founderTools = false
    render(<HealthPanel anchor={null} onClose={() => {}} />)
    expect(screen.queryByRole('region', { name: 'Performance snapshot' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Save performance snapshot' })).toBeNull()
    expect(api.status).toHaveBeenCalledTimes(1)
  })
})
