import { expect, it, vi } from 'vitest'
import { standingReviewerFor, type StandingReviewerPorts } from './standing-reviewer'
import type { LaneRecord } from './schema'

const party = (paneId: string) => ({ paneId, sessionId: paneId, name: paneId })
it.each([
  ['claude', 'codex', 'Reviewer · p'],
  ['codex', 'claude', 'Reviewer · p'],
  ['codex', 'claude', 'Reviewer · p · cross-claude'],
] as const)('adopts %s author’s existing %s reviewer from %s without a duplicate', async (author, reviewer, oldRole) => {
  const roles = new Map([[oldRole as string, 'existing']])
  const claim = vi.fn((role: string, p: ReturnType<typeof party>) => { roles.set(role, p.paneId) })
  const spawn = vi.fn(async () => ({ ...party('new'), sessionId: 'new' })), brief = vi.fn(async () => {})
  const ports: StandingReviewerPorts = { holderOf: role => roles.get(role) ?? null, live: party,
    kindOf: id => id === 'owner' ? author : reviewer, codexAvailable: () => true, spawn, claim, brief }
  const lane = { project: 'p', owner: party('owner'), reviewer: party('pending') } as LaneRecord
  const found = await Promise.all([standingReviewerFor(lane, ports), standingReviewerFor(lane, ports)])
  expect(found).toEqual([0, 1].map(() => ({ ok: true, party: party('existing'), spawned: false })))
  expect(claim).toHaveBeenCalledExactlyOnceWith(`Reviewer · p · ${reviewer}`, party('existing'), 'p')
  expect(spawn).not.toHaveBeenCalled(); expect(brief).not.toHaveBeenCalled()
})
