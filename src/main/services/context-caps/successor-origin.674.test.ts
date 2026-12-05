/** 674 r2 (review "Lead lost on rotation"): a context-cap successor inherits its predecessor's creator. */
import { describe, expect, it } from 'vitest'
import { successorOrigin } from './successor-origin'
import { leadMembership } from '../../../shared/lead-membership'

describe('674 r2 · a rotated pane keeps its lead membership', () => {
  const identity = { name: 'PM BirdBite — Agent', role: 'Agent', source: 'automatic' as const }
  it('a lead the human filed under Lead (no creator) is still a lead after its rotation', () => {
    const successor = successorOrigin({})
    expect(successor).toEqual({ openedBy: 'agent' })
    expect(leadMembership({ group: 'Lead', agentIdentity: identity, spawnedBy: successor.spawnedByPaneId })).toBe('lead-group')
  })
  it("a lead's helper stays a helper, created by the same lead, not by its predecessor", () => {
    const successor = successorOrigin({ spawnedByPaneId: 'big-lead' })
    expect(successor.spawnedByPaneId).toBe('big-lead')
    expect(leadMembership({ group: 'Lead', agentIdentity: { ...identity, role: 'Consultant' }, spawnedBy: successor.spawnedByPaneId })).toBeNull()
  })
})
