import { describe, it, expect } from 'vitest'
import { parseGraph, parseGraphText, findCycle, effectiveNeeds, applyParams } from './schema'

/**
 * A graph is authored text — by a human or by an agent — so it can be wrong in
 * ordinary ways. Every one of those has to be caught BEFORE the engine spawns
 * anything: an engine that discovers a bad graph halfway through has already
 * started agents that are editing the repo.
 */

const ok = {
  name: 'ship-feature',
  nodes: {
    impl: { agent: 'claude', brief: 'Implement X' },
    tests: { agent: 'codex', needs: ['impl'], brief: 'Write tests' },
    verify: { agent: 'claude', verifies: 'impl', brief: 'Check X', gate: 'npm test' },
  },
}

describe('parseGraph', () => {
  it('accepts a well-formed graph', () => {
    const { graph, errors } = parseGraph(ok)
    expect(errors).toEqual([])
    expect(graph?.name).toBe('ship-feature')
    expect(Object.keys(graph!.nodes)).toEqual(['impl', 'tests', 'verify'])
  })

  it('reports EVERY problem, not just the first', () => {
    // An author fixing a graph wants the whole list, not one error per round trip.
    const { errors } = parseGraph({
      name: '',
      nodes: { a: { agent: 'gpt', brief: '' } },
    })
    expect(errors.length).toBeGreaterThanOrEqual(3)
    expect(errors.join('\n')).toMatch(/name/)
    expect(errors.join('\n')).toMatch(/agent/)
    expect(errors.join('\n')).toMatch(/brief/)
  })

  it('rejects an unknown agent kind', () => {
    const { graph, errors } = parseGraph({ name: 'g', nodes: { a: { agent: 'gpt-5', brief: 'x' } } })
    expect(graph).toBeNull()
    expect(errors.join()).toMatch(/claude \| codex/)
  })

  it('rejects references to nodes that do not exist', () => {
    const { errors } = parseGraph({
      name: 'g',
      nodes: { a: { agent: 'claude', brief: 'x', needs: ['nope'] } },
    })
    expect(errors.join()).toMatch(/unknown node "nope"/)
  })

  it('rejects a node that depends on or verifies itself', () => {
    const self = parseGraph({
      name: 'g',
      nodes: { a: { agent: 'claude', brief: 'x', needs: ['a'] } },
    })
    expect(self.errors.join()).toMatch(/depend on itself/)
    const selfVerify = parseGraph({
      name: 'g',
      nodes: { a: { agent: 'claude', brief: 'x', verifies: 'a' } },
    })
    expect(selfVerify.errors.join()).toMatch(/verify itself/)
  })

  it('rejects a maxAttempts that is not a positive integer', () => {
    for (const bad of [0, -1, 1.5, '3']) {
      const { errors } = parseGraph({
        name: 'g',
        nodes: { a: { agent: 'claude', brief: 'x', maxAttempts: bad } },
      })
      expect(errors.join(), `maxAttempts=${String(bad)}`).toMatch(/positive integer/)
    }
  })

  it('names the cycle rather than just reporting one exists', () => {
    // "this graph has a cycle" is not actionable in a twenty-node file.
    const { errors } = parseGraph({
      name: 'g',
      nodes: {
        a: { agent: 'claude', brief: 'x', needs: ['b'] },
        b: { agent: 'claude', brief: 'x', needs: ['a'] },
      },
    })
    expect(errors.join()).toMatch(/cycle: /)
    expect(errors.join()).toMatch(/→/)
  })

  it('catches a cycle formed THROUGH verifies', () => {
    // verifies implies needs, so mutual verification is a deadlock. Running
    // cycle detection over the raw `needs` field alone would miss this.
    const { graph, errors } = parseGraph({
      name: 'g',
      nodes: {
        a: { agent: 'claude', brief: 'x', verifies: 'b' },
        b: { agent: 'claude', brief: 'x', verifies: 'a' },
      },
    })
    expect(graph).toBeNull()
    expect(errors.join()).toMatch(/cycle/)
  })

  it('rejects non-objects and empty node sets', () => {
    expect(parseGraph(null).graph).toBeNull()
    expect(parseGraph([]).graph).toBeNull()
    expect(parseGraph({ name: 'g', nodes: {} }).errors.join()).toMatch(/at least one node/)
  })
})

describe('schedule', () => {
  it('accepts a valid cron and carries it through', () => {
    const { graph, errors } = parseGraph({ ...ok, schedule: '0 2 * * *', catchUp: true })
    expect(errors).toEqual([])
    expect(graph?.schedule).toBe('0 2 * * *')
    expect(graph?.catchUp).toBe(true)
  })

  it('rejects a bad cron BEFORE the scheduler ever sees it, naming the field', () => {
    const { graph, errors } = parseGraph({ ...ok, schedule: '0 25 * * *' })
    expect(graph).toBeNull()
    expect(errors.join()).toMatch(/schedule/)
    expect(errors.join()).toMatch(/hour/)
  })

  it('rejects a non-boolean catchUp', () => {
    expect(parseGraph({ ...ok, catchUp: 'yes' }).errors.join()).toMatch(/catchUp/)
  })
})

describe('effectiveNeeds', () => {
  it('treats verifies as a dependency', () => {
    expect(effectiveNeeds({ agent: 'claude', brief: 'x', verifies: 'impl' })).toEqual(['impl'])
  })

  it('does not duplicate a target listed in both', () => {
    expect(
      effectiveNeeds({ agent: 'claude', brief: 'x', needs: ['impl'], verifies: 'impl' }),
    ).toEqual(['impl'])
  })
})

describe('findCycle', () => {
  it('returns null for a DAG, including a diamond', () => {
    expect(
      findCycle({
        a: { agent: 'claude', brief: 'x' },
        b: { agent: 'claude', brief: 'x', needs: ['a'] },
        c: { agent: 'claude', brief: 'x', needs: ['a'] },
        d: { agent: 'claude', brief: 'x', needs: ['b', 'c'] },
      }),
    ).toBeNull()
  })

  it('starts the reported path where the cycle actually closes', () => {
    // A path that includes the approach to the cycle reads as if the entry
    // node were part of it.
    const cycle = findCycle({
      root: { agent: 'claude', brief: 'x', needs: ['a'] },
      a: { agent: 'claude', brief: 'x', needs: ['b'] },
      b: { agent: 'claude', brief: 'x', needs: ['a'] },
    })
    expect(cycle).not.toBeNull()
    expect(cycle![0]).toBe(cycle![cycle!.length - 1])
    expect(cycle).not.toContain('root')
  })
})

describe('parseGraphText', () => {
  it('reports invalid JSON as an error rather than throwing', () => {
    const { graph, errors } = parseGraphText('{ not json')
    expect(graph).toBeNull()
    expect(errors.join()).toMatch(/invalid JSON/)
  })

  it('round-trips a valid graph', () => {
    expect(parseGraphText(JSON.stringify(ok)).errors).toEqual([])
  })
})

describe('params', () => {
  const g = (over: Record<string, unknown> = {}) =>
    parseGraph({
      name: 'ship',
      params: { feature: { description: 'what to build' }, branch: { default: 'main' } },
      nodes: {
        impl: { agent: 'claude', brief: 'Implement {{feature}} on {{ branch }}', cwd: '{{branch}}' },
      },
      ...over,
    }).graph!

  it('substitutes into brief, gate, cwd and group', () => {
    const r = applyParams(g(), { feature: 'dark mode' })
    expect(r.errors).toEqual([])
    expect(r.graph!.nodes.impl.brief).toBe('Implement dark mode on main')
    expect(r.graph!.nodes.impl.cwd).toBe('main')
  })

  it('REFUSES to run with a required param missing, naming it', () => {
    // Typing "Implement {{feature}}" into an agent verbatim is a wasted turn
    // at best and an agent editing the wrong thing at worst.
    const r = applyParams(g(), {})
    expect(r.graph).toBeNull()
    expect(r.errors.join()).toMatch(/missing required param "feature"/)
    expect(r.errors.join()).toMatch(/what to build/)
  })

  it('a provided value beats the default', () => {
    const r = applyParams(g(), { feature: 'x', branch: 'release' })
    expect(r.graph!.nodes.impl.brief).toBe('Implement x on release')
  })

  it('rejects references to undeclared params and unknown params passed in', () => {
    const undeclared = parseGraph({
      name: 'u',
      nodes: { a: { agent: 'claude', brief: 'do {{thing}}' } },
    })
    expect(undeclared.errors.join()).toMatch(/not declared/)
    expect(applyParams(g(), { feature: 'x', bogus: '1' }).errors.join()).toMatch(/unknown param "bogus"/)
  })

  it('does not touch the original graph', () => {
    const original = g()
    applyParams(original, { feature: 'x' })
    expect(original.nodes.impl.brief).toContain('{{feature}}')
  })

  it('validates the params block itself', () => {
    expect(parseGraph({ name: 'p', params: 'no', nodes: { a: { agent: 'claude', brief: 'x' } } }).errors.join()).toMatch(/params/)
    expect(
      parseGraph({ name: 'p', params: { 'bad name': {} }, nodes: { a: { agent: 'claude', brief: 'x' } } }).errors.join(),
    ).toMatch(/identifier/)
    expect(
      parseGraph({ name: 'p', params: { x: { default: 3 } }, nodes: { a: { agent: 'claude', brief: 'x' } } }).errors.join(),
    ).toMatch(/default/)
  })
})

describe('release validation regressions', () => {
  it.each([42, {}, true])('reports malformed needs (%j) without throwing', (needs) => {
    const result = parseGraph({ name: 'bad', nodes: { a: { agent: 'codex', brief: 'A', needs } } })
    expect(result.graph).toBeNull()
    expect(result.errors.join()).toMatch(/needs/)
  })
  it.each(['cwd', 'group'])('rejects a non-string %s before parameter binding', (field) => {
    expect(parseGraph({ name: 'bad', nodes: { a: { agent: 'codex', brief: 'A', [field]: 42 } } }).graph).toBeNull()
  })
  it('rejects multiple verifiers instead of leaving one pending forever', () => {
    expect(parseGraph({ name: 'bad', nodes: {
      a: { agent: 'codex', brief: 'A' },
      v1: { agent: 'claude', brief: 'V', verifies: 'a' },
      v2: { agent: 'claude', brief: 'V', verifies: 'a' },
    } }).graph).toBeNull()
  })
  it('rejects gates on producers instead of silently skipping the command', () => {
    expect(parseGraph({ name: 'bad', nodes: { a: { agent: 'codex', brief: 'A', gate: 'false' } } }).graph).toBeNull()
  })
  it('rejects a verifier waiting on a dependent of its own target', () => {
    expect(parseGraph({ name: 'bad', nodes: {
      a: { agent: 'codex', brief: 'A' },
      b: { agent: 'codex', brief: 'B', needs: ['a'] },
      v: { agent: 'claude', brief: 'V', verifies: 'a', needs: ['b'] },
    } }).graph).toBeNull()
  })
})

 it.each(['brief', 'gate', 'cwd', 'group'])('rejects an empty bound %s', (field) => {
   const { graph } = parseGraph({ name: 'params', params: { value: {} }, nodes: {
     a: { agent: 'codex', brief: 'A' },
     v: { agent: 'claude', brief: 'Verify', verifies: 'a', [field]: '{{value}}' },
   } })
   expect(graph).not.toBeNull()
   expect(applyParams(graph!, { value: '  ' }).errors.join()).toContain(`${field} must not be empty`)
 })

describe('WS-014: no setting may validate clean and then be ignored', () => {
  const nodes = { a: { agent: 'claude', brief: 'A' } }
  it('carries maxConcurrency', () => {
    expect(parseGraph({ name: 'g', maxConcurrency: 2, nodes }).graph?.maxConcurrency).toBe(2)
  })
  it('rejects an out-of-range or non-integer maxConcurrency', () => {
    for (const v of [0, 17, 1.5, '2']) expect(parseGraph({ name: 'g', maxConcurrency: v, nodes }).errors.join()).toMatch(/maxConcurrency/)
  })
  it('reports unknown graph and node fields instead of dropping them', () => {
    const r = parseGraph({ name: 'g', concurrency: 2, group: 'x', nodes: { a: { agent: 'claude', brief: 'A', timeout: 5 } } })
    expect(r.graph).toBeNull()
    expect(r.errors.join('\n')).toMatch(/unknown graph field `concurrency`/)
    expect(r.errors.join('\n')).toMatch(/unknown graph field `group`/)
    expect(r.errors.join('\n')).toMatch(/node "a": unknown field `timeout`/)
  })
})

describe('node `account` (S4)', () => {
  it('accepts an account on a claude node and keeps it through params', () => {
    const g = { name: 'a', params: { x: {} }, nodes: { n: { agent: 'claude', brief: '{{x}}', account: 'Client Max' } } }
    expect(parseGraph(g).errors).toEqual([])
    expect(applyParams(parseGraph(g).graph!, { x: 'go' }).graph!.nodes.n.account).toBe('Client Max')
  })

  it('rejects an empty account, or one on a codex node', () => {
    expect(parseGraph({ name: 'a', nodes: { n: { agent: 'claude', brief: 'b', account: '' } } }).errors.join()).toMatch(/account/)
    expect(parseGraph({ name: 'a', nodes: { n: { agent: 'codex', brief: 'b', account: 'X' } } }).errors.join()).toMatch(/claude node/)
  })
})
