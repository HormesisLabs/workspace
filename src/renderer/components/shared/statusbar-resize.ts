/** Installs chrome controls once. The fitter owns all measurements and readable limits.
 * Self-contained so browser regressions exercise these exact pointer/keyboard handlers. */
export function installStatusBarResize(footer: HTMLElement, fit: (footer: HTMLElement) => number): () => void {
  // Spelled here, not through kbd(): this function runs on its own in a page (see above).
  const undoKey = /Mac|iPhone|iPad/i.test(navigator.platform) ? '⌘Z' : 'Ctrl+Z'
  const names = ['notice', 'monitors', 'accounts', 'health', 'counters']
  const selectors = ['.statusbar-lead', '.statusbar-monitors', '.statusbar-accounts', '.statusbar-health', '.statusbar-counters']
  const storageKey = 'workspace.statusbar.reservations.v1'
  type Reservations = Record<string, number>
  let saved: Reservations = {}
  try {
    const parsed = JSON.parse(localStorage.getItem(storageKey) || '{}')
    for (const name of names) if (typeof parsed?.[name] === 'number' && Number.isFinite(parsed[name]) && parsed[name] > 0) saved[name] = parsed[name]
  } catch { /* unavailable or malformed storage */ }
  const apply = (values: Reservations) => {
    for (const name of names) {
      const attr = `data-reserve-${name}`
      if (values[name] === undefined) footer.removeAttribute(attr)
      else footer.setAttribute(attr, String(values[name]))
    }
    fit(footer)
  }
  const persist = () => { try { localStorage.setItem(storageKey, JSON.stringify(saved)) } catch { /* unavailable storage */ } }
  const undo: Reservations[] = [], redo: Reservations[] = []
  const remember = () => { undo.push({ ...saved }); if (undo.length > 20) undo.shift(); redo.length = 0 }
  let active: { handle: HTMLElement; pointer: number; x: number; width: number; name: string; min: number; max: number } | undefined
  const feedback = document.createElement('output')
  feedback.className = 'statusbar-resize-feedback'
  const cancel = () => { active?.handle.removeAttribute('data-dragging'); active = undefined; feedback.remove(); apply(saved) }
  const cleanups: Array<() => void> = []
  names.forEach((name, i) => {
    const segment = footer.querySelector<HTMLElement>(selectors[i])
    if (!segment) return
    segment.querySelector('[data-status-resize]')?.remove()
    const handle = document.createElement('span')
    handle.className = 'statusbar-segment-resize'
    handle.dataset.statusResize = name
    handle.setAttribute('role', 'separator'); handle.tabIndex = 0
    handle.setAttribute('aria-label', `Resize ${name} segment`); handle.setAttribute('aria-orientation', 'vertical')
    handle.title = `Resize ${name} · drag or arrow keys · double-click for automatic · Escape cancels · ${undoKey} undoes resize`
    const limits = () => ({ min: Number(segment.dataset.segmentMin) || 0, max: Number(segment.dataset.segmentMax) || segment.getBoundingClientRect().width })
    const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value))
    const down = (e: PointerEvent) => {
      if (e.button !== 0) return
      e.preventDefault(); handle.focus(); handle.setPointerCapture(e.pointerId)
      active = { handle, pointer: e.pointerId, x: e.clientX, width: segment.getBoundingClientRect().width, name, ...limits() }
      handle.setAttribute('data-dragging', '')
    }
    const move = (e: PointerEvent) => {
      if (!active || active.pointer !== e.pointerId || active.handle !== handle) return
      apply({ ...saved, [name]: clamp(active.width + e.clientX - active.x, active.min, active.max) })
      feedback.textContent = `${name} · ${Math.round(segment.getBoundingClientRect().width)} px`
      feedback.style.left = `${Math.max(4, Math.min(window.innerWidth - 180, e.clientX + 10))}px`
      feedback.style.top = `${Math.max(4, e.clientY - 32)}px`
      if (!feedback.isConnected) document.body.append(feedback)
    }
    const up = (e: PointerEvent) => {
      if (!active || active.pointer !== e.pointerId || active.handle !== handle) return
      remember(); saved[name] = clamp(active.width + e.clientX - active.x, active.min, active.max)
      persist(); cancel()
      if (handle.hasPointerCapture(e.pointerId)) handle.releasePointerCapture(e.pointerId)
    }
    const auto = () => { remember(); delete saved[name]; persist(); cancel() }
    const key = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault(); e.stopPropagation()
        const from = e.shiftKey ? redo : undo, to = e.shiftKey ? undo : redo, previous = from.pop()
        if (previous) { to.push({ ...saved }); saved = previous; persist(); cancel() }
      } else if (e.key === 'Home' || e.key === 'Enter') { e.preventDefault(); auto() }
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault(); e.stopPropagation(); remember()
        const { min, max } = limits()
        saved[name] = clamp(segment.getBoundingClientRect().width + (e.key === 'ArrowRight' ? 16 : -16), min, max)
        persist(); cancel()
      }
    }
    handle.addEventListener('pointerdown', down); handle.addEventListener('pointermove', move); handle.addEventListener('pointerup', up)
    handle.addEventListener('pointercancel', cancel); handle.addEventListener('lostpointercapture', cancel)
    handle.addEventListener('dblclick', auto); handle.addEventListener('keydown', key)
    segment.append(handle)
    cleanups.push(() => handle.remove())
  })
  const escape = (e: KeyboardEvent) => { if (e.key === 'Escape' && active) { e.preventDefault(); cancel() } }
  const resized = () => { if (active) cancel() }
  window.addEventListener('keydown', escape); window.addEventListener('resize', resized)
  apply(saved)
  return () => { window.removeEventListener('keydown', escape); window.removeEventListener('resize', resized); cleanups.forEach(fn => fn()); feedback.remove() }
}
