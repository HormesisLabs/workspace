import { expect, it } from 'vitest'
import { declaredAgentPersona, bindAgentPersona } from './agent-persona'
it('uses only explicit persona declarations and binds the persisted persona once', () => {
  expect(declaredAgentPersona('Review /engineering/lead.')).toBeUndefined()
  expect(declaredAgentPersona('You are Sam B. — Integration Specialist. Repair Home.')).toEqual({ person: 'Sam B.', role: 'Integration Specialist' })
  const identity = { name: 'Sam B. (2) — Integration Specialist' }
  expect(bindAgentPersona('You are Sam B. — Integration Specialist. Repair Home.', identity)).toBe('You are Sam B. (2) — Integration Specialist. Repair Home.')
  expect(bindAgentPersona('Repair Home.', identity)).toBe('You are Sam B. (2) — Integration Specialist.\n\nRepair Home.')
  expect(bindAgentPersona('Unchanged', undefined)).toBe('Unchanged')
})
