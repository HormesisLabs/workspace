export interface MemoryBatch { id: string; runId: string; nodeId: string; attemptId: string; proposalIds: string[]; createdAt: number }
export interface MemoryOrigin { runId: string; nodeId: string; attemptId: string; contextSnapshotId?: string; verifiedBy: Array<{ nodeId: string; attemptId: string }> }
export interface MemorySpace { id: string; name: string; description: string; projectId: string | null; createdAt: number }
export interface MemoryRevision {
  version: number; title: string; content: string; kind: 'fact' | 'decision' | 'procedure' | 'preference' | 'lesson' | 'hypothesis';
  sources: string[]; tags: string[]; expiresAt?: number; archived: boolean; at: number; reviewedBy: string; reviewNote: string; proposalId: string;
}
export interface MemoryRecord { id: string; spaceId: string; revisions: MemoryRevision[] }
export interface MemoryProposal {
  origin?: MemoryOrigin; reviewOrigin?: MemoryOrigin; requestKey?: string;
  id: string; spaceId: string; recordId: string; baseVersion: number; author: string; reason: string;
  change: Pick<MemoryRevision, 'title' | 'content' | 'kind' | 'sources' | 'tags' | 'expiresAt' | 'archived'>;
  status: 'pending' | 'accepted' | 'rejected'; createdAt: number; reviewedBy?: string; reviewNote?: string;
}
export interface MemoryRole { id: string; name: string; instructions: string; spaceIds: string[]; essentialIds: string[]; maxChars: number; version: number; lifecycle?: 'active' | 'dormant' | 'retired'; responsibility?: string; owner?: string; rationale?: string }
export interface MemoryRoleRevision { role: MemoryRole; at: number; source: 'save' | 'proposal' | 'legacy'; proposalId?: string; reviewedBy?: string; reviewNote?: string }
export interface MemoryRoleProposal {
  id: string; roleId: string; baseVersion: number; author: string; rationale: string;
  change: Omit<MemoryRole, 'id' | 'version'>; status: 'pending' | 'accepted' | 'rejected'; createdAt: number;
  origin?: MemoryOrigin; reviewOrigin?: MemoryOrigin; reviewedBy?: string; reviewNote?: string; reviewedAt?: number;
}
export interface ContextSnapshot {
  id: string; role: MemoryRole; task: string; text: string; createdAt: number;
  records: Array<{ id: string; spaceId: string; revision: MemoryRevision }>;
  omitted: Array<{ id: string; reason: string }>; runId?: string; nodeId?: string; attempt?: number; attemptId?: string;
}
export interface MemoryCatalog { spaces: MemorySpace[]; records: MemoryRecord[]; proposals: MemoryProposal[]; roles: MemoryRole[]; batches?: MemoryBatch[]; roleRevisions?: MemoryRoleRevision[]; roleProposals?: MemoryRoleProposal[] }
export type MemoryAction = 'list' | 'createSpace' | 'propose' | 'review' | 'saveRole' | 'proposeRoleChange' | 'reviewRoleChange' | 'prepareContext' | 'getContext' | 'proposeFromRun' | 'reviewFromRun' | 'sealProposals' | 'publishUpdate' | 'listUpdates' | 'readUpdates' | 'acknowledgeUpdate'
export interface MemoryRequest { action: MemoryAction; params?: Record<string, unknown> }
