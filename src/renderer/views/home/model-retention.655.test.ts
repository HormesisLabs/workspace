import { describe, expect, it } from 'vitest'
import { freshAgents, freshNode, retainModel, type ModelKeeper } from './model-retention'
import type { HomeMapModel } from '../home-map-model'

// 655: the map keeps its model across a poll that changed only card text; anything else replaces it.
const agent = (over: Record<string, unknown> = {}) => ({ paneId: 'p', sessionId: 's', title: 'A', state: 'working', lastOutputAt: 1, activity: { latest: { toolName: 'Bash' } }, ...over })
const model = (a: Record<string, unknown>, folded: string[] = []) => ({ nodes: [{ id: 'n', kind: 'agent', title: 'A', x: 0, y: 0, agent: a }], links: [], groups: [], ...(folded.length ? { folded: new Set(folded) } : {}) }) as unknown as HomeMapModel

describe('655 model retention', () => {
  it('keeps the model when only card-only fields changed, and the card reads the agent fresh', () => {
    const k: ModelKeeper = {}
    const first = model(agent())
    expect(retainModel(k, first)).toBe(first)
    const a2 = agent({ lastOutputAt: 2, activity: { latest: { toolName: 'Edit' } }, context: { perTurn: 9 } })
    const second = model(a2)
    expect(retainModel(k, second)).toBe(first)
    const n = freshNode(first.nodes[0], freshAgents(second))
    expect(n.agent).toBe(a2)
    expect(n).not.toBe(first.nodes[0])
    expect(freshNode(first.nodes[0], freshAgents(second))).toBe(n) // one copy per (node, agent)
    expect(freshNode(first.nodes[0], freshAgents(first))).toBe(first.nodes[0])
  })

  it('replaces it for any other change: an agent field, a node field, a Set member', () => {
    const k: ModelKeeper = {}
    const base = model(agent(), ['x'])
    retainModel(k, base)
    const state = model(agent({ state: 'idle' }), ['x'])
    expect(retainModel(k, state)).toBe(state)
    const folded = model(agent({ state: 'idle' }), ['x', 'y'])
    expect(retainModel(k, folded)).toBe(folded)
    const moved = { ...folded, nodes: [{ ...folded.nodes[0], x: 5 }] } as HomeMapModel
    expect(retainModel(k, moved)).toBe(moved)
  })

  it('a model it cannot write out (a cycle) is never kept', () => {
    const k: ModelKeeper = {}
    const cyc = () => { const m = model(agent()) as unknown as { self?: unknown }; m.self = m; return m as unknown as HomeMapModel }
    const a = cyc(), b = cyc()
    retainModel(k, a)
    expect(retainModel(k, b)).toBe(b)
  })
})
