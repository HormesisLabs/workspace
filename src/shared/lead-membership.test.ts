import { describe, expect, it } from 'vitest'
import { isLeadGroup, isLeadIdentity, leadMembership } from './lead-membership'

describe('lead membership (#107)', () => {
  it('keys on the Lead group case-insensitively', () => {
    expect(isLeadGroup('Lead')).toBe(true)
    expect(isLeadGroup(' lead ')).toBe(true)
    expect(isLeadGroup('Leadership')).toBe(false)
    expect(isLeadGroup(null)).toBe(false)
  })

  it('counts only a USER-sourced Lead role: the automatic label never decides', () => {
    expect(isLeadIdentity({ role: 'Lead', source: 'user' })).toBe(true)
    expect(isLeadIdentity({ role: 'lead', source: 'user' })).toBe(true)
    expect(isLeadIdentity({ role: 'Lead', source: 'automatic' })).toBe(false)
    expect(isLeadIdentity({ role: 'Agent', source: 'user' })).toBe(false)
    expect(isLeadIdentity(null)).toBe(false)
  })

  it('reports which key applied, group first', () => {
    expect(leadMembership({ group: 'Lead', spawnedBy: undefined, agentIdentity: { role: 'Lead', source: 'user' } })).toBe('lead-group')
    expect(leadMembership({ group: 'Backend', spawnedBy: undefined, agentIdentity: { role: 'Lead', source: 'user' } })).toBe('lead-identity')
    expect(leadMembership({ group: 'Backend', spawnedBy: undefined, agentIdentity: { role: 'Agent', source: 'automatic' } })).toBeNull()
  })
})
