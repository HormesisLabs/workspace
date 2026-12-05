/**
 * 514: which components rendered in each React commit, by name.
 *
 * Wrap the tree in `<Profiler id="…" onRender={counter.onRender}>` and render it into a container passed to
 * `counter.attach` first. React calls onRender in every commit's layout phase, when the committed tree is already the
 * root's `current`; the counter walks it there. (The DevTools hook would be simpler, but React reads it once when react-dom
 * loads, and setup.ts loads react-dom before any test file runs.)
 *
 * A component counts as rendered in a commit when React ran it (the PerformedWork flag) or mounted it. A subtree React
 * bailed out of (same child fibers as the previous commit) is skipped: its fibers keep flags from an older commit.
 */

type Fiber = {
  tag: number
  flags: number
  type: unknown
  elementType: unknown
  child: Fiber | null
  sibling: Fiber | null
  alternate: Fiber | null
  stateNode: unknown
}

/** FunctionComponent, ClassComponent, ForwardRef, SimpleMemoComponent. A MemoComponent (14) is counted on its inner fiber. */
const COMPONENT_TAGS = new Set([0, 1, 11, 15])
const PERFORMED_WORK = 1

function nameOf(f: Fiber): string {
  type Named = { displayName?: string; name?: string }
  const t = (f.elementType ?? f.type) as (Named & { type?: Named; render?: Named }) | null
  if (!t) return 'Anonymous'
  const inner = t.type ?? t.render
  return t.displayName || t.name || inner?.displayName || inner?.name || 'Anonymous'
}

export interface RenderedComponent {
  name: string
  /** Names of the rendered component ancestors, outermost first. */
  path: string[]
}

export interface RenderCounter {
  /** Every component that rendered since the last reset, in commit order. */
  rendered: RenderedComponent[]
  commits: number
  /** The container the tree is rendered into; call before the first render. */
  attach(container: Element): void
  /** The `onRender` of a Profiler around the whole tree. */
  onRender(): void
  reset(): void
  /** name -> renders since the last reset */
  counts(): Record<string, number>
}

export function createRenderCounter(): RenderCounter {
  let container: Element | null = null
  const visit = (fiber: Fiber, path: string[]) => {
    const prev = fiber.alternate
    let below = path
    if (COMPONENT_TAGS.has(fiber.tag) && (!prev || (fiber.flags & PERFORMED_WORK) === PERFORMED_WORK)) {
      const name = nameOf(fiber)
      counter.rendered.push({ name, path })
      below = [...path, name]
    }
    if (prev && fiber.child === prev.child) return
    for (let c = fiber.child; c; c = c.sibling) visit(c, below)
  }
  const counter: RenderCounter = {
    rendered: [],
    commits: 0,
    attach(el) { container = el },
    onRender() {
      if (!container) throw new Error('render-counts: attach(container) before rendering')
      const key = Object.keys(container).find((k) => k.startsWith('__reactContainer$'))
      const root = key ? ((container as unknown as Record<string, Fiber>)[key].stateNode as { current: Fiber }) : null
      if (!root) throw new Error('render-counts: no React root on the attached container')
      counter.commits++
      visit(root.current, [])
    },
    reset() { counter.rendered = []; counter.commits = 0 },
    counts() {
      const out: Record<string, number> = {}
      for (const r of counter.rendered) out[r.name] = (out[r.name] ?? 0) + 1
      return out
    },
  }
  return counter
}
