import { createHash } from 'node:crypto'
import { open, readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** Both the hook and guardian review use this normalization. Never inspect JS
 * inside functions.exec, infer identities from output, or guess an argv join. */
export function codexActionIdentity(tool: string, input: Record<string, unknown>, cwd: string): string | undefined {
  // 0.156.0 hook names use sanitized MCP namespace/tool components. Keep
  // the full canonical name; catalog hash suffixes/aliases that cannot be
  // reconstructed remain unmatched, never fuzzy-matched to another tool.
  let mcpTool: string | undefined
  let args: unknown
  if (tool === 'mcp_tool_call' && typeof input.server === 'string' && typeof input.tool_name === 'string') {
    const sanitize = (value: string) => [...value].map(c => /^[a-zA-Z0-9_]$/.test(c) ? c : '_').join('') || '_'
    mcpTool = `mcp__${sanitize(input.server).replace(/_+$/, '')}__${sanitize(input.tool_name).replace(/^_+/, '')}`
    args = input.arguments ?? {}
  } else if (/^mcp__[a-zA-Z0-9_]+__[a-zA-Z0-9_]+$/.test(tool)) {
    mcpTool = tool
    args = input
  }
  if (mcpTool) {
    const stable = (value: unknown): unknown => Array.isArray(value) ? value.map(stable) :
      value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([k,v]) => [k,stable(v)])) : value
    return JSON.stringify({ mcpTool, arguments: stable(args) })
  }
  if (!['Bash', 'exec_command', 'functions.exec_command', 'shell', 'shell_command'].includes(tool)) return
  let command = input.command ?? input.cmd
  if (Array.isArray(command)) {
    if (command.length !== 3 || typeof command[0] !== 'string' ||
      !/(^|[/\\])(zsh|bash|sh)$/.test(command[0]) || !['-c', '-lc'].includes(String(command[1]))) return
    command = command[2]
  }
  const dirValue = input.cwd ?? input.workdir ?? cwd
  if (typeof command !== 'string' || !command || typeof dirValue !== 'string' || !dirValue) return
  let dir = dirValue
  if (dir.startsWith('file:///')) {
    try { dir = decodeURIComponent(dir.slice(7)) } catch { return }
  }
  return JSON.stringify({ command, cwd: dir.replace(/\\/g, '/').replace(/\/$/, '') })
}
export function codexActionKey(tool: string, input: Record<string, unknown>, cwd: string): string | undefined {
  const identity = codexActionIdentity(tool, input, cwd)
  return identity ? createHash('sha256').update(identity).digest('hex') : undefined
}

export interface GuardianReview {
  id: string
  parentSessionId: string
  rootTurnId: string
  actionKey: string
  requestedAt: number
  completedAt: number
  outcome: 'allow' | 'deny'
}

/** Measured 0.155.1/0.156.0 TUI rollout contracts, not a scan for the word "allow".
 * Parse only the separate JSON action immediately before the native delimiter,
 * only in a metadata-identified guardian child, and only a completed review turn.
 * Unknown versions/shapes, truncation and partial writes fail open. */
export function parseCodexGuardianReviews(text: string): GuardianReview[] {
  const records = text.split('\n').filter(Boolean).flatMap(line => {
    try { return [JSON.parse(line)] } catch { return [] }
  })
  const meta = records[0]?.type === 'session_meta' ? records[0].payload : undefined
  if (meta?.source?.subagent?.other !== 'guardian' || meta.thread_source !== 'guardian_review' ||
    typeof meta.parent_thread_id !== 'string' || typeof meta.id !== 'string') return []
  const out: GuardianReview[] = []
  let turn: { id: string; root: string; key?: string; at?: number; outcome?: 'allow' | 'deny' } | undefined
  for (const record of records.slice(1)) {
    const p = record.payload
    if (!p) continue
    if (record.type === 'event_msg' && p.type === 'task_started') {
      turn = typeof p.turn_id === 'string'
        ? { id: p.turn_id, root: typeof p.root_turn_id === 'string' ? p.root_turn_id : '' } : undefined
    } else if (turn && record.type === 'turn_context' && p.turn_id === turn.id && typeof p.root_turn_id === 'string') {
      // 0.155.1 supplies root_turn_id here, not in task_started.
      turn.root = p.root_turn_id
    } else if (turn && record.type === 'response_item' && p.type === 'message' && p.role === 'user') {
      turn.key = undefined
      turn.outcome = undefined
      const content = p.content
      if (!Array.isArray(content)) continue
      let end = content.length - 1
      const trailing = content[end]?.text
      if (typeof trailing === 'string' && trailing.trim().startsWith('<guardian_tool_descriptions>') && trailing.trim().endsWith('</guardian_tool_descriptions>')) end--
      if (end < 1 || content[end]?.text !== '>>> APPROVAL REQUEST END\n') continue
      try {
        const action = JSON.parse(content[end - 1].text)
        turn.key = codexActionKey(action.tool, action, action.cwd)
        turn.at = Date.parse(record.timestamp)
        turn.outcome = undefined
      } catch { turn.key = undefined }
    } else if (turn && record.type === 'response_item' && p.type === 'message' && p.role === 'assistant') {
      // Review output is a single JSON message, never user history or reasoning.
      if (!Array.isArray(p.content) || p.content.length !== 1) continue
      try {
        const answer = JSON.parse(p.content[0].text)
        turn.outcome = answer.outcome === 'allow' || answer.outcome === 'deny' ? answer.outcome : undefined
      } catch { turn.outcome = undefined }
    } else if (turn && record.type === 'event_msg' && p.type === 'task_complete' && p.turn_id === turn.id) {
      const completedAt = Date.parse(record.timestamp)
      if (turn.root && turn.key && turn.at && turn.outcome && Number.isFinite(completedAt)) out.push({
        id: `${meta.id}:${turn.id}`, parentSessionId: meta.parent_thread_id, rootTurnId: turn.root,
        actionKey: turn.key, requestedAt: turn.at, completedAt, outcome: turn.outcome,
      })
      turn = undefined
    }
  }
  return out
}

const MAX_BYTES = 8 * 1024 * 1024
const indexes = new Map<string, { until: number; promise: Promise<Map<string, string[]>> }>()
const parsedFiles = new Map<string, { size: number; mtime: number; reviews: GuardianReview[] }>()

async function guardianIndex(baseDir: string): Promise<Map<string, string[]>> {
  const cached = indexes.get(baseDir)
  if (cached && cached.until > Date.now()) return cached.promise
  const promise = (async () => {
    const index = new Map<string, string[]>()
    for (let day = 0; day < 2; day++) {
      const date = new Date(Date.now() - day * 86400000)
      const dir = join(baseDir, String(date.getFullYear()), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0'))
      let names: string[]
      try { names = (await readdir(dir)).filter(n => /^rollout-.*\.jsonl$/.test(n)).sort().reverse().slice(0, 500) } catch { continue }
      for (const name of names) {
        let file
        try {
          const path = join(dir, name)
          file = await open(path, 'r')
          const head = Buffer.alloc(64 * 1024)
          const { bytesRead } = await file.read(head, 0, head.length, 0)
          const first = head.subarray(0, bytesRead).toString('utf8').split('\n')[0]
          const record = JSON.parse(first)
          const meta = record.payload
          if (record.type !== 'session_meta' || typeof meta?.parent_thread_id !== 'string' || meta?.source?.subagent?.other !== 'guardian') continue
          const paths = index.get(meta.parent_thread_id) ?? []
          if (paths.length < 32) paths.push(path)
          index.set(meta.parent_thread_id, paths)
        } catch { /* unrecognized metadata is not decision evidence */ }
        finally { await file?.close() }
      }
    }
    return index
  })()
  if (indexes.size >= 4) indexes.delete(indexes.keys().next().value!)
  indexes.set(baseDir, { until: Date.now() + 10000, promise })
  return promise
}

/** One shared bounded metadata scan per ten seconds, then stat/cached parse of
 * only that parent's guardian files. Reads never touch auth, config or databases.
 * Oversized, missing, malformed and old-session evidence fails open. */
export async function readCodexGuardianReviews(parentSessionId: string, baseDir = join(homedir(), '.codex', 'sessions')): Promise<GuardianReview[]> {
  const index = await guardianIndex(baseDir)
  const result: GuardianReview[] = []
  for (const path of index.get(parentSessionId) ?? []) {
    let file
    try {
      file = await open(path, 'r')
      const stat = await file.stat()
      if (stat.size > MAX_BYTES) continue
      let cached = parsedFiles.get(path)
      if (!cached || cached.size !== stat.size || cached.mtime !== stat.mtimeMs) {
        const buffer = Buffer.alloc(stat.size)
        const read = await file.read(buffer, 0, buffer.length, 0)
        const reviews = parseCodexGuardianReviews(buffer.subarray(0, read.bytesRead).toString('utf8'))
        cached = { size: stat.size, mtime: stat.mtimeMs, reviews }
        if (parsedFiles.size >= 128) parsedFiles.delete(parsedFiles.keys().next().value!)
        parsedFiles.set(path, cached)
      }
      result.push(...cached.reviews)
    } catch { /* unavailable evidence leaves native permission visible */ }
    finally { await file?.close() }
  }
  return result
}
