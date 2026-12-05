import { afterEach, expect, it, vi } from 'vitest'

/** G1 A2 r2 (Codex item 3): a public build has no Secretary. A live, awake Secretary pane bound to a definition (made
 *  by an older build, or a clone's file) gets none of a lead's routine notices: the bus keeps them with the lead. */
const f = vi.hoisted(() => ({ founder: false, wake: vi.fn(async () => ({ ok: true, detail: 'delivered' })) }))
vi.mock('../../../shared/feature-flags', async (orig) => {
  const real = await orig<typeof import('../../../shared/feature-flags')>()
  return { ...real, FEATURES: new Proxy(real.FEATURES, { get: (t, k) => k === 'founderTools' ? f.founder : Reflect.get(t, k) }) }
})
vi.mock('../database', () => ({
  domains: { projectPath: 'path', id: 'id' },
  getDb: () => ({ select: () => ({ from: () => ({ where: () => ({ all: () => [{ projectPath: '/project' }] }) }) }) }),
}))
vi.mock('drizzle-orm', () => ({ eq: vi.fn() }))
vi.mock('../tab-store', () => ({ tabStore: {
  findPaneById: () => ({ tabId: 'lead-tab', leaf: { fleetRole: 'chief' } }), getTabDomainId: () => 'project', list: () => [],
  listPermaPanes: () => [{ domainId: 'project', permaAgentId: 'secretary', sessionId: 'live-secretary', archived: false, spawnFailed: false }],
} }))
vi.mock('./loader', () => ({ findPermaAgent: () => ({ role: 'secretary', enabled: true }) }))
vi.mock('../pty-manager', () => ({ ptyManager: { getAgentStates: () => ({ 'live-secretary': 'idle' }) } }))
vi.mock('./host', () => ({ permaSupervisor: () => ({ deliverTo: f.wake }) }))
import { handToProjectSecretary, hasSecretaryFor } from './secretary-host'

afterEach(() => { f.founder = false; f.wake.mockClear() })
const send = vi.fn(async () => ({ status: 'delivered' as const, detail: 'typed' }))

it('public build: no Secretary for the lead, and a hand-over sends nothing to the live Secretary', async () => {
  expect(hasSecretaryFor('project-lead')).toBe(false)
  expect(await handToProjectSecretary('project-lead', 'lane delivered', send)).toBeNull()
  expect(send).not.toHaveBeenCalled()
  expect(f.wake).not.toHaveBeenCalled()
})

it('founder build: the same live Secretary takes the line (the probe sees a hand-over)', async () => {
  f.founder = true
  expect(hasSecretaryFor('project-lead')).toBe(true)
  expect((await handToProjectSecretary('project-lead', 'lane delivered', send))?.status).toBe('delivered')
  expect(send).toHaveBeenCalledWith('live-secretary', 'lane delivered')
})
