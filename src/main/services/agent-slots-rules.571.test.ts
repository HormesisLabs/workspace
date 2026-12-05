/**
 * 571: the smaller rules of the lane. A lead's override past dirt; an empty automatic lane that wakes nobody and holds
 * nobody; and a monitoring agent read as hung (BirdBite PROD Lead: an hourly shell loop, "Hung turn 29-38 min" twice).
 */
import { describe, it, expect, vi } from 'vitest'
vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: vi.fn(() => []) }, app: { getPath: () => '/tmp' } }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('./lead-ownership', () => ({ isLeadPane: () => false }))
vi.mock('./tab-store', () => ({ tabStore: { findPaneBySessionId: () => null } }))
import { archiveOverride, OVERRIDE_IDLE_MS } from './archive-override'
import { laneDebtOf, type GcLane } from './agent-gc'
import { detectThreadStall, STALL_DEFAULTS, type PaneLiveness } from '../../shared/pulse'

const lead = () => true
const keep = (code: string) => ({ code, detail: 'x' }) as never

describe('571: archive({ overrideKeep })', () => {
  const body = { overrideKeep: 'unstaged-work', reason: 'shared docs branch, nothing of its own' }

  it('no override asked: nothing changes', () => {
    expect(archiveOverride({}, 'lead', lead)).toEqual({ ok: true })
  })

  it('yields only unstaged-work, and only past 6 h idle', () => {
    const r = archiveOverride(body, 'lead', lead)
    if (!r.ok || !r.waive) throw new Error('expected a waiver')
    expect(r.waive(keep('unstaged-work'), { idleMs: OVERRIDE_IDLE_MS })).toBe(true)
    expect(r.waive(keep('unstaged-work'), { idleMs: OVERRIDE_IDLE_MS - 1 })).toBe(false)
    // A draft is `human-input`: it is never waived, whatever the age.
    for (const code of ['human-input', 'open-lane', 'unanswered-handoff', 'not-resumable']) expect(r.waive(keep(code), { idleMs: 10 * OVERRIDE_IDLE_MS })).toBe(false)
  })

  it('is for a lead, needs a reason, and names no other keep', () => {
    expect(archiveOverride(body, 'worker', () => false)).toMatchObject({ ok: false, status: 403 })
    expect(archiveOverride(body, null, lead)).toMatchObject({ ok: false, status: 403 })
    expect(archiveOverride({ overrideKeep: 'unstaged-work' }, 'lead', lead)).toMatchObject({ ok: false, status: 400 })
    expect(archiveOverride({ ...body, reason: 'x'.repeat(301) }, 'lead', lead)).toMatchObject({ ok: false, status: 400 })
    expect(archiveOverride({ ...body, overrideKeep: 'human-input' }, 'lead', lead)).toMatchObject({ ok: false, status: 400 })
  })
})

describe('571: an automatic lane nobody took up owes nothing', () => {
  const lane = (o: Partial<GcLane> = {}): GcLane => ({ id: 'auto/x', state: 'assigned', ownerPaneId: 'w', reviewerPaneId: 'r', integratorPaneId: 'l', leadPaneId: 'l', ...o })

  it('no open-lane keep on the pane', () => {
    expect(laneDebtOf(lane({ emptyAuto: true }))).toBeNull()
  })

  it('a lead\'s own assigned lane still is the owner\'s move, and so is any lane past assigned', () => {
    expect(laneDebtOf(lane())).toEqual({ paneId: 'w', role: 'owner' })
    expect(laneDebtOf(lane({ state: 'working' }))).toEqual({ paneId: 'w', role: 'owner' })
    expect(laneDebtOf(lane({ state: 'failed' }))).toEqual({ paneId: 'w', role: 'owner' })
  })
})

describe('571: a monitoring agent is not a hung turn', () => {
  const NOW = 1_800_000_000_000
  const thread = { state: 'working' as const, saidAt: NOW - 1_000, etaAt: null, expectEveryMs: null, stateSince: NOW - 1_000 }
  const owner = (o: Partial<PaneLiveness>): PaneLiveness => ({ exists: true, archived: false, exited: false, state: 'working', lastOutputAt: NOW, transcriptAt: null, turnStartedAt: null, progressAt: NOW - STALL_DEFAULTS.hungMs - 60_000, parked: null, ...o })
  const stall = (o: Partial<PaneLiveness>) => detectThreadStall(thread as never, { owner: owner(o) } as never, NOW)

  it('working with no progress is hung, as before', () => {
    expect(stall({})?.kind).toBe('hung-turn')
  })

  it('the same pane with a live child or an armed wakeup is not', () => {
    expect(stall({ monitoring: true })?.kind).not.toBe('hung-turn')
  })
})
