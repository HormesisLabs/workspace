import { app } from 'electron'
import { join } from 'node:path'
import { MemoryStore } from './store'
import { ContextDeliveryStore, type ContextDeliveryAction } from './context-delivery'
import { dependsOn, verifiedOrigin, type MemoryRun } from './graph-provenance'
import type { MemoryRequest } from '../../../shared/memory'
let store: MemoryStore | undefined
let deliveryStore: ContextDeliveryStore | undefined
const contextDelivery = () => deliveryStore ??= new ContextDeliveryStore(join(app.getPath('userData'), 'memory', 'context-updates.json'))
/** Main-only: prune a producer's own context records (see ContextDeliveryStore.pruneUpdates). Not reachable through memoryRequest. */
export function pruneContextUpdates(author: string, select: Parameters<ContextDeliveryStore['pruneUpdates']>[1]): Promise<number> {
  return contextDelivery().pruneUpdates(author, select)
}
/** Main-only: read a producer's own context records (see ContextDeliveryStore.listByAuthor). Not reachable through memoryRequest. */
export function listContextUpdatesByAuthor(author: string): Promise<Awaited<ReturnType<ContextDeliveryStore['listByAuthor']>>> {
  return contextDelivery().listByAuthor(author)
}
/** 434f, main-only: a producer acknowledges its own settled records (see ContextDeliveryStore.acknowledgeOwn). Not reachable through memoryRequest. */
export function acknowledgeOwnContextUpdates(author: string, select: Parameters<ContextDeliveryStore['acknowledgeOwn']>[1]): Promise<number> {
  return contextDelivery().acknowledgeOwn(author, select)
}
/** 434, main-only: the context inbox's delivery bookkeeping (`update-delivery.ts`). Not reachable through memoryRequest. */
export function contextUpdateDelivery(): Pick<ContextDeliveryStore, 'annotate' | 'markDelivered' | 'listAvailable' | 'claimDelivery' | 'claimResend' | 'settleClaim' | 'claimNotice' | 'archiveSettled'> {
  const s = contextDelivery()
  return {
    annotate: (id, note) => s.annotate(id, note), markDelivered: (id, at) => s.markDelivered(id, at), listAvailable: () => s.listAvailable(),
    claimDelivery: (id, token, by) => s.claimDelivery(id, token, by), settleClaim: (id, token, interactionId) => s.settleClaim(id, token, interactionId),
    claimNotice: (id, at) => s.claimNotice(id, at), claimResend: (id, dead, token) => s.claimResend(id, dead, token),
    archiveSettled: (now, batch) => s.archiveSettled(now, batch), // 509 item 9
  }
}
export async function memoryRequest(request: MemoryRequest): Promise<any> {
  if (['publishUpdate', 'listUpdates', 'readUpdates', 'acknowledgeUpdate'].includes(request.action)) {
    return contextDelivery().request({ action: request.action as ContextDeliveryAction, params: request.params })
  }
  store ??= new MemoryStore(join(app.getPath('userData'), 'memory', 'store.json'))
  if (request.action === 'proposeFromRun' || request.action === 'reviewFromRun' || request.action === 'sealProposals') {
    const p = request.params ?? {}
    if (typeof p.runId !== 'string' || typeof p.nodeId !== 'string') throw new Error('runId and nodeId are required')
    const { getRunStatus, restoreRunHistory } = await import('../agent-graph/runner')
    if (!getRunStatus(p.runId)) await restoreRunHistory()
    if (request.action === 'sealProposals') {
      const run = getRunStatus(p.runId) as MemoryRun | null
      const node = run?.nodes[p.nodeId]
      if (!run || run.interrupted || node?.state !== 'running' || !node.attemptId) throw new Error('Seal proposals from a running capture attempt')
      return store.request(request, { runId: p.runId, nodeId: p.nodeId, attemptId: node.attemptId, verifiedBy: [] }, () => {
        const current = getRunStatus(p.runId as string) as MemoryRun | null
        if (!current || current.interrupted || current.nodes[p.nodeId as string]?.state !== 'running' || current.nodes[p.nodeId as string]?.attemptId !== node.attemptId) throw new Error('Capture attempt changed')
      })
    }
    const origin = verifiedOrigin(getRunStatus(p.runId) as MemoryRun | null, p.nodeId)
    const validate = () => { if (JSON.stringify(verifiedOrigin(getRunStatus(p.runId as string) as MemoryRun | null, p.nodeId as string)) !== JSON.stringify(origin)) throw new Error('Graph attempt changed during memory update') }
    if (request.action === 'proposeFromRun') return store.request({ action: 'propose', params: { ...p, author: `graph:${origin.runId}:${origin.nodeId}:${origin.attemptId}` } }, origin, validate)
    const catalog = await store.request({ action: 'list' })
    const proposal = catalog.proposals.find((item: { id: string }) => item.id === p.proposalId)
    if (!proposal?.origin || proposal.origin.runId !== origin.runId) throw new Error('Review must belong to the proposal run')
    if (!catalog.batches?.some((batch: { runId: string; nodeId: string; attemptId: string; proposalIds: string[] }) => batch.runId === origin.runId && batch.nodeId === origin.nodeId && batch.attemptId === origin.attemptId && batch.proposalIds.includes(proposal.id))) throw new Error('Proposal was not in the sealed review batch')
    const run = getRunStatus(p.runId) as MemoryRun
    // The review target must be a distinct node downstream of the original
    // finding; a coordinator cannot reuse the producer's own acceptance.
    if (origin.nodeId === proposal.origin.nodeId || origin.verifiedBy.some(v => proposal.origin!.verifiedBy.some((prior: { nodeId: string }) => prior.nodeId === v.nodeId))) throw new Error('Memory needs a separate review stage')
    if (!dependsOn(run, origin.nodeId, proposal.origin.nodeId)) throw new Error('Memory review must depend on the source node')
    verifiedOrigin(run, proposal.origin.nodeId)
    if (!run.nodes[proposal.origin.nodeId] || run.nodes[proposal.origin.nodeId].attemptId !== proposal.origin.attemptId) throw new Error('Proposal refers to an outdated attempt')
    return store.request({ action: 'review', params: { ...p, reviewer: `graph:${origin.runId}:${origin.verifiedBy.map(v => v.nodeId + ':' + v.attemptId).join(',')}` } }, origin, () => {
      validate()
      if (JSON.stringify(verifiedOrigin(getRunStatus(p.runId as string) as MemoryRun | null, proposal.origin.nodeId)) !== JSON.stringify(proposal.origin)) throw new Error('Source verification changed')
    })
  }
  return store.request(request)
}
