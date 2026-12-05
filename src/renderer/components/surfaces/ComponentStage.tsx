import { useEffect, useMemo, useRef } from 'react'
import { create } from 'zustand'
import { COMPONENT_FOR_HUMAN_EVENT } from '../../../shared/component-for-human'
import { useHome } from '../../lib/open-home'
import { notificationCenter } from '../../stores/notificationCenter'
import { useTerminalStore } from '../../stores/terminalStore'
import { leaves } from '../../utils/splitTree'
import { getView } from '../../views/registry'
import '../../views/Dynamic'
import '../../views/Gallery'
import { CloseIcon } from '../shared/Icons'
import { PopOut } from './PopOut'
import { galleryPanes, stagePane, stagePartner, type StagePane } from './component-stage-model'
import { validateUISpec } from '../../../shared/uiSpec'
import { itemForImage, specItems, type SpecItem } from '../../../shared/ui-spec-items'
import { COMPONENT_ITEM_EVENT, COMPONENT_SELECT_EVENT, emitPaneLink, GALLERY_IMAGE_EVENT, GALLERY_OPEN_EVENT, onPaneLink, type ComponentItemDetail, type ComponentSelectDetail, type GalleryImageDetail, type GalleryOpenDetail } from '../../lib/pane-link-events'
import './surfaces.css'

/**
 * 222b: a component opened for the founder opens ON THE MAP. A "Look at: <name>"
 * item (its toast, its Home Work row, its map badge) puts the component pane on
 * the map's open-large surface (release218's large pop-out) instead of leaving
 * Home for the tab. Beside it, a Gallery pane the agent opened for the same
 * review (component-stage-model: same tab, else the same first two words), so
 * the "v41 UI rows (prod | release)" images and the approve buttons are on one
 * screen. Plain Esc (or ×, or the backdrop) closes it and hands the keyboard
 * back to the map, as 221's dock does. Outside Home nothing changes: the item
 * goes to the tab.
 *
 * The stage renders the pane's own registered view with the pane's live
 * viewState, so the buttons, the gallery's ← → and its index are the same pane's
 * (the tab copy stays mounted; the two read one state).
 */

type Staged = { paneId: string; /** undefined = the automatic partner; null = none. */ partnerId?: string | null }

export const useComponentStage = create<{ staged: Staged | null; show: (s: Staged) => void; setPartner: (id: string | null) => void; close: () => void }>(set => ({
  staged: null,
  show: staged => set({ staged }),
  setPartner: partnerId => set(s => s.staged ? { staged: { ...s.staged, partnerId } } : s),
  close: () => set({ staged: null }),
}))

/** Open a view pane on the map's stage. False (the caller keeps its old path) when Home is not showing or the pane is not a view. */
export function stageComponent(target: { paneId?: string }, homeVisible = useHome.getState().open): boolean {
  if (!homeVisible || !target.paneId) return false
  if (!stagePane(useTerminalStore.getState().tabs, target.paneId)) return false
  useComponentStage.getState().show({ paneId: target.paneId })
  // Seeing it on the stage is seeing it: its Look-at item closes (as its tab on screen would).
  for (const n of notificationCenter.getState().pending) {
    if (n.source?.paneId === target.paneId && n.agentNotice?.sourceEvent === COMPONENT_FOR_HUMAN_EVENT) notificationCenter.resolve(n.id)
  }
  return true
}

function focusMap(): void {
  (document.querySelector('svg[aria-label="Workspace activity map"]') as SVGSVGElement | null)?.focus({ preventScroll: true })
}

function StageView({ pane, className }: { pane: StagePane; className: string }) {
  const state = useTerminalStore(s => { const t = s.tabs[pane.tabId]; return t ? leaves(t.tree).find(l => l.id === pane.paneId)?.viewState : undefined })
  const reg = getView(pane.viewKind)
  if (!reg) return <div className={`${className} component-stage-missing`}>Unknown view: {pane.viewKind}</div>
  const View = reg.component
  return <div className={className} data-view-kind={pane.viewKind}><View paneId={pane.paneId} tabId={pane.tabId} state={state} visible /></div>
}

/**
 * 222c: the gallery and the component on the stage select each other. The human picks an image (a click, ← →) →
 * its item in the component is outlined and scrolled into view; he clicks an item (or one of its buttons) → the
 * gallery shows its image. Pairing: shared/ui-spec-items (by file name, else order). Generic: any component whose
 * spec names images, beside any gallery.
 */
function usePaneLink(main: StagePane | null, partner: StagePane | null): void {
  const spec = useTerminalStore(s => {
    if (!main || main.viewKind !== 'dynamic') return undefined
    const t = s.tabs[main.tabId]
    return t ? leaves(t.tree).find(l => l.id === main.paneId)?.viewState?.spec : undefined
  })
  const parsed = useMemo(() => { const root = validateUISpec(spec)?.root; return root ? specItems(root).map(p => p.item) : [] }, [spec])
  const items = useRef<SpecItem[]>(parsed)
  items.current = parsed
  const linked = !!main && main.viewKind === 'dynamic' && partner?.viewKind === 'gallery'
  useEffect(() => {
    if (!linked || !main || !partner) return
    const offImage = onPaneLink<GalleryImageDetail>(GALLERY_IMAGE_EVENT, partner.paneId, ({ index, files }) => {
      const file = files[index]
      if (file === undefined || items.current.length === 0) return
      emitPaneLink<ComponentSelectDetail>(COMPONENT_SELECT_EVENT, { paneId: main.paneId, index: itemForImage(items.current, file, index) })
    })
    const offItem = onPaneLink<ComponentItemDetail>(COMPONENT_ITEM_EVENT, main.paneId, ({ index }) => {
      emitPaneLink<GalleryOpenDetail>(GALLERY_OPEN_EVENT, { paneId: partner.paneId, items: items.current, item: index })
    })
    return () => { offImage(); offItem() }
  }, [linked, main?.paneId, partner?.paneId])
}

export function ComponentStage() {
  const staged = useComponentStage(s => s.staged)
  const homeOpen = useHome(s => s.open)
  const tabs = useTerminalStore(s => s.tabs)
  const main = staged ? stagePane(tabs, staged.paneId) : null
  const auto = main ? stagePartner(tabs, main) : null
  const partner = !main || staged?.partnerId === null ? null
    : staged?.partnerId ? galleryPanes(tabs).find(g => g.paneId === staged.partnerId) ?? auto : auto
  const choices = main && main.viewKind !== 'gallery' ? galleryPanes(tabs).filter(g => g.paneId !== main.paneId) : []
  const popRef = useRef<HTMLElement>(null)
  usePaneLink(main, partner)

  // Leaving Home, or the pane closing, ends the stage (it belongs to the map).
  useEffect(() => { if (staged && (!homeOpen || !main)) useComponentStage.getState().close() }, [staged, homeOpen, !!main])
  // The keyboard lands where the review happens: the gallery's ← →, else the stage itself (Esc works at once).
  useEffect(() => {
    if (!main) return
    const t = requestAnimationFrame(() => {
      const gallery = popRef.current?.querySelector<HTMLElement>('[data-view-kind="gallery"] [tabindex="-1"]')
      ;(gallery ?? popRef.current)?.focus({ preventScroll: true })
    })
    return () => cancelAnimationFrame(t)
  }, [main?.paneId, partner?.paneId])

  if (!staged || !main || !homeOpen) return null
  const close = () => { useComponentStage.getState().close(); requestAnimationFrame(focusMap) }
  return (
    <PopOut popRef={popRef} label={`Look at: ${main.name}`} onClose={close} sizeKey="component-stage" className="surfaces-pop component-stage" data-size="large" data-paired={partner ? '' : undefined}>
      <header className="judge-head surfaces-head component-stage-head">
        <div className="judge-title"><h2>Look at: {main.name}</h2></div>
        {choices.length > 0 && (
          <label className="component-stage-beside">
            <span>Beside</span>
            <select value={partner?.paneId ?? ''} onChange={e => useComponentStage.getState().setPartner(e.target.value || null)}>
              <option value="">Nothing</option>
              {choices.map(g => <option key={g.paneId} value={g.paneId}>{g.name}</option>)}
            </select>
          </label>
        )}
        <button className="judge-close" onClick={close} aria-label="Close" title="Back to the map (Esc)"><CloseIcon size="sm" /></button>
      </header>
      <div className="component-stage-body">
        {partner && <StageView pane={partner} className="component-stage-partner" />}
        <StageView pane={main} className="component-stage-main" />
      </div>
    </PopOut>
  )
}
