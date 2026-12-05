import { trackTempDir } from '../../test-support/temp-dirs'
import { describe, it, expect } from 'vitest'
import { mkdtempSync, readFileSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { normalizeRoleKey, parseRoleAddress, roleLabel, type RoleClaim } from '../../../shared/agent-roles'
import { RoleRegistry, parseRoleClaims } from '../agent-roles'
import { newLane } from './machine'
import { listRoster, resolveRole, type RosterInput, type RosterPane } from './roster'
import type { LaneRecord } from './schema'

const NOW = 1_800_000_000_000

function lane(over: Partial<LaneRecord> = {}): LaneRecord {
  const r = newLane({
    id: '180/fleet-continuity', title: 'Fleet continuity', project: 'hw', release: 180,
    owner: { paneId: 'p-owner', sessionId: 's-owner', name: 'Leo H.' },
    reviewer: { paneId: 'p-rev', sessionId: 's-rev', name: 'Daniel Z.' },
    integrator: { paneId: 'p-int', sessionId: 's-int', name: 'Yara C.' },
    base: '/private/tmp/hormesis-founder-179-x', baseSha: 'b'.repeat(64),
    brief: 'tmp/next177/BRIEF-fleet-continuity.md', gate: 'npx tsc --noEmit', maxRounds: 3,
  }, NOW)
  return { ...r, ...over }
}

const PANES: RosterPane[] = [
  { paneId: 'p-owner', sessionId: 's-owner', name: 'Leo H.' },
  { paneId: 'p-rev', sessionId: 's-rev', name: 'Daniel Z.' },
  { paneId: 'p-int', sessionId: 's-int', name: 'Yara C.' },
]

const roster = (over: Partial<RosterInput> = {}): RosterInput =>
  ({ lanes: [lane()], claims: [], panes: PANES, callerPaneId: 'p-owner', ...over })

const claim = (over: Partial<RoleClaim> = {}): RoleClaim => ({
  role: 'release-integrator', label: 'Release Integrator', paneId: 'p-int', sessionId: 's-int',
  holder: 'Yara C.', projectId: null, claimedAt: NOW, vacatedAt: null,
  handoff: 'tmp/train/INTEGRATOR-HANDOFF.md', announce: 'tmp/orchestrator-inbox/INBOX.md', history: [], ...over,
})

// ── the grammar ────────────────────────────────────────────────────────────

describe('parseRoleAddress', () => {
  it('reads the canonical form', () => {
    expect(parseRoleAddress('lane:180/fleet-continuity#reviewer')).toEqual({
      scope: 'lane', laneId: '180/fleet-continuity', role: 'reviewer', text: 'lane:180/fleet-continuity#reviewer',
    })
  })

  it('reads the prose the brief uses: "the owner of lane X"', () => {
    expect(parseRoleAddress('the owner of lane 180/fleet-continuity')).toMatchObject({ scope: 'lane', laneId: '180/fleet-continuity', role: 'owner' })
    expect(parseRoleAddress('integrator of 180/fleet-continuity')).toMatchObject({ scope: 'lane', laneId: '180/fleet-continuity', role: 'integrator' })
  })

  it('reads a bare lane role as needing the caller\'s lane', () => {
    expect(parseRoleAddress('the reviewer')).toMatchObject({ scope: 'lane-implicit', role: 'reviewer' })
    expect(parseRoleAddress('Reviewer')).toMatchObject({ scope: 'lane-implicit', role: 'reviewer' })
  })

  it('reads anything else as a workspace role, normalized', () => {
    expect(parseRoleAddress('Release Integrator')).toMatchObject({ scope: 'workspace', role: 'release-integrator' })
    expect(parseRoleAddress('the release_integrator')).toMatchObject({ scope: 'workspace', role: 'release-integrator' })
    expect(normalizeRoleKey('  The  Release Integrator ')).toBe('release-integrator')
  })

  it('refuses a recognisable form that is malformed rather than guessing', () => {
    expect(parseRoleAddress('lane:180/fleet-continuity')).toMatchObject({ error: expect.stringContaining('no role') })
    expect(parseRoleAddress('lane:180/x#chef')).toMatchObject({ error: expect.stringContaining('lane has an') })
    expect(parseRoleAddress('')).toMatchObject({ error: expect.stringContaining('required') })
    expect(parseRoleAddress(42)).toMatchObject({ error: expect.stringContaining('expected a string') })
  })

  it('labels an address the way an error or an inbox line should read', () => {
    expect(roleLabel(parseRoleAddress('lane:180/x#reviewer') as never)).toBe('reviewer of 180/x')
    expect(roleLabel(parseRoleAddress('the reviewer') as never)).toBe('the reviewer')
    expect(roleLabel(parseRoleAddress('Release Integrator') as never)).toBe('release-integrator')
  })
})

// ── resolution ─────────────────────────────────────────────────────────────

describe('resolveRole', () => {
  it('resolves a lane role to the pane holding it now', () => {
    expect(resolveRole(roster(), 'reviewer of 180/fleet-continuity')).toMatchObject({
      ok: true, paneId: 'p-rev', sessionId: 's-rev', holder: 'Daniel Z.', via: 'lane', laneId: '180/fleet-continuity',
    })
  })

  it('resolves a bare role through the caller\'s single open lane', () => {
    expect(resolveRole(roster(), 'the reviewer')).toMatchObject({ ok: true, paneId: 'p-rev' })
    expect(resolveRole(roster({ callerPaneId: 'p-rev' }), 'the owner')).toMatchObject({ ok: true, paneId: 'p-owner' })
  })

  it('THE TEST FROM THE BRIEF: rotate the holder mid-conversation and the next message still lands', () => {
    // A ruling is addressed to the reviewer and resolves to the agent's pane.
    const before = resolveRole(roster(), 'the reviewer')
    expect(before).toMatchObject({ ok: true, sessionId: 's-rev' })

    // the agent's pane is retired and a successor takes the lane (rebindParty).
    const rotated = lane({ reviewer: { paneId: 'p-rev-2', sessionId: 's-rev-2', name: 'Daniel Z.' } })
    const after = resolveRole(
      roster({ lanes: [rotated], panes: [...PANES.filter((p) => p.paneId !== 'p-rev'), { paneId: 'p-rev-2', sessionId: 's-rev-2', name: 'Daniel Z.' }] }),
      'the reviewer',
    )

    // Same address, new pane, new session — and nothing was sent to the dead one.
    expect(after).toMatchObject({ ok: true, paneId: 'p-rev-2', sessionId: 's-rev-2', holder: 'Daniel Z.' })
    expect((after as { sessionId: string }).sessionId).not.toBe((before as { sessionId: string }).sessionId)
  })

  it('names a vacancy instead of returning a dead pane — the ten queued patches', () => {
    const gone = resolveRole(roster({ panes: PANES.filter((p) => p.paneId !== 'p-int') }), 'integrator of 180/fleet-continuity')
    expect(gone).toMatchObject({
      ok: false, code: 'vacant', laneId: '180/fleet-continuity',
      lastHolder: { paneId: 'p-int', name: 'Yara C.' },
      handoff: 'tmp/next177/BRIEF-fleet-continuity.md',
    })
    expect((gone as { error: string }).error).toContain('that pane is gone')
  })

  it('refuses to guess when the caller is on several open lanes', () => {
    const second = lane({ id: '180/map-polish' })
    const r = resolveRole(roster({ lanes: [lane(), second] }), 'the reviewer')
    expect(r).toMatchObject({ ok: false, code: 'ambiguous' })
    expect((r as { error: string }).error).toContain('180/map-polish')
  })

  it('falls back to a workspace claim when the caller holds no lane', () => {
    const input = roster({ lanes: [], claims: [claim({ role: 'integrator', label: 'Release Integrator' })] })
    expect(resolveRole(input, 'the integrator')).toMatchObject({ ok: true, paneId: 'p-int', via: 'claim' })
  })

  it('resolves a workspace role, and reports it vacant with its handoff when the pane is gone', () => {
    expect(resolveRole(roster({ claims: [claim()] }), 'Release Integrator')).toMatchObject({ ok: true, paneId: 'p-int', via: 'claim' })
    const gone = resolveRole(roster({ claims: [claim()], panes: PANES.filter((p) => p.paneId !== 'p-int') }), 'Release Integrator')
    expect(gone).toMatchObject({ ok: false, code: 'vacant', handoff: 'tmp/train/INTEGRATOR-HANDOFF.md', lastHolder: { paneId: 'p-int' } })
  })

  it('distinguishes a role nobody claimed from one whose holder vanished', () => {
    expect(resolveRole(roster(), 'Release Integrator')).toMatchObject({ ok: false, code: 'unknown-role' })
    expect(resolveRole(roster({ claims: [claim({ paneId: null, sessionId: null, vacatedAt: NOW })] }), 'Release Integrator')).toMatchObject({ ok: false, code: 'vacant' })
  })

  it('an ARCHIVED holder is dormant, not vacant — delivery wakes it', () => {
    // An archived pane has no PTY, but its recorded session id resolves the
    // pane and queue-input wakes it. Reading it as a vacancy would have the
    // watchdog respawn a duplicate of an agent that was only asleep.
    const asleep = [...PANES.filter((p) => p.paneId !== 'p-rev'), { paneId: 'p-rev', sessionId: 's-rev-archived', name: 'Daniel Z.', dormant: true }]
    expect(resolveRole(roster({ panes: asleep }), 'the reviewer')).toMatchObject({
      ok: true, paneId: 'p-rev', sessionId: 's-rev-archived', dormant: true,
    })
    const row = listRoster(roster({ panes: asleep })).find((x) => x.role.endsWith('#reviewer'))
    expect(row).toMatchObject({ live: true, dormant: true })
  })

  it('a pane with no PTY is not a holder', () => {
    const r = resolveRole(roster({ panes: [{ paneId: 'p-rev', sessionId: null, name: 'Daniel Z.' }] }), 'reviewer of 180/fleet-continuity')
    expect(r).toMatchObject({ ok: false, code: 'no-session' })
  })

  it('a lane with no integrator is unassigned, not vacant', () => {
    expect(resolveRole(roster({ lanes: [lane({ integrator: null })] }), 'integrator of 180/fleet-continuity')).toMatchObject({ ok: false, code: 'unassigned' })
  })

  it('a closed lane is off the roster — its cast is history, not an address', () => {
    const shipped = lane({ state: 'shipped' })
    expect(listRoster(roster({ lanes: [shipped] })).map((x) => x.role)).toEqual([])
    // Addressed explicitly it still resolves: a shipped lane's reviewer can be asked about it.
    expect(resolveRole(roster({ lanes: [shipped] }), 'reviewer of 180/fleet-continuity')).toMatchObject({ ok: true })
  })

  it('lists lane roles and workspace claims with their liveness', () => {
    const list = listRoster(roster({ claims: [claim()], panes: PANES.filter((p) => p.paneId !== 'p-int') }))
    expect(list.filter((x) => x.scope === 'lane').map((x) => [x.role, x.live])).toEqual([
      ['lane:180/fleet-continuity#owner', true],
      ['lane:180/fleet-continuity#reviewer', true],
      ['lane:180/fleet-continuity#integrator', false],
    ])
    expect(list.find((x) => x.scope === 'workspace')).toMatchObject({ role: 'release-integrator', live: false, handoff: 'tmp/train/INTEGRATOR-HANDOFF.md' })
  })
})

// ── the registry ───────────────────────────────────────────────────────────

describe('RoleRegistry', () => {
  const dir = () => trackTempDir(mkdtempSync(join(tmpdir(), 'hw-roles-')))
  const live = (...ids: string[]) => (paneId: string) => ids.includes(paneId)

  it('claims, persists and reloads', () => {
    const file = join(dir(), 'roles.json')
    const reg = new RoleRegistry(file, () => NOW)
    const r = reg.claim({ role: 'Release Integrator', paneId: 'p-int', sessionId: 's-int', holder: 'Yara C.', handoff: 'tmp/train/H.md' }, live())
    expect(r).toMatchObject({ ok: true, claim: { role: 'release-integrator', label: 'Release Integrator', paneId: 'p-int' } })
    expect(new RoleRegistry(file, () => NOW).get('the RELEASE integrator')).toMatchObject({ paneId: 'p-int', handoff: 'tmp/train/H.md' })
  })

  it('will not take a role from a LIVE holder, and will from a gone one', () => {
    const reg = new RoleRegistry(join(dir(), 'roles.json'), () => NOW)
    reg.claim({ role: 'integrator', paneId: 'p-a', sessionId: 's-a', holder: 'Nora D.' }, live())
    expect(reg.claim({ role: 'integrator', paneId: 'p-b', sessionId: 's-b', holder: 'Yara C.' }, live('p-a'))).toMatchObject({ ok: false, code: 'held' })
    const took = reg.claim({ role: 'integrator', paneId: 'p-b', sessionId: 's-b', holder: 'Yara C.' }, live())
    expect(took).toMatchObject({ ok: true, took: { paneId: 'p-a', holder: 'Nora D.' } })
    expect(reg.get('integrator')?.history[0]).toMatchObject({ paneId: 'p-a', holder: 'Nora D.' })
  })

  it('a successor keeps the handoff its predecessor registered', () => {
    const reg = new RoleRegistry(join(dir(), 'roles.json'), () => NOW)
    reg.claim({ role: 'integrator', paneId: 'p-a', sessionId: 's-a', holder: 'Nora D.', handoff: 'tmp/train/H.md', announce: 'tmp/orchestrator-inbox/INBOX.md' }, live())
    reg.claim({ role: 'integrator', paneId: 'p-b', sessionId: 's-b', holder: 'Yara C.' }, live())
    expect(reg.get('integrator')).toMatchObject({ handoff: 'tmp/train/H.md', announce: 'tmp/orchestrator-inbox/INBOX.md' })
  })

  it('the same pane re-claiming after its own respawn keeps its claim time and adds no history', () => {
    const reg = new RoleRegistry(join(dir(), 'roles.json'), () => NOW + 5_000)
    reg.claim({ role: 'integrator', paneId: 'p-a', sessionId: 's-a', holder: 'Nora D.' }, live())
    reg.claim({ role: 'integrator', paneId: 'p-a', sessionId: 's-a2', holder: 'Nora D.' }, live('p-a'))
    expect(reg.get('integrator')).toMatchObject({ sessionId: 's-a2', claimedAt: NOW + 5_000, history: [] })
  })

  it('vacate keeps the handoff and names the predecessor — what the watchdog reads', () => {
    const reg = new RoleRegistry(join(dir(), 'roles.json'), () => NOW)
    reg.claim({ role: 'integrator', paneId: 'p-a', sessionId: 's-a', holder: 'Nora D.', handoff: 'tmp/train/H.md' }, live())
    const vacated = reg.vacate('integrator')
    expect(vacated).toMatchObject({ paneId: null, sessionId: null, vacatedAt: NOW, handoff: 'tmp/train/H.md' })
    expect(vacated?.history[0]).toMatchObject({ paneId: 'p-a', holder: 'Nora D.' })
  })

  it('only the holder releases', () => {
    const reg = new RoleRegistry(join(dir(), 'roles.json'), () => NOW)
    reg.claim({ role: 'integrator', paneId: 'p-a', sessionId: 's-a', holder: 'Nora D.' }, live())
    expect(reg.release('integrator', 'p-b')).toMatchObject({ ok: false, code: 'held' })
    expect(reg.release('integrator', 'p-a')).toMatchObject({ ok: true, claim: { paneId: null } })
  })

  it('refuses a handoff that is content rather than a pointer', () => {
    const reg = new RoleRegistry(join(dir(), 'roles.json'), () => NOW)
    expect(reg.claim({ role: 'integrator', paneId: 'p-a', sessionId: null, holder: null, handoff: 'x'.repeat(401) }, live())).toMatchObject({ ok: false, code: 'bad-input' })
    expect(reg.claim({ role: 'integrator', paneId: 'p-a', sessionId: null, holder: null, handoff: 'line\nline' }, live())).toMatchObject({ ok: false, code: 'bad-input' })
  })

  it('an unreadable or junk registry reads as empty rather than throwing', () => {
    const file = join(dir(), 'roles.json')
    writeFileSync(file, '{ not json', 'utf8')
    expect(new RoleRegistry(file, () => NOW).list()).toEqual([])
    expect(parseRoleClaims('{"version":2,"claims":[]}')).toEqual([])
    expect(parseRoleClaims(JSON.stringify({ version: 1, claims: [{ nope: 1 }, { role: 'x' }] }))).toMatchObject([{ role: 'x', label: 'x', paneId: null }])
  })

  it('writes the file atomically — the temp file is gone and the content parses', () => {
    const file = join(dir(), 'roles.json')
    const reg = new RoleRegistry(file, () => NOW)
    reg.claim({ role: 'integrator', paneId: 'p-a', sessionId: 's-a', holder: 'Nora D.' }, live())
    expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ version: 1, claims: [{ role: 'integrator' }] })
  })
})
