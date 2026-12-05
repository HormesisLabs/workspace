import { expect, it, vi } from 'vitest'
import { handToProjectSecretary } from './secretary-host'

// G1 A2: perma agents run in the founder build only; this suite pins that build's behaviour.
vi.mock('../../../shared/feature-flags', async (orig) => {
  const real = await orig<typeof import('../../../shared/feature-flags')>()
  return { ...real, FEATURES: { ...real.FEATURES, founderTools: true } }
})

const wake = vi.hoisted(() => vi.fn(async () => ({ ok: true, detail: 'restarted and delivered' })))
vi.mock('../database', () => ({
  domains: { projectPath: 'path', id: 'id' },
  getDb: () => ({ select: () => ({ from: () => ({ where: () => ({ all: () => [{ projectPath: '/project' }] }) }) }) }),
}))
vi.mock('drizzle-orm', () => ({ eq: vi.fn() }))
vi.mock('../tab-store', () => ({ tabStore: {
  findPaneById: () => ({ tabId: 'lead-tab', leaf: {} }), getTabDomainId: () => 'project',
  listPermaPanes: () => [{ domainId: 'project', permaAgentId: 'secretary', sessionId: 'exited-session', archived: false, spawnFailed: false }],
} }))
vi.mock('./loader', () => ({ findPermaAgent: () => ({ role: 'secretary' }) }))
vi.mock('../pty-manager', () => ({ ptyManager: { getAgentStates: () => ({ 'exited-session': 'gone' }) } }))
vi.mock('./host', () => ({ permaSupervisor: () => ({ deliverTo: wake }) }))

it('uses the supervisor for a bound Secretary whose agent has exited', async () => {
  const send = vi.fn(async () => ({ status: 'failed' as const, detail: 'agent exited' }))
  const result = await handToProjectSecretary('project-lead', 'lane shipped', send)
  expect(send).not.toHaveBeenCalled()
  expect(wake).toHaveBeenCalledTimes(1)
  expect(result?.status).toBe('delivered')
})
