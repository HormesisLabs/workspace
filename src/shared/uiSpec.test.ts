import { describe, it, expect } from 'vitest'
import { validateUISpec, validateUINode } from './uiSpec'

describe('validateUISpec', () => {
  // The spec is agent-authored, accepted in a privileged local process.
  // It must NEVER throw and NEVER pass through anything but the closed
  // vocabulary — these tests lock that down.

  it('accepts a well-formed table spec', () => {
    const s = validateUISpec({
      name: 'Competitors',
      root: { type: 'table', columns: ['Name', 'Price'], rows: [['Wave', 'Free']] },
    })
    expect(s).not.toBeNull()
    expect(s!.name).toBe('Competitors')
    expect(s!.root.type).toBe('table')
  })

  it('treats a bare node as the root (root optional)', () => {
    const s = validateUISpec({ type: 'text', text: 'hi' })
    expect(s?.root.type).toBe('text')
  })

  it('returns null for junk input, never throws', () => {
    expect(validateUISpec(null)).toBeNull()
    expect(validateUISpec(42)).toBeNull()
    expect(validateUISpec('nope')).toBeNull()
    expect(validateUISpec({ root: { type: 'not-a-real-type' } })).toBeNull()
  })

  it('drops unknown child node types instead of crashing', () => {
    const s = validateUISpec({
      root: {
        type: 'stack',
        children: [
          { type: 'text', text: 'keep' },
          { type: 'evil-eval', code: 'rm -rf /' }, // must be dropped
          { type: 'heading', text: 'also keep' },
        ],
      },
    })
    expect(s).not.toBeNull()
    const root = s!.root as { type: 'stack'; children: Array<{ type: string }> }
    expect(root.children.map((c) => c.type)).toEqual(['text', 'heading'])
  })

  it('coerces malformed leaf fields to safe defaults', () => {
    const node = validateUINode({ type: 'progress', value: 'not a number' }) as { type: string; value: number }
    expect(node.type).toBe('progress')
    expect(node.value).toBe(0) // clamped from garbage
    const m = validateUINode({ type: 'metric' }) as { label: string; value: string }
    expect(m.label).toBe('')
    expect(m.value).toBe('')
  })

  it('clamps progress into [0,1]', () => {
    expect((validateUINode({ type: 'progress', value: 5 }) as { value: number }).value).toBe(1)
    expect((validateUINode({ type: 'progress', value: -3 }) as { value: number }).value).toBe(0)
  })

  it('bounds node count (no runaway specs)', () => {
    // 5000 children — validator caps total nodes, so the result is
    // truncated rather than hanging.
    const children = Array.from({ length: 5000 }, () => ({ type: 'text', text: 'x' }))
    const s = validateUISpec({ root: { type: 'stack', children } })
    expect(s).not.toBeNull()
    const root = s!.root as { children: unknown[] }
    expect(root.children.length).toBeLessThan(5000)
  })

  it('bounds nesting depth (no stack overflow from deep nesting)', () => {
    // Build a 100-deep nested stack; validator caps depth.
    let node: unknown = { type: 'text', text: 'bottom' }
    for (let i = 0; i < 100; i++) node = { type: 'stack', children: [node] }
    expect(() => validateUISpec({ root: node })).not.toThrow()
  })

  it('preserves button action + params (the bidirectional hook)', () => {
    const n = validateUINode({
      type: 'button', label: 'Run', action: 'doThing', accent: true, params: { id: 7 },
    }) as { action: string; params: Record<string, unknown> }
    expect(n.action).toBe('doThing')
    expect(n.params).toEqual({ id: 7 })
  })
})
