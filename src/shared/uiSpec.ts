/**
 * UI Spec — the declarative vocabulary an agent uses to author components
 * at runtime. The agent sends a JSON tree; the renderer maps it to themed
 * React primitives. No code evaluation — it's pure data, so it's safe to
 * accept from an agent in a privileged local process (unlike runtime JSX
 * eval, which would be an RCE). This is the "AI writes components on the
 * fly" capability done the safe way.
 *
 * Design rules:
 *   - Closed vocabulary: only the node types below render. Unknown types
 *     render as a small "unsupported" stub, never crash, never eval.
 *   - Every leaf is plain data. Buttons carry an `action` string the
 *     renderer dispatches back to the agent (the bidirectional loop).
 *   - Validation is defensive: malformed nodes degrade gracefully rather
 *     than throw, because the input is agent-authored and may drift.
 */

export type UINode =
  // `item` (222c): this container is one item of the component — a gallery image with the same name (or starting
  // with it) selects it, and clicking it shows that image. Optional: runs between dividers that name an image
  // file are found without it (shared/ui-spec-items.ts).
  | { type: 'stack'; gap?: number; item?: string; children: UINode[] }
  | { type: 'row'; gap?: number; align?: 'start' | 'center' | 'between'; item?: string; children: UINode[] }
  | { type: 'heading'; text: string; level?: 1 | 2 | 3 }
  | { type: 'text'; text: string; muted?: boolean; mono?: boolean }
  | { type: 'metric'; label: string; value: string; delta?: string; deltaUp?: boolean }
  | { type: 'badge'; text: string; color?: string }
  | { type: 'divider' }
  | { type: 'keyValue'; pairs: Array<{ key: string; value: string }> }
  | { type: 'list'; items: string[]; ordered?: boolean }
  | {
      type: 'checklist'
      items: Array<{ text: string; checked?: boolean }>
      /** Optional action dispatched when an item is toggled; receives
       *  `{ index, checked }` merged into the action's params. */
      toggleAction?: string
    }
  | { type: 'progress'; value: number; label?: string }
  | {
      type: 'table'
      columns: string[]
      rows: string[][]
      /** Optional per-row action dispatched on click; receives `{ row }`. */
      rowAction?: string
    }
  | { type: 'button'; label: string; action: string; accent?: boolean; params?: Record<string, unknown> }
  | { type: 'link'; text: string; path?: string; url?: string }
  | { type: 'spacer'; size?: number }

export interface UISpec {
  /** Optional human-facing name — drives the Tools shelf (persisted,
   *  reopenable). The accumulation of named tools is the moat. */
  name?: string
  root: UINode
}

const MAX_NODES = 2000 // defensive cap against a runaway/huge spec
const MAX_DEPTH = 40

const LEAF_TYPES = new Set([
  'heading', 'text', 'metric', 'badge', 'divider', 'keyValue',
  'list', 'checklist', 'progress', 'table', 'button', 'link', 'spacer',
])
const CONTAINER_TYPES = new Set(['stack', 'row'])

/**
 * Validate + sanitize an agent-authored spec. Returns a cleaned node tree
 * (dropping malformed children) or null if the input isn't usable at all.
 * Never throws. Bounds node count + depth so a pathological spec can't
 * hang the renderer.
 */
export function validateUINode(input: unknown, depth = 0, budget = { n: MAX_NODES }): UINode | null {
  if (depth > MAX_DEPTH || budget.n <= 0) return null
  if (!input || typeof input !== 'object') return null
  const node = input as Record<string, unknown>
  const type = node.type
  if (typeof type !== 'string') return null
  budget.n--

  if (CONTAINER_TYPES.has(type)) {
    const rawChildren = Array.isArray(node.children) ? node.children : []
    const children: UINode[] = []
    for (const c of rawChildren) {
      const v = validateUINode(c, depth + 1, budget)
      if (v) children.push(v)
      if (budget.n <= 0) break
    }
    const item = typeof node.item === 'string' && node.item.trim() ? node.item.trim().slice(0, 120) : undefined
    if (type === 'row') {
      return { type: 'row', gap: numOr(node.gap, undefined), align: alignOr(node.align), ...(item ? { item } : {}), children }
    }
    return { type: 'stack', gap: numOr(node.gap, undefined), ...(item ? { item } : {}), children }
  }

  if (!LEAF_TYPES.has(type)) return null

  // Leaf nodes — coerce fields defensively. Anything missing/wrong becomes
  // a safe default rather than a crash.
  switch (type) {
    case 'heading':
      return { type, text: str(node.text), level: lvlOr(node.level) }
    case 'text':
      return { type, text: str(node.text), muted: !!node.muted, mono: !!node.mono }
    case 'metric':
      return { type, label: str(node.label), value: str(node.value), delta: optStr(node.delta), deltaUp: !!node.deltaUp }
    case 'badge':
      return { type, text: str(node.text), color: optStr(node.color) }
    case 'divider':
      return { type }
    case 'spacer':
      return { type, size: numOr(node.size, 8) }
    case 'keyValue':
      return {
        type,
        pairs: arr(node.pairs).map((p) => ({ key: str((p as Record<string, unknown>)?.key), value: str((p as Record<string, unknown>)?.value) })),
      }
    case 'list':
      return { type, items: arr(node.items).map(str), ordered: !!node.ordered }
    case 'checklist':
      return {
        type,
        items: arr(node.items).map((i) => {
          const o = i as Record<string, unknown>
          return { text: str(o?.text), checked: !!o?.checked }
        }),
        toggleAction: optStr(node.toggleAction),
      }
    case 'progress':
      return { type, value: clamp01(node.value), label: optStr(node.label) }
    case 'table':
      return {
        type,
        columns: arr(node.columns).map(str),
        rows: arr(node.rows).map((r) => arr(r).map(str)),
        rowAction: optStr(node.rowAction),
      }
    case 'button':
      return {
        type,
        label: str(node.label),
        action: str(node.action),
        accent: !!node.accent,
        params: typeof node.params === 'object' && node.params ? (node.params as Record<string, unknown>) : undefined,
      }
    case 'link':
      return { type, text: str(node.text), path: optStr(node.path), url: optStr(node.url) }
    default:
      return null
  }
}

export function validateUISpec(input: unknown): UISpec | null {
  if (!input || typeof input !== 'object') return null
  const o = input as Record<string, unknown>
  const root = validateUINode(o.root ?? o)
  if (!root) return null
  return { name: optStr(o.name), root }
}

// ── coercion helpers ────────────────────────────────────────────────
function str(v: unknown): string {
  return typeof v === 'string' ? v : v == null ? '' : String(v)
}
function optStr(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined
}
function arr(v: unknown): unknown[] {
  return Array.isArray(v) ? v : []
}
function numOr(v: unknown, d: number | undefined): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : d
}
function clamp01(v: unknown): number {
  const n = typeof v === 'number' ? v : 0
  return Math.max(0, Math.min(1, n))
}
function lvlOr(v: unknown): 1 | 2 | 3 {
  return v === 1 || v === 2 || v === 3 ? v : 2
}
function alignOr(v: unknown): 'start' | 'center' | 'between' | undefined {
  return v === 'start' || v === 'center' || v === 'between' ? v : undefined
}
