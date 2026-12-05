import { unpushed, type HomeLayout } from '../home-layout'

/**
 * The scope of the toolbar's layout actions (hr-live-2 §16): the current selection when there is one, else the
 * whole map. The chip says it, the tooltips name it, and Arrange / Reset act on exactly that. Pure.
 */
export interface LayoutScope { kind: 'map' | 'one' | 'many'; label: string; keys: string[] }

export function layoutScope(selectedKeys: Iterable<string>, titleOf: (key: string) => string | undefined): LayoutScope {
  const keys = [...selectedKeys]
  if (!keys.length) return { kind: 'map', label: 'map', keys }
  if (keys.length === 1) return { kind: 'one', label: titleOf(keys[0]) ?? 'selection', keys }
  return { kind: 'many', label: `${keys.length} selected`, keys }
}

/** Is `key` inside the scope: the key itself, or a saved entry whose parents include one of the scope's keys. */
export function inScope(layout: HomeLayout, key: string, scope: Set<string>): boolean {
  if (scope.has(key)) return true
  const parents = layout.positions[key]?.parents ?? []
  return parents.some(p => scope.has(p))
}

/** Reset within a scope: the selected items and everything saved inside them drop their manual anchors (and `pushed` holds), saved sizes
 *  and fit modes, so the next arrange places them from the authored defaults. Nothing outside the scope changes. */
export function resetHomeScope(layout: HomeLayout, keys: Iterable<string>): HomeLayout {
  const scope = new Set(keys)
  const positions: HomeLayout['positions'] = {}
  for (const [key, entry] of Object.entries(layout.positions)) positions[key] = inScope(layout, key, scope) ? { ...unpushed(entry), manual: false } : entry
  const sizes = layout.sizes ? Object.fromEntries(Object.entries(layout.sizes).filter(([key]) => !inScope(layout, key.replace(/:(expanded|collapsed)$/, ''), scope))) : undefined
  const fit = layout.fit ? Object.fromEntries(Object.entries(layout.fit).filter(([key]) => !inScope(layout, key, scope))) : undefined
  return { ...layout, positions, ...(sizes ? { sizes } : {}), ...(fit ? { fit } : {}) }
}
