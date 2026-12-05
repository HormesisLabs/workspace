import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { KeyboardEvent, MouseEvent } from 'react'
import { publishHomeDockWidth } from '../lib/home-dock-width'

export const HOME_DOCK_WIDTH_KEY = 'hw.home.terminalWidth'
const MIN_WIDTH = 320

export function homeDockBounds(available: number) {
  const min = Math.min(MIN_WIDTH, available / 2)
  return { min, max: Math.max(min, available - MIN_WIDTH) }
}

/** Geometry only: the terminal grid remains in its existing React tree slot. */
export function useHomeDockResize(open: boolean) {
  const containerRef = useRef<HTMLElement>(null)
  const stopDrag = useRef<(() => void) | null>(null)
  const [available, setAvailable] = useState(0)
  const [preferred, setPreferred] = useState<number | null>(() => {
    try {
      const saved = Number(localStorage.getItem(HOME_DOCK_WIDTH_KEY))
      if (Number.isFinite(saved) && saved > 0) return saved
    } catch { /* Storage can be unavailable. */ }
    return null
  })
  useLayoutEffect(() => {
    const element = containerRef.current
    if (!element) return
    const measure = () => setAvailable(element.getBoundingClientRect().width)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  useEffect(() => () => stopDrag.current?.(), [])
  useEffect(() => { if (!open) stopDrag.current?.() }, [open])

  const { min, max } = homeDockBounds(available)
  const width = Math.min(max, Math.max(min, preferred ?? available * 0.48))
  // 684: an explicit Arrange packs for the Home view (the map plus this dock), read at its click (`homeArrangeArea`).
  useLayoutEffect(() => { publishHomeDockWidth(open && available > 0 ? width : 0) }, [open, available, width])
  useEffect(() => () => publishHomeDockWidth(0), [])
  const persist = (next: number | null) => {
    setPreferred(next)
    try {
      if (next === null) localStorage.removeItem(HOME_DOCK_WIDTH_KEY)
      else localStorage.setItem(HOME_DOCK_WIDTH_KEY, String(next))
    } catch { /* Keep resizing functional without storage. */ }
  }
  const onMouseDown = (event: MouseEvent) => {
    if (event.button !== 0) return
    event.preventDefault()
    event.stopPropagation()
    stopDrag.current?.()
    const startX = event.clientX
    const startWidth = width
    let latest = width
    const cursor = document.body.style.cursor
    const userSelect = document.body.style.userSelect
    const move = (ev: globalThis.MouseEvent) => {
      const bounds = homeDockBounds(containerRef.current?.getBoundingClientRect().width ?? available)
      latest = Math.min(bounds.max, Math.max(bounds.min, startWidth + startX - ev.clientX))
      setPreferred(latest)
    }
    const stop = () => {
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', stop)
      window.removeEventListener('blur', stop)
      document.body.style.cursor = cursor
      document.body.style.userSelect = userSelect
      stopDrag.current = null
      persist(latest)
    }
    stopDrag.current = stop
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', stop)
    window.addEventListener('blur', stop)
  }
  const onKeyDown = (event: KeyboardEvent) => {
    const next = event.key === 'ArrowLeft' ? width + 24
      : event.key === 'ArrowRight' ? width - 24
        : event.key === 'Home' ? min : event.key === 'End' ? max : null
    if (next === null) return
    event.preventDefault()
    event.stopPropagation()
    persist(Math.min(max, Math.max(min, next)))
  }
  return {
    containerRef,
    width: available > 0 ? width : '48%',
    separatorProps: {
      role: 'separator',
      tabIndex: 0,
      'aria-label': 'Resize Home terminal preview',
      'aria-orientation': 'vertical' as const,
      'aria-valuemin': Math.round(min),
      'aria-valuemax': Math.round(max),
      'aria-valuenow': Math.round(width),
      onMouseDown,
      onKeyDown,
      onDoubleClick: () => persist(null),
    },
  }
}
