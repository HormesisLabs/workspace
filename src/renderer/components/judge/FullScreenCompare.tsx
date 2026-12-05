import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { compareScale, judgeFileUrl } from './judge-model'
import type { Size } from './zoom-model'

export interface CompareEntry {
  label: string
  note?: string
  recommended?: boolean
  src?: string
  content?: ReactNode
  action?: ReactNode
  pick?: () => void
  onSelect?: () => void
}

/** A window-sized portal: floating/anchored cards must never constrain the comparison. */
export function FullScreenCompare({ entries, initial, error, onClose }: { entries: CompareEntry[]; initial: number; error?: string | null; onClose: () => void }) {
  const [index, setIndex] = useState(initial)
  const [natural, setNatural] = useState<Record<string, Size>>({})
  const [failed, setFailed] = useState<Record<string, boolean>>({})
  const [view, setView] = useState<Size>({ w: 0, h: 0 })
  const root = useRef<HTMLDivElement>(null)
  const id = useId()
  const stage = useRef<HTMLDivElement>(null)
  const entry = entries[index] ?? entries[0]
  const select = (i: number) => { const next = (i + entries.length) % entries.length; setIndex(next); entries[next].onSelect?.() }

  useLayoutEffect(() => {
    const opener = document.activeElement as HTMLElement | null
    entries[initial]?.onSelect?.()
    root.current?.focus()
    // The portal sits alongside the app; background controls are inert while comparing.
    const siblings = [...document.body.children].filter((el): el is HTMLElement => el instanceof HTMLElement && el !== root.current)
    const previous = siblings.map(el => el.inert)
    siblings.forEach(el => { el.inert = true })
    return () => { siblings.forEach((el, i) => { el.inert = previous[i] }); if (opener?.isConnected) opener.focus() }
  }, [])
  useLayoutEffect(() => {
    const el = stage.current!
    const measure = () => setView({ w: el.clientWidth, h: el.clientHeight })
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure); observer.observe(el)
    return () => observer.disconnect()
  }, [])
  useLayoutEffect(() => {
    root.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }, [index])

  const pictures = entries.filter(e => e.src && !failed[e.src])
  const scale = compareScale(view, pictures.map(e => natural[e.src!]))
  const sizes = pictures.map(e => natural[e.src!]).filter((s): s is Size => !!s)
  // One canvas and one scale for the whole card, including differently-sized images.
  const canvas = scale !== null ? { width: Math.max(...sizes.map(s => s.w)) * scale, height: Math.max(...sizes.map(s => s.h)) * scale } : undefined
  return createPortal(
    <div ref={root} className="jd-fullscreen" role="dialog" aria-modal="true" aria-label="Compare full screen" tabIndex={-1}
      onKeyDown={e => {
        e.stopPropagation()
        const target = e.target as HTMLElement
        if (e.key === 'Tab') {
          const buttons = [...root.current!.querySelectorAll<HTMLElement>('button:not(:disabled):not([tabindex="-1"]), [tabindex="0"], input:not(:disabled)')]
          const first = buttons[0], last = buttons[buttons.length - 1]
          if (e.shiftKey && (target === first || target === root.current)) { e.preventDefault(); last?.focus() }
          else if (!e.shiftKey && (target === last || target === root.current)) { e.preventDefault(); first?.focus() }
          return
        }
        if (e.key === 'Escape' || (!e.metaKey && !e.ctrlKey && e.key.toLowerCase() === 'f')) { e.preventDefault(); onClose(); return }
        if (target.matches('input, textarea, [contenteditable="true"], [role="slider"]') || e.metaKey || e.ctrlKey || e.altKey) return
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); select(index + (e.key === 'ArrowLeft' ? -1 : 1)) }
        else if (/^[1-4]$/.test(e.key) && +e.key <= entries.length) { e.preventDefault(); select(+e.key - 1) }
        else if (e.key === 'Enter' && (!target.closest('button') || target.getAttribute('role') === 'tab')) { e.preventDefault(); entry.pick?.() }
      }}>
      <div className="jd-fullscreen-stage" id={`${id}-stage`} role="tabpanel" aria-labelledby={`${id}-tab-${index}`} ref={stage} onDoubleClick={e => { if (!(e.target as HTMLElement).closest('button, input, [role="slider"]')) onClose() }}>
        <div className="jd-fullscreen-canvas" style={canvas}>
          {entries.map((item, i) => item.src && <img key={`${i}:${item.src}`} src={judgeFileUrl(item.src)} alt={item.label} draggable={false}
            aria-hidden={i !== index} data-active={i === index} style={scale !== null && natural[item.src] ? { width: natural[item.src].w * scale, height: natural[item.src].h * scale } : { visibility: 'hidden' }}
            onLoad={e => { const { naturalWidth: w, naturalHeight: h } = e.currentTarget; if (w && h) setNatural(n => ({ ...n, [item.src!]: { w, h } })) }}
            onError={() => setFailed(f => ({ ...f, [item.src!]: true }))} />)}
        </div>
        {entry.src && failed[entry.src] && <p role="alert">Couldn't load {entry.label}. Close and reopen the card to retry.</p>}
        {entry.src && !failed[entry.src] && scale === null && <p role="status">Loading pictures…</p>}
        {!entry.src && (entry.content ?? <p>No picture for this option</p>)}
      </div>
      <header className="jd-fullscreen-head">
        <div aria-live="polite"><strong>{entry.label}</strong>{entry.recommended && <span> · Recommended</span>}{entry.note && <p>{entry.note}</p>}</div>
        <button type="button" onClick={onClose} aria-label="Close full screen">Close <kbd>Esc</kbd></button>
      </header>
      <footer className="jd-fullscreen-foot">
        <div className="jd-fullscreen-tabs" role="tablist" aria-label="Pictures and options">
          {entries.map((item, i) => <button type="button" key={i} id={`${id}-tab-${i}`} role="tab" aria-controls={`${id}-stage`} aria-selected={i === index} tabIndex={i === index ? 0 : -1}
            onClick={() => select(i)} onKeyDown={e => { if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); e.stopPropagation(); const next = (i + (e.key === 'ArrowLeft' ? -1 : 1) + entries.length) % entries.length; select(next); (e.currentTarget.parentElement!.children[next] as HTMLElement).focus() } }}>
            {i + 1} · {item.label}
          </button>)}
        </div>
        {error && <p role="alert">{error}</p>}
        <div className="jd-fullscreen-actions"><span>← → Switch · 1–4 Select · Enter Pick · F Close</span>{entry.action}</div>
      </footer>
    </div>, document.body)
}
