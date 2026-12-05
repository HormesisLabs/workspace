import { describe, expect, it } from 'vitest'
import { trackTempDir } from '../../test-support/temp-dirs'
import { makeMachine, tmpMaker, type FakeMachine } from './service.fixtures'
import { DEAD_AFTER_MS, REDIAL_MS } from './service'

/**
 * 529 a r5, found on the real app (two secondary instances): the PC quit cleanly, its link said `bye`, and the Mac
 * kept reading `connected` and never redialled. The bye (and a ping timeout) went through closeActive, which drops
 * the session before the wire's close reaches `ended`, so `ended` took it for an old session and did nothing. The
 * node rig only ever killed the peer (a closed socket), which takes the `ended` path and so passed.
 */
const mkdir = tmpMaker(trackTempDir)

async function linked(opts: { macTimers: boolean }) {
  const registry = new Map<string, FakeMachine>()
  const pcDir = mkdir('hw-link-r5-pc-')
  const pc = makeMachine('PC', { mkdir, registry, dir: pcDir })
  const mac = makeMachine('Mac', { mkdir, registry, timers: opts.macTimers, pingMs: 20 })
  const offer = await pc.service.offer()
  const link = await mac.service.pair({ reach: { kind: 'local', descriptor: 'PC' }, code: offer.code })
  await expect.poll(() => mac.service.isConnected(link.id), { timeout: 5000 }).toBe(true)
  const pcLink = pc.store.list()[0].id
  await expect.poll(() => pc.service.isConnected(pcLink), { timeout: 5000 }).toBe(true)
  return { registry, pc, mac, pcDir, macLink: link.id }
}

describe('529 a r5: a peer that leaves makes the link unreachable, and the dialling side comes back', () => {
  it('the PC quits cleanly (its bye): the Mac reads unreachable at once, and is told', async () => {
    const { pc, mac, macLink } = await linked({ macTimers: false })
    await pc.service.stop()
    await expect.poll(() => mac.store.get(macLink)?.state, { timeout: 2000 }).toBe('unreachable')
    expect(mac.store.get(macLink)).toMatchObject({ state: 'unreachable', reason: 'not-connected' })
    expect(mac.service.isConnected(macLink)).toBe(false)
    expect(mac.notes.some((n) => n.kind === 'state' && n.link.state === 'unreachable')).toBe(true)
    await mac.service.stop()
  }, 30_000)

  it('the PC comes back: the Mac redials on its back-off and is connected again', async () => {
    const { registry, pc, mac, pcDir, macLink } = await linked({ macTimers: true })
    await pc.service.stop()
    await expect.poll(() => mac.store.get(macLink)?.state, { timeout: 2000 }).toBe('unreachable')
    const pc2 = makeMachine('PC', { mkdir, registry, dir: pcDir, identity: pc.identity })
    await expect.poll(() => mac.service.isConnected(macLink), { timeout: REDIAL_MS[0] + 5000, interval: 100 }).toBe(true)
    expect(mac.store.get(macLink)?.state).toBe('connected')
    await mac.service.stop()
    await pc2.service.stop()
  }, 30_000)

  it('the PC goes silent (no bye, no close): past the dead time the Mac reads unreachable', async () => {
    const { pc, mac, macLink } = await linked({ macTimers: true })
    pc.accepted.at(-1)!.pause() // the PC stops reading: no pong ever comes back
    mac.clock.now += DEAD_AFTER_MS + 1
    await expect.poll(() => mac.store.get(macLink)?.state, { timeout: 2000, interval: 10 }).toBe('unreachable')
    await mac.service.stop()
    await pc.service.stop()
  }, 30_000)
})
