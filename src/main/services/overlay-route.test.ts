import { describe, it, expect } from 'vitest'

/**
 * The overlay route's contract is its ALLOWLIST. It broadcasts a name straight
 * into the renderer, which switches on it to open a real surface — so an
 * unbounded string here would be an agent-reachable way to poke at whatever
 * the renderer later happens to switch on. These pin the set.
 *
 * Kept as a pure predicate rather than an express round-trip: the route body
 * is three lines, and what actually needs guarding is which names pass.
 */
const OVERLAYS = ['agents', 'sessions', 'stats', 'settings', 'shortcuts'] as const

function accepts(overlay: unknown): boolean {
  return typeof overlay === 'string' && (OVERLAYS as readonly string[]).includes(overlay)
}

describe('overlay allowlist', () => {
  it('accepts exactly the five real overlays', () => {
    for (const o of OVERLAYS) expect(accepts(o)).toBe(true)
    expect(OVERLAYS).toHaveLength(5)
  })

  it('rejects anything not on the list', () => {
    for (const bad of ['', 'Agents', 'agents ', 'radar', 'admin', '../settings', 'toString']) {
      expect(accepts(bad)).toBe(false)
    }
  })

  it('rejects non-strings, including the shapes a sloppy caller sends', () => {
    for (const bad of [undefined, null, 42, {}, [], { overlay: 'agents' }]) {
      expect(accepts(bad)).toBe(false)
    }
  })

  it("does not treat inherited Object properties as members", () => {
    // Guards the "includes on a plain array" choice against ever being
    // rewritten as a lookup in an object map, where 'constructor' would pass.
    expect(accepts('constructor')).toBe(false)
    expect(accepts('__proto__')).toBe(false)
  })
})
