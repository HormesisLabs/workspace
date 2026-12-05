import type { ComponentType } from 'react'

/**
 * Renderer-side registry of view-pane components.
 *
 * A view-pane (`LeafNode` with `paneKind: 'view'`) renders a React component
 * instead of an xterm. Each `viewKind` registers:
 *   - the component (takes paneId, tabId, and the persisted `viewState`)
 *   - an `initialState` factory (called on creation when the agent / user
 *     creates a fresh pane of this kind with no params)
 *
 * Persisted state lives on the leaf as `viewState`. The view component
 * mutates it through the renderer-store helpers (which forward to main and
 * broadcast `tab:changed`), never directly. This keeps the agent and the
 * human seeing the same JSON state via the same plumbing the agent uses
 * over MCP.
 */

export interface ViewPaneProps {
  /** Stable pane id (same as `LeafNode.id`). */
  paneId: string
  /** Tab containing this pane. View components need it for the IPC calls
   *  that mutate the leaf's `viewState`. */
  tabId: string
  /** Current persisted state for this view. Reactive: the parent re-renders
   *  when main broadcasts a tab change. */
  state: Record<string, unknown> | undefined
  /** True while this tab is the active one. Views can use this to pause
   *  expensive subscriptions when hidden (mirrors the terminal pane's
   *  WebGL focus-gating logic). */
  visible: boolean
}

export interface ViewRegistration {
  /** Registry identifier persisted on the leaf as `viewKind`. */
  kind: string
  /** Human-readable name (for the right-click "+ New view" menu). */
  displayName: string
  /** React component. Mounted with `state` set to the leaf's current
   *  `viewState` (or undefined for a fresh pane). */
  component: ComponentType<ViewPaneProps>
  /** Initial `viewState` for a freshly-created pane of this kind. The agent
   *  / user can override with their own params; this is the default. */
  initialState: () => Record<string, unknown>
}

const registry = new Map<string, ViewRegistration>()

export function registerView(reg: ViewRegistration): void {
  if (registry.has(reg.kind)) {
    // Hot-reload friendly — last registration wins.
    registry.set(reg.kind, reg)
    return
  }
  registry.set(reg.kind, reg)
}

export function getView(kind: string): ViewRegistration | undefined {
  return registry.get(kind)
}

export function listViews(): ViewRegistration[] {
  return Array.from(registry.values())
}
