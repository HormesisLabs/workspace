import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useHome, resolveInspectedTab, paneDisplayName, type HomeTerminal } from '../lib/open-home'
import { useTerminalStore } from '../stores/terminalStore'
import { leaves, isAgentKind } from '../utils/splitTree'
import { ProjectGlyph, useTabProject } from '../components/shared/ProjectGlyph'
import { ProviderMark } from '../components/shared/ProviderMark'
import { FollowUpToggle } from './HomeDockDetails'
import { GRAB_MIN } from '../lib/dragRegion'
import { dockEscHint, dockEscRoute } from './dock-esc'
import { useSuspendedSessionIds } from '../stores/agentPaneStates'
import { HomeIcon } from '../components/icons/HomeIcon'
import { ASLEEP_HINT } from '../views/home/status-line'
import { wakeAsleepAgent } from '../views/home/lead-and-wake'
import { FullViewIcon } from '../components/shared/Icons'
import './home-dock-full-view.css'

/**
 * The Home dock's title bar: the inspected agent's name, renameable in place.
 *
 * The name is the pane's durable manual name — the same `tabs.renamePane`
 * contract as the pane menu's "Rename pane…": keyed by paneId, persisted by
 * main, ahead of provider/terminal titles, and for a single-pane tab mirrored
 * to the tab (so the sidebar row agrees). An empty name clears it back to the
 * automatic one. Nothing here touches the PTY, the session or graph keys.
 *
 * Focus is taken only by the human's click on the name; live output and title
 * updates never move it, and never overwrite a name being typed.
 */
/**
 * The way back to the map from the dock. 221 B made plain Esc always return; 233 made it return when the agent looked
 * idle. 283 (founder, 1 Oct): plain Esc in the terminal ALWAYS reaches the agent; only ⌘Esc (Ctrl+Esc off the Mac) or the
 * × return to the map. The routing rules live in dock-esc.ts. The dock's own text fields keep their plain Esc.
 */
export function isReturnToMapKey(e: Parameters<typeof dockEscRoute>[0]): boolean {
  return dockEscRoute(e) === 'map'
}

export function useReturnToMap(): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (dockEscRoute(e) !== 'map') return // 'agent': xterm sends it on; null: not the dock's
      // Capture phase: xterm must not also send ESC to the agent for the chord.
      e.preventDefault(); e.stopPropagation()
      useHome.getState().inspect(undefined)
      requestAnimationFrame(() => document.querySelector<SVGElement>('svg[aria-label="Workspace activity map"]')?.focus({ preventScroll: true }))
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])
}

let canvas: CanvasRenderingContext2D | null | undefined
/** The name's natural one-line width in its own font (it may be wrapped on screen, so its box can't say). */
function nameWidth(el: HTMLElement): number {
  try { canvas ??= document.createElement('canvas').getContext('2d') } catch { canvas = null }
  if (canvas) { canvas.font = getComputedStyle(el).font; return canvas.measureText(el.textContent ?? '').width }
  return el.scrollWidth
}

/** 223-r2: the clear drag stretch the header keeps before anything but the name gives way. */
export const HEADER_GRAB_PX = 120
/** The labelled Follow-ups toggle's width budget (12 px text + caret + padding). */
const FOLLOWUPS_PX = 84
/** The name button's padding + the ✎ slot around the text. */
const NAME_CHROME_PX = 30
/** The folded ⋯ toggle. */
const FOLDED_PX = 26

/** The dock fit's budgets, passed in so the decision below is self-contained (its Chromium test runs it as is). */
export const DOCK_FIT = { HEADER_GRAB_PX, FOLLOWUPS_PX, NAME_CHROME_PX, FOLDED_PX, GRAB_MIN }
export type DockFit = { labelShed: boolean; folded: boolean; wrap: boolean }

/**
 * 223-r2 + 280-r3: what the dock header gives up, in order, so the name keeps one line as long as it can.
 *  1. labelShed — the spelled-out "Claude"/"Codex" beside the glyph (280) goes first: it is a hint, the glyph and its
 *     tooltip still say it (verifier F2: the label alone made long names wrap at a 640 px dock);
 *  2. folded — the labelled Follow-ups toggle folds into "⋯";
 *  3. wrap — only then, past a 44 px grab, does the name wrap. Never an ellipsis.
 * The label is measured from its text (it may be display:none when shed), so the decision is stable across the shed.
 * Self-contained: no module state, so a test can run `dockHeaderFit.toString()` in Chromium.
 */
export function dockHeaderFit(h: HTMLElement, k: typeof DOCK_FIT, measure: (el: HTMLElement) => number): DockFit | null {
  const text = h.querySelector<HTMLElement>('.home-dock-name-text')
  if (!text) return null // editing: keep the current fit until the name is back
  const cs = getComputedStyle(h), gap = parseFloat(cs.columnGap) || 8
  const inner = h.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0)
  const w = (sel: string) => (h.querySelector<HTMLElement>(sel)?.getBoundingClientRect().width ?? 0)
  const label = h.querySelector<HTMLElement>('[data-dock-provider] [data-provider-label]')
  const labelW = label ? measure(label) + (parseFloat(getComputedStyle(label).marginInlineStart) || 0) : 0
  // fixed: everything but the name, the label and the toggle (270: including the asleep moon); name: its natural one-line
  // width + the button's padding and ✎ slot.
  const fixed = w('.dock-title-glyph') + w('[data-dock-provider] [data-provider-mark]') + w('.home-dock-asleep') + w('[data-dock-full-view]') + w('[aria-label="Close terminal preview"]')
  const name = measure(text) + 2 + k.NAME_CHROME_PX
  const roomy = fixed + name + k.HEADER_GRAB_PX + k.FOLLOWUPS_PX + 4 * gap
  return { labelShed: labelW > 0 && roomy + labelW > inner, folded: roomy > inner, wrap: fixed + name + k.GRAB_MIN + k.FOLDED_PX + 4 * gap > inner }
}

/**
 * 359 N1: leave Home for the docked agent's own tab, as a human click (it is one: Recent and Back hear of it). The
 * same navigate event every other jump uses selects the project and the tab, hides Home and focuses the pane.
 */
export function openFullView(tabId: string | undefined, paneId: string): void {
  const tab = tabId ? useTerminalStore.getState().tabs[tabId] : undefined
  if (!tab) return
  window.dispatchEvent(new CustomEvent('workspace-navigate', { detail: { domainId: tab.domainId ?? undefined, tabId: tab.id, paneId } }))
}

export function HomeDockHeader({ terminal }: { terminal: HomeTerminal }) {
  useReturnToMap()
  // Subscribe to the values the header draws, not the changing canonical tab row.
  const { tabId, liveName, manualName, provider, sessionId, archived } = useTerminalStore(useShallow(s => {
    const tab = resolveInspectedTab(s.tabs, terminal)
    const leaf = tab ? leaves(tab.tree).find(l => l.id === terminal.paneId) : undefined
    return {
      tabId: tab?.id,
      liveName: tab ? paneDisplayName(tab, terminal.paneId) : terminal.title,
      manualName: leaf?.userTitle || undefined,
      provider: leaf && isAgentKind(leaf.paneKind) ? leaf.paneKind : null,
      sessionId: leaf?.sessionId ?? '',
      archived: !!leaf?.archived,
    }
  }))
  // Suspended until shown is asleep too; its marker changes the fit budget.
  const suspended = useSuspendedSessionIds().has(sessionId) && !archived
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  // What the header shows between Enter and main's broadcast of the new name.
  const [pending, setPending] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const nameRef = useRef<HTMLButtonElement>(null)
  const finishing = useRef(false)
  /** The value the field opened with. "Untouched" is judged against this, not
   *  the live name: provider titles keep changing while the field is open, and
   *  accepting what the human never edited must not freeze an old automatic
   *  title into a manual name. */
  const editStart = useRef('')

  useEffect(() => { setPending(null) }, [liveName])
  // Switching the dock to another agent abandons an unfinished rename.
  useEffect(() => { setEditing(false); setPending(null) }, [terminal.paneId])
  // Keep Home's record of the inspected agent's label current (never a reveal).
  useEffect(() => {
    const home = useHome.getState()
    if (home.terminal?.paneId === terminal.paneId && home.terminal.title !== liveName) home.inspect({ ...home.terminal, title: liveName })
  }, [liveName, terminal.paneId])
  useEffect(() => {
    if (editing) { inputRef.current?.focus(); inputRef.current?.select() }
  }, [editing])

  const start = () => {
    finishing.current = false
    editStart.current = manualName ?? liveName
    setDraft(editStart.current)
    setEditing(true)
  }
  /** `fromKey`: Enter/Escape hand the keyboard back to the name. A blur means
   *  the human clicked elsewhere, and their click keeps the focus. */
  const finish = (commit: boolean, fromKey: boolean) => {
    if (finishing.current) return // Enter/Escape, then the blur they cause
    finishing.current = true
    setEditing(false)
    if (fromKey) requestAnimationFrame(() => nameRef.current?.focus({ preventScroll: true }))
    if (!commit || !tabId) return
    const next = draft.trim()
    // Untouched is not a claim, whatever the live title did meanwhile. Empty
    // clears a manual name (existing contract) and is a no-op without one.
    if (next === editStart.current.trim() || (!next && !manualName)) return
    setPending(next || null)
    void window.workspace.tabs.renamePane(tabId, terminal.paneId, next || null).catch(() => setPending(null))
  }

  const shown = pending ?? liveName
  const project = useTabProject(tabId)
  // 223-r2 (Verifier C R2; founder: names are never truncated): the name keeps its whole width. When the row can't also
  // hold a HEADER_GRAB px clear drag stretch and the labelled Follow-ups toggle, the toggle folds into "⋯" first; then the
  // stretch shrinks (never under 44 px, GRAB_MIN); only past that does the name wrap onto a second line — never an ellipsis.
  const header = useRef<HTMLElement>(null)
  const [fitState, setFit] = useState<DockFit>({ labelShed: false, folded: false, wrap: false })
  const folded = fitState.folded
  const fit = useRef<() => void>(() => {})
  fit.current = () => {
    const next = header.current ? dockHeaderFit(header.current, DOCK_FIT, nameWidth) : null
    if (!next) return
    setFit(prev => (prev.labelShed === next.labelShed && prev.folded === next.folded && prev.wrap === next.wrap ? prev : next))
  }
  // Reading geometry here forces layout. Refit only when its content budget changes;
  // the observer covers container size changes, including window/dock resizing.
  useLayoutEffect(() => { fit.current() }, [shown, provider, archived, suspended, editing])
  useEffect(() => {
    if (typeof ResizeObserver === 'undefined' || !header.current) return
    const o = new ResizeObserver(() => fit.current()); o.observe(header.current)
    return () => o.disconnect()
  }, [])
  return (
    // 223: the dock's header is the window's top row over the dock (there is no blank band above it any more): one row (275: the
    // shared --hw-top-row-h, home-layout.css),
    // window-draggable everywhere a control is not, with a reserved grab stretch between the name and the controls.
    <header ref={header} className="home-dock-header hw-top-rule draggable-region select-none flex shrink-0 items-center gap-2" data-followups-folded={folded || undefined} data-name-wrap={fitState.wrap || undefined} data-label-shed={fitState.labelShed || undefined}>
      {/* HW#111: the project glyph sits outside the editable name, so renaming never moves or removes it. */}
      <ProjectGlyph project={project} className="dock-title-glyph text-sm" />
      {/* 196: like the project glyph, outside the editable name. From the inspected leaf's kind. */}
      {/* 280: the provider spelled out beside the glyph (glyph state only); the first thing the fit sheds (data-label-shed). */}
      {provider && <span className="text-sm leading-none whitespace-nowrap" data-dock-provider><ProviderMark provider={provider} label /></span>}
      {editing ? (
        <input
          ref={inputRef}
          data-no-drag
          aria-label="Agent name"
          value={draft}
          onChange={e => setDraft(e.target.value)}
          onKeyDown={e => {
            // The dock's terminal and the global shortcuts must not see these keys.
            e.stopPropagation()
            if (e.key === 'Enter') { e.preventDefault(); finish(true, true) }
            else if (e.key === 'Escape') { e.preventDefault(); finish(false, true) }
          }}
          onBlur={() => finish(true, false)}
          placeholder="Automatic name"
          className="no-drag flex-1 min-w-0 rounded border border-[rgb(var(--accent))]/60 bg-transparent px-1.5 py-0.5 text-sm font-medium outline-none"
        />
      ) : (
        <button
          ref={nameRef}
          data-no-drag
          onClick={start}
          aria-label={`Rename ${shown}`}
          title="Rename agent"
          className="no-drag home-dock-name group flex min-w-0 items-center gap-1.5 rounded px-1.5 py-0.5 text-left text-sm font-medium hover:bg-[rgb(var(--bg-elev))]"
        >
          <span className="home-dock-name-text">{shown}</span>
          <span aria-hidden className="shrink-0 text-xs text-[rgb(var(--fg-faint))] opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100">✎</span>
        </button>
      )}
      {/* 270: the docked agent is asleep (archived): the moon beside its name, and a click on it wakes it. */}
      {archived && tabId && (
        <button data-no-drag className="no-drag home-dock-asleep" data-asleep aria-label={`${shown} is asleep: its conversation is saved. Click to wake.`} title={ASLEEP_HINT}
          onClick={() => void wakeAsleepAgent(tabId, terminal.paneId, shown)}><HomeIcon id="asleep" size={12} /></button>
      )}
      {suspended && (
        <span className="home-dock-asleep" data-asleep role="img" aria-label={`${shown} is asleep: its conversation is saved; showing it here starts it.`} title="Asleep: its conversation is saved. Showing it here starts it."><HomeIcon id="asleep" size={12} /></span>
      )}
      <span className="home-dock-grab" data-drag-gutter aria-hidden />
      <FollowUpToggle folded={folded} />
      {/* 359 N1: agents open beside the map; this is the one explicit step to the agent's full tab view. */}
      <button type="button" data-no-drag className="no-drag home-dock-full-view" data-dock-full-view disabled={!tabId}
        aria-label={`Open ${shown} in full view`} title="Open in full view: this agent's tab, without the map"
        onClick={() => openFullView(tabId, terminal.paneId)}><FullViewIcon size="sm" aria-hidden /></button>
      <button aria-label="Close terminal preview" title={`Close preview; agent keeps running · ${dockEscHint()}`} onClick={() => useHome.getState().inspect(undefined)}>×</button>
    </header>
  )
}

