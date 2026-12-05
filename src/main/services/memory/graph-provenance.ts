import type { MemoryOrigin } from '../../../shared/memory'

export interface MemoryRun {
  runId: string; interrupted?: boolean
  nodes: Record<string, { state: string; attemptId?: string; contextSnapshotId?: string; candidate?: string }>
  edges?: Record<string, string[]>
  verifies: Record<string, string>
}
/** Derive attribution from recorded execution, never from caller-supplied claims. */
export function verifiedOrigin(run: MemoryRun | null, nodeId: string): MemoryOrigin {
  if (!run || run.interrupted) throw new Error('Run is missing or interrupted')
  const node = run.nodes[nodeId]
  if (!node || node.state !== 'passed' || !node.attemptId) throw new Error('Memory requires a passed node with an attempt ID')
  const verifiers = Object.entries(run.verifies).filter(([, target]) => target === nodeId)
  if (!verifiers.length || verifiers.some(([id]) => run.nodes[id]?.state !== 'passed' || !run.nodes[id]?.attemptId)) throw new Error('Memory requires independent passing verification')
  return { runId: run.runId, nodeId, attemptId: node.attemptId, contextSnapshotId: node.contextSnapshotId,
    verifiedBy: verifiers.map(([id]) => ({ nodeId: id, attemptId: run.nodes[id].attemptId! })) }
}

export function dependsOn(run: MemoryRun, nodeId: string, upstream: string, seen = new Set<string>()): boolean {
  if (seen.has(nodeId)) return false
  seen.add(nodeId)
  return (run.edges?.[nodeId] ?? []).some(id => id === upstream || dependsOn(run, id, upstream, seen))
}
