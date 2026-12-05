import { describe, expect, it } from 'vitest'
import { bytesText, freeSpaceHeading, freedText, hostBarLabel, hostBarTooltip, type HostBar } from './host-bar'

/** The status bar's host chip (BRIEF-janitor.md item 4): the two numbers, and the honest total. */

const bar = (over: Partial<HostBar> = {}): HostBar => ({
  level: 'red', load1: 29, cores: 12, freeDisk: 20 * 1024 ** 3, availableMem: 2 * 1024 ** 3,
  reclaimableBytes: 9 * 1024 ** 3, deletableBytes: 7 * 1024 ** 3, preview: [], lastRun: null, incomplete: false, ...over,
})

describe('the chip', () => {
  it('reads like the governor line the founder was watching', () => {
    expect(hostBarLabel(bar())).toBe('load 29 · 20 GB free')
    // Under 10 the load gets its decimal back: the difference between 1.2 and 9.7 matters.
    expect(hostBarLabel(bar({ load1: 9.72 }))).toBe('load 9.7 · 20 GB free')
    expect(hostBarLabel(bar({ freeDisk: null }))).toBe('load 29')
    expect(hostBarLabel(bar({ freeDisk: 4.5 * 1024 ** 3 }))).toBe('load 29 · 4.5 GB free')
  })

  it('says what is reclaimable, and what the last reap actually freed', () => {
    const t = hostBarTooltip(bar({ lastRun: { at: Date.parse('2026-09-20T15:34:00'), freedBytes: 6 * 1024 ** 3, deleted: 138 } }))
    expect(t).toMatch(/load 29 on 12 cores/)
    expect(t).toMatch(/20 GB free on disk/)
    expect(t).toMatch(/9 GB reclaimable/)
    expect(t).toMatch(/last reap 15:34 freed 6 GB/)
  })

  it('marks the last reap an estimate only when the volume delta could not be read (r3)', () => {
    const run = { at: Date.parse('2026-09-20T15:34:00'), freedBytes: 6 * 1024 ** 3, deleted: 138 }
    expect(hostBarTooltip(bar({ lastRun: { ...run, measured: true } }))).toMatch(/freed 6 GB/)
    expect(hostBarTooltip(bar({ lastRun: { ...run, measured: false } }))).toMatch(/freed ~6 GB \(estimate\)/)
    expect(freedText({ freedBytes: 44 * 1024 ** 2, measured: true })).toBe('44 MB')
    expect(freedText({ freedBytes: 44 * 1024 ** 2 })).toBe('44 MB')
  })

  it('says nothing is deletable when the scan could not read the machine', () => {
    expect(hostBarTooltip(bar({ incomplete: true }))).toMatch(/scan incomplete/)
    expect(freeSpaceHeading(bar({ incomplete: true }))).toMatch(/Nothing is deletable/)
  })
})

describe('the Free space heading', () => {
  const entry = (path: string, needsConfirm = false) => ({ path, bytes: 2 * 1024 ** 3, reason: 'its lane closed', needsConfirm })

  it('calls the total an estimate, because du counts a clone once per clone', () => {
    // the agent, INBOX 10:36: 138 directories deleted moved free space by ~22 MB each, not 2 GB —
    // the 146 GB figure was a `du` artefact. Saying "estimate" is the whole correction.
    const h = freeSpaceHeading(bar({ preview: [entry('/private/tmp/hw-a'), entry('/private/tmp/hw-b')] }))
    expect(h).toMatch(/~9 GB across 2 paths \(estimate: clones share blocks\)/)
  })

  it('counts the ones only a human may delete separately', () => {
    expect(freeSpaceHeading(bar({ preview: [entry('/private/tmp/hw-a'), entry('/private/tmp/hormesis-founder-174-x', true)] })))
      .toMatch(/1 needing your confirm/)
  })

  it('has something to say when there is nothing to free', () => {
    expect(freeSpaceHeading(bar({ preview: [], reclaimableBytes: 0 }))).toMatch(/Nothing to free/)
  })

  it('shows MB below a gigabyte rather than "0 GB"', () => {
    expect(bytesText(400 * 1024 ** 2)).toBe('400 MB')
    expect(bytesText(2 * 1024 ** 3)).toBe('2 GB')
  })
})

// 231: the janitor failed every 15 min on 26 Sep ("0 B reclaimable" at 13 GB free) and only main.log knew.
describe('the Host chip says what the janitor did', () => {
  it('names a failed scan, the last run, entries it could not check and what waits for review', async () => {
    const { hostChipView, janitorText } = await import('./host-bar')
    expect(janitorText(bar({ incomplete: true }))).toMatch(/^janitor: last scan FAILED/)
    expect(janitorText(bar({ lastRun: { at: Date.parse('2026-09-26T19:10:00'), freedBytes: 3 * 1024 ** 3, deleted: 12 } }))).toBe('janitor: last run 19:10 freed 3 GB (12 entries)')
    expect(janitorText(bar({ deletableBytes: 2 * 1024 ** 3, unchecked: 1, reportBytes: 14 * 1024 ** 3 }))).toBe('janitor: nothing reaped yet (2 GB due), 1 kept: open files could not be checked, 14 GB waits for your review (may hold work)')
    expect(hostChipView(bar({ incomplete: true, cores: 12, load1: 3 })).title).toMatch(/janitor: last scan FAILED.* · click: Workspace health$/)
  })
})
