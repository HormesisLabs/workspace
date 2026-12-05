import { readFile, readdir, stat } from 'fs/promises'
import { dirname, join } from 'path'
import { getLogger } from './logger'
import { resolveConversationPath } from './conversation-tail'

/**
 * Read-only reader for the IN-PROCESS subagents a Claude agent spawns via its
 * Agent/Task tool. Unlike sibling terminal panes, these have no PTY — they run
 * inside one Claude process, and Claude Code records each on disk:
 *
 *   ~/.claude/projects/<slug>/<sessionId>/subagents/
 *       agent-<agentId>.jsonl        # the subagent's full trajectory
 *       agent-<agentId>.meta.json    # { agentType, description, toolUseId, spawnDepth }
 *
 * Status ("running" vs "done") is derived from the subagent's OWN trajectory,
 * NOT from the parent transcript. The parent only records the spawning
 * `tool_use` and a matching `tool_result` — but when the workspace launches
 * agents ASYNCHRONOUSLY, that tool_result is an immediate "launched
 * successfully" ack, so it would mark a subagent done the instant it started.
 * Instead we look at the last message in the subagent's jsonl: a finished
 * subagent ends on an assistant turn with stop_reason 'end_turn'/'stop_sequence'
 * (it chose to stop calling tools); a running one's last entry is mid-loop (a
 * tool_use it just emitted, or a tool_result it's about to act on).
 *
 * Everything here degrades to an empty/partial tree on any parse or fs error —
 * the transcript format is undocumented and varies by Claude Code version, so
 * we never throw.
 */

const logger = getLogger('subagent-tree')

import type { SubagentNode, SubagentTree } from '../../shared/subagent-tree'
export type { SubagentNode, SubagentTree } from '../../shared/subagent-tree'

interface SubagentMeta {
  agentType?: string
  description?: string
  toolUseId?: string
  spawnDepth?: number
}

const MAX_TRAJECTORY_READ = 8 * 1024 * 1024 // 8 MB guard — don't parse huge files per poll
const STALE_MS = 15_000 // no writes for this long → treat a too-big file as done

/**
 * Inspect a subagent's trajectory jsonl to derive its message count and
 * running/done status. Status comes from the LAST real message: an assistant
 * turn that stopped without calling a tool (stop_reason 'end_turn' /
 * 'stop_sequence') means the subagent finished; anything else (a tool_use it
 * just emitted, a tool_result it's about to consume) means it's still working.
 * For files too large to parse each poll, fall back to mtime staleness.
 */
async function inspectTrajectory(
  filePath: string,
  sizeBytes: number,
  mtimeMs: number,
): Promise<{ messageCount: number | null; status: 'running' | 'done' }> {
  if (sizeBytes > MAX_TRAJECTORY_READ) {
    return { messageCount: null, status: Date.now() - mtimeMs > STALE_MS ? 'done' : 'running' }
  }
  let raw: string
  try {
    raw = await readFile(filePath, 'utf8')
  } catch {
    // File not written yet (meta lands first) → just spawned, still running.
    return { messageCount: null, status: 'running' }
  }
  const lines = raw.split('\n').filter((l) => l.length > 0)
  let status: 'running' | 'done' = 'running'
  // Walk from the end to the last assistant/user message, skipping trailing
  // meta/snapshot lines.
  for (let i = lines.length - 1; i >= 0; i--) {
    let obj: { type?: string; message?: { stop_reason?: string } }
    try {
      obj = JSON.parse(lines[i])
    } catch {
      continue
    }
    if (obj?.type === 'assistant') {
      const sr = obj.message?.stop_reason
      status = sr === 'end_turn' || sr === 'stop_sequence' ? 'done' : 'running'
      break
    }
    if (obj?.type === 'user') {
      status = 'running'
      break
    }
  }
  return { messageCount: lines.length, status }
}

/**
 * Build the subagent tree for a Claude pane's conversation. `sessionId` is the
 * leaf's `claudeSessionId`; `cwd` (optional) speeds up path resolution but the
 * folder scan finds it either way. Returns `{ subagents: [] }` when the agent
 * has spawned nothing (or the session/dir can't be resolved).
 */
export async function readSubagentTree(params: {
  sessionId: string
  cwd?: string
}): Promise<SubagentTree> {
  const empty: SubagentTree = { sessionId: params.sessionId, subagents: [] }
  if (!params.sessionId) return empty

  const parentPath = await resolveConversationPath(params)
  if (!parentPath) return empty

  const subDir = join(dirname(parentPath), params.sessionId, 'subagents')

  let entries: string[]
  try {
    entries = await readdir(subDir)
  } catch {
    // No subagents dir → the agent hasn't spawned any. Not an error.
    return empty
  }

  const metaFiles = entries.filter((f) => f.startsWith('agent-') && f.endsWith('.meta.json'))
  const nodes: SubagentNode[] = []

  for (const metaFile of metaFiles) {
    const agentId = metaFile.slice('agent-'.length, -'.meta.json'.length)
    const metaPath = join(subDir, metaFile)
    const filePath = join(subDir, `agent-${agentId}.jsonl`)
    try {
      const meta = JSON.parse(await readFile(metaPath, 'utf8')) as SubagentMeta
      let lastActivityMs = 0
      let messageCount: number | null = null
      let status: 'running' | 'done' = 'running'
      try {
        const st = await stat(filePath)
        lastActivityMs = st.mtimeMs
        const traj = await inspectTrajectory(filePath, st.size, st.mtimeMs)
        messageCount = traj.messageCount
        status = traj.status
      } catch {
        // Trajectory file missing (meta written first) — just-spawned, running.
      }
      nodes.push({
        agentId,
        label: meta.agentType || 'agent',
        description: meta.description || '',
        spawnDepth: typeof meta.spawnDepth === 'number' ? meta.spawnDepth : 1,
        status,
        messageCount,
        lastActivityMs,
        filePath,
        children: [],
      })
    } catch (err) {
      logger.debug(`skipping unreadable subagent meta ${metaFile}: ${err}`)
    }
  }

  // Running first, then most-recently-active — the live work floats to the top.
  nodes.sort((a, b) => {
    if (a.status !== b.status) return a.status === 'running' ? -1 : 1
    return b.lastActivityMs - a.lastActivityMs
  })

  return { sessionId: params.sessionId, subagents: nodes }
}
