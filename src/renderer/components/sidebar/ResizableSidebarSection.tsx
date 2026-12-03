import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import './resizable-sidebar.css'
import { resizeSidebarSections } from './sidebar-section-sizes'
import { kbd } from '../../lib/platform'

const MIN = 36 // header + painted handle
const keyFor = (label: string, width: number) => `workspace.sidebar.height.${width}.${label}`
const SIZE_EVENT = 'workspace-sidebar-section-sizes'
type SizesEvent = { sidebar: Element; sizes?: Record<string, number>; persist?: boolean }
function read(key: string): number | undefined {
  try {
    const raw = localStorage.getItem(key)
    const n = Number(raw)
    return raw !== null && Number.isFinite(n) && n >= MIN ? n : undefined
  } catch { return undefined }
}

/** The section owns its viewport; expanding a tree never expands the sidebar. */
export function ResizableSidebarSection({ label, collapsed, onCollapsedChange, children, defaultHeight = '24vh', grow = false }: {
  label: string
  collapsed: boolean
  onCollapsedChange: (collapsed: boolean) => void
  children: ReactNode
  defaultHeight?: string
  grow?: boolean
}) {
  const root = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(window.innerWidth)
  const key = keyFor(label, width)
  const [height, setHeight] = useState<number | undefined>(() => read(key))
  const [preview, setPreview] = useState<number>()
  const history = useRef<Array<{ elements: HTMLElement[]; sizes: number[]; collapsed: boolean; height?: number }>>([])
  const future = useRef<typeof history.current>([])
  const drag = useRef<{ y: number; height: number; pointer: number; max: number; sections: HTMLElement[]; sizes: number[] } | undefined>(undefined)
  useEffect(() => {
    const resize = () => { setWidth(window.innerWidth); setHeight(read(keyFor(label, window.innerWidth))); setPreview(undefined); drag.current = undefined; history.current = []; future.current = [] }
    window.addEventListener('resize', resize)
    return () => window.removeEventListener('resize', resize)
  }, [label])
  const commit = (next: number | undefined) => {
    setHeight(next)
    try { if (next === undefined) localStorage.removeItem(key); else localStorage.setItem(key, String(next)) } catch { /* storage unavailable */ }
  }
  useEffect(() => {
    const receive = (e: Event) => {
      const detail = (e as CustomEvent<SizesEvent>).detail
      if (detail.sidebar !== root.current?.closest('.sidebar-type')) return
      const next = detail.sizes?.[label]
      if (detail.persist) { if (!collapsed && next !== undefined) commit(next); setPreview(undefined) }
      else setPreview(next)
    }
    window.addEventListener(SIZE_EVENT, receive)
    return () => window.removeEventListener(SIZE_EVENT, receive)
  }, [key, collapsed])
  const sections = () => Array.from(root.current?.closest('.sidebar-type')?.querySelectorAll<HTMLElement>('[data-sidebar-section]') ?? []).filter(el => el.getClientRects().length > 0)
  const remember = (elements = sections(), sizes = elements.map(el => el.getBoundingClientRect().height)) => {
    history.current = [...history.current.slice(-19), { elements, sizes, collapsed, height }]
    future.current = []
  }
  const restore = (redo: boolean) => {
    const from = redo ? future : history, to = redo ? history : future
    const saved = from.current.pop()
    if (!saved) return
    const elements = sections()
    to.current.push({ elements, sizes: elements.map(el => el.getBoundingClientRect().height), collapsed, height })
    const sidebar = root.current?.closest('.sidebar-type')
    if (sidebar) window.dispatchEvent(new CustomEvent(SIZE_EVENT, { detail: { sidebar, persist: true, sizes: Object.fromEntries(saved.elements.map((el, i) => [el.dataset.sidebarSection!, saved.sizes[i]])) } }))
    commit(saved.height); onCollapsedChange(saved.collapsed)
  }
  const resize = (next: number, persist: boolean, elements = sections(), sizes = elements.map(el => el.getBoundingClientRect().height)) => {
    const index = elements.indexOf(root.current!)
    if (index < 0) { if (persist) commit(next); else setPreview(next); return }
    const unused = Math.max(0, maximum() + (elements.length - 1) * MIN - sizes.reduce((sum, n) => sum + n, 0))
    const heights = resizeSidebarSections(sizes, index, next, MIN, elements.map(el => el.dataset.collapsed === 'true'), unused)
    const detail: SizesEvent = { sidebar: root.current!.closest('.sidebar-type')!, persist, sizes: Object.fromEntries(elements.map((el, i) => [el.dataset.sidebarSection!, heights[i]])) }
    window.dispatchEvent(new CustomEvent(SIZE_EVENT, { detail }))
    if (persist && collapsed) commit(heights[index])
  }
  const maximum = () => {
    const el = root.current
    const sidebar = el?.closest('.sidebar-type')
    if (!sidebar || !el) return Math.max(MIN, window.innerHeight - 160)
    // Leave every other visible header and the navigation/footer reachable.
    const sections = Array.from(sidebar.querySelectorAll<HTMLElement>('[data-sidebar-section]')).filter(s => s !== el && s.getClientRects().length)
    const fixed = Array.from(sidebar.children).filter(c => c.classList.contains('sb-nav') || c.hasAttribute('data-sidebar-header')).reduce((n, c) => n + c.getBoundingClientRect().height, 0)
    return Math.max(MIN, sidebar.clientHeight - fixed - sections.length * MIN)
  }
  const cancel = () => {
    const sidebar = root.current?.closest('.sidebar-type') ?? drag.current?.sections[0]?.closest('.sidebar-type')
    drag.current = undefined; setPreview(undefined)
    if (sidebar) window.dispatchEvent(new CustomEvent(SIZE_EVENT, { detail: { sidebar } }))
  }
  const autoFit = () => {
    remember()
    const fit = () => {
      const body = root.current?.querySelector<HTMLElement>('.sidebar-projects, .sidebar-recent-list, .home-work-scroll, ul')
      if (body) resize(Math.min(maximum(), body.scrollHeight + MIN), true)
      else if (root.current) commit(undefined)
    }
    onCollapsedChange(false)
    if (collapsed) requestAnimationFrame(fit)
    else fit()
  }
  useEffect(() => {
    const escape = (e: KeyboardEvent) => { if (e.key === 'Escape' && drag.current) { e.preventDefault(); cancel() } }
    window.addEventListener('keydown', escape)
    return () => { window.removeEventListener('keydown', escape); if (drag.current) cancel() }
  }, [])
  const current = preview ?? (collapsed ? MIN : height === MIN ? undefined : height)
  // 456 s3 (c): the handle's aria range is measured when this section's own size inputs change, when the sidebar or the
  // window changes size (a height-only resize changes the maximum too), and when the handle takes focus; never during
  // render: the sidebar renders on every tab change, and maximum() reads every section's rects.
  const [aria, setAria] = useState({ max: MIN, now: MIN })
  const measureAria = () => {
    const next = { max: Math.round(maximum()), now: Math.round(root.current?.clientHeight ?? MIN) }
    setAria(a => (a.max === next.max && a.now === next.now ? a : next))
  }
  useLayoutEffect(measureAria, [current, collapsed, width])
  const measureRef = useRef(measureAria)
  measureRef.current = measureAria
  useEffect(() => {
    const measure = () => measureRef.current()
    window.addEventListener('resize', measure)
    const sidebar = root.current?.closest('.sidebar-type')
    const ro = sidebar && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : undefined
    if (sidebar) ro?.observe(sidebar)
    return () => { window.removeEventListener('resize', measure); ro?.disconnect() }
  }, [])
  return <div ref={root} data-sidebar-section={label} data-collapsed={collapsed} data-dragging={preview !== undefined}
    className="resizable-sidebar-section" style={{ '--section-height': current === undefined ? defaultHeight : `${current}px`, '--section-grow': grow && height === undefined && !collapsed ? 1 : 0 } as CSSProperties}>
    <div className="resizable-sidebar-content">{children}</div>
    <div role="separator" tabIndex={0} aria-label={`Resize ${label} section`} aria-orientation="horizontal"
      aria-valuemin={MIN} aria-valuemax={aria.max} aria-valuenow={current !== undefined ? Math.round(current) : aria.now} onFocus={measureAria}
      title={`Resize ${label} · drag or use arrow keys · double-click to auto-fit · Escape cancels · ${kbd('⌘Z')} undoes resize`}
      className="sidebar-section-resize"
      onPointerDown={e => {
        if (e.button !== 0) return
        e.preventDefault()
        e.currentTarget.focus()
        e.currentTarget.setPointerCapture(e.pointerId)
        const elements = sections()
        drag.current = { y: e.clientY, height: root.current?.getBoundingClientRect().height ?? MIN, pointer: e.pointerId, max: maximum(), sections: elements, sizes: elements.map(el => el.getBoundingClientRect().height) }
      }}
      onPointerMove={e => {
        const d = drag.current
        if (d?.pointer === e.pointerId) resize(Math.max(MIN, Math.min(d.max, d.height + e.clientY - d.y)), false, d.sections, d.sizes)
      }}
      onPointerUp={e => {
        const d = drag.current
        if (!d || d.pointer !== e.pointerId) return
        const next = Math.max(MIN, Math.min(d.max, d.height + e.clientY - d.y))
        remember(d.sections, d.sizes)
        resize(next, true, d.sections, d.sizes); onCollapsedChange(next === MIN); cancel()
        if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId)
      }}
      onPointerCancel={cancel} onLostPointerCapture={cancel}
      onDoubleClick={autoFit}
      onKeyDown={e => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); e.stopPropagation(); restore(e.shiftKey); return }
        if (e.key === 'Enter' || e.key === 'Home') { e.preventDefault(); autoFit() }
        if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
          e.preventDefault(); e.stopPropagation()
          remember()
          const next = Math.max(MIN, Math.min(maximum(), (root.current?.getBoundingClientRect().height || current || MIN) + (e.key === 'ArrowDown' ? 16 : -16)))
          resize(next, true); onCollapsedChange(next === MIN)
        }
      }}>
      <span aria-hidden />
      {preview !== undefined && <output>{Math.round(preview)} px{preview === MIN ? ' · header only' : ''}</output>}
    </div>
  </div>
}
