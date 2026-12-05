import { describe, expect, it } from 'vitest'
import { fleetRequestError, resolveSpawnLead } from './lead-spawn'

describe('resolveSpawnLead (#107: openClaudePane lead / role)', () => {
  it('lead:true files under Lead with a user-sourced Lead role, winning over group', () => {
    expect(resolveSpawnLead({ lead: true, group: 'Backend' })).toEqual({ lead: true, agentRole: 'Lead', group: 'Lead', source: 'user' })
  })

  it('lead:<string> keeps the custom role label and still files under Lead', () => {
    expect(resolveSpawnLead({ lead: ' PROD Lead ' })).toEqual({ lead: true, agentRole: 'PROD Lead', group: 'Lead', source: 'user' })
  })

  it('role alone is an automatic identity role and keeps the canonicalized group', () => {
    expect(resolveSpawnLead({ role: 'Reviewer', group: 'frontend' })).toEqual({ lead: false, agentRole: 'Reviewer', group: 'Frontend', source: 'automatic' })
    expect(resolveSpawnLead({})).toEqual({ lead: false, agentRole: undefined, group: undefined, source: 'automatic' })
    expect(resolveSpawnLead({ lead: false, group: '  ' })).toMatchObject({ lead: false, group: undefined })
  })

  it('refuses a lead value that is neither true nor a role label', () => {
    expect(resolveSpawnLead({ lead: 1 })).toEqual({ error: 'lead must be true or a role label, got 1' })
    expect(resolveSpawnLead({ role: 7 })).toEqual({ error: 'role must be a string' })
  })
})

describe('fleetRequestError (#107 gap 1: asChief with the fleet flag off)', () => {
  it('refuses asChief and chiefPaneId explicitly when the flag is off', () => {
    expect(fleetRequestError({ asChief: true }, false)).toMatch(/asChief needs the fleet feature.*no pane was spawned.*lead:true/)
    expect(fleetRequestError({ chiefPaneId: 'p1' }, false)).toMatch(/^chiefPaneId needs the fleet feature/)
  })

  it('is silent when the flag is on or nothing fleet-related was asked', () => {
    expect(fleetRequestError({ asChief: true }, true)).toBeNull()
    expect(fleetRequestError({ asChief: false, chiefPaneId: '' }, false)).toBeNull()
    expect(fleetRequestError({}, false)).toBeNull()
  })
})
