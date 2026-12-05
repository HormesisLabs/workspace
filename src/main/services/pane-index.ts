/**
 * P2 (358): the tab store's pane id → tab index, maintained ON WRITE.
 *
 * Why: `findPaneById` answered a pane it had no hint for by scanning every tab. A pane that is gone (a finished run's
 * node, a lane's closed reviewer) has no hint and never will, so every such lookup was a full scan: on the founder's
 * fleet (1,500+ tabs, 4,119 panes) that was ~0.5 s of every 30 s on the main thread (graph status for the sidebar's
 * per-project poll, the lanes list, the GC snapshots).
 *
 * How it stays exact: every change to a tab's tree goes through `set`/`delete`/`clear` of the tab map (trees are
 * replaced, never edited in place: `updateLeaf` & co. return new trees). `ObservedMap` tells the index about each write
 * as it happens: a write drops the panes of the tab's old tree and adds those of its new one (nothing to do when the
 * tree object is the same, e.g. a title change); a delete drops them; `clear` empties the index. Round 1 rebuilt the
 * whole index after any write, which made a write followed by one unhinted miss ~50x the old scan (Sonnet first pass).
 *
 * Duplicates: a pane id held by two tabs (never in a sound store, 318) resolves to the tab that comes FIRST in the map's
 * iteration order, which is the tab a `findLeaf` scan stops at. Iteration order is insertion order of keys (a `set` of
 * an existing key keeps its place; delete + set moves it to the end), and `ObservedMap` numbers keys the same way.
 *
 * Concurrency: writes and lookups both run on the main thread, and each write updates the index synchronously inside
 * `set`/`delete`, so no lookup sees a half-applied write. Size: one entry per pane in the map; it shrinks with the map.
 */
import { leaves, type SplitNode } from '../../shared/splitTree'

export interface MapWriteObserver<K, V> {
  /** After `key` was set (`after`) or deleted (`after` undefined); `before` is the value it replaced, if any. */
  written(key: K, before: V | undefined, after: V | undefined): void
  /** After the map was cleared. */
  cleared(): void
}

/** A Map that tells its observers about every write, and numbers keys in their iteration order. Built empty. */
export class ObservedMap<K, V> extends Map<K, V> {
  private observers: Array<MapWriteObserver<K, V>> = []
  private keyOrder = new Map<K, number>()
  private nextOrder = 0
  constructor() { super() }

  observe(observer: MapWriteObserver<K, V>): void { this.observers.push(observer) }

  /** `key`'s place in iteration order: smaller comes first. Undefined when absent. */
  orderOf(key: K): number | undefined { return this.keyOrder.get(key) }

  override set(key: K, value: V): this {
    const had = super.has(key)
    const before = had ? super.get(key) : undefined
    if (!had) this.keyOrder.set(key, this.nextOrder++)
    super.set(key, value)
    for (const o of this.observers) o.written(key, before, value)
    return this
  }

  override delete(key: K): boolean {
    if (!super.has(key)) return false
    const before = super.get(key)
    super.delete(key)
    this.keyOrder.delete(key)
    for (const o of this.observers) o.written(key, before, undefined)
    return true
  }

  override clear(): void {
    super.clear()
    this.keyOrder.clear()
    for (const o of this.observers) o.cleared()
  }
}

type TabLike = { id: string; tree: SplitNode }

/** pane id → the key of the FIRST tab (map order) holding it: the tab a scan with `findLeaf` would stop at. */
export class PaneIndex implements MapWriteObserver<string, TabLike> {
  /** pane id → keys of the tabs holding it (one, unless the store holds a duplicate). */
  private holders = new Map<string, string[]>()

  constructor(private readonly tabs: ObservedMap<string, TabLike>) {
    for (const [key, tab] of tabs) this.add(key, tab.tree)
    tabs.observe(this)
  }

  /** The map key of the first tab holding `paneId`, or undefined. */
  tabOf(paneId: string): string | undefined {
    const keys = this.holders.get(paneId)
    if (!keys) return undefined
    if (keys.length === 1) return keys[0]
    let best = keys[0], bestOrder = this.tabs.orderOf(best) ?? Infinity
    for (let i = 1; i < keys.length; i++) {
      const order = this.tabs.orderOf(keys[i]) ?? Infinity
      if (order < bestOrder) { best = keys[i]; bestOrder = order }
    }
    return best
  }

  written(key: string, before: TabLike | undefined, after: TabLike | undefined): void {
    if (before && after && before.tree === after.tree) return
    if (before) this.remove(key, before.tree)
    if (after) this.add(key, after.tree)
  }

  cleared(): void { this.holders.clear() }

  private add(key: string, tree: SplitNode): void {
    for (const id of paneIds(tree)) {
      const keys = this.holders.get(id)
      if (!keys) this.holders.set(id, [key])
      else if (!keys.includes(key)) keys.push(key)
    }
  }

  private remove(key: string, tree: SplitNode): void {
    for (const id of paneIds(tree)) {
      const keys = this.holders.get(id)
      if (!keys) continue
      const at = keys.indexOf(key)
      if (at === -1) continue
      if (keys.length === 1) this.holders.delete(id)
      else keys.splice(at, 1)
    }
  }
}

/** The pane ids in a tree, each once (a tree holding one id twice is still one holder). A row with no tree holds none:
 *  the index never makes a tab write throw. */
function paneIds(tree: SplitNode | undefined): Set<string> {
  const out = new Set<string>()
  if (!tree) return out
  for (const leaf of leaves(tree)) out.add(leaf.id)
  return out
}
