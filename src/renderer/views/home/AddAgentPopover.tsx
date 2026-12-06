import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { HomeIcon, ProviderTile } from '../../components/icons/HomeIcon'
import type { MapSpawnProvider } from './map-spawn'
import { kbd } from '../../lib/platform'

export interface AddAgentChoice { provider: MapSpawnProvider; name: string; brief: string }

const POPOVER_W = 290, POPOVER_GAP = 14

/** Where the popover sits: beside the click, flipped left or up to stay inside the surface. Pure. */
export function popoverPosition(at: { x: number; y: number }, surface: { width: number; height: number }, size = { width: POPOVER_W, height: 200 }): { left: number; top: number } {
  const right = at.x + POPOVER_GAP + size.width <= surface.width
  const left = right ? at.x + POPOVER_GAP : Math.max(8, at.x - POPOVER_GAP - size.width)
  const top = Math.max(8, Math.min(at.y - 20, surface.height - size.height - 8))
  return { left, top }
}

/**
 * 200: the add-agent popover at the click (judge f03b5720). Provider (Claude by default), an optional name and an
 * optional brief. ↵ spawns (⇧↵ is a new line in the brief), Esc cancels. While the spawn runs the button says so;
 * a failure is shown here, in place (§32.5), and the popover stays open with what was typed.
 */
export function AddAgentPopover({ at, surface, where, onSpawn, onCancel }: {
  at: { x: number; y: number }; surface: { width: number; height: number }; where: string
  onSpawn: (choice: AddAgentChoice) => Promise<void>; onCancel: () => void
}) {
  const [provider, setProvider] = useState<MapSpawnProvider>('claude')
  const [name, setName] = useState('')
  const [brief, setBrief] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const nameRef = useRef<HTMLInputElement>(null)
  useEffect(() => { nameRef.current?.focus({ preventScroll: true }) }, [])
  const spawn = async () => {
    if (busy) return
    setBusy(true); setError(undefined)
    try { await onSpawn({ provider, name: name.trim(), brief: brief.trim() }) } catch (err) { setError(err instanceof Error ? err.message : String(err)); setBusy(false) }
  }
  const keys = (e: React.KeyboardEvent) => {
    e.stopPropagation() // the map's own keys (V / H / A, Escape, arrows) never see what is typed here
    if (e.key === 'Escape') { e.preventDefault(); onCancel(); return }
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void spawn() }
  }
  const pos = popoverPosition(at, surface)
  return <div className="map-add-popover" role="dialog" aria-label={`New agent in ${where}`} style={{ left: pos.left, top: pos.top }}
    onKeyDown={keys} onPointerDown={e => e.stopPropagation()} onContextMenu={e => e.stopPropagation()}>
    <div className="map-add-where"><HomeIcon id="group" size={12} />New agent in <b>{where}</b></div>
    <div className="map-add-provider" role="radiogroup" aria-label="Provider">
      {(['claude', 'codex'] as const).map(p => <button key={p} type="button" role="radio" aria-checked={provider === p} disabled={busy} onClick={() => setProvider(p)}>
        <ProviderTile provider={p} />{p === 'claude' ? 'Claude' : 'Codex'}
      </button>)}
    </div>
    <input ref={nameRef} className="map-add-field" aria-label="Name" placeholder="Name (optional)" value={name} maxLength={80} disabled={busy} onChange={e => setName(e.target.value)} />
    <textarea className="map-add-field map-add-brief" aria-label="Brief" placeholder="Brief (optional): what should it do first?" value={brief} rows={2} disabled={busy} onChange={e => setBrief(e.target.value)} />
    {error && <div className="map-add-error" role="alert">{error}</div>}
    {/* PM ruling 25 Sep: a spawn is a real process, never an undo step — said before it happens. */}
    <p className="map-add-note">Starts a real agent · Undo won't stop it; stop it from its card</p>
    <div className="map-add-foot">
      <span><kbd>Esc</kbd> cancel · <kbd>{kbd('⇧↵')}</kbd> new line</span>
      <button type="button" className="map-add-go" disabled={busy} onClick={() => void spawn()}>{busy ? 'Starting…' : <>Spawn <kbd>↵</kbd></>}</button>
    </div>
  </div>
}

/** A click where an agent can't go: the reason, at the click, gone after a moment (§4 never a silent no-op). */
export function AddAgentRefusal({ at, reason, onDone }: { at: { x: number; y: number }; reason: string; onDone: () => void }) {
  useEffect(() => { const t = setTimeout(onDone, 2600); return () => clearTimeout(t) }, [onDone])
  return <div className="map-add-refusal" role="status" style={{ left: at.x + 12, top: at.y + 12 }}>{reason}</div>
}

/** The map's right-click menu shell (200; 224 shares it with the agent card's menu): opens at the pointer, takes
 *  the keyboard, closes on Escape, on a pointer outside it, and after an item runs.
 *  275 (founder, 160.png: a gold ring on the first item): like a native menu, it opens with NO item highlighted — the
 *  menu itself takes focus; ↓/↑ (Home/End) move through the enabled items, Enter runs one. */
function MapMenu({ at, label, onClose, children }: { at: { x: number; y: number }; label: string; onClose: () => void; children: ReactNode }) {
  const root = useRef<HTMLDivElement>(null)
  // 447: a taller menu (the Layout items) opened near the map's bottom or right edge moves up / left to stay inside it.
  const [shift, setShift] = useState({ x: 0, y: 0 })
  useLayoutEffect(() => {
    const el = root.current, box = el?.offsetParent?.getBoundingClientRect()
    if (!el || !box) return
    const r = el.getBoundingClientRect()
    setShift({ x: Math.min(0, box.width - 4 - (at.x + r.width)), y: Math.min(0, box.height - 4 - (at.y + r.height)) })
  }, [at.x, at.y])
  useEffect(() => {
    root.current?.focus({ preventScroll: true })
    const away = (e: PointerEvent) => { if (!(e.target as Element).closest?.('.map-canvas-menu')) onClose() }
    window.addEventListener('pointerdown', away, true)
    return () => window.removeEventListener('pointerdown', away, true)
  }, [onClose])
  const move = (key: string) => {
    // 447 r2 (Hani F.): every actionable menu role, so the Layout section's fit choices (menuitemradio) are reachable too.
    const items = [...(root.current?.querySelectorAll<HTMLButtonElement>(':is([role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"]):not(:disabled)') ?? [])]
    if (!items.length) return
    const at = items.indexOf(document.activeElement as HTMLButtonElement)
    const next = key === 'Home' ? 0 : key === 'End' ? items.length - 1 : key === 'ArrowDown' ? (at + 1) % items.length : (at <= 0 ? items.length : at) - 1
    items[next].focus({ preventScroll: true })
  }
  return <div ref={root} tabIndex={-1} className="map-canvas-menu" role="menu" aria-label={label} style={{ left: Math.max(4, at.x + shift.x), top: Math.max(4, at.y + shift.y) }}
    onKeyDown={e => {
      e.stopPropagation()
      if (e.key === 'Escape') { e.preventDefault(); onClose() }
      else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) { e.preventDefault(); move(e.key) }
    }} onPointerDown={e => e.stopPropagation()} onContextMenu={e => e.preventDefault()}>
    {children}
  </div>
}

/** Right-click on empty canvas. 447 (founder: "We should be able to easily access this"): `layout` is the Layout menu's
 *  items (HomeLayoutMenu's LayoutItems), under the canvas commands, naming their scope as they do in the toolbar. */
export function CanvasMenu({ at, onAddAgent, onSelectAll, onFit, onClose, layout }: { at: { x: number; y: number }; onAddAgent: () => void; onSelectAll: () => void; onFit: () => void; onClose: () => void; layout?: ReactNode }) {
  const item = (label: string, key: string, run: () => void) =>
    <button type="button" role="menuitem" onClick={() => { onClose(); run() }}><span>{label}</span><kbd>{key}</kbd></button>
  return <MapMenu at={at} label="Map" onClose={onClose}>
    {item('Add agent here', 'A', onAddAgent)}
    {item('Select all in view', kbd('⌘A'), onSelectAll)}
    {item('Zoom to fit', kbd('⇧1'), onFit)}
    {layout && <><div role="separator" className="map-menu-sep" /><div role="group" aria-label="Layout" className="map-menu-layout">{layout}</div></>}
  </MapMenu>
}

/** 224: an agent card's right-click menu. "Make lead of <project>" is the human's choice for any live agent.
 *  275 (founder, 163.png: "this is terrible"): when it cannot apply it is ONE disabled row with a short reason as
 *  secondary text on the same row ("Make lead of X · already lead"), never a second row repeating the action.
 *  `blocked` is that short reason, lower-case, without the project (the row already names it). */
/** 335 (founder, 5 Oct: "promoting or demoting is one click on the card"): on a lead the same single row is the inverse,
 *  "Remove as lead" (`onRemoveLead`), enabled asleep or awake — demoting is bookkeeping, it starts nothing. `blocked`
 *  disables whichever row is shown (a run's coordinator leads by its run, not by a click). */
export function AgentMenu({ at, name, project, blocked, lead, onMakeLead, onRemoveLead, onClose }: { at: { x: number; y: number }; name: string; project: string; blocked?: string; lead?: boolean; onMakeLead: () => void; onRemoveLead?: () => void; onClose: () => void }) {
  const label = lead ? `Remove as lead of ${project}` : `Make lead of ${project}`
  return <MapMenu at={at} label={`Agent ${name}`} onClose={onClose}>
    <button type="button" role="menuitem" disabled={!!blocked} aria-label={label} aria-describedby={blocked ? 'map-agent-menu-why' : undefined} onClick={() => { onClose(); if (lead) onRemoveLead?.(); else onMakeLead() }}>
      <span>{lead ? <>Remove as lead of {project}</> : <>Make lead of {project}</>}</span>
      {blocked && <span id="map-agent-menu-why" className="map-menu-why">{blocked}</span>}
    </button>
  </MapMenu>
}
