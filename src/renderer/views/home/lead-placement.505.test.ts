/** 505 · a Fable lead's Opus approvals helper sits beside its lead (335's side-role rule): filed under Lead, never a lead,
 *  drawn right after the lead that spawned it. */
import { describe, expect, it } from 'vitest'
import { isSideRole, leadMembership } from '../../../shared/lead-membership'
import { afterPartners, placePairs } from './lead-placement'

/** The role `approval-helper.ts` HELPER_ROLE gives the pane (pinned there too). */
const HELPER_ROLE = 'Approvals helper'

const lead = { paneId: 'lead', projectId: 'p', group: 'Lead', agentIdentity: { name: 'Lena T. — Lead', role: 'Lead', source: 'user' } }
const helper = { paneId: 'helper', projectId: 'p', group: 'Lead', spawnedBy: 'lead', agentIdentity: { name: `Ida A. — ${HELPER_ROLE}`, role: HELPER_ROLE, source: 'automatic' } }
const other = { paneId: 'other', projectId: 'p', group: 'Lead', agentIdentity: { name: 'Max Z. — Lead', role: 'Lead', source: 'user' } }

describe('505 · approvals helper placement', () => {
  it.each([HELPER_ROLE, 'approvals helper', 'Fable approvals helper'])('%s is a side role', role => {
    expect(isSideRole({ role })).toBe(true)
  })
  it.each(['Lead', 'Helper', 'Approvals', 'Reviewer'])('%s is not', role => {
    expect(isSideRole({ role })).toBe(false)
  })
  it('filed under Lead it is not a lead (Pulse, archive and Home read leadMembership)', () => {
    expect(leadMembership({ ...helper, spawnedBy: helper.spawnedBy })).toBeNull()
    expect(leadMembership({ ...lead, spawnedBy: undefined })).toBe('lead-group')
  })
  it('is drawn in its lead\'s group, right after it, even when another lead sits between', () => {
    const { agents, partner } = placePairs([lead, other, helper])
    expect(partner.get('helper')?.paneId).toBe('lead')
    expect(afterPartners(agents, partner).map(a => a.paneId)).toEqual(['lead', 'helper', 'other'])
  })
})
