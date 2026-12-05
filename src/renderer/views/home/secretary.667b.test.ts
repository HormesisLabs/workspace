/** 667b · which agent is a project's Secretary, and when its card needs the "Secretary" tag. (683 removed "Ask the
 *  Secretary" and the per-project lookup that served it.) */
import { describe, expect, it } from 'vitest'
import { isSecretary, secretaryTag } from './secretary'

const id = (role: string, name = role) => ({ name, role, source: 'automatic' as const })
const lead = { paneId: 'lead', projectId: 'p', agentIdentity: { name: 'Lena T. — Lead', role: 'Lead', source: 'user' as const } }
const sec = { paneId: 'sec', projectId: 'p', agentIdentity: id('Secretary') }

describe('667b · the project Secretary', () => {
  it('is known by its identity role, never by its group', () => {
    expect(isSecretary(sec)).toBe(true)
    expect(isSecretary(lead)).toBe(false)
    expect(isSecretary({ paneId: 'x', projectId: 'p', group: 'Lead' })).toBe(false)
  })
  it('the tag is drawn only when the name does not already say it (a duplicate is not a fact)', () => {
    expect(secretaryTag('Secretary')).toBeNull()
    expect(secretaryTag('HW secretary')).toBeNull()
    expect(secretaryTag('Ava W.')).toBe('Secretary')
  })
})
