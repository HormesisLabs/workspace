export const GRAPH_TEMPLATES = [
  { id: 'code-review', name: 'Code → Review', description: 'Codex implements; Claude independently reviews and sends back fixes.',
    producer: 'codex', reviewer: 'claude', brief: 'Implement the task, run the relevant checks, and report changed files and evidence.' },
  { id: 'claude-code-review', name: 'Claude → Codex review', description: 'Claude implements; Codex independently verifies the result.',
    producer: 'claude', reviewer: 'codex', brief: 'Implement the task, run the relevant checks, and report changed files and evidence.' },
  { id: 'investigate-review', name: 'Investigate → Review', description: 'Claude investigates; Codex checks the evidence and proposed solution.',
    producer: 'claude', reviewer: 'codex', brief: 'Investigate the task without implementing changes. Present evidence, options and a recommended solution.' },
  { id: 'tests-review', name: 'Tests → Review', description: 'Codex adds meaningful tests; Claude checks coverage and results.',
    producer: 'codex', reviewer: 'claude', brief: 'Add and run meaningful tests for the task. Report failures accurately; do not change production behavior without authorization.' },
  { id: 'investigate-learn', name: 'Investigate → Verify → Learn', description: 'Investigate, verify evidence, then independently review durable memory updates.', producer: 'claude', reviewer: 'codex', brief: 'Investigate the assignment and report sourced findings.' },
  { id: 'memory-maintenance', name: 'Memory maintenance', description: 'Review stale knowledge and propose sourced corrections or reversible archival.', producer: 'claude', reviewer: 'codex', brief: 'Audit the memory space for stale facts, contradictory records and duplicates. Read the original sources. Propose corrections or reversible archival only; retain evidence and do not summarize summaries.' },
] as const

export function graphFromTemplate(id: string, opts: { name?: string; task?: string } = {}) {
  const template = GRAPH_TEMPLATES.find(t => t.id === id)
  if (!template) throw new Error(`Unknown graph template: ${id}`)
  if (id === 'investigate-learn' || id === 'memory-maintenance') return {
    name: opts.name?.trim() || template.name,
    maxConcurrency: 2,
    params: {
      task: { description: 'Assignment and acceptance criteria', ...(opts.task?.trim() ? { default: opts.task } : {}) },
      spaceId: { description: 'Destination memory space' },
      roleId: { description: 'Context role' },
    },
    nodes: {
      work: { agent: template.producer, ...(id === 'investigate-learn' ? { contextRole: '{{roleId}}' } : {}), brief: `${template.brief} Task: {{task}}. Memory space: {{spaceId}}. Use workspace.memory list to inspect accepted knowledge. Report each durable finding with its title, content, kind, source references and supporting excerpts, tags, and any recordId/baseVersion it supersedes. Include failed approaches worth preserving. Do not modify accepted memories. Ask the user if a decision is needed.` },
      review: { agent: template.reviewer, verifies: 'work', brief: 'Independently verify the findings against original sources and task {{task}}. Reproduce relevant checks. Reject unsupported claims, missing source excerpts, stale versions, and unsafe archival. End with VERDICT: PASS or VERDICT: FAIL — reason.' },
      capture: { agent: 'codex', needs: ['review'], brief: 'Read this run with workspace.graph.status using the runId in your workspace graph identity. For every verified durable finding from work, call workspace.memory action=proposeFromRun with nodeId=work, this runId, spaceId={{spaceId}}, a requestKey combining this capture attemptId and a stable finding key (reuse it on repeated calls within this attempt), explicit baseVersion, title,content,kind,sources,tags,reason (and recordId/archived/expiresAt if applicable). Copy verified findings faithfully; never invent missing evidence. Proposals remain pending. List proposals using params.runId and report IDs plus content and supporting source excerpts. Call workspace.memory sealProposals with this runId,nodeId=capture,proposalIds containing every proposal ID in the batch, and report the returned batch ID. If there is no durable finding, seal an empty list and report that explicitly.' },
      memory_review: { agent: 'claude', verifies: 'capture', brief: 'Read run status to identify the current capture attemptId, then list this run’s batches and proposals with workspace.memory list params.runId. Review only the batch matching that capture attemptId. Check the exact proposed content against original sources, current record versions and the verified work. Review archival consequences and essential-role bindings. Reject any unsupported change. End with VERDICT: PASS or VERDICT: FAIL — reason; PASS means every listed proposal is supported.' },
      accept: { agent: 'codex', needs: ['memory_review'], brief: 'List this run’s proposals with workspace.memory list params.runId. Read run status and select only the sealed batch matching the current capture attemptId. For each pending proposal in that batch call reviewFromRun with this runId,nodeId=capture,proposalId,decision=accept,note containing the concrete supporting source excerpt checked by memory_review. Do not change proposal content. Report accepted IDs. Then call prepareContext with roleId={{roleId}},task={{task}} and report which newly accepted revisions appear. Missing optional records may be a retrieval limitation; do not fabricate recall.' },
    },
  }
  return {
    name: opts.name?.trim() || template.name,
    params: { task: { description: 'Task and acceptance criteria', ...(opts.task?.trim() ? { default: opts.task } : {}) } },
    nodes: {
      work: { agent: template.producer, brief: `${template.brief}\n\nTask:\n{{task}}\n\nIf a decision blocks you, end your turn with a clear question and wait for the user.` },
      review: { agent: template.reviewer, verifies: 'work', maxAttempts: 3,
        brief: 'Independently review the work against the task and acceptance criteria. Inspect the files and test evidence. Do not approve missing evidence. End with VERDICT: PASS or VERDICT: FAIL — reason.\n\nTask:\n{{task}}' },
    },
  }
}
