export interface SubagentNode {
  /** The `<agentId>` from `agent-<agentId>.jsonl` — stable per subagent. */
  agentId: string
  /** Display label — the subagent type, e.g. 'Explore', 'Plan', 'general'. */
  label: string
  /** One-line task description passed to the Agent tool. */
  description: string
  /** 1 = spawned by the main agent; >1 = spawned by another subagent. */
  spawnDepth: number
  /** 'running' until the parent transcript shows the matching tool_result. */
  status: 'running' | 'done'
  /** Lines in the subagent's trajectory jsonl (rough progress), or null if
   *  it couldn't be counted. */
  messageCount: number | null
  /** File mtime of the trajectory jsonl — last time the subagent wrote. */
  lastActivityMs: number
  /** Absolute path to the subagent's trajectory jsonl (for drill-down). */
  filePath: string
  /** Nested subagents (populated in a later slice; [] for now). */
  children: SubagentNode[]
}

export interface SubagentTree {
  sessionId: string
  subagents: SubagentNode[]
}

