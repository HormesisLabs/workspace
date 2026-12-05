import { describe, expect, it } from 'vitest'
import { callerSessionId, parseAncestorPids, sessionForAncestors } from './caller-identity'

describe('caller identity', () => {
  const sessions = [{ id: 'outer', pid: 100 }, { id: 'inner', pid: 200 }]
  it('prefers the explicit pane header', () => {
    const h = (n: string) => ({ 'x-hormesis-source-pane': 'p1', 'x-hormesis-source-pids': '200' } as Record<string, string>)[n]
    expect(callerSessionId(h, () => sessions)).toBe('p1')
  })
  it('falls back to the nearest ancestor PTY when the env var was scrubbed (Codex)', () => {
    const h = (n: string) => (n === 'x-hormesis-source-pids' ? '4242,200,100,1' : undefined)
    expect(callerSessionId(h, () => sessions)).toBe('inner')
  })
  it('returns null outside any pane', () => {
    expect(callerSessionId((n) => (n === 'x-hormesis-source-pids' ? '9,8' : undefined), () => sessions)).toBeNull()
    expect(callerSessionId(() => undefined, () => sessions)).toBeNull()
  })
  it('ignores junk and bounds the list', () => {
    expect(parseAncestorPids('a, 12 ,-3,1,0, 7')).toEqual([12, 7])
    expect(parseAncestorPids(Array.from({ length: 100 }, (_, i) => i + 2).join(','))).toHaveLength(64)
    expect(sessionForAncestors([], sessions)).toBeNull()
  })
})
