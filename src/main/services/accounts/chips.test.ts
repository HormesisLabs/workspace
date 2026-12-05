import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

vi.mock('electron', () => ({ app: { getPath: () => '/nonexistent' } }))

import { accountQuotaReadings, buildAccountChips, type ChipInputs, type ChipPane } from './chips'
import { AccountStore } from './profiles'
import type { AccountProfile } from '../../../shared/accounts'
import type { ClaudePlanUsageQuota } from '../../../shared/claude-plan-usage'
import type { ClaudeIdentity } from './identity'

const NOW = 1_800_000_000_000
const A: AccountProfile = { id: 'acct_default_claude', label: 'Personal Max', provider: 'claude', configDir: null, createdAt: 0 }
const B: AccountProfile = { id: 'acct_bbbbbbbb', label: 'Client Max', provider: 'claude', configDir: '/b', createdAt: 1 }
const C: AccountProfile = { id: 'acct_cccccccc', label: 'Spare', provider: 'claude', configDir: '/c', createdAt: 2 }

function quota(sessionId: string, observedAt: number, five: number, seven: number, opts: { fiveExpired?: boolean; stale?: boolean } = {}): ClaudePlanUsageQuota {
  return {
    source: 'claude-statusline', sessionId, observedAt, stale: !!opts.stale,
    windows: [
      { kind: 'five_hour', windowMinutes: 300, usedPercent: five, resetsAt: NOW / 1000 + 3600, expired: !!opts.fiveExpired },
      { kind: 'seven_day', windowMinutes: 10080, usedPercent: seven, resetsAt: NOW / 1000 + 86400 * 3, expired: false },
    ],
  }
}

function inputs(over: Partial<ChipInputs> = {}): ChipInputs {
  const readings: Record<string, ClaudePlanUsageQuota> = {
    'conv-a1': quota('conv-a1', NOW - 60_000, 40, 90),
    'conv-a2': quota('conv-a2', NOW - 5_000, 42, 91), // fresher on A
    'conv-b1': quota('conv-b1', NOW - 1_000, 10, 20), // B's own, freshest overall
  }
  const panes: ChipPane[] = [
    { accountProfileId: A.id, claudeSessionId: 'conv-a1', state: 'working' },
    { accountProfileId: A.id, claudeSessionId: 'conv-a2', state: 'idle' },
    { accountProfileId: B.id, claudeSessionId: 'conv-b1', state: 'idle' },
  ]
  const ids: Record<string, ClaudeIdentity> = {
    [A.id]: { state: 'signed-in', fp: 'aaaaaaaaaa', orgFp: null },
    [B.id]: { state: 'signed-in', fp: 'bbbbbbbbbb', orgFp: null },
    [C.id]: { state: 'signed-out' },
  }
  return {
    profiles: [A, B, C],
    defaultId: B.id,
    identity: (p) => ids[p.id],
    observe: () => 'verified',
    panes,
    quotaFor: (sid) => readings[sid] ?? null,
    planUsageEnabled: true,
    ...over,
  }
}

describe('349: idle readings share the account quota path', () => {
  it('shows a provider reading without any agent session and respects opt-out', () => {
    const input = inputs({ panes: [], quotaForProfile: (p) => p.id === A.id ? quota('unused', NOW, 20, 98) : null })
    expect(buildAccountChips(input).chips.find((c) => c.id === A.id)?.quota?.windows.find((w) => w.kind === 'seven_day')?.leftPercent).toBe(2)
    expect(buildAccountChips({ ...input, planUsageEnabled: false }).chips.every((c) => c.quota === null)).toBe(true)
  })
  it('a refresh failure preserves idle and active gauges for display and routing', () => {
    const input = inputs({ failedAfter: (p) => p.id === A.id ? NOW : null, quotaForProfile: (p) => p.id === A.id ? quota('unused', NOW - 1, 20, 98) : null })
    expect(accountQuotaReadings(input).get(A.id)?.freshest?.observedAt).toBe(NOW - 1)
    expect(accountQuotaReadings(input).get(A.id)?.freshest?.stale).toBe(false)
    expect(accountQuotaReadings(input).get(B.id)?.freshest).not.toBeNull()
    input.quotaForProfile = () => null
    expect(accountQuotaReadings(input).get(A.id)?.freshest?.observedAt).toBe(NOW - 5_000)
    input.quotaForProfile = (p) => p.id === A.id ? quota('unused', NOW + 1, 20, 97) : null
    expect(accountQuotaReadings(input).get(A.id)?.freshest?.observedAt).toBe(NOW + 1)
  })
})

describe('254: account readings survive stale pane pins', () => {
  it('replays old pin → move → stale old pin: the new reading stays on the new account', () => {
    const reading = { ...quota('moved', NOW, 12, 20), accountKey: 'new-source' }
    const input = inputs({
      panes: [{ accountProfileId: A.id, claudeSessionId: 'moved', state: 'idle', accountMovedAt: NOW - 1000 }],
      quotaFor: () => reading,
      ...{ profileForQuota: (q: ClaudePlanUsageQuota) => q.accountKey === 'new-source' ? B.id : null },
    })
    for (const pin of [A.id, B.id, A.id]) {
      input.panes[0].accountProfileId = pin
      const chips = buildAccountChips(input).chips
      expect(chips.find(c => c.id === A.id)?.quota).toBeNull()
      expect(chips.find(c => c.id === B.id)?.quota?.binding?.usedPercent).toBe(20)
    }
  })
  it('unknown provenance cannot turn a legacy cached reading into account quota', () => {
    const input = inputs({ ...{ profileForQuota: () => null } })
    expect(buildAccountChips(input).chips.every(c => c.quota === null)).toBe(true)
  })
})

describe('accountQuotaReadings — the raw per-account readings routing reads (147 recursion fix)', () => {
  it('needs no default account and is exactly what the chips show', () => {
    const input = inputs()
    const { defaultId: _d, ...raw } = input
    const readings = accountQuotaReadings(raw)
    const chips = buildAccountChips(input).chips
    for (const chip of chips) {
      const r = readings.get(chip.id)!
      expect([r.identity, r.fpShort, r.sameAs, r.freshest?.observedAt ?? null, r.mine.length]).toEqual([chip.identity, chip.fpShort, chip.sameAs, chip.quota?.observedAt ?? null, chip.workers.live])
      expect(r.freshest?.windows.map((w) => w.usedPercent) ?? []).toEqual(chip.quota?.windows.map((w) => w.usedPercent) ?? [])
    }
  })

  it('the chips mark the STORED default and report where auto-switch would route separately; no field when it is the same', () => {
    const routed = buildAccountChips(inputs({ defaultId: A.id, autoSwitchTarget: B.id }))
    expect(routed.chips.map((c) => [c.id, c.isDefault])).toEqual([[A.id, true], [B.id, false], [C.id, false]])
    expect(routed.autoSwitchTarget).toBe(B.id)
    expect(buildAccountChips(inputs({ defaultId: A.id, autoSwitchTarget: A.id })).autoSwitchTarget).toBeUndefined()
    expect(buildAccountChips(inputs({ defaultId: A.id, autoSwitchTarget: null })).autoSwitchTarget).toBeUndefined()
    expect(buildAccountChips(inputs({ defaultId: A.id })).autoSwitchTarget).toBeUndefined()
  })
})

describe('buildAccountChips', () => {
  it('shows each account its OWN freshest reading: % left of the most constrained window, never pooled', () => {
    const { chips } = buildAccountChips(inputs())
    const [a, b, c] = chips
    expect(a).toMatchObject({ id: A.id, isDefault: false, identity: 'verified', workers: { live: 2, working: 1 } })
    expect(a.quota?.observedAt).toBe(NOW - 5_000)
    expect(a.quota?.binding).toMatchObject({ kind: 'seven_day', usedPercent: 91, leftPercent: 9 })
    expect(b).toMatchObject({ id: B.id, isDefault: true })
    expect(b.quota?.binding).toMatchObject({ kind: 'seven_day', usedPercent: 20, leftPercent: 80 })
    // C has no sessions: no reading, no invented number.
    expect(c).toMatchObject({ identity: 'signed-out', quota: null, fpShort: null, workers: { live: 0, working: 0 } })
  })

  it('an expired window never binds; a stale reading is flagged, not hidden', () => {
    const { chips } = buildAccountChips(inputs({
      quotaFor: (sid) => (sid === 'conv-b1' ? quota(sid, NOW, 99, 30, { fiveExpired: true, stale: true }) : null),
    }))
    const b = chips.find((c) => c.id === B.id)!
    expect(b.quota).toMatchObject({ stale: true, binding: { kind: 'seven_day', leftPercent: 70 } })
    expect(chips.find((c) => c.id === A.id)!.quota).toBeNull()
  })

  it('plan usage off: identity and workers still show, quota never', () => {
    const { chips, planUsageEnabled } = buildAccountChips(inputs({ planUsageEnabled: false }))
    expect(planUsageEnabled).toBe(false)
    expect(chips.every((c) => c.quota === null)).toBe(true)
  })

  it('a folder now signed in as another account shows no quota until the human accepts it', () => {
    const { chips } = buildAccountChips(inputs({ observe: (p) => (p.id === B.id ? 'changed' : 'verified') }))
    expect(chips.find((c) => c.id === B.id)).toMatchObject({ identity: 'changed', quota: null })
  })

  it('two profiles signed in as the same account are ONE chip: the canonical directory names it, both ride as dirs, one quota, workers summed', () => {
    const { chips } = buildAccountChips(inputs({
      identity: (p) => (p.id === C.id ? { state: 'signed-out' } : { state: 'signed-in', fp: 'samesamesa', orgFp: null }),
    }))
    expect(chips.map((c) => c.id)).toEqual([A.id, C.id])
    const merged = chips.find((c) => c.id === A.id)!
    expect(merged).toMatchObject({ identity: 'verified', sameAs: null, dirs: [{ id: A.id, label: 'Personal Max' }, { id: B.id, label: 'Client Max' }] })
    expect(chips.find((c) => c.id === B.id)).toBeUndefined()
  })

  it('S3-R1: after a move, the new account never shows the old account\'s reading (same session id)', () => {
    const movedAt = NOW - 30_000
    const onA = quota('conv-moved', NOW - 60_000, 97, 98) // taken on A before the move
    const base = inputs({
      profiles: [A, B],
      panes: [{ accountProfileId: B.id, claudeSessionId: 'conv-moved', state: 'idle', accountMovedAt: movedAt }],
      quotaFor: () => onA,
    })
    const before = buildAccountChips(base).chips
    expect(before.find((c) => c.id === B.id)).toMatchObject({ quota: null, workers: { live: 1 } })
    // A no longer counts the moved pane either.
    expect(before.find((c) => c.id === A.id)).toMatchObject({ quota: null, workers: { live: 0, working: 0 } })
    // The first reading observed on B after the move is B's.
    const onB = quota('conv-moved', NOW - 1_000, 3, 12)
    const after = buildAccountChips({ ...base, quotaFor: () => onB }).chips
    expect(after.find((c) => c.id === B.id)?.quota?.binding).toMatchObject({ kind: 'seven_day', leftPercent: 88 })
  })

  it('T2.1/T9.5 privacy: the snapshot carries no email, raw UUID or key material', () => {
    const snap = buildAccountChips(inputs({ panes: [{ accountProfileId: A.id, claudeSessionId: '01234567-89ab-cdef-0123-456789abcdef', state: 'idle' }], quotaFor: (sid) => quota(sid, NOW, 1, 2) }))
    const out = JSON.stringify(snap)
    expect(out).not.toMatch(/@/)
    expect(out).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i)
    expect(out).not.toMatch(/sk-|ant-|\.credentials\.json|auth\.json/)
  })
})

describe('first fingerprint is kept; a different later one is "changed" until accepted', () => {
  let dir: string
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'hw-fp-')) })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('with the real store', () => {
    const store = new AccountStore({ file: () => join(dir, 'p.json'), accountsRoot: () => join(dir, 'accts') })
    const b = store.create('B')
    expect(store.observeFingerprint(b.id, 'firstfirst', 10)).toBe('verified')
    expect(store.observeFingerprint(b.id, 'firstfirst', 11)).toBe('verified')
    expect(store.observeFingerprint(b.id, 'otherother', 12)).toBe('changed')
    store.reload()
    expect(store.get(b.id)).toMatchObject({ fingerprint: 'firstfirst', fingerprintSeenAt: 10 })
    store.acceptFingerprint(b.id, 'otherother', 13)
    expect(store.observeFingerprint(b.id, 'otherother', 14)).toBe('verified')
  })
})
