import { afterEach, describe, expect, it, vi } from 'vitest'
import { workTaskTitle } from './home-work-model'

afterEach(() => vi.restoreAllMocks())

describe('502 task title work budget', () => {
  it('does not rescan unchanged briefs on every fleet update', () => {
    const briefs = Array.from({ length: 200 }, (_, i) => `Lane ${50200 + i} · Renderer audit.\n${'Inspect the renderer and record evidence. '.repeat(80)}`)
    const replace = String.prototype.replace
    let fullBriefScans = 0
    vi.spyOn(String.prototype, 'replace').mockImplementation(function (this: string, ...args: Parameters<typeof replace>) {
      if (briefs.includes(String(this))) fullBriefScans++
      return Reflect.apply(replace, this, args)
    })
    const start = performance.now()
    for (let tick = 0; tick < 20; tick++) {
      for (const brief of briefs) expect(workTaskTitle(brief)).toMatch(/Renderer audit$/)
    }
    console.log(JSON.stringify({ fleet: 200, updates: 20, fullBriefScans, ms: performance.now() - start }))
    expect(fullBriefScans).toBeLessThanOrEqual(400)
  })

  it('keeps changed text distinct and caches empty titles', () => {
    expect(workTaskTitle('Lane 502 · First title.')).toBe('502 · First title')
    expect(workTaskTitle('Lane 502 · Changed title.')).toBe('502 · Changed title')
    expect(workTaskTitle(undefined)).toBe('')
    expect(workTaskTitle('')).toBe('')
  })

  it('releases older brief text under churn and never retains an oversized brief', () => {
    const oldest = 'Lane 50299 · Old cache entry.'
    const oversized = `Lane 50298 · Oversized.\n${'x'.repeat(1_100_000)}`
    const replace = String.prototype.replace
    let scans = 0
    vi.spyOn(String.prototype, 'replace').mockImplementation(function (this: string, ...args: Parameters<typeof replace>) {
      if (String(this) === oldest || String(this) === oversized) scans++
      return Reflect.apply(replace, this, args)
    })
    workTaskTitle(oldest)
    scans = 0
    workTaskTitle(oldest)
    expect(scans).toBe(0)
    for (let i = 0; i < 20; i++) workTaskTitle(`Lane ${50300 + i} · Large brief.\n${'x'.repeat(60_000)}`)
    workTaskTitle(oldest)
    expect(scans).toBeGreaterThan(0)
    workTaskTitle(oversized)
    scans = 0
    workTaskTitle(oversized)
    expect(scans).toBeGreaterThan(0)
  })
})
