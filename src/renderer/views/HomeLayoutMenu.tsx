import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import './home-layout-menu.css'
import type { FitMode } from './home-layout'
import type { LayoutViewport } from './home-layout-engine'
import type { useHomeLayout } from './useHomeLayout'
import { layoutScope } from './home/layout-scope'
import { constraintKeyOfLayoutKey, toggleHomePin, useHomeConstraints } from './home/constraints-store'
import { isMac, kbd } from '../lib/platform'

type HomeLayoutApi = Pick<ReturnType<typeof useHomeLayout>, 'autoArrange' | 'arrangement' | 'undoArrange' | 'selectedKeys' | 'fitMode' | 'setFitMode'> & Partial<Pick<ReturnType<typeof useHomeLayout>, 'arrangeSelection' | 'arrangeScope' | 'resetScope' | 'canUndo' | 'undoMessage' | 'rearrangeAll'>>
export interface HomeLayoutTarget { key: string; title: string; kind: string }

export const FIT_LABEL: Record<FitMode, { name: string; detail: string }> = {
  'fit-content': { name: 'Fit container to content', detail: 'The boundary follows its visible cards.' },
  'content-to-container': { name: 'Fit content to container', detail: 'The boundary stays; cards compress in place to fit it.' },
}

/** 447 (founder: "We should be able to easily access this"): ⇧⌘L (Ctrl+Shift+L elsewhere) opens the Layout menu from the map. */
export const LAYOUT_MENU_KEYS = { label: kbd('⇧⌘L'), aria: isMac ? 'Meta+Shift+L' : 'Control+Shift+L' }

/** The Layout items (223, 275 r3), shared by the toolbar's Layout menu and the map's right-click menu (447): Arrange (the
 * selection's arrange or tidy, else the map), Undo, Reset, the selection's tidy and the selected container's fit mode.
 * Every item names what it acts on. `onDone` closes whichever menu shows them, after the item runs. */
export function LayoutItems({ layout, area, containers, onDone }: { layout: HomeLayoutApi; area: LayoutViewport; containers: HomeLayoutTarget[]; onDone: () => void }) {
  const selected = layout.selectedKeys.size === 1 ? containers.find(c => layout.selectedKeys.has(c.key)) : undefined
  // 458: the selected project's pin (what makes Arrange keep it); the same pin the Inspector and the frame's glyph show.
  // The pin itself, not "pinned or locked" (r1 review: a locked project read as pinned, and its Unpin ADDED a saved pin).
  const pins = useHomeConstraints(), pinKey = selected ? constraintKeyOfLayoutKey(selected.key) : undefined
  const pinned = selected?.kind === 'project' && !!pinKey && pins.pinned.has(pinKey)
  const locked = selected?.kind === 'project' && !!pinKey && pins.locked.has(pinKey)
  const choose = (mode: FitMode) => { if (selected) layout.setFitMode(selected.key, mode); onDone() }
  const count = layout.selectedKeys.size
  // §16: what Arrange acts on — the selection when there is one, else the map. Said on the chip and in the tooltip.
  const scope = layoutScope(layout.selectedKeys, key => containers.find(c => c.key === key)?.title)
  const arrange = () => { if (layout.arrangeScope) layout.arrangeScope(area); else layout.autoArrange(area) }
  const canUndo = layout.canUndo ?? !!layout.arrangement
  const undoLabel = layout.undoMessage ? `Undo ${layout.undoMessage.charAt(0).toLowerCase()}${layout.undoMessage.slice(1)}` : 'Undo'
  const where = scope.kind === 'map' ? 'map' : scope.label
  const resetName = scope.kind === 'map' ? 'Reset layout' : `Reset ${scope.label} layout`
  return <>
    {/* 275 r3 (VERDICT F2): one row per action. With a selection, Arrange IS the selection's arrange (several) or tidy
        (one), so it carries that shortcut and the old "Arrange N selected · moves N" / "Tidy up 1 selected" rows are gone. */}
    <button type="button" role="menuitem" data-layout-action="arrange" data-scope={scope.kind} onClick={() => { arrange(); onDone() }} title={scope.kind === 'map' ? 'Arrange every project and group to fit the visible map. Undo restores the previous layout.' : scope.kind === 'one' ? `Tidy ${scope.label} in place. Nothing else moves.` : `Pack the ${scope.label} together where they are. Nothing else moves.`}>Arrange {where}{scope.kind !== 'map' && layout.arrangeSelection && <kbd aria-hidden>{kbd(scope.kind === 'many' ? '⌃⌥A' : '⌃⌥T')}</kbd>}</button>
    {/* Several selected: tidying each in place is a different action from packing them together. */}
    {scope.kind === 'many' && layout.arrangeSelection && <button type="button" role="menuitem" data-layout-action="tidy" title="Tidy the selected items in place and re-pack the interior of selected containers. Nothing else moves." onClick={() => { layout.arrangeSelection!('tidy', area); onDone() }}>Tidy up {count} selected<kbd aria-hidden>{kbd('⌃⌥T')}</kbd></button>}
    {scope.kind !== 'map' && <button type="button" role="menuitem" data-layout-action="arrange-map" title="Arrange every project and group to fit the visible map. Undo restores the previous layout." onClick={() => { layout.autoArrange(area); onDone() }}>Arrange whole map</button>}
    {/* 266 B1 (HEIGHT.md): Arrange keeps what was placed by hand; this re-flows it too (pins and locks still hold). */}
    {layout.rearrangeAll && <button type="button" role="menuitem" data-layout-action="rearrange-all" title="Arrange the whole map, including cards and containers you placed by hand. Pinned and locked items stay. Undo restores your placement." onClick={() => { layout.rearrangeAll!(area); onDone() }}>Re-arrange all</button>}
    <button type="button" role="menuitem" data-layout-action="undo" disabled={!canUndo} onClick={() => { layout.undoArrange(); onDone() }}>{undoLabel}<kbd aria-hidden>{kbd('⌘Z')}</kbd></button>
    {layout.resetScope && <button type="button" role="menuitem" data-layout-action="reset" onClick={() => { layout.resetScope!(area); onDone() }} title={scope.kind === 'map' ? 'Reset the whole map to its default layout' : `Reset ${scope.label} to its default layout. Nothing else moves.`}>{resetName}</button>}
    {/* 275 r3: a container's fit shows only when one container is selected — never a hint row above greyed radios.
        One line per row; the detail is the tooltip. */}
    {selected?.kind === 'project' && <button type="button" role="menuitemcheckbox" aria-checked={pinned} data-layout-action="pin" title={locked ? `${selected.title} is locked, which also holds it. ${pinned ? 'Unpin: the pin is removed; the lock still holds it until you unlock it.' : 'Pin: it stays held after you unlock it.'}` : pinned ? `Unpin ${selected.title}: Arrange may move it again.` : `Pin ${selected.title} where it is: Arrange packs everything else around it.`} onClick={() => { toggleHomePin(selected.key); onDone() }}>{pinned ? `Unpin ${selected.title}` : `Pin ${selected.title} in place`}</button>}
    {selected && <div role="group" aria-label={`Fit ${selected.kind} ${selected.title}`} className="home-layout-fit">
      <p className="home-layout-hint">{`${selected.kind[0].toUpperCase()}${selected.kind.slice(1)} ${selected.title}`}</p>
      {(Object.keys(FIT_LABEL) as FitMode[]).map(mode => <button key={mode} type="button" role="menuitemradio" aria-checked={layout.fitMode(selected.key) === mode} title={FIT_LABEL[mode].detail} onClick={() => choose(mode)}>
        <span>{FIT_LABEL[mode].name}</span>
      </button>)}
    </div>}
  </>
}

/** Home map header toolbar: ONE "Layout ▾" menu (223). Every item names what it acts on — the scope the toolbar's Scope chip
 * shows; with a selection the button names it too ("Layout · BirdBite", 447). `area` is the visible map area in px (dock and
 * rails excluded). `openRequest` (447): each new value opens the menu, its first item focused (⇧⌘L on the map). 447 r2 (Hani F.):
 * only a value that changes while this menu is mounted — one it had at mount is never replayed — and folded into a closed
 * "⋯" (the toolbar keeps it mounted, hidden) it opens under "⋯", the focus returning there. */
export function HomeLayoutMenu({ layout, area, containers, openRequest }: { layout: HomeLayoutApi; area: LayoutViewport; containers: HomeLayoutTarget[]; openRequest?: number }) {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null), popover = useRef<HTMLDivElement>(null)
  /** Opened from the keyboard: the first item takes the focus once the menu is placed (`focusTick` re-runs it when open). */
  const focusFirst = useRef(false)
  const [focusTick, setFocusTick] = useState(0)
  /** The request this menu has answered: the value at mount counts as answered (447 r2: no replay on a remount). */
  const answered = useRef(openRequest)
  /** Where the menu hangs and the focus returns: its own button, or — folded into a closed "⋯", the button hidden — "⋯". */
  const anchor = (): HTMLElement | null => !button.current?.closest('[hidden]') ? button.current : root.current?.closest('.home-map-toolbar')?.querySelector<HTMLElement>('.home-toolbar-more-button') ?? button.current
  // 266 A5 (founder, 150.png): the menu is portalled and fixed, above the docked terminal, and kept inside the window
  // (the ⋯ panel's rule, HomeMapToolbar). In place it was clipped at the map's edge and ran under the dock.
  const [place, setPlace] = useState<{ top: number; left: number; maxHeight: number }>()
  useLayoutEffect(() => {
    if (!open) { setPlace(undefined); return }
    const measure = () => {
      const b = anchor()?.getBoundingClientRect(), width = popover.current?.getBoundingClientRect().width ?? 240
      if (!b) return
      const top = b.bottom + 4, left = Math.max(8, Math.min(b.left, window.innerWidth - width - 8)), maxHeight = Math.max(120, window.innerHeight - top - 8)
      setPlace(prev => prev && prev.top === top && prev.left === left && prev.maxHeight === maxHeight ? prev : { top, left, maxHeight })
    }
    measure()
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [open])
  useEffect(() => {
    if (!open) return
    const outside = (e: PointerEvent) => { const t = e.target as Node; if (!root.current?.contains(t) && !popover.current?.contains(t)) setOpen(false) }
    document.addEventListener('pointerdown', outside)
    return () => document.removeEventListener('pointerdown', outside)
  }, [open])
  useEffect(() => {
    if (!openRequest || openRequest === answered.current) return
    answered.current = openRequest; focusFirst.current = true; setOpen(true); setFocusTick(n => n + 1)
  }, [openRequest])
  useEffect(() => {
    if (!open || !place || !focusFirst.current) return
    focusFirst.current = false
    popover.current?.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled), [role="menuitemradio"]')?.focus()
  }, [open, place, focusTick])
  const scope = layoutScope(layout.selectedKeys, key => containers.find(c => c.key === key)?.title)
  const title = `${scope.kind === 'map' ? 'Arrange, reset and fit the map' : `Arrange, reset and fit ${scope.label}`} (${LAYOUT_MENU_KEYS.label})`
  return <div ref={root} className="home-layout-menu" onKeyDown={e => { if (e.key === 'Escape' && open) { e.stopPropagation(); setOpen(false) } }}>
    <button ref={button} type="button" aria-haspopup="menu" aria-expanded={open} aria-keyshortcuts={LAYOUT_MENU_KEYS.aria} onClick={() => setOpen(!open)} title={title}>
      {/* The name stays "Layout"; the scope it shows is said by the tooltip (its description) for a screen reader. */}
      Layout{scope.kind !== 'map' && <span aria-hidden className="home-layout-target"> · {scope.label}</span>}<span aria-hidden className="home-layout-caret">▾</span>
    </button>
    {/* 447: `data-toolbar-popover` — folded into the toolbar's "⋯", this popover is part of that panel (HomeMapToolbar). */}
    {open && createPortal(<div ref={popover} role="menu" aria-label="Layout" className="home-layout-popover" data-no-drag data-toolbar-popover data-placed={place ? '' : undefined}
      style={place ? { top: place.top, left: place.left, maxHeight: place.maxHeight } : undefined}
      onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); anchor()?.focus() } }}>
      <LayoutItems layout={layout} area={area} containers={containers} onDone={() => setOpen(false)} />
    </div>, document.body)}
    {/* The Undo toast on the map (home/UndoToast.tsx) carries the arrange's count and Undo; the menu keeps its items. */}
  </div>
}
