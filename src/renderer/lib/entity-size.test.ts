/** GAPS 20: `entitySize()` table test — monotone in zoom-in, hysteresis at edges (band and relevance), lead floor,
 *  working ≥ idle, bounded change rate under a jittering input, pins win. */
import { describe, expect, it } from 'vitest'
import { HOME_LOD, STOP_FAR, STOP_MID, STOP_NEAR } from './home-lod'
import { SIZE, entitySize, rawRelevance, type SizeInput, type SizeMemory } from './entity-size'

const NOW = 1_800_000_000_000
const inp = (over: Partial<SizeInput> = {}): SizeInput => ({ zoom: 0.6, state: 'idle', now: NOW, ...over })

describe('rawRelevance', () => {
  it.each([
    ['working, just output', { state: 'working', lastOutputAt: NOW }, 2.0],
    ['working, 20 min quiet', { state: 'working', lastOutputAt: NOW - 20 * 60_000 }, 0.6 + 1.4 * ((1 + Math.exp(-1)) / 2)],
    ['needs-you = working', { state: 'needs-you', lastOutputAt: NOW }, 2.0],
    ['waiting, no output', { state: 'waiting' }, 0.6 + 1.4 * 0.35],
    ['idle, no output', { state: 'idle' }, 0.6 + 1.4 * 0.15],
    ['retired', { state: 'retired', lastOutputAt: NOW }, 0.6],
    ['idle lead → lead floor', { state: 'idle', lead: true }, 1.6],
    ['working lead just active → 2.0', { state: 'working', lead: true, lastOutputAt: NOW }, 2.0],
  ] as Array<[string, Partial<SizeInput>, number]>)('%s', (_n, over, want) => { expect(rawRelevance(inp(over))).toBeCloseTo(want, 6) })
  it('working ≥ idle for any equal recency; lead ≥ 1.6 unless retired; bounded to [0.6, 2]', () => {
    for (const ago of [0, 60_000, 30 * 60_000, 24 * 3_600_000]) expect(rawRelevance(inp({ state: 'working', lastOutputAt: NOW - ago }))).toBeGreaterThan(rawRelevance(inp({ state: 'idle', lastOutputAt: NOW - ago })))
    expect(rawRelevance(inp({ state: 'retired', lead: true }))).toBe(0.6)
  })
})

describe('entitySize: bands', () => {
  it('base follows the band and the size is monotone non-decreasing on the way in (a zoom-in never shrinks a card)', () => {
    let m: SizeMemory | undefined
    let last = 0
    for (let i = 0; i <= 200; i++) {
      const z = 0.1 * Math.pow(30, i / 200)
      const r = entitySize(inp({ zoom: z, state: 'working', lastOutputAt: NOW }), m); m = r
      expect(r.size.w * (r.band === STOP_NEAR ? z : 1)).toBeGreaterThanOrEqual(last - 1e-9) // Near draws in world units × z; Mid/Far screen-constant
      last = r.size.w * (r.band === STOP_NEAR ? z : 1)
    }
  })
  it('band switches carry ±10 % hysteresis: crossing Mid→Near at 0.8 needs 0.88 going in and 0.72 going out', () => {
    expect(HOME_LOD.hysteresis).toBe(0.1)
    let m = entitySize(inp({ zoom: 0.6 })); expect(m.band).toBe(STOP_MID)
    m = entitySize(inp({ zoom: 0.85 }), m); expect(m.band).toBe(STOP_MID)
    m = entitySize(inp({ zoom: 0.89 }), m); expect(m.band).toBe(STOP_NEAR)
    m = entitySize(inp({ zoom: 0.75 }), m); expect(m.band).toBe(STOP_NEAR)
    m = entitySize(inp({ zoom: 0.71 }), m); expect(m.band).toBe(STOP_MID)
    m = entitySize(inp({ zoom: 0.42 }), m); expect(m.band).toBe(STOP_MID)
    m = entitySize(inp({ zoom: 0.40 }), m); expect(m.band).toBe(STOP_FAR)
  })
})

describe('entitySize: relevance hysteresis', () => {
  it('a state flip moves the size only after the score has sat past the edge for 8 s, then once; a flip back needs 8 s again', () => {
    let m = entitySize(inp({ state: 'idle' }))
    const idleStep = m.step
    for (const dt of [0, 1000, 4000, 7900]) { m = entitySize(inp({ state: 'working', lastOutputAt: NOW + dt, now: NOW + dt }), m); expect(m.step, `${dt} ms`).toBe(idleStep); expect(m.changed).toBe(false) }
    m = entitySize(inp({ state: 'working', lastOutputAt: NOW + 8000, now: NOW + 8000 }), m)
    expect(m.step).toBeGreaterThan(idleStep); expect(m.changed).toBe(true); expect(m.version).toBe(1)
    const workingStep = m.step
    m = entitySize(inp({ state: 'working', lastOutputAt: NOW + 9000, now: NOW + 9000 }), m); expect(m.changed).toBe(false)
    for (const dt of [10_000, 15_000]) { m = entitySize(inp({ state: 'idle', lastOutputAt: NOW + 9000, now: NOW + dt }), m); expect(m.step).toBe(workingStep) }
    m = entitySize(inp({ state: 'idle', lastOutputAt: NOW + 9000, now: NOW + 18_100 }), m)
    expect(m.step).toBeLessThan(workingStep); expect(m.version).toBe(2)
  })
  it('jitter (working/idle every 2 s for a minute) never changes the size; growth happens at most once per 30 s', () => {
    let m = entitySize(inp({ state: 'idle' })), changes = 0
    let lastOut: number | undefined
    for (let t = 1000; t <= 60_000; t += 2000) { const working = Math.floor(t / 2000) % 2 === 0; if (working) lastOut = NOW + t; m = entitySize(inp({ state: working ? 'working' : 'idle', lastOutputAt: lastOut, now: NOW + t }), m); if (m.changed) changes++ }
    expect(changes).toBe(0)
    // Sustained growth in steps: idle → waiting → working within 30 s only grows once.
    m = entitySize(inp({ state: 'idle' }))
    let grew = 0
    const seq: Array<[number, SizeInput['state']]> = [[0, 'waiting'], [9000, 'waiting'], [10_000, 'working'], [19_000, 'working'], [25_000, 'working'], [40_000, 'working'], [41_000, 'working']]
    for (const [t, state] of seq) { m = entitySize(inp({ state, lastOutputAt: NOW + t, now: NOW + t }), m); if (m.changed && m.grewAt === NOW + t) grew++ }
    expect(grew).toBe(2); expect(m.grewAt).toBe(NOW + 40_000)
  })
  it('a small wobble inside the edge band (< 0.1 past the step edge) never moves the step', () => {
    let m = entitySize(inp({ state: 'idle', lastOutputAt: NOW - 60 * 60_000 }))
    for (let t = 0; t <= 60_000; t += 1000) { m = entitySize(inp({ state: 'idle', lastOutputAt: NOW - 60 * 60_000 + t * 3, now: NOW + t }), m); expect(m.changed).toBe(false) }
  })
})

describe('entitySize: pins and bases', () => {
  it('a manual pin wins over the model and keeps its ratio to the base across bands', () => {
    const a = entitySize(inp({ zoom: 0.6, state: 'idle', pin: { ratio: 1.4 } }))
    expect(a.size.w).toBeCloseTo(160 * 1.4, 6)
    const b = entitySize(inp({ zoom: 1.2, state: 'working', lastOutputAt: NOW, pin: { ratio: 1.4 } }), a)
    expect(b.band).toBe(STOP_NEAR); expect(b.size.w).toBeCloseTo(224 * 1.4, 6); expect(b.relevance).toBe(1.4)
  })
  it('bases: Near the saved card, Mid the Mid card, Far the chip', () => {
    expect(SIZE.base[STOP_NEAR]).toEqual({ w: 224, h: 88 }); expect(SIZE.base[STOP_MID]).toEqual({ w: 160, h: 63 }); expect(SIZE.base[STOP_FAR]).toEqual({ w: 102, h: 20 })
  })
})
