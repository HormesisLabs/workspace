import { beforeEach, describe, it, expect } from 'vitest'
import { RoleWatchdog, type WatchdogPorts } from './role-watchdog-host'
import { WATCHDOG_DEFAULTS, type WatchedRole } from './role-watchdog'

const NOW = 1_800_000_000_000
const MIN = 60_000

const held = (over: Partial<WatchedRole> = {}): WatchedRole => ({
  role: 'lane:180/fleet-continuity#integrator', scope: 'lane', laneId: '180/fleet-continuity',
  holder: 'Yara C.', paneId: 'p-int', sessionId: 's-int', live: true, dormant: false,
  handoff: 'tmp/train/INTEGRATOR-HANDOFF.md', ...over,
})
const vanished = (over: Partial<WatchedRole> = {}) => held({ live: false, sessionId: null, ...over })

function harness(opts: { roster: () => WatchedRole[] } & Partial<WatchdogPorts>) {
  let now = NOW
  const briefs: Array<{ to: string; text: string }> = []
  const announced: Array<{ role: string; line: string }> = []
  const spawned: Array<{ name: string; cwd: string; group: string | null }> = []
  const rebinds: Array<{ dead: string; next: string }> = []
  // Shared with the multi-lane regression above, which supplies its own port.
  const claims: Array<{ role: string; next: string }> = []
  const warnings: string[] = []
  let n = 0
  const ports: WatchdogPorts = {
    roster: opts.roster,
    predecessor: opts.predecessor ?? (() => ({ cwd: '/w', projectId: 'hw', group: 'Lead', name: 'Yara C.', roleLabel: 'Release Integrator' })),
    spawn: opts.spawn ?? (async (facts) => {
      spawned.push({ name: facts.name, cwd: facts.cwd, group: facts.group })
      n += 1
      return { paneId: `p-new-${n}`, sessionId: `s-new-${n}`, name: facts.name }
    }),
    rebindLanes: opts.rebindLanes ?? ((dead, next) => { rebinds.push({ dead, next: next.paneId }); return ['180/fleet-continuity'] }),
    claimRole: opts.claimRole ?? ((role, next) => { claims.push({ role, next: next.paneId }); return true }),
    brief: opts.brief ?? (async (next, text) => { briefs.push({ to: next.paneId, text }) }),
    announce: opts.announce ?? ((v, line) => { announced.push({ role: v.role, line }) }),
    now: () => now,
    log: { info: () => {}, warn: (m) => warnings.push(m) },
  }
  const wd = new RoleWatchdog(ports)
  return {
    wd, briefs, announced, spawned, rebinds, claims, warnings,
    advance: (ms: number) => { now += ms },
    at: () => now,
  }
}

const rebindCalls: Array<{ dead: string; next: string }> = []

describe('RoleWatchdog.tick', () => {
  beforeEach(() => { rebindCalls.length = 0 })

  it('THE TEST FROM THE BRIEF: kill the integrator pane; within one sweep a successor exists and says so', async () => {
    const h = harness({ roster: () => [vanished()] })
    expect(await h.wd.tick()).toEqual([])          // noticed
    h.advance(WATCHDOG_DEFAULTS.graceMs)
    const out = await h.wd.tick()                   // acted

    expect(out).toEqual([{ role: 'lane:180/fleet-continuity#integrator', roles: ['lane:180/fleet-continuity#integrator'], ok: true, successor: 'Yara C.', lanesMoved: ['180/fleet-continuity'] }])
    // A successor exists, in the predecessor's place and under its name.
    expect(h.spawned).toEqual([{ name: 'Yara C.', cwd: '/w', group: 'Lead' }])
    // The lane's cast moved off the dead pane — the ten queued patches.
    expect(h.rebinds).toEqual([{ dead: 'p-int', next: 'p-new-1' }])
    // It was told what it holds and what to read, by pointer.
    expect(h.briefs).toHaveLength(1)
    expect(h.briefs[0].text).toContain('integrator of lane 180/fleet-continuity')
    expect(h.briefs[0].text).toContain('Read tmp/train/INTEGRATOR-HANDOFF.md first')
    // …and it SAYS SO. The integrator vanished overnight and the INBOX was silent.
    expect(h.announced).toHaveLength(1)
    expect(h.announced[0].line).toContain('now holds it')
    expect(h.announced[0].line).toContain("Yara C.'s pane is gone")
  })

  it('REQUIRED FIX (Daniel Z., 21:0x): one pane on two lanes → ONE spawn, ONE rebind, ONE brief, ONE announcement', async () => {
    // rebindParty moves EVERY lane off the dead pane in the first call, so a
    // second successor would be a stray: briefed and announced as holding a
    // lane already bound to the first. Two panes, same name, same role.
    const h = harness({
      roster: () => [
        vanished({ role: 'lane:180/a#integrator', laneId: '180/a', handoff: 'tmp/a/BRIEF.md' }),
        vanished({ role: 'lane:180/b#integrator', laneId: '180/b', handoff: null }),
      ],
      rebindLanes: (dead, next) => { rebindCalls.push({ dead, next: next.paneId }); return ['180/a', '180/b'] },
    })
    await h.wd.tick()
    h.advance(WATCHDOG_DEFAULTS.graceMs)
    const out = await h.wd.tick()

    expect(h.spawned).toHaveLength(1)
    expect(rebindCalls).toEqual([{ dead: 'p-int', next: 'p-new-1' }])
    expect(h.briefs).toHaveLength(1)
    expect(h.announced).toHaveLength(1)
    // Both lanes moved on the one rebind, and the successor was told about both.
    expect(out).toMatchObject([{ ok: true, roles: ['lane:180/a#integrator', 'lane:180/b#integrator'], lanesMoved: ['180/a', '180/b'] }])
    expect(h.briefs[0].text).toContain('180/a, 180/b')
    expect(h.announced[0].line).toContain('2 roles held by one pane')

    // And no stray appears on later sweeps: every role of the group is on cooldown.
    for (let i = 0; i < 5; i++) { h.advance(MIN); await h.wd.tick() }
    expect(h.spawned).toHaveLength(1)
  })

  it('every WORKSPACE role on one dead pane binds to that one successor', async () => {
    const h = harness({
      roster: () => [
        vanished({ role: 'release-integrator', scope: 'workspace', laneId: undefined }),
        vanished({ role: 'pm', scope: 'workspace', laneId: undefined }),
      ],
    })
    await h.wd.tick()
    h.advance(WATCHDOG_DEFAULTS.graceMs)
    await h.wd.tick()
    expect(h.spawned).toHaveLength(1)
    // Each registry entry is separate and all of them point at the same pane.
    expect(h.claims).toEqual([{ role: 'release-integrator', next: 'p-new-1' }, { role: 'pm', next: 'p-new-1' }])
  })

  it('binds BEFORE it briefs: the successor never reads that it holds a role the workspace has not bound', async () => {
    const order: string[] = []
    const h = harness({
      roster: () => [vanished({ scope: 'workspace', role: 'release-integrator', laneId: undefined })],
      rebindLanes: () => { order.push('rebind'); return [] },
      claimRole: () => { order.push('claim'); return true },
      brief: async () => { order.push('brief') },
    })
    await h.wd.tick()
    h.advance(WATCHDOG_DEFAULTS.graceMs)
    await h.wd.tick()
    expect(order).toEqual(['rebind', 'claim', 'brief'])
  })

  it('claims a WORKSPACE role for the successor; a lane role needs no claim', async () => {
    const workspace = harness({ roster: () => [vanished({ scope: 'workspace', role: 'release-integrator', laneId: undefined })] })
    await workspace.wd.tick(); workspace.advance(WATCHDOG_DEFAULTS.graceMs); await workspace.wd.tick()
    expect(workspace.claims).toEqual([{ role: 'release-integrator', next: 'p-new-1' }])

    const lane = harness({ roster: () => [vanished()] })
    await lane.wd.tick(); lane.advance(WATCHDOG_DEFAULTS.graceMs); await lane.wd.tick()
    expect(lane.claims).toEqual([])
  })

  it('does not spawn twice for the same role across sweeps', async () => {
    // The successor is not in the roster the next sweep reads (the fake keeps
    // reporting the role as gone) — the cooldown is what holds, not luck.
    const h = harness({ roster: () => [vanished()] })
    await h.wd.tick()
    h.advance(WATCHDOG_DEFAULTS.graceMs)
    await h.wd.tick()
    for (let i = 0; i < 5; i++) { h.advance(MIN); await h.wd.tick() }
    expect(h.spawned).toHaveLength(1)
    expect(h.announced).toHaveLength(1)
  })

  it('a spawn failure does not become a spawn loop, and is not announced as a success', async () => {
    const h = harness({ roster: () => [vanished()], spawn: async () => { throw new Error('ptmx exhausted') } })
    await h.wd.tick()
    h.advance(WATCHDOG_DEFAULTS.graceMs)
    expect(await h.wd.tick()).toEqual([{ role: 'lane:180/fleet-continuity#integrator', ok: false, error: 'ptmx exhausted' }])
    expect(h.announced).toEqual([])
    // Retried only after the cooldown, never every sweep.
    for (let i = 0; i < 5; i++) { h.advance(MIN); await h.wd.tick() }
    expect(h.warnings.filter((w) => w.includes('spawn for'))).toHaveLength(1)
  })

  it('announces a role it CANNOT fill instead of leaving it silently empty', async () => {
    const h = harness({ roster: () => [vanished()], predecessor: () => null })
    await h.wd.tick()
    h.advance(WATCHDOG_DEFAULTS.graceMs)
    expect(await h.wd.tick()).toEqual([{ role: 'lane:180/fleet-continuity#integrator', ok: false, error: 'no predecessor facts' }])
    expect(h.announced).toHaveLength(1)
    expect(h.announced[0].line).toContain('cannot be filled automatically')
    expect(h.announced[0].line).toContain('A human or a lead must assign one')
    expect(h.spawned).toEqual([])
  })

  it('keeps the binding when only the BRIEF fails — an unbriefed holder beats an unheld role', async () => {
    const h = harness({ roster: () => [vanished()], brief: async () => { throw new Error('no PTY session') } })
    await h.wd.tick()
    h.advance(WATCHDOG_DEFAULTS.graceMs)
    expect(await h.wd.tick()).toMatchObject([{ ok: true, successor: 'Yara C.' }])
    expect(h.rebinds).toHaveLength(1)
    expect(h.announced).toHaveLength(1) // and the inbox line still says where the handoff is
  })

  it('replaces nobody when the roster cannot be read — never fails open into a spawn', async () => {
    const h = harness({ roster: () => { throw new Error('lane store unreadable') } })
    expect(await h.wd.tick()).toEqual([])
    h.advance(WATCHDOG_DEFAULTS.graceMs)
    expect(await h.wd.tick()).toEqual([])
    expect(h.spawned).toEqual([])
    expect(h.warnings.some((w) => w.includes('roster unreadable'))).toBe(true)
  })

  it('leaves a live or dormant holder alone', async () => {
    const h = harness({ roster: () => [held(), held({ role: 'r2', live: false, dormant: true })] })
    for (let i = 0; i < 6; i++) { h.advance(MIN); await h.wd.tick() }
    expect(h.spawned).toEqual([])
    expect(h.wd.watching()).toEqual([])
  })
})
