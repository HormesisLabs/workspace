import type { ReactElement } from 'react'
import { describe, expect, it } from 'vitest'
import { createCardCache, dataSignature, elementFingerprint, identityOf } from './card-cache'

describe('card-cache (228)', () => {
  it('returns the cached element while the signature holds, and builds again when it changes', () => {
    const cache = createCardCache()
    let built = 0
    const build = (label: string) => () => { built++; return <g data-label={label} /> }
    cache.begin(); const a = cache.get('x', 's1', build('one'))
    cache.begin(); const b = cache.get('x', 's1', build('one'))
    expect(b).toBe(a); expect(built).toBe(1)
    cache.begin(); const c = cache.get('x', 's2', build('two'))
    expect(c).not.toBe(a); expect(built).toBe(2)
  })
  it('forgets a card that was not drawn in the previous pass', () => {
    const cache = createCardCache()
    let built = 0
    const build = () => { built++; return <g /> }
    cache.begin(); cache.get('x', 's', build)
    cache.begin(); cache.get('y', 's', build) // x not drawn
    cache.begin(); cache.get('x', 's', build)
    expect(built).toBe(3)
  })
  it('verify: a hit whose element changed under an unchanged signature throws (a value missing from the signature)', () => {
    const cache = createCardCache(true)
    cache.begin(); cache.get('x', 's', () => <g data-work="idle" />)
    cache.begin()
    expect(() => cache.get('x', 's', () => <g data-work="working" />)).toThrow(/signature/)
    cache.begin(); expect(() => cache.get('x', 's', () => <g data-work="idle" onClick={() => {}} />)).toThrow(/signature/) // no onClick before
  })
  it('the fingerprint ignores handler identity but sees what a render prop draws', () => {
    const f = (n: number) => elementFingerprint(<g onClick={() => n}><text>{'a'}</text></g>)
    expect(f(1)).toBe(f(2))
    const r = (w: string) => elementFingerprint(<g><Probe glyph={() => <circle data-work={w} />} /></g>)
    expect(r('idle')).not.toBe(r('working'))
  })
  it('dataSignature is per object and survives a cycle; identityOf is per identity', () => {
    const o = { a: 1 }, cyc: Record<string, unknown> = { a: 1 }; cyc.self = cyc
    expect(dataSignature(o)).toBe('{"a":1}')
    expect(dataSignature(cyc)).toMatch(/^#\d+$/)
    expect(identityOf(o)).toBe(identityOf(o)); expect(identityOf({ a: 1 })).not.toBe(identityOf(o))
  })
})
function Probe(_: { glyph: () => ReactElement }) { return null }
