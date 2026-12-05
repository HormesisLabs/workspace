/** 335 · a Codex pair is not a lead (founder, 5 Oct): a pane whose role is a Codex pair, a Codex …reviewer or an
 *  inspector is never a lead, whatever its group, even after a promotion. */
import { describe, expect, it } from 'vitest'
import { isLeadIdentity, isSideRole, leadMembership } from './lead-membership'

describe('335 · side roles are never leads', () => {
  it('reads the role, the role before a promotion, and the identity name', () => {
    for (const role of ['Codex pair', 'codex-pair', 'Codex reviewer', 'Codex cross-model reviewer', 'Inspector', 'design inspector'])
      expect(isSideRole({ role }), role).toBe(true)
    expect(isSideRole({ role: 'Lead', source: 'user', promotedFrom: { role: 'Codex pair' } })).toBe(true)
    expect(isSideRole({ role: 'Agent', name: 'Hana Z. — Codex pair' })).toBe(true)
    for (const role of ['Lead', 'Agent', 'Reviewer', 'Codex author', 'PM']) expect(isSideRole({ role }), role).toBe(false)
    expect(isSideRole(null)).toBe(false)
  })

  it("the founder's Hana Z. — Codex pair, filed under Lead, is not a lead; a promoted pair is not a lead either", () => {
    expect(leadMembership({ group: 'Lead', spawnedBy: undefined, agentIdentity: { name: 'Hana Z. — Codex pair', role: 'Codex pair', source: 'automatic' } })).toBeNull()
    const promoted = { name: 'Hana Z. — Lead', role: 'Lead', source: 'user', promotedFrom: { role: 'Codex pair', group: 'Lead' } }
    expect(isLeadIdentity(promoted)).toBe(false)
    expect(leadMembership({ group: 'Lead', spawnedBy: undefined, agentIdentity: promoted })).toBeNull()
  })

  it('ordinary leads are unchanged: the Lead group, a promoted lead (user Lead role)', () => {
    expect(leadMembership({ group: 'Lead', spawnedBy: undefined, agentIdentity: { name: 'V4 — Agent', role: 'Agent', source: 'automatic' } })).toBe('lead-group')
    expect(leadMembership({ group: 'Backend', spawnedBy: undefined, agentIdentity: { name: 'PROD — Lead', role: 'Lead', source: 'user', promotedFrom: { role: 'Agent', group: 'Backend' } } })).toBe('lead-identity')
    expect(leadMembership({ group: 'Backend', spawnedBy: undefined, agentIdentity: { name: 'Ava V. — Agent', role: 'Agent', source: 'automatic' } })).toBeNull()
  })
})
