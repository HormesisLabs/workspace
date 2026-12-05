import type { UINode } from './uiSpec'

/**
 * 222c: the ITEMS of an agent-authored component, so a gallery image and the
 * component's row for it can select each other (the founder: "we should be
 * able to click the image maybe to select"). Pure and generic: nothing here
 * knows a particular review.
 *
 * An item is, in order of precedence:
 *  1. a `stack`/`row` the agent marked with `item: "<key>"` (explicit), anywhere
 *     in the tree; else
 *  2. a run of siblings between `divider`s that references an image: a link
 *     `path`, or a button param holding an image file name (`{file: "03-….png"}`),
 *     in the first container that has two or more such runs; else
 *  3. with no image references at all, the divider-separated runs of that
 *     first container with two or more runs (linked by order only).
 *
 * Pairing a gallery file with an item: the file's name (no folder, no
 * extension, any case) is one of the item's image references, or starts with
 * its explicit key followed by a separator ("03" ↔ "03-search-on-top.png").
 * Only when no item carries a reference or a key does order decide (image i ↔ item i).
 */

export interface SpecItem {
  key: string
  /** Image names this item references: lower case, no folder, no extension. */
  refs: string[]
  explicit: boolean
}

/** Where an item's nodes are: the container node it lives in, and either the whole node (explicit) or a child range. */
export interface SpecItemPlace { item: SpecItem; index: number; container: UINode; start: number; end: number; whole: boolean }

const IMAGE = /\.(png|jpe?g|gif|webp|bmp|svg|avif)$/i

export function imageName(pathOrName: string): string | null {
  const base = pathOrName.trim().split(/[\\/]/).pop() ?? ''
  if (!IMAGE.test(base)) return null
  return base.replace(IMAGE, '').toLowerCase()
}

function refsOf(node: UINode, out: string[] = []): string[] {
  if (node.type === 'link' && node.path) { const n = imageName(node.path); if (n) out.push(n) }
  if (node.type === 'button' && node.params) {
    for (const v of Object.values(node.params)) if (typeof v === 'string') { const n = imageName(v); if (n) out.push(n) }
  }
  if (node.type === 'stack' || node.type === 'row') for (const c of node.children) refsOf(c, out)
  return out
}

const uniq = (xs: string[]) => [...new Set(xs)]
const isContainer = (n: UINode): n is Extract<UINode, { type: 'stack' | 'row' }> => n.type === 'stack' || n.type === 'row'

function explicitPlaces(node: UINode, out: SpecItemPlace[]): void {
  if (!isContainer(node)) return
  const key = (node as { item?: string }).item
  if (key) { out.push({ item: { key, refs: uniq(refsOf(node)), explicit: true }, index: out.length, container: node, start: 0, end: node.children.length, whole: true }); return }
  for (const c of node.children) explicitPlaces(c, out)
}

function runs(node: Extract<UINode, { type: 'stack' | 'row' }>): Array<{ start: number; end: number; refs: string[] }> {
  const out: Array<{ start: number; end: number; refs: string[] }> = []
  let start = 0
  const close = (end: number) => {
    if (end > start) out.push({ start, end, refs: uniq(node.children.slice(start, end).flatMap(c => refsOf(c))) })
  }
  node.children.forEach((c, i) => { if (c.type === 'divider') { close(i); start = i + 1 } })
  close(node.children.length)
  return out
}

/** First container (breadth-first) with at least two runs satisfying `ok`. */
function firstContainer(root: UINode, ok: (r: { refs: string[] }) => boolean) {
  const queue: UINode[] = [root]
  while (queue.length) {
    const n = queue.shift()!
    if (!isContainer(n)) continue
    const rs = runs(n).filter(ok)
    if (rs.length >= 2) return { container: n, runs: rs }
    queue.push(...n.children)
  }
  return null
}

export function specItems(root: UINode): SpecItemPlace[] {
  const explicit: SpecItemPlace[] = []
  explicitPlaces(root, explicit)
  if (explicit.length) return explicit
  const found = firstContainer(root, r => r.refs.length > 0) ?? firstContainer(root, () => true)
  if (!found) return []
  return found.runs.map((r, index) => ({
    item: { key: r.refs[0] ?? `item-${index + 1}`, refs: r.refs, explicit: false },
    index, container: found.container, start: r.start, end: r.end, whole: false,
  }))
}

const linkedByName = (items: SpecItem[]) => items.some(i => i.refs.length > 0 || i.explicit)

function matches(item: SpecItem, name: string): boolean {
  if (item.refs.includes(name)) return true
  if (!item.explicit) return false
  const key = item.key.toLowerCase()
  return name === key || (name.startsWith(key) && /[-_. ]/.test(name.charAt(key.length)))
}

/** The item for a gallery image, or -1. `index` is the image's position (the order fallback). */
export function itemForImage(items: SpecItem[], file: string, index: number): number {
  const name = imageName(file) ?? file.toLowerCase()
  const hit = items.findIndex(i => matches(i, name))
  if (hit >= 0 || linkedByName(items)) return hit
  return index < items.length ? index : -1
}

/** The gallery index for an item, or -1. */
export function imageForItem(files: string[], items: SpecItem[], itemIndex: number): number {
  const item = items[itemIndex]
  if (!item) return -1
  const hit = files.findIndex(f => matches(item, imageName(f) ?? f.toLowerCase()))
  if (hit >= 0 || linkedByName(items)) return hit
  return itemIndex < files.length ? itemIndex : -1
}
