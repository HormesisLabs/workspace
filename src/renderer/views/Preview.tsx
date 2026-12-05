import { useEffect, useMemo, useRef, useState } from 'react'
import { registerView, type ViewPaneProps } from './registry'

/**
 * Preview view — inline viewer for any local file with a safe-to-render
 * extension. Routes by classification:
 *   - images / svg → <img>
 *   - pdf / epub   → <iframe> (Chromium's built-in viewers)
 *   - video        → <video controls>
 *   - audio        → <audio controls>
 *   - markdown     → rendered markdown with a Raw/Rendered toggle
 *   - text family  → IPC-fetched monospace block (4 MB cap)
 *
 * State shape: `{ path?: string }`. Path changes are persisted on the leaf
 * so the pane reopens to the last file across restarts. The file itself
 * is streamed via the `hw-file://` protocol (range-request aware, so
 * video scrubbing works); the protocol enforces the same allowlist as
 * SHELL_OPEN_PATH so a malicious URL can't reach an executable.
 *
 * Drag-and-drop a file onto the pane → loads it. Manual path entry at
 * the top. No "open in default app" button yet — keep that on the
 * right-click context menu (existing) so the surface stays calm.
 */

interface State {
  path?: string
  /** Optional 1-based line to scroll to / highlight in the text view. */
  line?: number
}

import { classifyPreview as classify, extOf } from './preview-classify'
import { diffChangedLines } from './preview-highlight'
import { parseDelimited, delimiterForExt } from './preview-table'
import { renderMarkdown } from '../lib/renderMarkdown'
import { useCachedFileText } from './preview-content-cache'

function hwFileUrl(path: string): string {
  // `hw-file` is registered as a STANDARD scheme, so the URL MUST carry an
  // explicit host. Without one, Chromium canonicalises `hw-file:///tmp/x`
  // by eating the first path segment (`tmp`) as the hostname, leaving the
  // path as `/x` → 404. We use a fixed dummy host (`local`) and keep the
  // real absolute path in the URL path, which the handler reads via
  // `url.pathname`. Encode each segment so spaces/unicode survive parsing.
  // Normalize for the URL: Windows paths use `\` and start with a drive letter
  // (`D:\a\b`). Convert to forward slashes and guarantee a leading slash so the
  // pathname is well-formed (`/D:/a/b`); the handler strips it back on Windows.
  const normalized = path.replace(/\\/g, '/')
  const withSlash = normalized.startsWith('/') ? normalized : `/${normalized}`
  const parts = withSlash.split('/').map((seg) => encodeURIComponent(seg))
  return `hw-file://local${parts.join('/')}`
}

/** Cache-busting URL: append ?v=<version> so the browser re-fetches after the
 *  file changes on disk. The protocol handler reads url.pathname and ignores
 *  the query, so the bytes served are unchanged — only the cache key differs. */
function bustedUrl(path: string, version: number): string {
  const base = hwFileUrl(path)
  return version > 0 ? `${base}?v=${version}` : base
}

function PreviewView({ paneId, tabId, state, visible }: ViewPaneProps) {
  const s = (state as State | undefined) ?? {}
  const [input, setInput] = useState(s.path ?? '')
  // Sync the input bar when the persisted state changes from outside
  // (agent updates, restored across restart, etc.).
  useEffect(() => {
    setInput(s.path ?? '')
  }, [s.path])

  const path = s.path
  const line = s.line
  const kind = useMemo(() => classify(path), [path])
  // Soft-wrap toggle + a copy of the loaded text (for "Copy contents"). Both
  // only matter for the text kind; PreviewText reports its content up via
  // onContent so the header copy button can reach it without re-reading.
  const [wrap, setWrap] = useState(true)
  // Markdown: show rendered (default) or the raw source. Only meaningful for the
  // `markdown` kind; the toggle button in the header is scoped to it.
  const [mdRaw, setMdRaw] = useState(false)
  const [content, setContent] = useState<string | null>(null)
  useEffect(() => {
    setContent(null)
  }, [path])

  async function copy(text: string) {
    await navigator.clipboard.writeText(text).catch(() => undefined)
  }

  // Scope ⌘A / Ctrl+A to the preview body. Without this, select-all hits the
  // browser default and selects the WHOLE renderer (every pane). We make the
  // body focusable (focused on pointer-down) and, on select-all, build a Range
  // over just the body's contents.
  const bodyRef = useRef<HTMLDivElement>(null)
  function onBodyKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    if ((e.metaKey || e.ctrlKey) && (e.key === 'a' || e.key === 'A')) {
      const node = bodyRef.current
      const sel = window.getSelection()
      if (!node || !sel) return
      e.preventDefault()
      e.stopPropagation()
      const range = document.createRange()
      range.selectNodeContents(node)
      sel.removeAllRanges()
      sel.addRange(range)
    }
  }

  // Live refresh: poll the file's mtime while this pane is visible and bump a
  // `version` when it changes. Media URLs append ?v=<version> to bust the
  // browser cache; text re-fetches. Only the visible pane polls (and it stops
  // on hide/unmount), so this is cheap — one stat/sec, no fs.watch (flaky on
  // macOS). When an agent regenerates the previewed file, it just updates.
  const [version, setVersion] = useState(0)
  useEffect(() => {
    if (!visible || !path) return
    let lastMtime = -1
    let cancelled = false
    // Seed with the current mtime so we don't fire a spurious refresh on open.
    void window.workspace.previewStat(path).then((st) => {
      if (!cancelled && st) lastMtime = st.mtimeMs
    })
    const id = setInterval(async () => {
      const st = await window.workspace.previewStat(path).catch(() => null)
      if (cancelled || !st) return
      if (lastMtime >= 0 && st.mtimeMs !== lastMtime) {
        lastMtime = st.mtimeMs
        setVersion((v) => v + 1)
      } else if (lastMtime < 0) {
        lastMtime = st.mtimeMs
      }
    }, 1000)
    return () => {
      cancelled = true
      clearInterval(id)
    }
  }, [visible, path])

  async function commitPath(next: string) {
    const trimmed = next.trim()
    await window.workspace.tabs
      .updateViewState(tabId, paneId, { path: trimmed || undefined })
      .catch(() => undefined)
  }

  function onDrop(e: React.DragEvent<HTMLDivElement>) {
    e.preventDefault()
    const file = e.dataTransfer.files[0]
    if (!file) return
    // Electron exposes the OS path on File objects via the `.path`
    // property (a non-standard extension), which is exactly what we
    // need here — File API otherwise hides the path for sandboxing.
    const fpath = (file as File & { path?: string }).path
    if (fpath) void commitPath(fpath)
  }

  return (
    <div
      className="w-full h-full flex flex-col select-text"
      style={{ backgroundColor: 'rgb(var(--bg))' }}
      onDragOver={(e) => {
        e.preventDefault()
        e.dataTransfer.dropEffect = 'copy'
      }}
      onDrop={onDrop}
    >
      <div className="flex items-center gap-1 px-2 py-1.5 border-b border-[rgb(var(--border))]/40">
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void commitPath(input)
          }}
          onBlur={() => {
            if (input !== (s.path ?? '')) void commitPath(input)
          }}
          placeholder="/path/to/file"
          spellCheck={false}
          className="flex-1 min-w-0 bg-transparent text-[11px] font-mono text-[rgb(var(--fg))] placeholder-[rgb(var(--fg-faint))] focus:outline-none"
        />
        {path && kind === 'text' && (
          <button
            onClick={() => setWrap((w) => !w)}
            className={`text-[10px] px-1.5 py-0.5 rounded border border-[rgb(var(--border))]/60 ${
              wrap ? 'text-[rgb(var(--accent))]' : 'text-[rgb(var(--fg-faint))] hover:text-[rgb(var(--fg))]'
            }`}
            title={wrap ? 'Wrap: on' : 'Wrap: off'}
          >
            ↵
          </button>
        )}
        {path && kind === 'markdown' && (
          <button
            onClick={() => setMdRaw((r) => !r)}
            className={`text-[10px] px-1.5 py-0.5 rounded border border-[rgb(var(--border))]/60 ${
              mdRaw ? 'text-[rgb(var(--fg-faint))] hover:text-[rgb(var(--fg))]' : 'text-[rgb(var(--accent))]'
            }`}
            title={mdRaw ? 'Showing raw source — click to render' : 'Showing rendered — click for raw source'}
          >
            {mdRaw ? 'Raw' : 'Rendered'}
          </button>
        )}
        {path && content !== null && (
          <button
            onClick={() => void copy(content)}
            className="text-[10px] text-[rgb(var(--fg-faint))] hover:text-[rgb(var(--fg))] px-1.5 py-0.5 rounded border border-[rgb(var(--border))]/60"
            title="Copy file contents"
          >
            ⧉
          </button>
        )}
        {path && (
          <button
            onClick={() => void copy(path)}
            className="text-[10px] text-[rgb(var(--fg-faint))] hover:text-[rgb(var(--fg))] px-1.5 py-0.5 rounded border border-[rgb(var(--border))]/60"
            title="Copy path"
          >
            ⌘
          </button>
        )}
        {path && <EditorPickerButton path={path} line={line} />}
        {path && (
          <button
            onClick={() => void window.workspace.openPath(path).catch(() => undefined)}
            className="text-[10px] text-[rgb(var(--fg-faint))] hover:text-[rgb(var(--fg))] px-1.5 py-0.5 rounded border border-[rgb(var(--border))]/60"
            title="Open in default app"
          >
            ↗
          </button>
        )}
      </div>
      {/* `relative` host: each preview kind fills it via `absolute inset-0`,
          which gives every kind a definite-size box. Media uses object-contain
          to fit; text/unknown set their own overflow-auto so they actually
          scroll (relying on h-full through the flex chain did not — it clipped
          long markdown with no scrollbar). */}
      <div
        ref={bodyRef}
        tabIndex={-1}
        onKeyDown={onBodyKeyDown}
        onPointerDown={() => bodyRef.current?.focus({ preventScroll: true })}
        className="flex-1 min-h-0 relative outline-none"
      >
        {!path && <PreviewEmpty />}
        {path && kind === 'image' && <PreviewImage path={path} version={version} />}
        {path && kind === 'pdf' && <PreviewPdf path={path} version={version} />}
        {path && kind === 'video' && <PreviewVideo path={path} version={version} />}
        {path && kind === 'audio' && <PreviewAudio path={path} version={version} />}
        {path && kind === 'table' && (
          <PreviewTable path={path} version={version} ext={extOf(path)} onContent={setContent} />
        )}
        {path && kind === 'markdown' && (
          <PreviewMarkdown path={path} version={version} raw={mdRaw} onContent={setContent} />
        )}
        {path && kind === 'text' && (
          <PreviewText
            path={path}
            version={version}
            line={line}
            wrap={wrap}
            onContent={setContent}
          />
        )}
        {path && kind === 'unknown' && <PreviewUnknown path={path} />}
      </div>
    </div>
  )
}

// "Open in editor" with a picker: clicking ✎ ▾ opens a dropdown of the GUI
// editors detected on this machine (VS Code, JetBrains, …). Picking one opens
// the file there at the current line and remembers it (✓) as the last choice.
// If nothing is detected the single entry opens the file in the OS fallback
// (Notepad on Windows).
const LAST_EDITOR_KEY = 'preview.lastEditor'

function EditorPickerButton({ path, line }: { path: string; line?: number }) {
  const [open, setOpen] = useState(false)
  const [editors, setEditors] = useState<{ id: string; name: string }[] | null>(null)
  const [last, setLast] = useState<string | null>(() => {
    try {
      return localStorage.getItem(LAST_EDITOR_KEY)
    } catch {
      return null
    }
  })
  const ref = useRef<HTMLDivElement>(null)

  // Close on outside click / Escape.
  useEffect(() => {
    if (!open) return
    function onDown(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  async function toggle() {
    const next = !open
    setOpen(next)
    // Detect lazily on first open; re-detect each open is cheap server-side and
    // catches editors installed since the pane mounted.
    if (next) {
      const r = await window.workspace.listEditors().catch(() => ({ editors: [] }))
      setEditors(r.editors)
    }
  }

  async function pick(id?: string) {
    setOpen(false)
    if (id) {
      try {
        localStorage.setItem(LAST_EDITOR_KEY, id)
      } catch {
        // ignore storage failures — just don't persist the choice
      }
      setLast(id)
    }
    await window.workspace.openInEditor(path, { line: line ?? 1, editorId: id }).catch(() => undefined)
  }

  // Last-used editor floats to the top of the list.
  const sorted = editors
    ? [...editors].sort((a, b) => (a.id === last ? -1 : b.id === last ? 1 : 0))
    : null

  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => void toggle()}
        className="text-[10px] text-[rgb(var(--fg-faint))] hover:text-[rgb(var(--fg))] px-1.5 py-0.5 rounded border border-[rgb(var(--border))]/60"
        title="Open in editor…"
      >
        ✎ ▾
      </button>
      {open && (
        <div
          className="absolute right-0 mt-1 z-50 min-w-[160px] rounded border border-[rgb(var(--border))]/60 py-1 shadow-lg"
          style={{ backgroundColor: 'rgb(var(--bg))' }}
        >
          {sorted === null && (
            <div className="px-2.5 py-1 text-[10px] text-[rgb(var(--fg-faint))]">Detecting…</div>
          )}
          {sorted && sorted.length === 0 && (
            <button
              onClick={() => void pick(undefined)}
              className="w-full text-left px-2.5 py-1 text-[11px] text-[rgb(var(--fg))] hover:bg-[rgb(var(--accent))]/15"
            >
              No editor found — open in Notepad
            </button>
          )}
          {sorted?.map((e) => (
            <button
              key={e.id}
              onClick={() => void pick(e.id)}
              className="w-full flex items-center justify-between gap-3 px-2.5 py-1 text-[11px] text-[rgb(var(--fg))] hover:bg-[rgb(var(--accent))]/15"
            >
              <span>{e.name}</span>
              {last === e.id && <span className="text-[rgb(var(--accent))]">✓</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

function PreviewEmpty() {
  return (
    <div className="absolute inset-0 flex items-center justify-center text-[11px] text-[rgb(var(--fg-faint))]">
      Drop a file here, or type a path above.
    </div>
  )
}

function PreviewImage({ path, version }: { path: string; version: number }) {
  return (
    <div className="absolute inset-0 flex items-center justify-center p-2 overflow-hidden">
      <img
        src={bustedUrl(path, version)}
        alt={path}
        // w/h-auto + max-w/h-full + object-contain = scale DOWN to fit the
        // pane in both axes, never upscale past natural size, keep aspect.
        className="max-w-full max-h-full w-auto h-auto object-contain"
      />
    </div>
  )
}

function PreviewPdf({ path, version }: { path: string; version: number }) {
  return (
    <iframe
      src={bustedUrl(path, version)}
      title={path}
      className="absolute inset-0 w-full h-full bg-white"
      style={{ border: 'none' }}
    />
  )
}

function PreviewVideo({ path, version }: { path: string; version: number }) {
  return (
    <div className="absolute inset-0 flex items-center justify-center p-2 bg-black">
      <video src={bustedUrl(path, version)} controls className="max-w-full max-h-full" />
    </div>
  )
}

function PreviewAudio({ path, version }: { path: string; version: number }) {
  return (
    <div className="absolute inset-0 flex items-center justify-center p-2">
      <audio src={bustedUrl(path, version)} controls className="w-full max-w-md" />
    </div>
  )
}

// Markdown preview — renders `.md`/`.markdown` via the shared renderMarkdown
// (same renderer + `.issue-body` styling as GitHub issue bodies, so headings,
// code, lists and links all look consistent). A Raw/Rendered toggle (owned by
// the header) swaps to a monospace <pre> of the source. Live-refresh works via
// the same `version` re-fetch as the other kinds. The HTML is produced by
// renderMarkdown, which html-escapes input and rejects dangerous link schemes,
// so dangerouslySetInnerHTML is safe here (see renderMarkdown.ts).
function PreviewMarkdown({
  path,
  version,
  raw,
  onContent,
}: {
  path: string
  version: number
  raw: boolean
  onContent: (text: string | null) => void
}) {
  // Cached loader: blanks only on a PATH change (a live re-fetch overwrites in
  // place so an updating file doesn't flash empty), and serves an unchanged
  // file from memory so re-mounting after a tab switch costs no disk read.
  const { text: content, error } = useCachedFileText(path, version)
  useEffect(() => {
    onContent(content)
  }, [content, onContent])

  const html = useMemo(() => (content === null ? '' : renderMarkdown(content)), [content])

  if (error) {
    const friendly = /ENOENT|no such file|not found/i.test(error) ? `File not found:\n${path}` : error
    return (
      <div className="absolute inset-0 p-3 text-[11px] whitespace-pre-wrap break-words text-[rgb(var(--err))]">
        {friendly}
      </div>
    )
  }
  if (content === null) {
    return <div className="absolute inset-0 p-3 text-[11px] text-[rgb(var(--fg-faint))]">Loading…</div>
  }

  // Raw source → same monospace <pre> as the text kind, wrapped.
  if (raw) {
    return (
      <div className="absolute inset-0 overflow-auto">
        <pre className="m-0 p-3 text-[11px] font-mono leading-snug whitespace-pre-wrap break-words text-[rgb(var(--fg))]">
          {content}
        </pre>
      </div>
    )
  }

  return (
    <div className="absolute inset-0 overflow-auto">
      <div
        className="issue-body px-4 py-3 text-[13px] leading-relaxed text-[rgb(var(--fg))] break-words"
        dangerouslySetInnerHTML={{ __html: html }}
      />
    </div>
  )
}

// Beyond this many lines we skip the per-line gutter/highlight DOM and fall
// back to a single <pre> — tens of thousands of row elements would jank.
const MAX_RICH_LINES = 5000

function PreviewText({
  path,
  version,
  line,
  wrap,
  onContent,
}: {
  path: string
  version: number
  line?: number
  wrap: boolean
  onContent: (text: string | null) => void
}) {
  // Cached loader — blanks on a path change, overwrites in place on a live
  // refresh, and serves an unchanged file from memory across a re-mount.
  const { text: content, error } = useCachedFileText(path, version)
  // Live-edit diff: which lines changed on the most recent on-disk refresh,
  // so you can watch (e.g.) an agent edit the file in real time. Recomputed
  // against the previously-shown text, then faded out.
  const prevContentRef = useRef<string | null>(null)
  const [changed, setChanged] = useState<Set<number>>(new Set())
  // Don't diff across files.
  useEffect(() => {
    prevContentRef.current = null
    setChanged(new Set())
  }, [path])
  useEffect(() => {
    if (content === null) return
    // Skip the very first load, which has no baseline to diff against — that
    // includes the cached first paint after a tab switch, where nothing on
    // disk has changed and marking every line would be a lie.
    const prev = prevContentRef.current
    if (prev !== null && prev !== content) {
      setChanged(diffChangedLines(prev.split('\n'), content.split('\n')))
    }
    prevContentRef.current = content
  }, [content])
  useEffect(() => {
    onContent(content)
  }, [content, onContent])

  // Fade the change marks a few seconds after they appear, so the gutter
  // settles once edits stop.
  useEffect(() => {
    if (changed.size === 0) return
    const id = setTimeout(() => setChanged(new Set()), 3000)
    return () => clearTimeout(id)
  }, [changed])

  const lines = useMemo(() => (content === null ? [] : content.split('\n')), [content])

  // Scroll the target line into view when it (or the content) changes.
  const targetRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (targetRef.current) targetRef.current.scrollIntoView({ block: 'center' })
  }, [line, content])

  if (error) {
    const friendly = /ENOENT|no such file|not found/i.test(error)
      ? `File not found:\n${path}`
      : error
    return (
      <div className="absolute inset-0 p-3 text-[11px] whitespace-pre-wrap break-words text-[rgb(var(--err))]">
        {friendly}
      </div>
    )
  }
  if (content === null) {
    return <div className="absolute inset-0 p-3 text-[11px] text-[rgb(var(--fg-faint))]">Loading…</div>
  }

  // Large file → plain <pre>, no gutter/highlight (keeps the renderer snappy).
  if (lines.length > MAX_RICH_LINES) {
    return (
      <div className="absolute inset-0 overflow-auto">
        <pre
          className={`m-0 p-3 text-[11px] font-mono leading-snug text-[rgb(var(--fg))] ${
            wrap ? 'whitespace-pre-wrap break-words' : 'whitespace-pre'
          }`}
        >
          {content}
        </pre>
      </div>
    )
  }

  const gutterCh = String(lines.length).length + 1
  return (
    <div className="absolute inset-0 overflow-auto">
      <div className={`text-[11px] font-mono leading-snug py-2 ${wrap ? 'min-w-full' : 'w-max min-w-full'}`}>
        {lines.map((text, idx) => {
          const ln = idx + 1
          const isTarget = line === ln
          const isChanged = changed.has(ln)
          return (
            <div
              key={idx}
              ref={isTarget ? targetRef : undefined}
              className={`flex ${
                isTarget ? 'bg-[rgb(var(--accent))]/15' : isChanged ? 'bg-[#98c379]/10' : ''
              }`}
            >
              <span
                className="select-none text-right pr-3 pl-2 flex-shrink-0 transition-colors"
                style={{
                  minWidth: `${gutterCh}ch`,
                  borderLeft: `2px solid ${isChanged ? '#98c379' : 'transparent'}`,
                  color: isChanged ? '#98c379' : 'rgb(var(--fg-faint))',
                }}
              >
                {ln}
              </span>
              <span
                className={`pr-3 text-[rgb(var(--fg))] ${
                  wrap ? 'flex-1 min-w-0 whitespace-pre-wrap break-words' : 'whitespace-pre'
                }`}
              >
                {text}
              </span>
            </div>
          )
        })}
      </div>
    </div>
  )
}

// Beyond this many rows we stop rendering a real grid — a few thousand <tr>
// elements stay snappy, but tens of thousands would jank the renderer.
const MAX_TABLE_ROWS = 5000

function PreviewTable({
  path,
  version,
  ext,
  onContent,
}: {
  path: string
  version: number
  ext: string
  onContent: (text: string | null) => void
}) {
  // Cached loader — see PreviewMarkdown.
  const { text: content, error } = useCachedFileText(path, version)
  useEffect(() => {
    onContent(content)
  }, [content, onContent])

  const rows = useMemo(
    () => (content === null ? [] : parseDelimited(content, delimiterForExt(ext))),
    [content, ext],
  )

  if (error) {
    const friendly = /ENOENT|no such file|not found/i.test(error) ? `File not found:\n${path}` : error
    return (
      <div className="absolute inset-0 p-3 text-[11px] whitespace-pre-wrap break-words text-[rgb(var(--err))]">
        {friendly}
      </div>
    )
  }
  if (content === null) {
    return <div className="absolute inset-0 p-3 text-[11px] text-[rgb(var(--fg-faint))]">Loading…</div>
  }
  if (rows.length === 0) {
    return <div className="absolute inset-0 p-3 text-[11px] text-[rgb(var(--fg-faint))]">Empty file.</div>
  }
  // Too many rows for a grid → fall back to plain text so the pane stays
  // responsive (and still shows the data).
  if (rows.length > MAX_TABLE_ROWS) {
    return (
      <div className="absolute inset-0 overflow-auto">
        <pre className="m-0 p-3 text-[11px] font-mono leading-snug whitespace-pre text-[rgb(var(--fg))]">
          {content}
        </pre>
      </div>
    )
  }

  const [header, ...body] = rows
  const cols = rows.reduce((max, r) => Math.max(max, r.length), 0)
  const headerCell =
    'sticky top-0 z-10 px-2 py-1 text-left font-semibold text-[rgb(var(--fg))] ' +
    'border-b border-r border-[rgb(var(--border))]/60 whitespace-nowrap'
  const bodyCell = 'px-2 py-1 align-top border-b border-r border-[rgb(var(--border))]/30 whitespace-pre'
  const numCell =
    'sticky left-0 px-2 py-1 text-right select-none text-[rgb(var(--fg-faint))] ' +
    'border-b border-r border-[rgb(var(--border))]/30'

  return (
    <div className="absolute inset-0 overflow-auto">
      <table className="text-[11px] font-mono border-collapse" style={{ backgroundColor: 'rgb(var(--bg))' }}>
        <thead>
          <tr style={{ backgroundColor: 'rgb(var(--bg))' }}>
            <th className={`${headerCell} left-0 z-20 text-right text-[rgb(var(--fg-faint))]`}>#</th>
            {Array.from({ length: cols }).map((_, c) => (
              <th key={c} className={headerCell} style={{ backgroundColor: 'rgb(var(--bg))' }}>
                {header[c] ?? ''}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {body.map((r, ri) => (
            <tr key={ri}>
              <td className={numCell} style={{ backgroundColor: 'rgb(var(--bg))' }}>
                {ri + 1}
              </td>
              {Array.from({ length: cols }).map((_, c) => (
                <td key={c} className={`${bodyCell} text-[rgb(var(--fg))]`}>
                  {r[c] ?? ''}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function PreviewUnknown({ path }: { path: string }) {
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center text-[11px] text-[rgb(var(--fg-faint))] gap-2">
      <div>No preview for this file type.</div>
      <button
        onClick={() => void window.workspace.openPath(path).catch(() => undefined)}
        className="text-[10px] text-[rgb(var(--accent))] underline"
      >
        Open in default app
      </button>
    </div>
  )
}

registerView({
  kind: 'preview',
  displayName: 'Preview',
  component: PreviewView,
  initialState: () => ({}),
})
