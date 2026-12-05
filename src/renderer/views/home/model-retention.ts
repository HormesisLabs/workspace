/**
 * 655: the map's model stays the same object across an agent poll that changed only what a card shows as text.
 *
 * Every 2 s poll with a working fleet changes a few agents' tool step and output clock. The map rebuilt its model on each
 * one, and everything keyed on the model's identity ran again: Arrange's reconcile, the LOD scene, every container,
 * header and hit box, the obstacles and wire routes (~10 ms of the poll's render at the founder's shape, the rest of
 * 650's cost 2). None of them reads those fields.
 *
 * `CARD_ONLY_FIELDS` are the agent fields only the card pass and the selected card's action row read (the status line's
 * tool and "since", the stall ring, the heartbeat, the context chip). The model the layout uses is kept while every other
 * value in it is unchanged (`modelSignature`); the card pass reads each agent fresh (`freshNode`).
 *
 * The contract, and the one way this can go wrong: a field in `CARD_ONLY_FIELDS` must never be read off a model node
 * outside the card pass and the action row (`HomeActivityMap.tsx`, where both call `freshNode`). The model-level reads
 * of these fields (the card's height variant reads `activity.compaction`) land in the model as their result, which the
 * signature does cover.
 */
import type { HomeMapModel, HomeMapNode } from '../home-map-model'

export const CARD_ONLY_FIELDS: ReadonlySet<string> = new Set(['activity', 'lastOutputAt', 'context'])

const agentSigs = new WeakMap<object, string>()
/** An agent's JSON without its card-only fields, once per agent object (the poll keeps unchanged rows' objects). */
function agentSignature(agent: object): string {
  let s = agentSigs.get(agent)
  if (s === undefined) {
    s = JSON.stringify(agent, function (this: unknown, key, value) {
      if (this === agent && CARD_ONLY_FIELDS.has(key)) return undefined
      return plain(value)
    })
    agentSigs.set(agent, s)
  }
  return s
}

function plain(value: unknown): unknown {
  if (typeof value === 'function') return undefined
  if (value instanceof Set) return { '\u0000set': [...value] }
  if (value instanceof Map) return { '\u0000map': [...value] }
  return value
}

/** Every value in the model, with each node's agent as its signature without the card-only fields. Null when the model
 *  cannot be written out (a cycle): then it is never kept. */
export function modelSignature(model: HomeMapModel): string | null {
  try {
    return JSON.stringify(model, (key, value) => key === 'agent' && value && typeof value === 'object' ? agentSignature(value) : plain(value))
  } catch {
    return null
  }
}

export interface ModelKeeper { model?: HomeMapModel; sig?: string | null }

/** Models kept and models replaced, across every map (tests and rigs read it). */
export const modelRetentionStats = { kept: 0, replaced: 0, onReplace: undefined as undefined | ((before: string | null | undefined, after: string | null) => void) }

/** `fresh` itself, or the kept model when `fresh` differs from it only in card-only fields. */
export function retainModel(keeper: ModelKeeper, fresh: HomeMapModel): HomeMapModel {
  if (keeper.model === fresh) return fresh
  const sig = modelSignature(fresh)
  if (sig !== null && keeper.model && keeper.sig === sig) { modelRetentionStats.kept++; return keeper.model }
  modelRetentionStats.replaced++
  modelRetentionStats.onReplace?.(keeper.sig, sig)
  keeper.model = fresh
  keeper.sig = sig
  return fresh
}

/** The agents of the model just built, by node id: what a card reads its card-only fields from. */
export function freshAgents(model: HomeMapModel): ReadonlyMap<string, NonNullable<HomeMapNode['agent']>> {
  const out = new Map<string, NonNullable<HomeMapNode['agent']>>()
  for (const n of model.nodes) if (n.agent) out.set(n.id, n.agent)
  return out
}

const freshened = new WeakMap<HomeMapNode, { agent: NonNullable<HomeMapNode['agent']>; node: HomeMapNode }>()
/** The node with its agent as the poll has it now: the same node when it already is, else one copy per (node, agent),
 *  so a card's signature (`dataSignature`, cached per node object) is computed once per change. */
export function freshNode<N extends HomeMapNode>(n: N, fresh: ReadonlyMap<string, NonNullable<HomeMapNode['agent']>>): N {
  const agent = n.agent ? fresh.get(n.id) : undefined
  if (!agent || agent === n.agent) return n
  const hit = freshened.get(n)
  if (hit?.agent === agent) return hit.node as N
  const node = { ...n, agent } as N
  freshened.set(n, { agent, node })
  return node
}
