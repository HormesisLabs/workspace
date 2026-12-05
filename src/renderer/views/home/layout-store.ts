/** 329 (audit 325-layout 1, 3, 4): the ONE saved map layout document, its ONE writer, its ONE write point, write queue and
 *  undo stack.
 *
 *  Workspace always mounts Home, and an agent can open the same Home (view kind 'agent-interactions') in a pane. Each
 *  `useHomeLayout` used to load its own copy of `hw.home.layout.v1` and save that copy whole, so whichever map wrote last
 *  erased the other's edits (the hidden Home kept saving: it stays measured). Sharing the document is not enough (r1,
 *  VERDICT-268): each map derives layout state from its OWN model, so a second map reconciling and settling into the shared
 *  document reverted the first map's drop.
 *
 *  A WRITER LEASE (r2). Exactly one mounted map is the writer: only it reconciles membership into the document, settles in
 *  place and schedules saves. Every other map is a read-only view: it draws a copy of the document with its own model and
 *  never writes. The lease goes to the map the human acts in (a press or key inside it, any edit through it), to a map that
 *  becomes visible while the writer is hidden, and on to a visible map when the writer hides or unmounts. A hidden writer
 *  keeps it while no other map is visible (Home alone behind a project tab still saves arrivals, L2c).
 *
 *  ONE WRITE POINT (r3, on 313): `put` is the only replacement of the document. It runs the project-position guard
 *  (home/project-position.ts) and journals what it moved; `layoutStore.write` refuses an automatic write (membership,
 *  render, fresh layout) from a map that does not hold the lease, and a `user-*` write takes the lease first. The guard's
 *  baseline — the human's last write and where the writer last drew each project — is the store's, one for the one writer,
 *  started over when the lease moves (a handover is not a move). project-position.guard.test.ts pins all of this.
 *
 *  Saves are checked: a write the storage refuses (QuotaExceededError) is retried with backoff and reported to Health
 *  (`window.workspace.homeLayout.saveState`) until one lands. The document lives while a map is mounted; after the last
 *  one unmounts (its pending write flushed), the next mount reads storage again. */
import { loadLayout, persistLayout, type HomeLayout } from '../home-layout'
import type { HomeMapModel } from '../home-map-model'
import type { HomeUndoEntry } from '../useHomeLayout'
import { guardProjectWrite, journal, type DrawnProjects, type LayoutWrite } from './project-position'
import { editSignature, withAnchorsAsPictured } from './geometry-document'
import { withStaleGroupsPlaced } from '../home-layout-engine'

type Anchor = HomeLayout['positions'][string]
export type LayoutSaveState = { failing: boolean; attempts: number; since?: number; error?: string; bytes?: number; geometryDropped?: boolean }
export interface LayoutMount {
  /** On screen (its pane's tab is active, Home is open). Undefined = visible. */
  visible?: boolean
  /** Another map wrote the document, or this map was granted the lease: draw it. */
  changed: () => void
  /** Add agent placed `key` (in any map): a gesture in progress keeps it in its base and its cancel snapshot. */
  placed: (key: string, anchor: Anchor) => void
}

export const SAVE_DEBOUNCE_MS = 500
/** Retry delays after a refused write; the last one repeats until a write lands. */
export const SAVE_RETRY_MS = [1_000, 5_000, 15_000, 60_000] as const

/** The document. Replaced only in `put` (the guard test allows exactly its two assignments). */
const layout: { current: HomeLayout | undefined } = { current: undefined }
/** No map is mounted: the next read loads storage (another window, a test or a restart may have written it). */
let released = true
const mounts = new Set<LayoutMount>()
let writer: LayoutMount | undefined
const shown = (m: LayoutMount) => m.visible !== false
let timer: ReturnType<typeof setTimeout> | undefined
let retryTimer: ReturnType<typeof setTimeout> | undefined
let failure: LayoutSaveState | undefined

/** The geometry last persisted (or queued): an unchanged settle is no write. Shared, so a second map never re-saves it. */
export const persistedAnchors: { current: string | undefined } = { current: undefined }
export const layoutHistory: { current: HomeUndoEntry[] } = { current: [] }
/** 313's journal baseline, one for the one writer: the human's last write until the render after it was observed, where
 *  the writer last drew each project, and the model it drew. */
export const writerBaseline: { lastWrite: LayoutWrite | undefined; drawnBefore: DrawnProjects | undefined; rawBefore: HomeMapModel | undefined } = { lastWrite: undefined, drawnBefore: undefined, rawBefore: undefined }

/** THE write point (313): the guard keeps every hand-placed project the write did not act on, and journals the rest. */
function put(next: HomeLayout, write: LayoutWrite, titleOf?: (projectId: string) => string | undefined): HomeLayout {
  const before = released ? undefined : layout.current
  released = false
  if (!before) { layout.current = next; return next }
  const { layout: kept, moves } = guardProjectWrite(before, next, write, writerBaseline.drawnBefore)
  journal(moves, titleOf, 'saved')
  if (write.cause.startsWith('user-')) writerBaseline.lastWrite = write
  // 368 r3 (the agent, REVIEW-codex r2 P1): an AUTOMATIC write (membership, a render's own) is not an edit of the picture. While
  // the stored geometry was current before it, it stays signed for the document as written (after the guard, which may put
  // anchors back), so the next render still starts from where everything is drawn. Before, such a write left the geometry
  // unsigned and the whole map settled again from its saved anchors, stale ones included: a group first drawn that night
  // moved 172 px when a lead of ANOTHER project returned. Only the human's writes (and a load) end the drawn baseline.
  const automatic = write.cause === 'membership' || write.cause === 'render'
  const guarded = automatic && kept.geometry && before.geometry && before.geometry.edits === editSignature(before) && kept.geometry.edits !== editSignature(kept) ? { ...kept, geometry: { ...kept.geometry, edits: editSignature(kept) } } : kept
  layout.current = guarded
  return guarded
}
function load(): HomeLayout {
  persistedAnchors.current = undefined; layoutHistory.current = []
  writerBaseline.lastWrite = undefined; writerBaseline.drawnBefore = undefined; writerBaseline.rawBefore = undefined
  // 368b r3: a held pre-368 project's anchors are where its saved picture has it, before anything draws the document.
  // A group of such a project whose saved place is stale and was never in the picture is put into free room, or waits.
  return put(withStaleGroupsPlaced(undefined, withAnchorsAsPictured(loadLayout())), { cause: 'fresh-layout', event: 'load' })
}
/** Read-only: a map draws `layoutDocument.current`; it changes it only through `layoutStore.write`. */
export const layoutDocument = {
  get current(): HomeLayout { return !layout.current || released ? load() : layout.current },
}
/** 368: the cards the saved document last drew (its geometry), read without loading or replacing the document (Home asks
 *  before the fold is known, possibly with no map mounted). Undefined: nothing was saved yet (a first run has no map to keep). */
export function savedDrawnCards(): ReadonlySet<string> | undefined {
  const doc = !released && layout.current ? layout.current : loadLayout()
  return doc.geometry ? new Set(Object.keys(doc.geometry.nodes)) : undefined
}
function grant(m: LayoutMount | undefined): void {
  if (writer === m) return
  writer = m
  // The new writer's first render is the baseline (where it draws each project with its own model), not a move.
  writerBaseline.drawnBefore = undefined; writerBaseline.rawBefore = undefined; writerBaseline.lastWrite = undefined
  m?.changed()
}

function report(state: LayoutSaveState): void {
  try { (window as unknown as { workspace?: { homeLayout?: { saveState?: (s: LayoutSaveState) => void } } }).workspace?.homeLayout?.saveState?.(state) } catch { /* reporting is best effort */ }
}
function flush(): void {
  clearTimeout(timer); timer = undefined
  clearTimeout(retryTimer); retryTimer = undefined
  if (!layout.current) return
  const result = persistLayout(layout.current)
  if (result.ok && !result.geometryDropped) {
    if (failure) { failure = undefined; report({ failing: false, attempts: 0 }) }
    return
  }
  const attempts = (failure?.attempts ?? 0) + 1
  failure = { failing: true, attempts, since: failure?.since ?? Date.now(), error: result.ok ? undefined : result.error, bytes: result.bytes, geometryDropped: result.ok ? true : undefined }
  if (attempts === 1 || attempts === SAVE_RETRY_MS.length) report(failure)
  if (attempts === 1) console.warn(`[home-layout] ${result.ok ? 'saved without its geometry (over budget)' : `save refused (${failure.error})`}, ${result.bytes} B`)
  // A refused write is retried; anchors saved without the geometry are on disk already (the next write tries it again).
  if (!result.ok) retryTimer = setTimeout(flush, SAVE_RETRY_MS[Math.min(attempts, SAVE_RETRY_MS.length) - 1])
}

export const layoutStore = {
  /** Register a mounted map; returns its detach (which flushes a pending write when the last map goes). */
  attach(mount: LayoutMount): () => void {
    // A remount in the same commit (StrictMode, a pane moved) keeps the document it was drawing, unsaved settles included.
    mounts.add(mount); released = false
    if (!writer || (!shown(writer) && shown(mount))) grant(mount)
    return () => {
      mounts.delete(mount)
      if (writer === mount) { writer = undefined; grant([...mounts].reverse().find(shown) ?? [...mounts].at(-1)) }
      if (mounts.size) return
      if (timer || retryTimer) flush()
      released = true
    }
  },
  isWriter: (mount: LayoutMount | undefined): boolean => !!mount && writer === mount,
  /** The human acts in this map (or it makes an edit): it becomes the writer. True when the lease just moved to it. */
  claim(mount: LayoutMount): boolean { if (writer === mount || !mounts.has(mount)) return false; grant(mount); return true },
  /** The map's pane was shown or hidden: a shown map takes the lease from a hidden writer; a hidden writer hands it on
   *  to a shown map, and keeps it while none is shown. */
  setVisible(mount: LayoutMount, visible: boolean): void {
    mount.visible = visible
    if (!mounts.has(mount)) return
    if (visible && (!writer || !shown(writer))) grant(mount)
    else if (!visible && writer === mount) { const next = [...mounts].reverse().find(m => m !== mount && shown(m)); if (next) grant(next) }
  },
  /** Replace the document. A `user-*` write takes the lease for its map; any other write from a map without the lease is
   *  refused (it would save state derived from that map's own model). Returns the document as it now is. */
  write(next: HomeLayout, write: LayoutWrite, from: LayoutMount, titleOf?: (projectId: string) => string | undefined): HomeLayout {
    if (write.cause.startsWith('user-')) layoutStore.claim(from)
    else if (writer !== from && mounts.has(from)) return layoutDocument.current
    return put(next, write, titleOf)
  },
  /** Persist now (an explicit edit) and redraw every other map. */
  save(from?: LayoutMount): void { flush(); layoutStore.changed(from) },
  /** Persist after a quiet period (a settle that changed the stored geometry); several requests are one write. */
  schedule(): void { if (!timer) timer = setTimeout(flush, SAVE_DEBOUNCE_MS) },
  changed(from?: LayoutMount): void { for (const m of mounts) if (m !== from) m.changed() },
  /** Add agent: the new card's anchor goes into the document, every undo snapshot and every live gesture, then is saved. */
  place(key: string, anchor: Anchor, from: LayoutMount, titleOf?: (projectId: string) => string | undefined): void {
    const current = layoutDocument.current
    layoutStore.write({ ...current, positions: { ...current.positions, [key]: anchor } }, { cause: 'user-add-agent', event: 'Add agent' }, from, titleOf)
    // Undoing a write from before the add keeps the new card where it was put (the agent stays, so its card does).
    layoutHistory.current = layoutHistory.current.map(h => ({ ...h, before: { ...h.before, positions: { ...h.before.positions, [key]: anchor } } }))
    for (const m of mounts) m.placed(key, anchor)
    layoutStore.save(from)
  },
  saveState: (): LayoutSaveState => failure ?? { failing: false, attempts: 0 },
}
