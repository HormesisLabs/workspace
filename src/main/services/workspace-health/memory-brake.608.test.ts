import { expect, it } from 'vitest'
import { INVARIANTS, type HealthSnapshot } from './invariants'

it('608: one plain Health line counts sleeping agents and disappears on release', () => {
  const snap = { now: 1, host: { memoryBrake: true }, panes: [
    { kind: 'claude', suspended: true }, { kind: 'codex', suspended: true },
    { kind: 'antigravity', suspended: true }, { kind: 'terminal', suspended: true },
    { kind: 'claude', suspended: false },
  ] } as HealthSnapshot
  const findings = INVARIANTS['host-load'](snap)
  expect(findings).toHaveLength(1)
  expect(findings[0].title).toBe('Memory full: new heavy jobs wait, 3 idle agents asleep')
  expect(findings[0].plain?.title).toBe(findings[0].title)
  snap.host!.memoryBrake = false
  expect(INVARIANTS['host-load'](snap)).toEqual([])
})
