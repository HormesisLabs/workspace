import { useCallback, useEffect, useRef, useState } from 'react'
import { registerView, type ViewPaneProps } from './registry'
import { FEATURES } from '../../shared/feature-flags'
import type { SubagentTree, SubagentNode } from '../../shared/subagent-tree'
import { classifyTranscriptEntry } from '../../shared/agent-message-entry'

/**
 * Read-only viewer for the IN-PROCESS subagents a Claude agent spawns via its
 * Agent/Task tool. These have no terminal — they run inside one Claude process
 * — so this is inspect-only: a live-updating list of what the agent delegated,
 * each with its type, task, running/done status, and rough progress.
 *
 * State shape: `{ sessionId: string; cwd?: string }` — the conversation whose
 * subagents to show (a pane's `claudeSessionId`). Data comes from
 * `window.workspace.subagents.tree`, polled while visible (the .jsonl files
 * grow as subagents work). Nothing here writes — zero impact on the agent.
 */

interface State {
  sessionId?: string
  cwd?: string
}

const POLL_MS = 2000

function relTime(ms: number): string {
  if (!ms) return ''
  const now = Date.now()
  const diff = Math.max(0, now - ms)
  const s = Math.floor(diff / 1000)
  if (s < 5) return 'just now'
  if (s < 60) return `${s}s ago`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m ago`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h}h ago`
  return `${Math.floor(h / 24)}d ago`
}

function SubagentsView({ state, visible }: ViewPaneProps) {
  const s = (state as State | undefined) ?? {}
  const sessionId = s.sessionId
  const cwd = s.cwd
  const [tree, setTree] = useState<SubagentTree | null>(null)
  const [loaded, setLoaded] = useState(false)
  const reqRef = useRef(0)

  const load = useCallback(async () => {
    if (!sessionId) return
    const myReq = ++reqRef.current
    try {
      const result = await window.workspace.subagents.tree({ sessionId, cwd })
      if (myReq !== reqRef.current) return // a newer request superseded us
      setTree(result)
    } catch {
      if (myReq === reqRef.current) setTree({ sessionId, subagents: [] })
    } finally {
      if (myReq === reqRef.current) setLoaded(true)
    }
  }, [sessionId, cwd])

  // Poll while visible — the subagent .jsonl files grow as work happens, and
  // status flips running→done when the parent records the tool_result.
  useEffect(() => {
    if (!visible || !sessionId) return
    void load()
    const id = setInterval(() => void load(), POLL_MS)
    return () => clearInterval(id)
  }, [visible, sessionId, load])

  const subagents = tree?.subagents ?? []
  const runningCount = subagents.filter((n) => n.status === 'running').length

  return (
    <div
      className="w-full h-full flex flex-col select-text"
      style={{ backgroundColor: 'rgb(var(--bg))' }}
    >
      <div className="flex items-center gap-2 px-2.5 py-1.5 border-b border-[rgb(var(--border))]/40">
        <span className="text-[11px] font-medium text-[rgb(var(--fg))]">Subagents</span>
        <span className="text-[10px] text-[rgb(var(--fg-faint))] tabular-nums">
          {subagents.length}
          {runningCount > 0 ? ` · ${runningCount} running` : ''}
        </span>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto">
        {!sessionId ? (
          <Empty>No conversation attached to this view.</Empty>
        ) : loaded && subagents.length === 0 ? (
          <Empty>This agent hasn&apos;t spawned any subagents yet.</Empty>
        ) : (
          <ul className="py-1">
            {subagents.map((node) => (
              <SubagentRow key={node.agentId} node={node} />
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}

function SubagentRow({ node }: { node: SubagentNode }) {
  const running = node.status === 'running'
  const [open, setOpen] = useState(false)
  return (
    <li className="border-b border-[rgb(var(--border))]/25">
      <button
        onClick={() => setOpen((v) => !v)}
        className="w-full text-left px-2.5 py-1.5 flex flex-col gap-0.5 hover:bg-[rgb(var(--bg-elev))]/50 transition-colors"
      >
        <div className="flex items-center gap-1.5">
          <span aria-hidden className="text-[9px] text-[rgb(var(--fg-faint))] w-2 flex-shrink-0">
            {open ? '▾' : '▸'}
          </span>
          <span
            aria-hidden
            className={`inline-block w-1.5 h-1.5 rounded-full flex-shrink-0 ${
              running ? 'bg-[rgb(var(--accent))] animate-pulse' : 'bg-[rgb(var(--fg-faint))]'
            }`}
            title={running ? 'running' : 'done'}
          />
          <span className="text-[11px] font-medium text-[rgb(var(--fg))] truncate">{node.label}</span>
          {node.spawnDepth > 1 && (
            <span className="text-[9px] text-[rgb(var(--fg-faint))]">depth {node.spawnDepth}</span>
          )}
          <span className="ml-auto text-[9px] text-[rgb(var(--fg-faint))] tabular-nums flex-shrink-0">
            {node.messageCount != null ? `${node.messageCount} msg` : ''}
            {node.lastActivityMs ? ` · ${relTime(node.lastActivityMs)}` : ''}
          </span>
        </div>
        {node.description && (
          <div className="text-[10px] text-[rgb(var(--fg-muted))] line-clamp-2 pl-5">
            {node.description}
          </div>
        )}
      </button>
      {open && <TrajectoryPanel filePath={node.filePath} />}
    </li>
  )
}

interface TrajRow {
  /** 277: `agent` = another agent's message handed over by a hook (never the human's turn). */
  role: 'assistant' | 'user' | 'tool' | 'result' | 'agent'
  text: string
}

/** Condense a Claude .jsonl entry into a one-line trajectory row, or null for
 *  entries with nothing worth showing (meta, snapshots, empty content). */
function summarize(o: unknown): TrajRow | null {
  const hooked = classifyTranscriptEntry(o)
  if (hooked?.kind === 'system') return null
  if (hooked?.kind === 'agent-messages') return { role: hooked.messages.every(m => m.origin === 'founder') ? 'user' : 'agent', text: hooked.messages.map((m) => `✉ ${m.label}: ${m.body}`).join(' · ') }
  const obj = o as { type?: string; message?: { content?: unknown } }
  const content = obj?.message?.content
  const blocks = Array.isArray(content) ? (content as Array<Record<string, unknown>>) : null
  if (obj?.type === 'assistant') {
    if (blocks) {
      const text = blocks.find((b) => b.type === 'text' && String(b.text ?? '').trim())
      if (text) return { role: 'assistant', text: String(text.text).trim() }
      const tool = blocks.find((b) => b.type === 'tool_use')
      if (tool) return { role: 'tool', text: `⚙ ${String(tool.name ?? 'tool')}` }
    } else if (typeof content === 'string' && content.trim()) {
      return { role: 'assistant', text: content.trim() }
    }
  }
  if (obj?.type === 'user') {
    if (blocks) {
      if (blocks.some((b) => b.type === 'tool_result')) return { role: 'result', text: '↳ tool result' }
      const text = blocks.find((b) => b.type === 'text' && String(b.text ?? '').trim())
      if (text) return { role: 'user', text: String(text.text).trim() }
    } else if (typeof content === 'string' && content.trim()) {
      return { role: 'user', text: content.trim() }
    }
  }
  return null
}

const ROLE_COLOR: Record<TrajRow['role'], string> = {
  assistant: 'text-[rgb(var(--fg))]',
  user: 'text-[rgb(var(--accent))]',
  tool: 'text-[rgb(var(--fg-muted))]',
  result: 'text-[rgb(var(--fg-faint))]',
  agent: 'text-[rgb(var(--fg-muted))] italic',
}

/** Read-only tail of a subagent's own trajectory jsonl — the last ~40 steps. */
function TrajectoryPanel({ filePath }: { filePath: string }) {
  const [rows, setRows] = useState<TrajRow[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const snap = await window.workspace.conversation.read(filePath)
        if (cancelled) return
        if (!snap) {
          setError('Could not read trajectory.')
          return
        }
        const parsed: TrajRow[] = []
        for (const line of snap.lines) {
          let o: unknown
          try {
            o = JSON.parse(line)
          } catch {
            continue
          }
          const r = summarize(o)
          if (r) parsed.push(r)
        }
        setRows(parsed.slice(-40))
      } catch {
        if (!cancelled) setError('Could not read trajectory.')
      }
    })()
    return () => {
      cancelled = true
    }
  }, [filePath])

  return (
    <div className="px-2.5 pb-2 pl-6 bg-[rgb(var(--bg-elev))]/30">
      {error ? (
        <div className="text-[10px] text-[rgb(var(--fg-faint))] py-1">{error}</div>
      ) : rows === null ? (
        <div className="text-[10px] text-[rgb(var(--fg-faint))] py-1">Loading…</div>
      ) : rows.length === 0 ? (
        <div className="text-[10px] text-[rgb(var(--fg-faint))] py-1">No trajectory yet.</div>
      ) : (
        <ul className="flex flex-col gap-0.5 py-1">
          {rows.map((r, i) => (
            <li key={i} className={`text-[10px] leading-tight line-clamp-2 ${ROLE_COLOR[r.role]}`}>
              {r.text}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function Empty({ children }: { children: React.ReactNode }) {
  return (
    <div className="h-full flex items-center justify-center text-[11px] text-[rgb(var(--fg-faint))] text-center px-4">
      {children}
    </div>
  )
}

// Registration is flag-gated, not just the UI that creates these panes.
// TerminalSplitTree side-effect-imports this module unconditionally, so an
// ungated registerView left the kind live in the registry: a persisted leaf
// (from a build where fleet was on) or an agent-created pane would still mount
// and poll every 2s with the feature "off".
if (FEATURES.fleet) {
  registerView({
    kind: 'subagents',
    displayName: 'Subagents',
    component: SubagentsView,
    initialState: () => ({}),
  })
}
