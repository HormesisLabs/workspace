import { trackTempDir } from '../test-support/temp-dirs'
import { describe, it, expect } from 'vitest'
import { mkdtempSync, readFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { RoleRegistry } from './agent-roles'
import { conversationRoster, RoleWatchdog, type ConversationPane, type WatchdogPorts } from './role-watchdog-host'
import { WATCHDOG_DEFAULTS } from './role-watchdog'

/**
 * 24 Sep 06:40: the HormesisWorkspace PM claim pointed at Codex pane 28ce9fda.
 * That pane (and two duplicates on the same conversation) were closed; the SAME
 * Codex conversation 01a0cc64… was running in pane 7793b2a4. The watchdog read
 * "claimed pane gone" as "PM dead" and spawned a Claude "the agent" beside him.
 *
 * Everything below is real — registry (on disk), roster, vacancy picker and the
 * succession host — except the spawn/brief/announce ports.
 */

const NOW = 1_790_221_000_000
const ROOT = '01a0cc64-943b-7d70-ab40-b2622a457f14'
const PM: ConversationPane = { paneId: '28ce9fda', sessionId: 's-orig', name: 'Ravi F. — HormesisWorkspace PM', conversation: { provider: 'codex', root: ROOT } }
const RESUMED: ConversationPane = { paneId: '7793b2a4', sessionId: 's-leo', name: 'Lev F. — Agent', conversation: { provider: 'codex', root: ROOT } }
const OTHER: ConversationPane = { paneId: 'p-other', sessionId: 's-other', name: 'Mia A. — Agent', conversation: { provider: 'codex', root: '01a0cf21-7597-7150-9144-1ad60c842ae9' } }

function world() {
  let now = NOW
  const file = join(trackTempDir(mkdtempSync(join(tmpdir(), 'hw-role-convo-'))), 'roles.json')
  let registry = new RoleRegistry(file, () => now)
  let panes: ConversationPane[] = [PM, RESUMED, OTHER]
  const lastSeen = new Map([PM, RESUMED, OTHER].map((p) => [p.paneId, p.conversation!]))
  // As tab-store.init() wires it in the app: claims are stamped at claim time.
  const wire = (r: RoleRegistry) => { r.setConversationSource((id) => lastSeen.get(id) ?? null); return r }
  wire(registry)
  const spawned: string[] = []
  const log = { info: () => {}, warn: (m: string) => warnings.push(m) }
  const warnings: string[] = []
  const ports: WatchdogPorts = {
    // What the pane store last recorded per pane (tab-store.lastConversationOfPane).
    roster: () => conversationRoster(registry, [], panes, log, (id) => lastSeen.get(id) ?? null),
    predecessor: () => ({ cwd: '/w', projectId: 'hw', group: 'Lead', name: 'Ravi F. — HormesisWorkspace PM', roleLabel: 'HormesisWorkspace PM' }),
    spawn: async (facts) => { spawned.push(facts.name); return { paneId: 'p-impostor', sessionId: 's-impostor', name: facts.name } },
    rebindLanes: () => [],
    claimRole: () => true,
    brief: async () => {},
    announce: () => {},
    now: () => now,
    log,
  }
  const wd = new RoleWatchdog(ports)
  const run = async () => {
    // Claimed while the original pane was alive; one sweep sees it running.
    expect(registry.claim({ role: 'HormesisWorkspace PM', paneId: PM.paneId, sessionId: PM.sessionId, holder: PM.name, handoff: 'tmp/handoff/PM.md' }, () => false).ok).toBe(true)
    await wd.tick()
    return { tick: () => wd.tick(), advance: (ms: number) => { now += ms } }
  }
  // The verifier's ordering: claim, then the pane dies, and only THEN the first sweep.
  const rawTick = () => wd.tick()
  // App restart: the registry reloads from disk; the pane store's memory is
  // rebuilt from SURVIVING panes only, so the closed pane is forgotten.
  const restart = (gone: string[]) => { for (const id of gone) lastSeen.delete(id); registry = wire(new RoleRegistry(file, () => now)) }
  return { restart, get registry() { return registry }, file, spawned, warnings, run, rawTick, lastSeen, advance: (ms: number) => { now += ms }, setPanes: (p: ConversationPane[]) => { panes = p } }
}

describe('role watchdog: the conversation is the holder, not the pane', () => {
  it('records the conversation of the claimed pane, durably', async () => {
    const w = world()
    await w.run()
    expect(w.registry.get('HormesisWorkspace PM')?.conversation).toEqual({ provider: 'codex', root: ROOT })
    expect(JSON.parse(readFileSync(w.file, 'utf8')).claims[0].conversation).toEqual({ provider: 'codex', root: ROOT })
  })

  it('THE 06:40 INCIDENT: the claimed pane closes while its conversation lives on — no successor, the claim follows it', async () => {
    const w = world()
    const t = await w.run()
    w.setPanes([RESUMED, OTHER]) // 28ce9fda closed
    await t.tick()
    t.advance(WATCHDOG_DEFAULTS.graceMs + 60_000)
    await t.tick()
    expect(w.spawned).toEqual([])
    const claim = w.registry.get('HormesisWorkspace PM')!
    expect(claim).toMatchObject({ paneId: RESUMED.paneId, sessionId: RESUMED.sessionId, conversation: { provider: 'codex', root: ROOT } })
    expect(claim.history[0]).toMatchObject({ paneId: PM.paneId, holder: PM.name })
    // Handoff pointer rides along with the role.
    expect(claim.handoff).toBe('tmp/handoff/PM.md')
  })

  it('follows to a DORMANT (archived) runner too — asleep is not dead', async () => {
    const w = world()
    const t = await w.run()
    w.setPanes([{ ...RESUMED, dormant: true }, OTHER])
    t.advance(WATCHDOG_DEFAULTS.graceMs + 60_000)
    await t.tick()
    expect(w.spawned).toEqual([])
    expect(w.registry.get('HormesisWorkspace PM')?.paneId).toBe(RESUMED.paneId)
  })

  it('two panes on the conversation (duplicate writers): neither is picked, and the role is still not vacant', async () => {
    const w = world()
    const t = await w.run()
    const dup: ConversationPane = { ...RESUMED, paneId: 'p-dup', sessionId: 's-dup', name: 'Zoe A. — Agent' }
    w.setPanes([RESUMED, dup, OTHER])
    await t.tick()
    t.advance(WATCHDOG_DEFAULTS.graceMs + 60_000)
    await t.tick()
    expect(w.spawned).toEqual([])
    expect(w.registry.get('HormesisWorkspace PM')?.paneId).toBe(PM.paneId)
    expect(w.warnings.some((m) => m.includes('reconcile the duplicates'))).toBe(true)
  })

  it('a live runner beats dormant duplicates of the same conversation', async () => {
    const w = world()
    const t = await w.run()
    w.setPanes([{ ...RESUMED, paneId: 'p-asleep', dormant: true }, RESUMED, OTHER])
    await t.tick()
    expect(w.registry.get('HormesisWorkspace PM')?.paneId).toBe(RESUMED.paneId)
  })

  it('restore left the claimed pane ASLEEP while a duplicate runs the conversation live: the claim moves to the live one', async () => {
    const w = world()
    const t = await w.run()
    w.setPanes([{ ...PM, dormant: true }, RESUMED, OTHER])
    await t.tick()
    expect(w.registry.get('HormesisWorkspace PM')).toMatchObject({ paneId: RESUMED.paneId, sessionId: RESUMED.sessionId })
    expect(w.spawned).toEqual([])
  })

  it('control: an asleep holder with no live runner keeps its claim (delivery wakes it)', async () => {
    const w = world()
    const t = await w.run()
    w.setPanes([{ ...PM, dormant: true }, { ...RESUMED, dormant: true }, OTHER])
    await t.tick()
    expect(w.registry.get('HormesisWorkspace PM')?.paneId).toBe(PM.paneId)
  })

  it('control: a LIVE holder is never displaced by another pane on its conversation', async () => {
    const w = world()
    const t = await w.run()
    await t.tick()
    expect(w.registry.get('HormesisWorkspace PM')?.paneId).toBe(PM.paneId)
  })

  it('control: when NO pane runs the conversation, the holder really is gone and a successor is spawned', async () => {
    const w = world()
    const t = await w.run()
    w.setPanes([OTHER])
    await t.tick()
    t.advance(WATCHDOG_DEFAULTS.graceMs + 60_000)
    await t.tick()
    expect(w.spawned).toEqual(['Ravi F. — HormesisWorkspace PM'])
  })

  it('control: a different conversation in the same project is never mistaken for the holder', async () => {
    const w = world()
    const t = await w.run()
    w.setPanes([OTHER, { ...RESUMED, conversation: { provider: 'claude', root: ROOT } }])
    await t.tick()
    t.advance(WATCHDOG_DEFAULTS.graceMs + 60_000)
    await t.tick()
    expect(w.spawned).toHaveLength(1)
  })

  it('a stale stamp cannot rewrite another holder: noteConversation only accepts the current pane', () => {
    const w = world()
    w.registry.claim({ role: 'PM', paneId: 'a', sessionId: 's', holder: 'A' }, () => false)
    expect(w.registry.noteConversation('PM', 'b', { provider: 'codex', root: ROOT })).toBe(false)
    expect(w.registry.get('PM')?.conversation ?? null).toBeNull()
  })

  it('VERIFIER 07:26: the claimed pane closes BEFORE the first sweep ever stamps it — the living runner is still recognised', async () => {
    const w = world()
    w.registry.claim({ role: 'HormesisWorkspace PM', paneId: PM.paneId, sessionId: PM.sessionId, holder: PM.name }, () => false)
    w.setPanes([RESUMED, OTHER])
    await w.rawTick()
    w.advance(WATCHDOG_DEFAULTS.graceMs + 60_000)
    await w.rawTick()
    expect(w.spawned).toEqual([])
    expect(w.registry.get('HormesisWorkspace PM')).toMatchObject({ paneId: RESUMED.paneId, conversation: { provider: 'codex', root: ROOT } })
  })

  it('control, same ordering: a genuinely dead unstamped holder whose conversation nobody runs is still replaced', async () => {
    const w = world()
    w.registry.claim({ role: 'HormesisWorkspace PM', paneId: PM.paneId, sessionId: PM.sessionId, holder: PM.name }, () => false)
    w.setPanes([OTHER])
    await w.rawTick()
    w.advance(WATCHDOG_DEFAULTS.graceMs + 60_000)
    await w.rawTick()
    expect(w.spawned).toEqual(['Ravi F. — HormesisWorkspace PM'])
  })

  it('control, same ordering: a pane the store never recorded (no conversation known) is still replaced, not held forever', async () => {
    const w = world()
    w.lastSeen.delete(PM.paneId)
    w.registry.claim({ role: 'HormesisWorkspace PM', paneId: PM.paneId, sessionId: PM.sessionId, holder: PM.name }, () => false)
    w.setPanes([RESUMED, OTHER])
    await w.rawTick()
    w.advance(WATCHDOG_DEFAULTS.graceMs + 60_000)
    await w.rawTick()
    expect(w.spawned).toHaveLength(1)
  })

  it('VERIFIER r2: close before any sweep, then RESTART before the first sweep — the living runner is still recognised', async () => {
    const w = world()
    w.registry.claim({ role: 'HormesisWorkspace PM', paneId: PM.paneId, sessionId: PM.sessionId, holder: PM.name }, () => false)
    w.setPanes([RESUMED, OTHER])
    w.restart([PM.paneId])
    await w.rawTick()
    w.advance(WATCHDOG_DEFAULTS.graceMs + 60_000)
    await w.rawTick()
    expect(w.spawned).toEqual([])
    expect(w.registry.get('HormesisWorkspace PM')?.paneId).toBe(RESUMED.paneId)
  })

  it('control, restart ordering: a genuinely dead holder whose conversation nobody runs is still replaced after the restart', async () => {
    const w = world()
    w.registry.claim({ role: 'HormesisWorkspace PM', paneId: PM.paneId, sessionId: PM.sessionId, holder: PM.name }, () => false)
    w.setPanes([OTHER])
    w.restart([PM.paneId])
    await w.rawTick()
    w.advance(WATCHDOG_DEFAULTS.graceMs + 60_000)
    await w.rawTick()
    expect(w.spawned).toEqual(['Ravi F. — HormesisWorkspace PM'])
  })

  it('a conversation learned AFTER the claim (Codex detection) is stamped on disk at once', () => {
    const w = world()
    w.lastSeen.delete(PM.paneId)
    w.registry.claim({ role: 'HormesisWorkspace PM', paneId: PM.paneId, sessionId: PM.sessionId, holder: PM.name }, () => false)
    expect(w.registry.get('HormesisWorkspace PM')?.conversation ?? null).toBeNull()
    expect(w.registry.notePaneConversation(PM.paneId, { provider: 'codex', root: ROOT })).toBe(1)
    expect(JSON.parse(readFileSync(w.file, 'utf8')).claims[0].conversation).toEqual({ provider: 'codex', root: ROOT })
    expect(w.registry.notePaneConversation('someone-else', { provider: 'codex', root: ROOT })).toBe(0)
  })
})
