import type { SpecItem } from '../../shared/ui-spec-items'

/**
 * 222c: how two view panes shown together (the map's component stage) select
 * each other's content. Generic window events addressed by pane id; the stage
 * listens to what the panes report and tells the other one what to show.
 *
 * Reported only for the HUMAN's own acts (a click, ← →), never for a move the
 * other pane asked for, so the two cannot ping-pong.
 */

/** Out, Gallery: the human picked an image (a click, ← →, ‹ ›). */
export const GALLERY_IMAGE_EVENT = 'workspace-gallery-image'
export interface GalleryImageDetail { paneId: string; index: number; files: string[] }

/** In, Gallery: show this image — by position, or the image of a component's item (the gallery knows its files). */
export const GALLERY_OPEN_EVENT = 'workspace-gallery-open'
export type GalleryOpenDetail = { paneId: string; index: number } | { paneId: string; items: SpecItem[]; item: number }

/** Out, Dynamic component: the human clicked one of its items (ui-spec-items). */
export const COMPONENT_ITEM_EVENT = 'workspace-component-item'
export interface ComponentItemDetail { paneId: string; index: number }

/** In, Dynamic component: select this item (highlight it and scroll it into view); -1 clears. */
export const COMPONENT_SELECT_EVENT = 'workspace-component-select'
export interface ComponentSelectDetail { paneId: string; index: number }

export function emitPaneLink<T>(name: string, detail: T): void {
  window.dispatchEvent(new CustomEvent<T>(name, { detail }))
}

/** Subscribe to one pane's events of a kind; returns the unsubscribe. */
export function onPaneLink<T extends { paneId: string }>(name: string, paneId: string, fn: (d: T) => void): () => void {
  const h = (e: Event) => { const d = (e as CustomEvent<T>).detail; if (d?.paneId === paneId) fn(d) }
  window.addEventListener(name, h)
  return () => window.removeEventListener(name, h)
}
