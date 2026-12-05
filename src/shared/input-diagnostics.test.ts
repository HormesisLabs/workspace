import { describe, expect, it, vi } from 'vitest'
import { InputDiagnostics, INPUT_DIAG_STAGES } from './input-diagnostics'
const id = (n = 1) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const rows = (lines: string[]) => lines.map(line => JSON.parse(line.slice(line.indexOf('{'))))

describe('bounded metadata-only input diagnostics', () => {
  it('counts stages independently with interval timestamps and separate generations', () => {
    let now = 1000
    const diag = new InputDiagnostics(() => now)
    diag.count(id(), 77, 'data')
    now = 1050
    diag.count(id(), 77, 'data')
    diag.count(id(), 78, 'data')
    expect(rows(diag.drain('renderer'))).toEqual([
      { s: id(), g: 77, first: 1000, last: 1050, c: { data: 2 } },
      { s: id(), g: 78, first: 1050, last: 1050, c: { data: 1 } },
    ])
    expect(diag.drain('renderer')).toEqual([])
  })
  it('bounds a session storm and reports evicted counts instead of hiding overflow', () => {
    const diag = new InputDiagnostics(() => 1000)
    for (let i = 0; i < 1000; i++) {
      diag.count(id(i), 1, 'received')
      diag.count(id(i), 1, 'missing')
    }
    const result = rows(diag.drain('main'))
    expect(result).toHaveLength(65)
    expect(result[0]).toEqual({ overflowRows: 936, overflowEvents: 1872 })
    expect(result.slice(1).every(row => row.c.received === 1 && row.c.missing === 1)).toBe(true)
  })
  it('takes no more than eight metadata samples per second, including drain/eviction churn', () => {
    let now = 1000
    const diag = new InputDiagnostics(() => now)
    const sample = vi.fn(() => ({ focused: true }))
    for (let i = 0; i < 1000; i++) diag.count(id(i), 1, 'key', sample)
    expect(sample).toHaveBeenCalledTimes(8)
    diag.drain('renderer')
    for (let i = 0; i < 1000; i++) diag.count(id(i), 1, 'key', sample)
    expect(sample).toHaveBeenCalledTimes(8)
    now = 2000
    for (let i = 0; i < 1000; i++) diag.count(id(i), 1, 'key', sample)
    expect(sample).toHaveBeenCalledTimes(16)
  })
  it('samples a retained session at most once per second without losing burst counters', () => {
    const diag = new InputDiagnostics(() => 1000)
    const sample = vi.fn(() => ({ focused: false }))
    for (let i = 0; i < 100000; i++) diag.count(id(), 1, 'data', sample)
    expect(sample).toHaveBeenCalledTimes(1)
    const result = rows(diag.drain('renderer'))
    expect(result[0].c.data).toBe(100000)
    expect(result[1].f).toEqual({ focused: false, at: 1000, e: 'data' })
    diag.count(id(), 1, 'data', sample)
    expect(sample).toHaveBeenCalledTimes(1) // reporting cannot defeat sampling
  })
  it('never serializes payload-like identifiers, error text or extra focus properties', () => {
    const diag = new InputDiagnostics(() => 1000)
    const secret = 'TOKEN-private prompt password'
    const error = Object.assign(new Error(secret), { code: secret })
    diag.count(secret, 1, 'error', () => ({ target: secret, value: secret, textContent: secret, focused: true } as never), error)
    const serialized = diag.drain('main').join('\n')
    expect(serialized).not.toContain(secret)
    expect(serialized).not.toContain('value')
    expect(serialized).toContain('"err":"other"')
    expect(serialized).toContain('"s":"invalid"')
  })
  it('keeps each output line below the existing 500-character IPC truncation limit', () => {
    let now = 1789300000000
    const diag = new InputDiagnostics(() => now)
    for (let n = 0; n < 64; n++) {
      now += 1000
      for (const stage of INPUT_DIAG_STAGES) {
        for (let i = 0; i < 1000; i++) diag.count(id(n), Number.MAX_SAFE_INTEGER, stage, () => ({ doc: 'visible', focused: true, visible: true, active: true, rendered: true, target: 'terminal', window: true, contents: true }), { code: 'EINVAL' })
      }
    }
    const lines = diag.drain('main')
    expect(lines).toHaveLength(128)
    expect(Math.max(...lines.map(line => line.length))).toBeLessThanOrEqual(500)
    expect(lines.every(line => !line.includes('undefined'))).toBe(true)
  })
  it('a failing native/DOM metadata read never escapes the input path', () => {
    const diag = new InputDiagnostics(() => 1000)
    expect(() => diag.count(id(), 1, 'received', () => { throw new Error('disposed') })).not.toThrow()
    const error = { get code() { throw new Error('secret') } }
    expect(() => diag.count(id(), 1, 'error', undefined, error)).not.toThrow()
    expect(rows(diag.drain('main'))[0].c).toEqual({ received: 1, error: 1 })
  })
})
