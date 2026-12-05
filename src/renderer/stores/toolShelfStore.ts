/**
 * Tools shelf — a persistent, reopenable registry of agent-authored Dynamic
 * components. `views/Dynamic.tsx` renders a UI spec and persists it on the leaf,
 * but a closed pane's tool used to vanish. The shelf keeps every *named* spec so
 * the user can reopen it with one click (from the Shelf view or the ⌘K palette).
 * The accumulation of named tools is the moat the Dynamic comment names.
 *
 * Storage is renderer-side localStorage (keyed by spec name) — survives reloads
 * without a main-process round-trip. Cross-machine sync would move this into
 * main; deliberately out of scope here to keep the surface small and hot-
 * reloadable.
 */
import { create } from 'zustand'
import { validateUISpec } from '../../shared/uiSpec'

const STORAGE_KEY = 'hw.toolShelf.v1'

export interface ShelfTool {
  /** Spec name — the shelf key. Only named specs are shelved. */
  name: string
  /** Raw UISpec JSON as authored; re-validated by Dynamic on reopen. */
  spec: unknown
  /** PTY session of the authoring agent, if one was bound. Reopen passes it
   *  back so buttons stay live *where the session is still alive*; a dead
   *  session falls back to Dynamic's "no agent attached" toast. */
  agentSession?: string
  /** Epoch ms of the last (re)author — drives the most-recent-first sort. */
  updatedAt: number
}

interface ToolShelfState {
  tools: Record<string, ShelfTool>
  /** Upsert a tool from a rendered spec. No-ops for invalid or unnamed specs
   *  (an anonymous one-off component isn't a reusable tool). Preserves the
   *  existing agent binding when the caller doesn't supply a fresh one. */
  remember: (spec: unknown, agentSession?: string) => void
  /** Drop a tool from the shelf. */
  forget: (name: string) => void
}

function load(): Record<string, ShelfTool> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return {}
    return parsed as Record<string, ShelfTool>
  } catch {
    // Corrupt / unavailable storage → start empty rather than crash the view.
    return {}
  }
}

function save(tools: Record<string, ShelfTool>): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(tools))
  } catch {
    /* quota exceeded / storage disabled — the shelf just won't persist. */
  }
}

export const useToolShelfStore = create<ToolShelfState>((set, get) => ({
  tools: load(),
  remember: (spec, agentSession) => {
    const validated = validateUISpec(spec)
    const name = validated?.name?.trim()
    if (!validated || !name) return
    const prev = get().tools[name]
    const next: ShelfTool = {
      name,
      spec,
      agentSession: agentSession ?? prev?.agentSession,
      updatedAt: Date.now(),
    }
    const tools = { ...get().tools, [name]: next }
    save(tools)
    set({ tools })
  },
  forget: (name) => {
    const tools = { ...get().tools }
    if (!(name in tools)) return
    delete tools[name]
    save(tools)
    set({ tools })
  },
}))
