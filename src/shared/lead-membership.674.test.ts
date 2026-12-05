/** 674 · only real leads count as leads (founder 20 Nov: "why does BirdBite show ~50 leads"; PM ruling 1). */
import { describe, expect, it } from 'vitest'
import { isLeadGroupHelper, isLeadIdentity, isSideRole, leadMembership, routingLeadMembership } from './lead-membership'
import { BIRDBITE_LEAD_GROUP_20NOV, BIRDBITE_REAL_LEADS } from './lead-membership.674.fixture'

const candidate = (p: (typeof BIRDBITE_LEAD_GROUP_20NOV)[number]) => ({ group: 'Lead', agentIdentity: p.identity ? { ...p.identity, name: p.name } : null, spawnedBy: p.spawnedBy })

describe('674 · the Lead group alone no longer makes a lead', () => {
  it("founder shape: of BirdBite's 31 Lead-group panes, the 11 real leads lead and the 20 helpers do not", () => {
    expect(BIRDBITE_LEAD_GROUP_20NOV).toHaveLength(31)
    const leads = BIRDBITE_LEAD_GROUP_20NOV.filter(p => leadMembership(candidate(p)) !== null).map(p => p.paneId)
    expect(leads.sort()).toEqual([...BIRDBITE_REAL_LEADS].sort())
    const helpers = BIRDBITE_LEAD_GROUP_20NOV.filter(p => isLeadGroupHelper(candidate(p))).map(p => p.name)
    expect(helpers).toHaveLength(20)
    for (const word of ['consultant', 'second opinion', 'Planner', 'poster', 'Codex pair', 'coordinator', 'Correctness sprint lead'])
      expect(helpers.some(n => n.toLowerCase().includes(word.toLowerCase())), word).toBe(true)
  })

  it('a pane the human filed under Lead (no creator) leads, whatever its identity', () => {
    expect(leadMembership({ group: 'Lead', agentIdentity: null, spawnedBy: undefined })).toBe('lead-group')
    expect(leadMembership({ group: 'lead', agentIdentity: { role: 'Agent', source: 'automatic' }, spawnedBy: null })).toBe('lead-group')
  })

  it("an agent's pane filed under Lead without lead:true is a helper, even with 'lead' in its automatic role", () => {
    for (const role of ['Consultant (Fable)', 'Plan second opinion', 'Release card poster (chips)', 'Correctness sprint lead', 'Agent'])
      expect(leadMembership({ group: 'Lead', agentIdentity: { role, source: 'automatic' }, spawnedBy: 'lead-pane' }), role).toBeNull()
  })

  it("lead:true, lead:'PROD Lead' and promoteLead lead, in the Lead group or out of it", () => {
    expect(isLeadIdentity({ role: 'PROD Lead', source: 'user' })).toBe(true)
    expect(isLeadIdentity({ role: 'Consultant', source: 'user' })).toBe(false)
    expect(isLeadIdentity({ role: 'Leadership coach', source: 'user' })).toBe(false)
    expect(leadMembership({ group: 'Lead', agentIdentity: { role: 'PROD Lead', source: 'user' }, spawnedBy: 'lead-pane' })).toBe('lead-group')
    expect(leadMembership({ group: 'Backend', agentIdentity: { role: 'v41.1 Lead', source: 'user' }, spawnedBy: 'lead-pane' })).toBe('lead-identity')
  })

  it('a helper outside the Lead group is an ordinary agent, not a helper of a lead group', () => {
    expect(isLeadGroupHelper({ group: 'Research', agentIdentity: { role: 'Consultant', source: 'automatic' }, spawnedBy: 'lead-pane' })).toBe(false)
  })

  it('r2 (review): the project Secretary (667) is a side role in the Lead group, never a lead', () => {
    const identity = { name: 'Secretary', role: 'Secretary', source: 'automatic' as const }
    expect(isSideRole(identity)).toBe(true)
    expect(leadMembership({ group: 'Lead', agentIdentity: identity, spawnedBy: undefined })).toBeNull()
  })

  it('r2 (review): routing keeps a regrouped coordinator (`leftLeadAt`) as the owner of its workers', () => {
    const coordinator = { group: null, agentIdentity: { role: 'Fix track coordinator', source: 'automatic' } }
    expect(routingLeadMembership(coordinator)).toBeNull()
    expect(routingLeadMembership({ ...coordinator, leftLeadAt: 1 })).toBe('lead-group')
    expect(routingLeadMembership({ group: 'Lead', agentIdentity: { role: 'Secretary', source: 'automatic' } })).toBeNull()
  })
})
