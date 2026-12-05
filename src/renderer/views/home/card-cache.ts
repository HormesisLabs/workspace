/**
 * 228 map-perf: one cached element per map card, so a render that changes nothing about a card hands React the SAME
 * element and React skips that card's whole subtree (no child renders, no DOM diff).
 *
 * Why: the map is one component. A status tick (one agent changes state) re-rendered all of it; before 228 every card
 * re-rendered and was diffed on every tick, poll and camera frame (89 cards and ~550 components per commit on the founder
 * layout; 500 cards and ~4 300 components on the synthetic fleet).
 *
 * The contract, and the one way this can go wrong: `sig` must cover EVERY value the card's element reads. A value left
 * out would leave that card stale. So, in tests (`verify`), a cache hit builds the element anyway and compares it with the
 * cached one structurally (functions excepted), and throws on any difference. Every map test that re-renders is also a
 * test of the signature.
 *
 * Handlers are functions and are not compared. A card's handlers must therefore reach per-render state through a live
 * ref (HomeActivityMap `live`), never by closing over it: a cached card keeps the handlers it was built with.
 */
import type { ReactElement, ReactNode } from 'react'

export interface CardCache {
  /** The card's element: the cached one when `sig` is unchanged, else `build()` (and remembered). */
  get: (id: string, sig: string, build: () => ReactElement) => ReactElement
  /** Call once per render, before the card pass: cards not drawn since the previous call are forgotten. */
  begin: () => void
}

/** A card's render props (LodAgent's glyph / corner / tail) draw data the element tree does not hold: the fingerprint
 *  includes what they draw at a fixed probe point, so the verify pass sees that too. */
const RENDER_PROPS = new Set(['glyph', 'corner', 'tail'])
/** A structural fingerprint of an element tree: element types, keys and every non-function prop, recursively. */
export function elementFingerprint(node: ReactNode): string {
  const out: string[] = []
  const seen = new WeakSet<object>()
  const walk = (v: unknown): void => {
    if (v === null || v === undefined || typeof v === 'boolean') { out.push(String(v)); return }
    if (typeof v === 'function') { out.push('ƒ'); return }
    if (typeof v !== 'object') { out.push(JSON.stringify(v)); return }
    if (seen.has(v as object)) { out.push('↺'); return }
    seen.add(v as object)
    if (Array.isArray(v)) { out.push('['); for (const x of v) { walk(x); out.push(',') } out.push(']'); return }
    const el = v as { $$typeof?: symbol; type?: unknown; key?: unknown; props?: Record<string, unknown> }
    if (el.$$typeof && 'props' in el) {
      const t = el.type as { displayName?: string; name?: string } | string | symbol
      out.push(`<${typeof t === 'string' ? t : typeof t === 'symbol' ? String(t) : (t?.displayName ?? t?.name ?? '?')} key=${String(el.key)}`)
      for (const k of Object.keys(el.props ?? {}).sort()) {
        out.push(` ${k}=`)
        const p = el.props![k]
        if (typeof p === 'function' && RENDER_PROPS.has(k)) walk((p as (...a: number[]) => ReactNode)(0, 0, 1, 1))
        else walk(p)
      }
      out.push('>')
      return
    }
    out.push('{')
    for (const k of Object.keys(v as object).sort()) { out.push(`${k}:`); walk((v as Record<string, unknown>)[k]); out.push(',') }
    out.push('}')
  }
  walk(node)
  return out.join('')
}

/** 334: card elements BUILT on a miss (verify builds excepted), across every map, and of those the REBUILDS: a card drawn
 *  in the previous render whose signature changed (a card the camera brings in is built, not rebuilt). The perf budget
 *  test counts what a selection or a status change rebuilds. */
export const cardCacheStats = { built: 0, rebuilt: 0 }

export function createCardCache(verify = false): CardCache {
  let entries = new Map<string, { sig: string; el: ReactElement; print?: string }>()
  let drawn = new Map<string, { sig: string; el: ReactElement; print?: string }>()
  return {
    get(id, sig, build) {
      const hit = entries.get(id) ?? drawn.get(id)
      if (hit && hit.sig === sig) {
        if (verify) {
          const fresh = elementFingerprint(build())
          if (fresh !== hit.print) {
            let i = 0; while (i < fresh.length && fresh[i] === hit.print![i]) i++
            throw new Error(`card-cache: card ${id} changed but its signature did not — a value the card reads is missing from its signature. Cached …${hit.print!.slice(Math.max(0, i - 160), i + 80)}… now …${fresh.slice(Math.max(0, i - 160), i + 80)}…`)
          }
        }
        drawn.set(id, hit)
        return hit.el
      }
      const el = build()
      cardCacheStats.built++
      if (hit) cardCacheStats.rebuilt++
      const entry = { sig, el, ...(verify ? { print: elementFingerprint(el) } : {}) }
      drawn.set(id, entry)
      return el
    },
    begin() { if (drawn.size) { entries = drawn; drawn = new Map() } },
  }
}

/** A stable number per object identity, for signatures that must change when an object is replaced. */
const ids = new WeakMap<object, number>()
let nextId = 0
export function identityOf(o: object | null | undefined): number {
  if (!o) return -1
  let id = ids.get(o)
  if (id === undefined) { id = ++nextId; ids.set(o, id) }
  return id
}
const nodeSigs = new WeakMap<object, string>()
/** A node's data as a string, once per node object (a model's nodes are immutable, like `nodeLayoutKey`'s cache). */
export function dataSignature(o: object): string {
  let s = nodeSigs.get(o)
  if (s === undefined) {
    try { s = JSON.stringify(o, (_k, v) => typeof v === 'function' ? undefined : v) } catch { s = `#${identityOf(o)}` } // a cycle: identity only
    nodeSigs.set(o, s)
  }
  return s
}
