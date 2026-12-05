/** 678 (c): the plain-words cause of a held heavy admission, from measurements only. */
import { describe, expect, it } from 'vitest'
import { heavyHoldCause } from './heavy-hold-cause'
import type { UntrackedHeavy } from './heavy-slots'

const GB = 1024 ** 3
const row = (kind: UntrackedHeavy['kind'], rssMb: number, pid = 1): UntrackedHeavy => ({ pid, kind, program: kind, owner: null, cpu: 1, rssMb, ageSec: 100, busySec: 0 })
/** The founder's machine, 21 Nov 19:00Z: warn, 15 GB available, swap 9.0 of 10 GB, compressor 782,170 × 16 KB pages. */
const today = { pressure: 'warn' as const, availableMem: 15 * GB, swapUsed: 9014.12 * 1024 ** 2, swapTotal: 10 * GB, compressedMem: 782_170 * 16_384, untracked: [row('VM', 684, 76619), row('Docker', 412, 76566), row('simulator', 25, 52599)] }

describe('678: what drives a held heavy admission, in plain words', () => {
  it('21 Nov: names swap, compressed memory, what clears them, and the VM and Docker outside the slots', () => {
    const c = heavyHoldCause(today)!
    expect(c.text).toBe('Memory pressure is raised: swap 8.8 GB of 10 GB used, 12 GB compressed. That is old memory of long-running apps, not the queued runs; it clears as those apps quit, or on a restart. Outside the heavy slots: VM 684 MB, Docker 412 MB.')
    expect(c.evidence).toEqual([
      'kernel memory pressure: warn', 'RAM available: 15.0 GB', 'swap: 8.8 GB of 10 GB used (88 %)', 'compressed memory: 11.9 GB',
      'VM · 684 MB · pid 76619 · outside any pane', 'Docker · 412 MB · pid 76566 · outside any pane',
    ])
  })

  it('little swap and little compressed memory: the numbers, without a "because" it cannot back', () => {
    const c = heavyHoldCause({ ...today, swapUsed: 2 * GB, compressedMem: 1 * GB, untracked: [] })!
    expect(c.text).toBe('Memory pressure is raised: swap 2.0 GB of 10 GB used, 1 GB compressed.')
    expect(c.text).not.toMatch(/old memory|restart/)
  })

  it('critical says critical; a run with no ticket is named with its owner in the evidence', () => {
    const owned: UntrackedHeavy = { ...row('browser rig', 1500, 9), owner: { paneId: 'p', tabId: 't', title: 'Omar Z.', project: 'quest-game' } }
    const c = heavyHoldCause({ ...today, pressure: 'critical', untracked: [owned] })!
    expect(c.text).toMatch(/^Memory pressure is critical: /)
    expect(c.text).toMatch(/Outside the heavy slots: browser rig 1\.5 GB\.$/)
    expect(c.evidence).toContain('browser rig · 1.5 GB · pid 9 · pane “Omar Z.”')
  })

  it('nothing measured: no line at all (never an invented cause)', () => {
    expect(heavyHoldCause({ pressure: 'warn', availableMem: null, swapUsed: null, swapTotal: null, compressedMem: null, untracked: [row('simulator', 25)] })).toBeNull()
  })
})
