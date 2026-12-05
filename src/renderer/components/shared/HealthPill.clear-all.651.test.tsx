import { act, fireEvent, render, screen } from '@testing-library/react'
import { readFileSync } from 'fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearAllKeeps, type HealthFinding, type HealthReport } from '../../../shared/workspace-health'
import { notificationCenter, type WorkspaceNotification } from '../../stores/notificationCenter'
import { workspaceHealthStore } from '../../stores/workspaceHealth'
import { HEALTH_UNDO_MS, HealthPanel } from './HealthPill'

/**
 * 651: the panel's Clear all. One click asks main to hide every listed row but the ones that need the founder, shows
 * "N cleared · M kept" with Undo for 5 s (held while hovered), and touches nothing outside Health: the bell's items,
 * Needs you and judge cards stay as they were.
 */

const finding = (id: string, over: Partial<HealthFinding> = {}): HealthFinding => ({
  id, invariant: 'handoff', code: 'coordinator-next-action', severity: 'amber', title: `lane ${id}: passed-awaits-integration`,
  detail: 'Waiting for the integrator.', evidence: [], subject: {}, since: Date.now() - 60_000, firstSeenAt: Date.now(),
  lastSeenAt: Date.now(), actions: [], ...over,
})
const report = (findings: HealthFinding[]): HealthReport => ({
  evaluatedAt: Date.now(), durationMs: 5, sourceErrors: [], dismissed: 0, findings,
  status: findings.some((f) => f.severity === 'red') ? 'red' : findings.length ? 'amber' : 'green',
  counts: { red: findings.filter((f) => f.severity === 'red').length, amber: findings.filter((f) => f.severity === 'amber').length },
})

const rows = [
  finding('a'), finding('b'), finding('c'),
  finding('limit', { invariant: 'stuck-state', code: 'usage-limit-stop', severity: 'red' }),
  finding('ask', { invariant: 'blocked-on-human', code: 'permission', severity: 'red' }),
]

const api = {
  report: vi.fn(async () => report(rows)),
  refresh: vi.fn(async () => report(rows)),
  act: vi.fn(),
  dismiss: vi.fn(async () => ({ ok: true })),
  // As main does it: every listed id comes in, the ones that need the founder stay.
  clearAll: vi.fn(async (ids: string[]) => {
    const cleared = rows.filter((f) => ids.includes(f.id) && !clearAllKeeps(f)).map((f) => f.id)
    workspaceHealthStore.set(report(rows.filter((f) => !cleared.includes(f.id))))
    return { cleared, kept: ids.length - cleared.length }
  }),
  restore: vi.fn(async (ids: string[]) => { workspaceHealthStore.set(report(rows)); return { shown: ids.length } }),
  onUpdated: vi.fn(() => () => {}),
}

const needsYou: WorkspaceNotification = { id: 'n1', severity: 'warn', title: 'Agent asks to run a command', createdAt: Date.now(), pending: true, agentNotice: { kind: 'permission' } as never }
const judgeCard: WorkspaceNotification = { id: 'n2', severity: 'info', title: 'Approve the new export menu?', createdAt: Date.now(), pending: true, judge: { cardId: 'j1', version: 1, choices: ['approve', 'reject'] } }

beforeEach(() => {
  workspaceHealthStore.reset()
  workspaceHealthStore.set(report(rows))
  notificationCenter.reset()
  notificationCenter.record(needsYou)
  notificationCenter.record(judgeCard)
  vi.clearAllMocks()
  ;(window as unknown as { workspace: Record<string, unknown> }).workspace = { health: api }
})
afterEach(() => { vi.useRealTimers() })

const clearButton = () => screen.getByRole('button', { name: 'Clear all (3)' })

describe('651: Workspace Health Clear all', () => {
  it('names its count, sends every listed row, and shows what main kept', async () => {
    render(<HealthPanel anchor={null} onClose={() => {}} />)
    expect(screen.getByTestId('health-clear-bar').textContent).toContain('5 findings')
    expect(clearButton().getAttribute('title')).toBe('Hide 3 findings until each one clears; one that happens again comes back. 2 that need your decision stay.')
    await act(async () => { fireEvent.click(clearButton()) })
    expect(api.clearAll).toHaveBeenCalledWith(['a', 'b', 'c', 'limit', 'ask'])
    expect(screen.getByRole('status').textContent).toContain('3 cleared · 2 kept')
    expect(screen.queryByText(/lane a:/)).toBeNull()
    expect(screen.getByText('lane limit: passed-awaits-integration')).toBeTruthy()
    expect(screen.getByText('lane ask: passed-awaits-integration')).toBeTruthy()
  })

  it('never touches the bell, Needs you or a judge card', async () => {
    const before = notificationCenter.getState()
    render(<HealthPanel anchor={null} onClose={() => {}} />)
    await act(async () => { fireEvent.click(clearButton()) })
    expect(notificationCenter.getState()).toBe(before)
    expect(notificationCenter.getState().pending.map((n) => n.id)).toEqual(['n1', 'n2'])
  })

  it('Undo shows them again', async () => {
    render(<HealthPanel anchor={null} onClose={() => {}} />)
    await act(async () => { fireEvent.click(clearButton()) })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Undo' })) })
    expect(api.restore).toHaveBeenCalledWith(['a', 'b', 'c'])
    expect(screen.getByText('lane a: passed-awaits-integration')).toBeTruthy()
    expect(clearButton()).toBeTruthy()
  })

  it('Undo leaves after 5 s, but not while the pointer is on it', async () => {
    vi.useFakeTimers()
    render(<HealthPanel anchor={null} onClose={() => {}} />)
    await act(async () => { fireEvent.click(clearButton()) })
    const bar = screen.getByTestId('health-clear-bar')
    fireEvent.pointerEnter(bar)
    act(() => { vi.advanceTimersByTime(HEALTH_UNDO_MS * 3) })
    expect(screen.getByRole('button', { name: 'Undo' })).toBeTruthy()
    fireEvent.pointerLeave(bar)
    act(() => { vi.advanceTimersByTime(HEALTH_UNDO_MS - 1) })
    expect(screen.getByRole('button', { name: 'Undo' })).toBeTruthy()
    act(() => { vi.advanceTimersByTime(1) })
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
    expect(api.restore).not.toHaveBeenCalled()
  })

  it('says why when main refuses, in place', async () => {
    api.clearAll.mockRejectedValueOnce(new Error('main is busy'))
    render(<HealthPanel anchor={null} onClose={() => {}} />)
    await act(async () => { fireEvent.click(clearButton()) })
    expect(screen.getByTestId('health-clear-bar').textContent).toContain("Couldn't clear the findings. main is busy")
  })

  it('is absent when fewer than two rows could be cleared', () => {
    workspaceHealthStore.set(report([finding('a'), rows[3], rows[4]]))
    render(<HealthPanel anchor={null} onClose={() => {}} />)
    expect(screen.queryByTestId('health-clear-bar')).toBeNull()
  })

  it('styles live in HealthPill.css on the spacing scale (no inline style)', () => {
    const css = readFileSync('src/renderer/components/shared/HealthPill.css', 'utf8')
    expect(css).toMatch(/\.health-clear-bar \{[^}]*gap: var\(--space-2\)/)
    const src = readFileSync('src/renderer/components/shared/HealthPill.tsx', 'utf8')
    const bar = src.slice(src.indexOf('function ClearAllBar'), src.indexOf('/** Context caps (165)'))
    expect(bar).not.toMatch(/style=/)
  })
})
