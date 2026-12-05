import { mkdtempSync, readdirSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { describe, expect, it, vi } from 'vitest'
import { trackTempDir } from '../../test-support/temp-dirs'
import { fileClearStore } from './clear-store'
import type { HealthFinding, HealthReport } from '../../../shared/workspace-health'
import type { HealthPane, HealthSnapshot } from './invariants'
import { HEALTH_TTL_MS, WorkspaceHealthService, type ClearedEntry, type HealthClearStore, type HealthSource } from './service'

/**
 * 651 (founder, 18 Nov): "I should be able to clear workspace health notifications all at once."
 * Clear all hides every listed row until its condition clears, then a recurrence shows again; Undo shows them at once;
 * rows that need the founder's own decision stay, and clearing runs nothing outside Health.
 */

const MIN = 60_000
const T0 = Date.UTC(2026, 10, 18, 9, 0, 0)
const clock = { now: T0 }

function pane(i: number, over: Partial<HealthPane> = {}): HealthPane {
  return {
    paneId: `p${i}`, sessionId: `s${i}`, tabId: `t${i}`, projectId: 'proj', group: null, title: `Agent ${i}`, kind: 'claude',
    state: 'working', suspended: false, conversationId: `c${i}`, spawnedAt: T0 - 120 * MIN, agentStartedAt: T0 - 120 * MIN,
    lastAgentOutputAt: T0 - 60 * MIN, lastHumanInputAt: 0, blockedSince: null, stateSince: null, ...over,
  }
}
/** "working" with no output for an hour: an amber stuck-state row, since = its last output. */
const quiet = (i: number, lastOutput = T0 - 60 * MIN) => pane(i, { lastAgentOutputAt: lastOutput })
const blocked = (i: number) => pane(i, { state: 'blocked', blockedSince: T0 - 40 * MIN })
const hung = (i: number) => pane(i, { state: 'hung', lastAgentOutputAt: T0 - 25 * MIN })
const limited = (i: number) => pane(i, { state: 'idle', transcript: { turnEnded: false, lastAt: T0, mtime: T0, limitStop: { kind: 'usage', at: T0 } } })

function memoryStore(initial: ClearedEntry[] = []): HealthClearStore & { saved: ClearedEntry[][] } {
  let entries = structuredClone(initial)
  const store = { saved: [] as ClearedEntry[][], load: async () => structuredClone(entries), save: async (e: ClearedEntry[]) => { entries = structuredClone(e); store.saved.push(entries) } }
  return store
}

function setup(panes: HealthPane[], store = memoryStore()) {
  clock.now = T0
  let current = panes
  const source: HealthSource & { set(p: HealthPane[]): void } = {
    set(p) { current = p },
    base: async () => ({ snapshot: { now: clock.now, bootAt: T0 - 300 * MIN, panes: structuredClone(current), runs: [], interactions: [], terminals: null, notifications: null } as unknown as HealthSnapshot, errors: [] }),
    enrich: async () => [],
  }
  const published: HealthReport[] = []
  const sideEffects = { dismissLimit: vi.fn(), releaseHung: vi.fn() }
  const service = new WorkspaceHealthService(source, {} as never, { publish: (r) => published.push(r), toast: () => {}, ...sideEffects }, () => clock.now, store)
  return { service, source, published, sideEffects, store }
}

const ids = (r: HealthReport) => r.findings.map((f) => f.id)
const shown = (r: HealthReport) => ids(r).sort()

describe('651: Clear all', () => {
  it('hides every listed row at once and says how many it hid', async () => {
    const { service, published } = setup([quiet(1), quiet(2), quiet(3)])
    const before = await service.evaluate()
    expect(before.findings).toHaveLength(3)
    const r = service.clearAll(ids(before))
    expect(r).toEqual({ cleared: ids(before), kept: 0 })
    expect(published.at(-1)).toMatchObject({ findings: [], status: 'green', counts: { red: 0, amber: 0 }, dismissed: 3 })
    expect(await service.evaluate()).toMatchObject({ findings: [], dismissed: 3 })
  })

  it('keeps the rows that need the founder and runs nothing outside Health (no limit notice closed, no pane released)', async () => {
    const { service, sideEffects } = setup([quiet(1), quiet(2), blocked(3), hung(4), limited(5)])
    const before = await service.evaluate()
    expect(before.findings.map((f) => f.code).sort()).toEqual(['agent-hung', 'permission', 'usage-limit-stop', 'working-no-output', 'working-no-output'])
    const r = service.clearAll(ids(before))
    expect(r.kept).toBe(3)
    expect(r.cleared.sort()).toEqual(['stuck-state:working-no-output:s1', 'stuck-state:working-no-output:s2'])
    const after = await service.evaluate()
    expect(after.findings.map((f) => f.code).sort()).toEqual(['agent-hung', 'permission', 'usage-limit-stop'])
    expect(sideEffects.dismissLimit).not.toHaveBeenCalled()
    expect(sideEffects.releaseHung).not.toHaveBeenCalled()
  })

  it('acts only on the rows the panel listed: a row that appeared since stays visible', async () => {
    const { service, source } = setup([quiet(1), quiet(2)])
    const listed = ids(await service.evaluate())
    source.set([quiet(1), quiet(2), quiet(3)])
    await service.evaluate()
    expect(service.clearAll(listed).cleared).toHaveLength(2)
    expect(ids(service.report())).toEqual(['stuck-state:working-no-output:s3'])
  })

  it('stays hidden past every TTL while the condition holds (a single Hide comes back after one)', async () => {
    const { service } = setup([quiet(1), quiet(2)])
    const before = await service.evaluate()
    service.clearAll(ids(before))
    for (let i = 0; i < 6; i++) {
      clock.now += HEALTH_TTL_MS['stuck-state']
      expect((await service.evaluate()).findings).toEqual([])
    }
  })

  it('a brief drop-out (a source that failed one round) does not count as the condition clearing', async () => {
    const { service, source } = setup([quiet(1), quiet(2)])
    service.clearAll(ids(await service.evaluate()))
    source.set([])
    clock.now += 2 * MIN
    await service.evaluate()
    source.set([quiet(1), quiet(2)])
    clock.now += MIN
    expect((await service.evaluate()).findings).toEqual([])
  })

  it('comes back when the condition cleared and then happens again', async () => {
    const { service, source } = setup([quiet(1), quiet(2)])
    service.clearAll(ids(await service.evaluate()))
    source.set([quiet(2)])
    clock.now += HEALTH_TTL_MS['stuck-state'] + MIN
    await service.evaluate()
    clock.now += MIN
    await service.evaluate()
    // Pane 1 has been fine for longer than its TTL: it cleared. Now it goes quiet again.
    source.set([quiet(1, clock.now - 45 * MIN), quiet(2)])
    expect(ids(await service.evaluate())).toEqual(['stuck-state:working-no-output:s1'])
  })

  it('a new incident under the same id (a later start) is shown again', async () => {
    const { service, source } = setup([quiet(1), quiet(2)])
    service.clearAll(ids(await service.evaluate()))
    // The agent printed, then went quiet again: the row's start moved, so it is a new incident.
    clock.now += 40 * MIN
    source.set([quiet(1, T0 + 5 * MIN), quiet(2)])
    expect(ids(await service.evaluate())).toEqual(['stuck-state:working-no-output:s1'])
  })

  it('Undo shows the rows again at once, and they stay shown', async () => {
    const { service, published } = setup([quiet(1), quiet(2), blocked(3)])
    const before = await service.evaluate()
    const { cleared } = service.clearAll(ids(before))
    expect(ids(service.report())).toEqual(['blocked-on-human:permission:s3'])
    expect(service.restoreCleared(cleared)).toBe(2)
    expect(shown(published.at(-1)!)).toEqual(shown(before))
    expect(published.at(-1)).toMatchObject({ dismissed: 0, status: 'red', counts: { red: 1, amber: 2 } })
    clock.now += MIN
    expect(shown(await service.evaluate())).toEqual(shown(before))
    expect(service.restoreCleared(cleared)).toBe(0)
  })

  it('Undo does not bring back a row that resolved in the meantime', async () => {
    const { service, source } = setup([quiet(1), quiet(2), quiet(3)])
    const { cleared } = service.clearAll(ids(await service.evaluate()))
    source.set([quiet(1), quiet(2)])
    clock.now += MIN
    await service.evaluate()
    expect(service.restoreCleared(cleared)).toBe(2)
    expect(ids(service.report()).sort()).toEqual(['stuck-state:working-no-output:s1', 'stuck-state:working-no-output:s2'])
  })

  it('survives a restart: the rows stay hidden when their start is known', async () => {
    const store = memoryStore()
    const first = setup([quiet(1), quiet(2)], store)
    first.service.clearAll(ids(await first.service.evaluate()))
    await first.service.savedCleared()
    expect(store.saved.at(-1)!.map((e) => e.id).sort()).toEqual(['stuck-state:working-no-output:s1', 'stuck-state:working-no-output:s2'])
    const second = setup([quiet(1), quiet(2)], store)
    clock.now = T0 + 90 * MIN
    expect(await second.service.evaluate()).toMatchObject({ findings: [], dismissed: 2 })
  })

  it('a store that fails to read or write only loses the saving', async () => {
    const broken: HealthClearStore = { load: async () => { throw new Error('bad json') }, save: async () => { throw new Error('disk full') } }
    const { service } = setup([quiet(1), quiet(2)], broken as never)
    const r = service.clearAll(ids(await service.evaluate()))
    expect(r.cleared).toHaveLength(2)
    await service.savedCleared()
    expect((await service.evaluate()).findings).toEqual([])
  })
})

describe('651: Clear all on a collapsed row', () => {
  const seven = [1, 2, 3, 4, 5, 6, 7].map((i) => quiet(i))

  it('stays hidden while its members only leave; a new member brings it back', async () => {
    const { service, source } = setup(seven)
    const before = await service.evaluate()
    expect(ids(before)).toEqual(['stuck-state:working-no-output:*'])
    service.clearAll(ids(before))
    source.set(seven.slice(1))
    clock.now += MIN
    expect((await service.evaluate()).findings).toEqual([])
    source.set([...seven.slice(1), quiet(8)])
    clock.now += MIN
    expect((await service.evaluate()).findings.map((f: HealthFinding) => f.subject.label)).toEqual(['7 panes'])
  })

  it('its members stay hidden when it splits back into single rows', async () => {
    const { service, source } = setup(seven)
    service.clearAll(ids(await service.evaluate()))
    source.set(seven.slice(0, 4))
    clock.now += MIN
    expect((await service.evaluate()).findings).toEqual([])
    // Past the group row's TTL the members keep their own clear.
    clock.now += HEALTH_TTL_MS['stuck-state'] + MIN
    expect((await service.evaluate()).findings).toEqual([])
  })
})

describe('651: the saved file', () => {
  it('round-trips through <dir>/health/cleared.json, leaves no temp file, and reads a missing file as empty', async () => {
    const dir = trackTempDir(mkdtempSync(join(tmpdir(), 'hw-651-')))
    const store = fileClearStore(() => join(dir, 'health', 'cleared.json'))
    expect(await store.load()).toEqual([])
    const entries: ClearedEntry[] = [{ id: 'stuck-state:working-no-output:*', invariant: 'stuck-state', since: T0, members: ['a', 'b'] }]
    await store.save(entries)
    await store.save([...entries, { id: 'handoff:x', invariant: 'handoff', since: T0 }])
    expect(await store.load()).toHaveLength(2)
    expect(readdirSync(join(dir, 'health'))).toEqual(['cleared.json'])
  })

  it('a restarted service reads it back before its first evaluation', async () => {
    const dir = trackTempDir(mkdtempSync(join(tmpdir(), 'hw-651-')))
    const file = () => join(dir, 'health', 'cleared.json')
    const first = setup([quiet(1), quiet(2)], fileClearStore(file) as never)
    first.service.clearAll(ids(await first.service.evaluate()))
    await first.service.savedCleared()
    const second = setup([quiet(1), quiet(2)], fileClearStore(file) as never)
    expect(await second.service.evaluate()).toMatchObject({ findings: [], dismissed: 2 })
  })
})
