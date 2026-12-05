import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import { stripAnsi } from '../../lib/ansi-strip'
import { formatTranscript } from '../../lib/transcript-format'

/**
 * Read-only viewer for a pane's full scrollback journal. The journal is the
 * authoritative on-disk record of every byte the PTY emitted, so opening this
 * overlay shows the complete history regardless of:
 *   - xterm's renderer-memory buffer being wiped by a renderer reload (e.g.
 *     after a long macOS sleep/wake cycle).
 *   - Claude's alt-screen TUI overwriting the visible viewport mid-session.
 *   - Any clear/reset escape sequence the in-pane TUI may have issued.
 *
 * Decoupled from the live pane: data is loaded once via `readScrollback`, ANSI
 * escapes are stripped for legibility (we render in a plain `<pre>` rather
 * than a second xterm to keep this lightweight), and the overlay closes on
 * Esc / backdrop click. If the user wants colored fidelity we can later swap
 * the `<pre>` for an xterm instance with the bytes written into it.
 *
 * Search: a find box over the loaded journal text — the in-pane Cmd+F only
 * sees xterm's live buffer (lost on reload / clobbered by alt-screen TUIs),
 * whereas this searches the full persisted history. Case-insensitive, all
 * matches highlighted, Enter / Shift+Enter (and the ↑/↓ buttons) step through
 * them, and the active match scrolls to center.
 */

// Beyond this many hits we stop wrapping each in its own <mark> — tens of
// thousands of highlight spans would jank the overlay. Navigation still works
// over the capped set and the count shows a trailing "+".
const MAX_MATCHES = 5000

/**
 * Build the highlighted body: plain text with each match wrapped in a <mark>,
 * the active one carrying `activeRef` (so it can be scrolled into view) and a
 * stronger tint. With no matches it returns the raw string unchanged, so the
 * common (no-query) path stays a single text node.
 */
function renderHighlighted(
  text: string,
  matches: number[],
  qlen: number,
  active: number,
  activeRef: RefObject<HTMLElement | null>,
): ReactNode {
  if (matches.length === 0 || qlen === 0) return text
  const nodes: ReactNode[] = []
  let cursor = 0
  matches.forEach((start, i) => {
    if (start > cursor) nodes.push(text.slice(cursor, start))
    const end = start + qlen
    const isActive = i === active
    nodes.push(
      <mark
        key={i}
        ref={isActive ? activeRef : undefined}
        className={
          isActive
            ? 'rounded-sm bg-[rgb(var(--accent))] text-[rgb(var(--bg))]'
            : 'rounded-sm bg-[rgb(var(--accent))]/30 text-inherit'
        }
      >
        {text.slice(start, end)}
      </mark>,
    )
    cursor = end
  })
  if (cursor < text.length) nodes.push(text.slice(cursor))
  return nodes
}

/** Case-insensitive scan for every start offset of `query` in `text`.
 *  Exported for unit testing. */
export function findMatches(text: string, query: string): number[] {
  if (!query) return []
  const hay = text.toLowerCase()
  const needle = query.toLowerCase()
  const out: number[] = []
  let from = 0
  for (;;) {
    const at = hay.indexOf(needle, from)
    if (at < 0 || out.length >= MAX_MATCHES) break
    out.push(at)
    from = at + needle.length
  }
  return out
}

interface Props {
  paneId: string
  onClose: () => void
  /** Where to land on open. 'bottom' (default) mirrors a real terminal —
   *  latest output first. 'top' is used when the overlay is reached by
   *  scrolling UP past the live buffer, so the user lands on the first line
   *  of the conversation, which is what that gesture is reaching for. */
  initialScroll?: 'top' | 'bottom'
  /** Agent conversation id for this pane, when it has one. Present → history
   *  comes from the transcript instead of the journal; see the loader. */
  conversationId?: string | null
  /** Pane cwd, so the transcript path resolves directly instead of scanning
   *  every project folder. */
  cwd?: string | null
}

export function PaneHistoryOverlay({
  paneId,
  onClose,
  initialScroll = 'bottom',
  conversationId,
  cwd,
}: Props) {
  const [content, setContent] = useState<string | null>(null)
  const preRef = useRef<HTMLPreElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const activeMarkRef = useRef<HTMLElement>(null)

  // Find-over-history state. `query` drives the highlight; `active` is the
  // index into the match list that's currently centered.
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const matches = useMemo(() => findMatches(content ?? '', query.trim()), [content, query])

  // Reset to the first hit whenever the match set changes (new query / content).
  useEffect(() => {
    setActive(0)
  }, [query, content])

  // Center the active match as you step through hits. Guarded on matches so it
  // doesn't fight the initial top/bottom landing scroll when there's no query.
  useEffect(() => {
    if (matches.length === 0) return
    activeMarkRef.current?.scrollIntoView({ block: 'center' })
  }, [active, matches])

  function step(dir: 1 | -1) {
    if (matches.length === 0) return
    setActive((i) => (i + dir + matches.length) % matches.length)
  }

  useEffect(() => {
    let cancelled = false

    // For an AGENT pane the journal cannot answer "what happened earlier", and
    // no setting makes it able to. Claude's TUI runs on the alternate screen
    // buffer, which has no scrollback by design, and it redraws with carriage
    // returns rather than new lines. Measured on real panes here: a 59.3 MB
    // journal holding 2 line feeds against 25,260 carriage returns, entering
    // the alt screen 1,647 bytes in — so a replay yields ~20 lines however
    // large the journal. The conversation itself is on disk in full, in the
    // session transcript, which is what we read instead.
    //
    // Shell and ssh panes keep the journal: their output IS line-oriented, so
    // it records real history there.
    async function load(): Promise<string> {
      if (conversationId) {
        const path = await window.workspace.conversation.resolvePath({
          sessionId: conversationId,
          cwd: cwd ?? undefined,
        })
        if (path) {
          const snap = await window.workspace.conversation.read(path)
          if (snap) return formatTranscript(snap.lines)
        }
        // Transcript unreachable (compacted away, different machine, deleted).
        // Fall through to the journal rather than showing nothing.
      }
      const { data } = await window.workspace.readScrollback(paneId)
      return stripAnsi(data || '')
    }

    load()
      .then((text) => {
        if (!cancelled) setContent(text)
      })
      .catch(() => {
        if (!cancelled) setContent('')
      })
    return () => {
      cancelled = true
    }
  }, [paneId, conversationId, cwd])

  // Land at the bottom (most recent output) on open — same model as a real
  // terminal scrollback: the latest is what you usually want first. When
  // reached by an overscroll-up gesture we land at the top instead, on the
  // first line the user was scrolling toward.
  useEffect(() => {
    if (content == null) return
    requestAnimationFrame(() => {
      const el = scrollRef.current
      if (!el) return
      el.scrollTop = initialScroll === 'top' ? 0 : el.scrollHeight
    })
  }, [content, initialScroll])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Cmd/Ctrl+F focuses the find box (over the history, not xterm's buffer).
      if ((e.metaKey || e.ctrlKey) && (e.key === 'f' || e.key === 'F')) {
        e.preventDefault()
        e.stopPropagation()
        searchRef.current?.focus()
        searchRef.current?.select()
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        // Standard find-box behaviour: Esc clears an active query first, and
        // only closes the overlay once the box is empty.
        if (query.trim() !== '') setQuery('')
        else onClose()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose, query])

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center pt-[8vh] bg-black/50 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="w-[min(960px,92vw)] max-h-[84vh] bg-[rgb(var(--bg-elev))] border border-[rgb(var(--border-strong))] rounded-lg shadow-2xl overflow-hidden flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-3 py-2 border-b border-[rgb(var(--border))] flex items-center gap-2 flex-shrink-0">
          <div className="flex items-baseline gap-2 min-w-0 flex-shrink">
            <span className="text-[10px] font-semibold uppercase tracking-[0.2em] text-[rgb(var(--fg))]">
              Pane history
            </span>
            <span className="text-[9px] text-[rgb(var(--fg-faint))] truncate hidden sm:inline">
              full scrollback from on-disk journal (read-only)
            </span>
          </div>
          <div className="flex-1" />
          {/* Find over the loaded history (not xterm's live buffer). */}
          <div className="flex items-center gap-1 flex-shrink-0">
            <input
              ref={searchRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  step(e.shiftKey ? -1 : 1)
                }
              }}
              placeholder="Find in history"
              spellCheck={false}
              className="w-[160px] bg-[rgb(var(--bg))] text-[11px] font-mono text-[rgb(var(--fg))] placeholder-[rgb(var(--fg-faint))] border border-[rgb(var(--border))] rounded px-1.5 py-0.5 focus:outline-none focus:border-[rgb(var(--accent))]"
            />
            <span className="text-[9px] font-mono text-[rgb(var(--fg-faint))] w-[52px] text-right tabular-nums">
              {query.trim() === ''
                ? ''
                : matches.length === 0
                  ? 'no hits'
                  : `${active + 1}/${matches.length}${matches.length >= MAX_MATCHES ? '+' : ''}`}
            </span>
            <button
              onClick={() => step(-1)}
              disabled={matches.length === 0}
              title="Previous match (Shift+Enter)"
              className="text-[10px] font-mono text-[rgb(var(--fg-faint))] enabled:hover:text-[rgb(var(--fg))] disabled:opacity-40 border border-[rgb(var(--border))] rounded px-1.5 py-0.5 transition-colors"
            >
              ↑
            </button>
            <button
              onClick={() => step(1)}
              disabled={matches.length === 0}
              title="Next match (Enter)"
              className="text-[10px] font-mono text-[rgb(var(--fg-faint))] enabled:hover:text-[rgb(var(--fg))] disabled:opacity-40 border border-[rgb(var(--border))] rounded px-1.5 py-0.5 transition-colors"
            >
              ↓
            </button>
          </div>
          <button
            onClick={onClose}
            title="Close (Esc)"
            className="text-[9px] font-mono text-[rgb(var(--fg-faint))] hover:text-[rgb(var(--fg))] border border-[rgb(var(--border))] rounded px-1.5 py-0.5 transition-colors flex-shrink-0"
          >
            Esc
          </button>
        </div>
        <div ref={scrollRef} className="flex-1 min-h-0 overflow-auto p-3">
          {content == null ? (
            <div className="text-[11px] text-[rgb(var(--fg-faint))] italic">Loading history…</div>
          ) : content === '' ? (
            <div className="text-[11px] text-[rgb(var(--fg-faint))] italic">
              No history captured for this pane yet.
            </div>
          ) : (
            <pre
              ref={preRef}
              className="text-[11px] font-mono text-[rgb(var(--fg-muted))] whitespace-pre-wrap break-words leading-snug m-0"
            >
              {renderHighlighted(content, matches, query.trim().length, active, activeMarkRef)}
            </pre>
          )}
        </div>
      </div>
    </div>
  )
}
