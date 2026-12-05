import { memo, useEffect, useRef, useState } from 'react'
import { prettyPath } from '../../../shared/paths'
import { ProviderMark } from './ProviderMark'
import { classifyTranscriptEntry } from '../../../shared/agent-message-entry'

/**
 * Read-only viewer for a Claude conversation .jsonl. Tails the file by
 * polling (1.5s) and renders each entry with a role + content view.
 * Never writes — safe to point at a live subagent without breaking it.
 *
 * Auto-scrolls to bottom when new content arrives, but only if the user
 * was already at the bottom. If they scrolled up to read history, we
 * leave them there.
 */

interface Props {
  sessionId: string
  /** Optional cwd hint to speed up path resolution. */
  cwd?: string
  /** Title shown in the header; defaults to "Claude conversation". */
  title?: string
  /** Optional badge label (e.g., "sub-agent"). */
  badge?: string
  onClose: () => void
}

const POLL_INTERVAL_MS = 1500

type JsonlEntry = Record<string, unknown>

export function ConversationViewer({ sessionId, cwd, title, badge, onClose }: Props) {
  const [path, setPath] = useState<string | null>(null)
  const [resolveError, setResolveError] = useState<string | null>(null)
  const [entries, setEntries] = useState<JsonlEntry[]>([])
  const [size, setSize] = useState(0)
  const scrollRef = useRef<HTMLDivElement>(null)
  const stuckToBottomRef = useRef(true)

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [onClose])

  // Resolve the path once.
  useEffect(() => {
    let cancelled = false
    setPath(null)
    setResolveError(null)
    ;(async () => {
      try {
        const p = await window.workspace.conversation.resolvePath({ sessionId, cwd })
        if (cancelled) return
        if (!p) {
          setResolveError(`No .jsonl found for session ${sessionId.slice(0, 8)}`)
        } else {
          setPath(p)
        }
      } catch (err) {
        if (cancelled) return
        setResolveError(err instanceof Error ? err.message : String(err))
      }
    })()
    return () => {
      cancelled = true
    }
  }, [sessionId, cwd])

  // Poll the file — INCREMENTAL reads only. First tick passes
  // sinceBytes=0 and parses the whole file. Subsequent ticks pass the
  // previous sizeBytes and we only parse the delta — O(N) per poll
  // becomes O(Δ). For a 4 MB conversation appending a few KB/sec, the
  // per-tick cost drops from ~5 MB of parse work to a few KB.
  //
  // We also slow the poll dramatically when the document is hidden
  // (user switched apps) — no point spinning at 1.5s when nothing's
  // visible.
  const sizeRef = useRef(0)
  // Cap initial render to last N entries — mounting 3000+ JSX rows in
  // one batch freezes the renderer. "Show earlier" expands by 500 each
  // click. We always render the most recent entries (the tail is what
  // users care about).
  const VISIBLE_CAP_INITIAL = 200
  const [visibleCap, setVisibleCap] = useState(VISIBLE_CAP_INITIAL)
  useEffect(() => {
    sizeRef.current = size
  }, [size])

  useEffect(() => {
    if (!path) return
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | null = null

    async function tick() {
      try {
        const snap = await window.workspace.conversation.read(path!, sizeRef.current)
        if (cancelled || !snap) return
        // Truncation / rewrite → replace everything.
        if (snap.truncated) {
          const fresh: JsonlEntry[] = []
          for (const line of snap.lines) {
            try {
              fresh.push(JSON.parse(line) as JsonlEntry)
            } catch {
              /* skip malformed */
            }
          }
          setEntries(fresh)
          setSize(snap.sizeBytes)
        } else if (snap.lines.length > 0) {
          // Append-only: parse just the delta + concat onto existing.
          const appended: JsonlEntry[] = []
          for (const line of snap.lines) {
            try {
              appended.push(JSON.parse(line) as JsonlEntry)
            } catch {
              /* skip malformed */
            }
          }
          if (appended.length > 0) {
            setEntries((curr) => [...curr, ...appended])
          }
          setSize(snap.sizeBytes)
        } else if (snap.sizeBytes !== sizeRef.current) {
          // File grew but every appended line was empty/malformed.
          setSize(snap.sizeBytes)
        }
      } catch {
        // ignore single-tick failures
      } finally {
        if (!cancelled) {
          // Slow the cadence when the workspace window is hidden.
          const next = document.visibilityState === 'visible'
            ? POLL_INTERVAL_MS
            : POLL_INTERVAL_MS * 5
          timer = setTimeout(tick, next)
        }
      }
    }
    tick()
    return () => {
      cancelled = true
      if (timer) clearTimeout(timer)
    }
  }, [path])

  // Track whether user is scrolled to bottom; if so, keep them there on new content.
  function handleScroll() {
    const el = scrollRef.current
    if (!el) return
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 32
    stuckToBottomRef.current = atBottom
  }

  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    if (stuckToBottomRef.current) el.scrollTop = el.scrollHeight
  }, [entries])

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="w-[min(820px,92vw)] h-[min(640px,80vh)] flex flex-col bg-[rgb(var(--bg-panel))] border border-[rgb(var(--border-strong))] rounded-lg shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="px-4 py-2.5 border-b border-[rgb(var(--border))] flex items-center justify-between gap-3">
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="text-xs font-semibold text-[rgb(var(--fg))] truncate">
                {/* 196: this viewer reads Claude's projects/<session>.jsonl only (conversation-tail), so the source is Claude. */}
                <ProviderMark provider="claude" className="pm-gap" />
                {title ?? 'Claude conversation'}
              </h2>
              {badge && (
                <span className="text-[9px] uppercase tracking-wider px-1.5 py-0.5 rounded bg-[rgb(var(--bg-elev))] text-[rgb(var(--fg-muted))]">
                  {badge}
                </span>
              )}
              <span className="text-[9px] text-[rgb(var(--fg-faint))]">read-only</span>
            </div>
            {path && (
              <div className="text-[9px] text-[rgb(var(--fg-faint))] font-mono truncate mt-0.5">
                {prettyPath(path)}
              </div>
            )}
          </div>
          <button
            onClick={onClose}
            className="flex-shrink-0 w-5 h-5 flex items-center justify-center rounded text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--fg))] hover:bg-[rgb(var(--bg-elev))] transition-colors"
            title="Close (Esc)"
          >
            <svg width="10" height="10" viewBox="0 0 8 8" fill="none">
              <path d="M1 1L7 7M7 1L1 7" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
            </svg>
          </button>
        </header>

        <div
          ref={scrollRef}
          onScroll={handleScroll}
          className="flex-1 min-h-0 overflow-y-auto px-3 py-2 space-y-2"
        >
          {resolveError ? (
            <div className="text-xs text-[rgb(var(--err))] text-center py-6">{resolveError}</div>
          ) : !path ? (
            <div className="text-xs text-[rgb(var(--fg-faint))] text-center py-6">
              Locating conversation…
            </div>
          ) : entries.length === 0 ? (
            <div className="text-xs text-[rgb(var(--fg-faint))] text-center py-6">
              Waiting for content…
            </div>
          ) : (
            <>
              {/* Render only the most recent VISIBLE_CAP entries by
                  default. For a 3000-turn conversation, mounting every
                  row up-front freezes the renderer for seconds. The
                  user almost always cares about the tail; older history
                  is one click away. */}
              {entries.length > visibleCap && (
                <div className="flex items-center justify-center py-2">
                  <button
                    onClick={() => setVisibleCap((v) => v + 500)}
                    className="text-[10px] px-3 py-1 rounded border border-[rgb(var(--border))] text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--fg))] hover:bg-[rgb(var(--bg-elev))] transition-colors"
                  >
                    Show {Math.min(500, entries.length - visibleCap)} earlier turn
                    {entries.length - visibleCap === 1 ? '' : 's'} (of {entries.length - visibleCap})
                  </button>
                </div>
              )}
              {entries
                .slice(Math.max(0, entries.length - visibleCap))
                .map((e, i) => {
                  const absoluteIndex = Math.max(0, entries.length - visibleCap) + i
                  return <EntryRow key={absoluteIndex} entry={e} />
                })}
            </>
          )}
        </div>
      </div>
    </div>
  )
}

// ── Entry rendering ─────────────────────────────────────────────────

interface ParsedEntry {
  /** 277: `agent` = another agent's message handed over by a hook — shown as from that agent, never as the user. */
  kind: 'user' | 'assistant' | 'tool_result' | 'system' | 'other' | 'agent'
  /** `agent`: who it is from (Workspace's label). */
  from?: string
  role?: string
  text?: string
  toolUses?: Array<{ name: string; inputPreview: string }>
  raw: JsonlEntry
}

export function parseEntry(entry: JsonlEntry): ParsedEntry {
  const hooked = classifyTranscriptEntry(entry)
  if (hooked?.kind === 'system') return { kind: 'system', raw: entry }
  if (hooked?.kind === 'agent-messages') {
    const many = hooked.messages.length > 1
    if (hooked.messages.every(m => m.origin === 'founder')) return { kind: 'user', role: 'user', text: hooked.messages.map(m => m.body).join('\n\n'), raw: entry }
    return {
      kind: 'agent',
      from: many ? `${hooked.messages.length} ${hooked.messages.some(m => m.origin === 'founder') ? 'messages' : 'agents'}` : hooked.messages[0].label,
      text: hooked.messages.map((m) => (many ? `${m.label}: ${m.body}` : m.body)).join('\n\n'),
      raw: entry,
    }
  }
  const type = String((entry.type as string) ?? '')
  const message = entry.message as { role?: string; content?: unknown } | undefined

  if (type === 'user' || message?.role === 'user') {
    // user can be a plain string or an array containing tool_result blocks.
    const content = message?.content
    if (typeof content === 'string') {
      return { kind: 'user', role: 'user', text: content, raw: entry }
    }
    if (Array.isArray(content)) {
      // Tool-result message
      const result = content.find(
        (c) => typeof c === 'object' && c !== null && (c as { type?: string }).type === 'tool_result',
      ) as { content?: unknown } | undefined
      if (result) {
        const text =
          typeof result.content === 'string'
            ? result.content
            : JSON.stringify(result.content)
        return { kind: 'tool_result', text, raw: entry }
      }
      return { kind: 'user', role: 'user', text: JSON.stringify(content), raw: entry }
    }
    return { kind: 'user', role: 'user', text: '(empty)', raw: entry }
  }

  if (type === 'assistant' || message?.role === 'assistant') {
    const content = message?.content
    if (typeof content === 'string') {
      return { kind: 'assistant', role: 'assistant', text: content, raw: entry }
    }
    if (Array.isArray(content)) {
      const text = (content as Array<{ type?: string; text?: string }>)
        .filter((c) => c.type === 'text' && typeof c.text === 'string')
        .map((c) => c.text)
        .join('\n')
      const toolUses = (content as Array<{ type?: string; name?: string; input?: unknown }>)
        .filter((c) => c.type === 'tool_use')
        .map((c) => ({
          name: c.name ?? '?',
          inputPreview: previewInput(c.input),
        }))
      return { kind: 'assistant', role: 'assistant', text, toolUses, raw: entry }
    }
    return { kind: 'assistant', role: 'assistant', text: '(empty)', raw: entry }
  }

  if (type === 'system' || type === 'permission-mode' || type === 'file-history-snapshot') {
    return { kind: 'system', raw: entry }
  }

  return { kind: 'other', raw: entry }
}

function previewInput(input: unknown): string {
  if (!input || typeof input !== 'object') return ''
  const s = JSON.stringify(input)
  return s.length > 120 ? s.slice(0, 120) + '…' : s
}

// Memoized — every poll appends entries; React would otherwise re-mount
// the entire list because the array reference changes. With memo +
// stable absolute-index keys, only the new tail entries reconcile.
const EntryRow = memo(function EntryRow({ entry }: { entry: JsonlEntry }) {
  const p = parseEntry(entry)

  if (p.kind === 'system') return null // hide system noise for now

  const rolePillStyle =
    p.kind === 'user'
      ? 'bg-[rgb(var(--bg-elev))] text-[rgb(var(--fg-muted))]'
      : p.kind === 'assistant'
        ? 'bg-[rgb(var(--accent))]/15 text-[rgb(var(--accent))]'
        : p.kind === 'tool_result'
          ? 'bg-[rgb(var(--bg-elev))] text-[rgb(var(--fg-faint))]'
          : p.kind === 'agent'
            ? 'bg-[rgb(var(--accent))]/10 text-[rgb(var(--fg-muted))] normal-case tracking-normal'
            : 'bg-[rgb(var(--bg-elev))] text-[rgb(var(--fg-faint))]'

  const roleLabel =
    p.kind === 'tool_result' ? 'tool ←' : p.kind === 'agent' ? `✉ from ${p.from}` : p.kind === 'other' ? entry.type ?? '?' : p.kind

  return (
    <div className="rounded border border-[rgb(var(--border))] bg-[rgb(var(--bg))]/40 p-2 text-[11px] leading-relaxed">
      <div className="flex items-center gap-1.5 mb-1">
        <span className={`text-[9px] uppercase tracking-wider px-1.5 py-0.5 rounded font-semibold ${rolePillStyle}`}>
          {String(roleLabel)}
        </span>
      </div>
      {p.text && (
        <pre className="whitespace-pre-wrap break-words text-[rgb(var(--fg))] font-sans">
          {p.kind === 'tool_result' && p.text.length > 800 ? p.text.slice(0, 800) + '…' : p.text}
        </pre>
      )}
      {p.toolUses && p.toolUses.length > 0 && (
        <div className="mt-1.5 space-y-0.5">
          {p.toolUses.map((t, i) => (
            <div key={i} className="text-[10px] font-mono text-[rgb(var(--fg-muted))]">
              <span className="text-[rgb(var(--accent))]">→ {t.name}</span>{' '}
              <span className="opacity-70">{t.inputPreview}</span>
            </div>
          ))}
        </div>
      )}
      {p.kind === 'other' && (
        <pre className="text-[9px] font-mono text-[rgb(var(--fg-faint))] whitespace-pre-wrap break-words">
          {JSON.stringify(entry, null, 0).slice(0, 200)}
        </pre>
      )}
    </div>
  )
})
