import { describe, expect, it } from 'vitest'
import { ContextWindowStore, createContextWindowHandler } from './windows'

/** 191: the window is what the harness REPORTED for the session — a malformed reading is refused, never guessed. */
describe('ContextWindowStore', () => {
  it('stores a reported window per session; anything implausible is invalid', () => {
    const s = new ContextWindowStore()
    expect(s.record('conv-1', 1_000_000, 42.5, 'claude-statusline', 5)).toBe('stored')
    expect(s.of('conv-1')).toEqual({ size: 1_000_000, usedPercentage: 42.5, source: 'claude-statusline', observedAt: 5 })
    expect(s.record('conv-2', 258_400, 101, 'codex-rollout', 6)).toBe('stored')
    expect(s.of('conv-2')?.usedPercentage).toBeNull()
    for (const bad of [0, -1, 1.5, '1000000', 7_999, 30_000_000, null]) expect(s.record('conv-3', bad, null, 'claude-statusline', 7)).toBe('invalid')
    expect(s.record('', 1_000_000, null, 'claude-statusline', 7)).toBe('invalid')
    expect(s.of('conv-3')).toBeNull(); expect(s.of(null)).toBeNull()
  })
  it('the route answers 400 on an invalid reading and stores a valid one', () => {
    const s = new ContextWindowStore()
    const h = createContextWindowHandler(s, () => 9)
    const res = () => { const r = { code: 200, body: null as unknown, status(c: number) { r.code = c; return r }, json(b: unknown) { r.body = b; return r } }; return r }
    const bad = res(); h({ body: { sessionId: 's', contextWindowSize: 'x' } } as never, bad as never)
    expect(bad.code).toBe(400)
    const ok = res(); h({ body: { sessionId: 's', contextWindowSize: 200_000, usedPercentage: 10 } } as never, ok as never)
    expect(ok.code).toBe(200); expect(s.of('s')).toMatchObject({ size: 200_000, observedAt: 9 })
  })
})
