import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render } from '@testing-library/react'
import type { ThreadRecord } from '../../../shared/pulse'

// 360 r3: Pulse ships in founder builds only. With FEATURES.projectPulse off (the public build), Home's header shows no
// chip even for a project with threads, App's host mounts nothing and ignores an open request, and no Pulse tab kind exists.
vi.mock('../../../shared/feature-flags', async (orig) => {
  const m = await orig<typeof import('../../../shared/feature-flags')>()
  return { ...m, FEATURES: { ...m.FEATURES, projectPulse: false } }
})
const reg = vi.hoisted(() => ({ kinds: [] as string[] }))
vi.mock('../../views/registry', () => ({ registerView: (v: { kind: string }) => { reg.kinds.push(v.kind) } }))
vi.mock('./PulseBoard', () => ({ PulseBoard: () => <div data-testid="board" /> }))

import { pulseStore } from '../../stores/pulse'
import { PulseChip } from './PulseChip'
import { PulseHost, openPulse } from './PulseHost'
import '../../views/ProjectPulse'

const thread = (id: string): ThreadRecord => ({
  id, projectId: 'bb', title: id, area: 'bug', state: 'working', next: '', blockedOn: '', note: '', eta: '', etaAt: null, links: [],
  owner: { paneId: `p-${id}`, name: id }, helpers: [], lanes: [], laneStates: {}, asks: [], expectEveryMs: null, createdAt: 0, saidAt: 0, saidBy: 'x',
  stateSince: 0, events: [], stall: { kind: 'owner-gone', tone: 'red', text: 'x', since: 0 }, seenAt: 0, ownerState: 'working', parked: 0,
})

const api = { pulse: { list: vi.fn(async () => ({ projects: [] })), onChanged: vi.fn(() => () => {}) } }
beforeEach(() => { ;(window as unknown as { workspace: unknown }).workspace = api; pulseStore.__resetForTest(); api.pulse.list.mockClear(); api.pulse.onChanged.mockClear() })
afterEach(() => cleanup())

describe('Project Pulse off (public build)', () => {
  it('the map header shows no chip for a project with threads, and never asks main for them', () => {
    act(() => pulseStore.__setForTest('bb', [thread('a'), thread('b')]))
    const { container } = render(<PulseChip projectId="bb" title="BirdBite" forYou={3} />)
    expect(container.textContent).toBe('')
    expect(api.pulse.list).not.toHaveBeenCalled()
    expect(api.pulse.onChanged).not.toHaveBeenCalled()
  })
  it('the host mounts nothing, even when asked to open a project', () => {
    const { container, queryByTestId } = render(<PulseHost />)
    act(() => openPulse('bb'))
    expect(queryByTestId('board')).toBeNull()
    expect(container.innerHTML).toBe('')
  })
  it('no project-pulse tab kind is registered', () => {
    expect(reg.kinds).not.toContain('project-pulse')
  })
})
