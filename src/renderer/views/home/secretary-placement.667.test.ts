/** 667 · the project's Secretary is filed under Lead, is never a lead, and is drawn right after its project's lead. */
import { describe, expect, it } from 'vitest'
import { isSideRole, leadMembership } from '../../../shared/lead-membership'
import { afterPartners, placePairs } from './lead-placement'

const lead = { paneId: 'lead', projectId: 'p', group: 'Lead', agentIdentity: { name: 'Lena T. — Lead', role: 'Lead', source: 'user' } }
const secretary = { paneId: 'sec', projectId: 'p', group: 'Lead', agentIdentity: { name: 'Secretary', role: 'Secretary', source: 'automatic' } }
const worker = { paneId: 'w', projectId: 'p', group: 'Backend', agentIdentity: { name: 'Ana Z. — Worker', role: 'Worker', source: 'automatic' } }
const otherLead = { paneId: 'lead2', projectId: 'q', group: 'Lead', agentIdentity: { name: 'Max Z. — Lead', role: 'Lead', source: 'user' } }

describe('667 · secretary placement', () => {
  it.each(['Secretary', 'secretary', 'Project secretary'])('%s is a side role', role => { expect(isSideRole({ role })).toBe(true) })
  it.each(['Lead', 'Secretariat lead', 'Worker'])('%s is not', role => { expect(isSideRole({ role })).toBe(false) })
  it('filed under Lead it is not a lead (question routing, Pulse and Home read leadMembership)', () => {
    expect(leadMembership({ ...secretary, spawnedBy: null })).toBeNull()
  })
  it('nobody spawned it and nothing links it, yet it pairs with its own project\'s lead and is drawn right after it', () => {
    const list = [secretary, worker, otherLead, lead]
    const { agents, partner } = placePairs(list)
    expect(partner.get('sec')?.paneId).toBe('lead')
    expect(agents.find(a => a.paneId === 'sec')?.group).toBe('Lead')
    expect(afterPartners(agents, partner).map(a => a.paneId)).toEqual(['w', 'lead2', 'lead', 'sec'])
  })
  it('with no lead in its project it is an ordinary agent (no relationship is invented across projects)', () => {
    const { agents, partner } = placePairs([secretary, otherLead])
    expect(partner.has('sec')).toBe(false)
    expect(agents.find(a => a.paneId === 'sec')?.group).toBeNull()
  })
  it('another side role with no partner still gets none (the fallback is the Secretary\'s only)', () => {
    const pair = { paneId: 'cp', projectId: 'p', group: 'Lead', agentIdentity: { name: 'Hana Z. — Codex pair', role: 'Codex pair', source: 'automatic' } }
    expect(placePairs([pair, lead]).partner.has('cp')).toBe(false)
  })
})
