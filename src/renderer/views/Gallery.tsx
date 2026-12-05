import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { registerView, type ViewPaneProps } from './registry'
import { imageForItem } from '../../shared/ui-spec-items'
import { emitPaneLink, GALLERY_IMAGE_EVENT, GALLERY_OPEN_EVENT, onPaneLink, type GalleryImageDetail, type GalleryOpenDetail } from '../lib/pane-link-events'

/**
 * Gallery view — browse the images in a directory with prev/next
 * navigation. State shape: `{ dir?: string; index: number }`. The listing
 * itself isn't persisted; it's re-fetched from disk each time the pane is
 * visible so newly-generated files show up without a restart.
 *
 * Interaction:
 *   - Drop a folder to load it (or type a path in the top bar).
 *   - ← / → to navigate, Home / End to jump to first / last.
 *   - The counter `3 / 12` shows position; the filename lives at the bottom.
 *
 * Same `hw-file://` serving path as Preview, so the extension allowlist
 * (see main/ipc/handlers.ts GALLERY_LIST_IMAGES) applies transitively.
 */

interface State {
  dir?: string
  index?: number
}

function hwFileUrl(path: string): string {
  const normalized = path.replace(/\\/g, '/')
  const withSlash = normalized.startsWith('/') ? normalized : `/${normalized}`
  const parts = withSlash.split('/').map((seg) => encodeURIComponent(seg))
  return `hw-file://local${parts.join('/')}`
}

function basename(p: string): string {
  const i = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'))
  return i >= 0 ? p.slice(i + 1) : p
}

function GalleryView({ paneId, tabId, state, visible }: ViewPaneProps) {
  const s = (state as State | undefined) ?? {}
  const dir = s.dir
  const persistedIndex = s.index ?? 0
  const [input, setInput] = useState(dir ?? '')
  const [files, setFiles] = useState<string[]>([])
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  useEffect(() => {
    setInput(dir ?? '')
  }, [dir])

  // Re-fetch when the directory changes or when the pane becomes visible.
  // Stale-request guard: `reqRef` bumps on every dispatch, and only the
  // latest response is allowed to write state. Without this, typing quickly
  // in the path bar could let an old readdir land after the new one and
  // stomp the current listing.
  const reqRef = useRef(0)
  const load = useCallback(async () => {
    const myReq = ++reqRef.current
    if (!dir) {
      setFiles([])
      setError(null)
      return
    }
    setLoading(true)
    const r = await window.workspace.listGalleryImages(dir).catch((err) => ({
      ok: false as const,
      error: err instanceof Error ? err.message : String(err),
    }))
    if (myReq !== reqRef.current) return // superseded — drop this result
    setLoading(false)
    if (r.ok) {
      // Skip the state write if the listing hasn't changed, so the poll
      // doesn't re-render (and reset the <img> URL cache) 30 times a minute
      // in a stable folder.
      setFiles((prev) =>
        prev.length === r.files.length && prev.every((p, i) => p === r.files[i])
          ? prev
          : r.files,
      )
      setError(null)
    } else {
      setFiles([])
      setError(r.error)
    }
  }, [dir])
  useEffect(() => {
    void load()
  }, [load])
  useEffect(() => {
    if (!visible || !dir) return
    // Cheap poll — one readdir/2s. Auto-catches new screenshots / renders.
    const id = setInterval(() => void load(), 2000)
    return () => clearInterval(id)
  }, [visible, dir, load])

  const count = files.length
  // Clamp any stale persisted index (fewer files after a delete, etc.) so we
  // never index past the end. When there are zero files, index is meaningless
  // and the empty-state renders instead.
  const index = count === 0 ? 0 : Math.min(Math.max(persistedIndex, 0), count - 1)
  const current = count > 0 ? files[index] : undefined

  const setIndex = useCallback(
    (next: number) => {
      if (count === 0) return
      const clamped = ((next % count) + count) % count
      if (clamped === persistedIndex) return
      void window.workspace.tabs
        .updateViewState(tabId, paneId, { dir, index: clamped })
        .catch(() => undefined)
    },
    [count, persistedIndex, dir, tabId, paneId],
  )
  // 222c: the human's own pick (a click on the image, ← →, ‹ ›) is reported, so a component beside it can select
  // that image's item; a move asked for by the other pane (GALLERY_OPEN_EVENT) is not, so the two never ping-pong.
  const pick = useCallback(
    (next: number) => {
      if (count === 0) return
      const clamped = ((next % count) + count) % count
      setIndex(clamped)
      emitPaneLink<GalleryImageDetail>(GALLERY_IMAGE_EVENT, { paneId, index: clamped, files })
    },
    [count, setIndex, paneId, files],
  )
  useEffect(() => onPaneLink<GalleryOpenDetail>(GALLERY_OPEN_EVENT, paneId, (d) => {
    const next = 'items' in d ? imageForItem(files, d.items, d.item) : d.index
    if (next >= 0) setIndex(next)
  }), [paneId, setIndex, files])

  // Keyboard nav — bound to the pane container. We stop propagation so tab-
  // strip / global shortcuts don't fire on the same key.
  const bodyRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!visible) return
    const el = bodyRef.current
    if (!el) return
    function onKey(e: KeyboardEvent) {
      if (e.metaKey || e.ctrlKey || e.altKey) return
      if (e.key === 'ArrowRight' || e.key === ' ') {
        e.preventDefault()
        pick(index + 1)
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault()
        pick(index - 1)
      } else if (e.key === 'Home') {
        e.preventDefault()
        pick(0)
      } else if (e.key === 'End') {
        e.preventDefault()
        pick(count - 1)
      }
    }
    el.addEventListener('keydown', onKey)
    return () => el.removeEventListener('keydown', onKey)
  }, [visible, index, count, pick])

  async function commitDir(next: string) {
    const trimmed = next.trim()
    await window.workspace.tabs
      .updateViewState(tabId, paneId, { dir: trimmed || undefined, index: 0 })
      .catch(() => undefined)
  }

  function onDrop(e: React.DragEvent<HTMLDivElement>) {
    e.preventDefault()
    const first = e.dataTransfer.files[0] as (File & { path?: string }) | undefined
    if (!first?.path) return
    // A dropped FOLDER loads as-is; a dropped FILE loads its parent folder (so
    // dragging one image opens its whole folder). webkitGetAsEntry tells them
    // apart — without it we stripped the last segment unconditionally, so a
    // dropped folder loaded its PARENT. `.path` is Electron's non-standard File
    // extension exposing the OS path (Preview.tsx uses the same trick).
    const entry = e.dataTransfer.items?.[0]?.webkitGetAsEntry?.() ?? null
    const dir = entry?.isDirectory ? first.path : first.path.replace(/[\\/][^\\/]+$/, '')
    void commitDir(dir || first.path)
  }

  const counter = useMemo(() => {
    if (count === 0) return '0 / 0'
    return `${index + 1} / ${count}`
  }, [index, count])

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
      <div className="flex items-center gap-1.5 px-2 py-1.5 border-b border-[rgb(var(--border))]/40">
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void commitDir(input)
            e.stopPropagation()
          }}
          onBlur={() => {
            if (input !== (dir ?? '')) void commitDir(input)
          }}
          placeholder="/path/to/folder"
          spellCheck={false}
          className="flex-1 bg-transparent text-[11px] font-mono text-[rgb(var(--fg))] placeholder-[rgb(var(--fg-faint))] focus:outline-none"
        />
        <button
          onClick={() => pick(index - 1)}
          disabled={count === 0}
          className="text-[11px] text-[rgb(var(--fg-faint))] hover:text-[rgb(var(--fg))] disabled:opacity-30 disabled:pointer-events-none px-1.5 py-0.5 rounded border border-[rgb(var(--border))]/60"
          title="Previous (←)"
        >
          ‹
        </button>
        <span className="text-[10px] text-[rgb(var(--fg-faint))] font-mono tabular-nums min-w-[3ch] text-center">
          {counter}
        </span>
        <button
          onClick={() => pick(index + 1)}
          disabled={count === 0}
          className="text-[11px] text-[rgb(var(--fg-faint))] hover:text-[rgb(var(--fg))] disabled:opacity-30 disabled:pointer-events-none px-1.5 py-0.5 rounded border border-[rgb(var(--border))]/60"
          title="Next (→)"
        >
          ›
        </button>
      </div>
      <div
        ref={bodyRef}
        tabIndex={-1}
        onPointerDown={() => bodyRef.current?.focus({ preventScroll: true })}
        className="flex-1 min-h-0 relative outline-none"
      >
        {!dir && !error && <GalleryEmpty />}
        {dir && error && (
          <div className="absolute inset-0 p-3 text-[11px] text-[rgb(var(--err))]">{error}</div>
        )}
        {dir && !error && count === 0 && !loading && (
          <div className="absolute inset-0 flex items-center justify-center text-[11px] text-[rgb(var(--fg-faint))]">
            No images in this folder.
          </div>
        )}
        {current && (
          <div className="absolute inset-0 flex items-center justify-center p-2 overflow-hidden">
            <img
              src={hwFileUrl(current)}
              alt={basename(current)}
              className="max-w-full max-h-full w-auto h-auto object-contain"
              draggable={false}
              onClick={() => pick(index)}
            />
          </div>
        )}
      </div>
      {current && (
        <div className="px-2 py-1 border-t border-[rgb(var(--border))]/40 text-[10px] font-mono text-[rgb(var(--fg-faint))] truncate">
          {basename(current)}
        </div>
      )}
    </div>
  )
}

function GalleryEmpty() {
  return (
    <div className="absolute inset-0 flex items-center justify-center text-[11px] text-[rgb(var(--fg-faint))] text-center px-4">
      Drop a folder here, or type a path above.
    </div>
  )
}

registerView({
  kind: 'gallery',
  displayName: 'Gallery',
  component: GalleryView,
  initialState: () => ({ index: 0 }),
})
