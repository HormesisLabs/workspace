/** 576: the Fable placer on the live inputs. Real routing and routing-host; the stores are fakes. */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { FableShare } from '../../../shared/fable-share'

const HOUR = 3600_000
const state = vi.hoisted(() => ({
  profiles: [] as Array<{ id: string; label: string }>,
  facts: new Map<string, unknown>(),
  fable: new Map<string, unknown>(),
  groups: { canonical: new Map<string, string>(), members: new Map<string, string[]>(), groups: [] as unknown[] },
  settings: { routeNewAgentsByHeadroom: true as boolean, policyAcceptedAt: 1 as number | null, thresholdPercent: 95 },
  project: undefined as 'spread' | 'default' | undefined,
  panes: [] as Array<{ sessionId: string; kind: 'claude'; domainId: string | null; accountProfileId: string }>,
}))
vi.mock('../logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {} }) }))
vi.mock('../settings', () => ({ getProjectAccountPlacementSync: () => state.project }))
vi.mock('./profiles', () => ({ accountStore: () => ({ autoSwitch: () => state.settings, snapshot: () => ({ profiles: state.profiles }) }) }))
vi.mock('./account-facts', () => ({ allAccountFacts: () => state.facts }))
vi.mock('./account-groups-host', () => ({ liveAccountGroups: () => state.groups }))
vi.mock('./identity-host', () => ({ signInProblem: () => null, setExhaustedPlacer: () => {}, setHeadroomRouter: () => {} }))
vi.mock('./capacity-host', () => ({ capacityForProfile: (id: string) => ({ label: id, tokensLeft: null, wallAt: null, fable: state.fable.get(id) ?? null }), capacitySnapshot: async () => null }))
vi.mock('../tab-store', () => ({ tabStore: { listActiveAgentPanes: () => state.panes } }))
vi.mock('../pty-manager', () => ({ ptyManager: { agentDialog: () => null } }))

const { fablePlacerLive, fableRefusalLive, placeFableLive, clearFableBookings } = await import('./routing-host')
const { resolveSpawnAccount, setFablePlacer } = await import('./resolve')
const { fableShare } = await import('../../../shared/fable-share')

const now = () => Date.now()
function accounts(rows: Record<string, [usedPercent: number, resetsInH: number, weekLeft?: number, observedAgoMs?: number]>): void {
  state.profiles = Object.keys(rows).map((id) => ({ id, label: id }))
  state.facts = new Map(Object.entries(rows).map(([id, [, , week = 60]]) => [id, { id, label: id, weekLeftPercent: week, fiveHourLeftPercent: 80, stale: false, observedAt: now(), resetsAt: null }]))
  state.fable = new Map(Object.entries(rows).map(([id, [usedPercent, resetsInH, , ago = 60_000]]) => [id, fableShare({ reading: { at: now() - ago, usedPercent, resetsAt: now() + resetsInH * HOUR }, estimateTokens: null, budgetTokens: null, now: now() }) satisfies FableShare]))
}
const request = (over = {}) => ({ current: 'lead', lineage: false, lead: false, projectId: null, callerSessionId: null, ...over })
/** A Fable agent through the real resolver and the real live placer. */
const spawn = (over: { callerAccountId?: string; account?: string; autoCommand?: string; spawn?: { byAgent?: boolean; lead?: boolean } } = {}) => resolveSpawnAccount({ autoCommand: 'claude --model claude-fable-5-1', ...over }, {
  resolve: (id) => ({ id, label: id, provider: 'claude', configDir: `/fake/${id}`, createdAt: 0 }), profileForClaudeSession: () => null, defaultId: () => 'lead', unusable: () => null,
})
const landed = (r: ReturnType<typeof spawn>) => r.ok ? r.id : 'refused'

beforeEach(() => {
  clearFableBookings()
  setFablePlacer(fablePlacerLive)
  state.settings = { routeNewAgentsByHeadroom: true, policyAcceptedAt: 1, thresholdPercent: 95 }
  state.project = undefined; state.panes = []
  state.groups = { canonical: new Map(), members: new Map(), groups: [] }
})

describe('576 placeFableLive', () => {
  it('sends a Fable agent to the soonest reset with headroom, and says why', () => {
    accounts({ lead: [10, 100], soon: [20, 5] })
    expect(placeFableLive(request())).toEqual({ id: 'soon', why: 'Started here for Fable: this account has used 10 % of its 50 % and its week resets in 5 h' })
  })

  it('stays put when the current account is already the pick', () => {
    accounts({ lead: [20, 5], later: [10, 100] })
    expect(placeFableLive(request())).toBeNull()
  })

  it('is off with new-agent routing off', () => {
    state.settings.routeNewAgentsByHeadroom = false
    accounts({ lead: [10, 100], soon: [20, 5] })
    expect(placeFableLive(request())).toBeNull()
  })

  it('the default path needs no notice: headroom routing never did', () => {
    state.settings.policyAcceptedAt = null
    accounts({ lead: [10, 100], soon: [20, 5] })
    expect(placeFableLive(request())?.id).toBe('soon')
  })

  it('a worker leaves its lead’s account only under the accepted usage-terms notice', () => {
    accounts({ lead: [10, 100], soon: [20, 5] })
    expect(placeFableLive(request({ lineage: true }))?.id).toBe('soon')
    state.settings.policyAcceptedAt = null
    expect(placeFableLive(request({ lineage: true }))).toBeNull()
  })

  it('a project set to "Don’t spread" keeps its workers on their lead’s account', () => {
    state.project = 'default'
    accounts({ lead: [10, 100], soon: [20, 5] })
    expect(placeFableLive(request({ lineage: true }))).toBeNull()
    expect(placeFableLive(request({ lineage: false }))?.id).toBe('soon')
  })

  it('finds a caller’s project from its pane when the request names none', () => {
    accounts({ lead: [10, 100], soon: [20, 5] })
    state.project = 'default'
    state.panes = [{ sessionId: 's', kind: 'claude', domainId: 'p', accountProfileId: 'lead' }]
    expect(placeFableLive(request({ lineage: true, callerSessionId: 's' }))).toBeNull()
  })

  it('a lead keeps its caller’s account', () => {
    accounts({ lead: [10, 100], soon: [20, 5] })
    expect(placeFableLive(request({ lineage: true, lead: true }))).toBeNull()
  })

  it('a burst stops at the cap: each agent is booked until a newer reading', () => {
    accounts({ lead: [10, 100], soon: [92, 5] })
    expect(Array.from({ length: 5 }, () => landed(spawn()))).toEqual(['soon', 'soon', 'soon', 'soon', 'lead'])
  })

  it('a reading taken after a booking replaces it', async () => {
    accounts({ lead: [100, 100], soon: [96, 5] })
    expect([landed(spawn()), landed(spawn()), landed(spawn())]).toEqual(['soon', 'soon', 'refused'])
    await new Promise((r) => setTimeout(r, 2))
    accounts({ lead: [100, 100], soon: [96, 5, 60, 0] })
    expect(landed(spawn())).toBe('soon')
  })

  it('books the account it stays on too', () => {
    accounts({ lead: [96, 5], later: [10, 100] })
    expect([landed(spawn()), landed(spawn()), landed(spawn())]).toEqual(['lead', 'lead', 'later'])
  })

  it('reads the auto-switch threshold', () => {
    state.settings.thresholdPercent = 50
    accounts({ lead: [10, 100, 60], soon: [20, 5, 50] })
    expect(placeFableLive(request())).toBeNull()
  })

  it('review 576: with every account at its cap, a new Fable agent is refused, in words it can act on', () => {
    accounts({ lead: [100, 100], soon: [100, 5] })
    const r = spawn()
    expect(r.ok).toBe(false)
    expect(!r.ok && r.error).toBe('lead has no room in its Fable share (50 % of 50 %, resets in 4 d), and past it Fable costs usage credits. Name an account with room (workspace.accounts.capacity lists them), wait for the reset, or start this agent on another model.')
  })

  it('a worker the notice keeps on its lead’s full account is refused, not sent over the cap', () => {
    state.settings.policyAcceptedAt = null
    accounts({ lead: [100, 100], soon: [20, 5] })
    expect(landed(spawn({ callerAccountId: 'lead', spawn: { byAgent: true } }))).toBe('refused')
  })

  it('a lead on a full account is refused too', () => {
    accounts({ lead: [100, 100], soon: [20, 5] })
    expect(landed(spawn({ callerAccountId: 'lead', spawn: { byAgent: true, lead: true } }))).toBe('refused')
  })

  it('holds with routing off: the cap is safety, the routing a preference', () => {
    state.settings.routeNewAgentsByHeadroom = false
    accounts({ lead: [100, 100], soon: [20, 5] })
    expect(landed(spawn())).toBe('refused')
  })

  it('a full account never stops an agent named onto it, or another model', () => {
    accounts({ lead: [100, 100] })
    expect(landed(spawn({ account: 'lead' }))).toBe('lead')
    expect(landed(spawn({ autoCommand: 'claude --model opus' }))).toBe('lead')
  })

  it('an old reading at the cap still refuses: use only grows inside a window', () => {
    accounts({ lead: [100, 100, 60, 3 * HOUR] })
    expect(landed(spawn())).toBe('refused')
  })

  it('a finished week, no reading and an unread account refuse nothing', () => {
    accounts({ lead: [100, 100] })
    state.fable.set('lead', { ...(state.fable.get('lead') as FableShare), resetsAt: now() - 1 })
    expect(fableRefusalLive('lead')).toBeNull()
    state.fable.delete('lead')
    expect(fableRefusalLive('lead')).toBeNull()
    expect(landed(spawn())).toBe('lead')
  })

  it('an estimate at the cap refuses: it reads low, so the share is at least that', () => {
    accounts({ lead: [0, 100] })
    state.fable.set('lead', fableShare({ reading: null, estimateTokens: 500, budgetTokens: 1000, now: now() }))
    expect(landed(spawn())).toBe('refused')
  })
})
