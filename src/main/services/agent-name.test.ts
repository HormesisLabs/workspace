import { describe, expect, it } from 'vitest'
import { allocateAgentIdentity } from './agent-name'

describe('automatic agent names', () => {
  it('uses an explicit role or neutral Agent', () => {
    const person = allocateAgentIdentity([]).name.split(' — ')[0]
    expect(allocateAgentIdentity([], ' Engineering Lead ')).toEqual({ name: person + ' — Engineering Lead', role: 'Engineering Lead', source: 'automatic' })
    expect(allocateAgentIdentity([], '  ').name).toBe(person + ' — Agent')
  })

  it('avoids existing human names and the same person with another role, ignoring case', () => {
    const first = allocateAgentIdentity([]).name
    const second = allocateAgentIdentity([first]).name
    const occupied = [first.toLowerCase().replace('agent', 'reviewer'), second.split(' — ')[0]]
    const third = allocateAgentIdentity(occupied).name
    expect(third).toBe(allocateAgentIdentity([first, second]).name)
    expect([first, second]).not.toContain(third)
  })

  it('allocates unique readable names beyond the initial pool without retry randomness', () => {
    const names = new Set<string>()
    for (let i = 0; i < 850; i++) {
      const identity = allocateAgentIdentity(names)
      expect(names.has(identity.name)).toBe(false)
      expect(identity.name).toMatch(/^[A-Z][a-z]+ [A-Z]\.(?: \(\d+\))? — Agent$/)
      names.add(identity.name)
    }
    expect(names.size).toBe(850)
  })
})
