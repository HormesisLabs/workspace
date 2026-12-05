import { leaves, type LeafNode } from '../../utils/splitTree'
import type { TerminalTab } from '../../stores/terminalStore'

/**
 * 222b: which panes the map's component stage shows. Pure, so the pairing rule
 * is tested without a DOM.
 *
 * A component opened for the founder (a `dynamic` view pane) is often reviewed
 * against images an agent put in a Gallery pane: the 26 Sep "v41 UI approval"
 * component and its "v41 UI rows (prod | release)" gallery. Those two did not
 * even share a tab (the gallery sat in a global tab of its own), so the partner
 * is found by, in order: a gallery in the component's own tab, then a gallery
 * whose name starts with the same two words ("v41 UI"), preferring the
 * component's project. The founder can change or drop it from the stage.
 */

export interface StagePane { tabId: string; paneId: string; name: string; viewKind: string; domainId: string | null }

export function findPane(tabs: Record<string, TerminalTab>, paneId: string): { tab: TerminalTab; leaf: LeafNode } | null {
  for (const tab of Object.values(tabs)) {
    const leaf = leaves(tab.tree).find(l => l.id === paneId)
    if (leaf) return { tab, leaf }
  }
  return null
}

/** The name a view pane goes by: a component's own name, the human's pane name, else its tab's. */
export function viewPaneName(tab: TerminalTab, leaf: LeafNode): string {
  const own = typeof leaf.viewState?.name === 'string' ? leaf.viewState.name.trim() : ''
  return own || leaf.userTitle?.trim() || (leaves(tab.tree).length === 1 ? tab.title : '') || leaf.title || tab.title || 'Component'
}

/** A view pane that can go on the stage (views only: an agent terminal opens in Home's dock). */
export function stagePane(tabs: Record<string, TerminalTab>, paneId: string): StagePane | null {
  const found = findPane(tabs, paneId)
  if (!found || found.leaf.paneKind !== 'view' || !found.leaf.viewKind) return null
  return { tabId: found.tab.id, paneId, name: viewPaneName(found.tab, found.leaf), viewKind: found.leaf.viewKind, domainId: found.tab.domainId }
}

const lead = (name: string) => name.toLowerCase().replace(/[^\p{L}\p{N}\s]+/gu, ' ').split(/\s+/).filter(Boolean).slice(0, 2).join(' ')

/** Every gallery pane open anywhere, for the stage's "Beside" picker. */
export function galleryPanes(tabs: Record<string, TerminalTab>): StagePane[] {
  const out: StagePane[] = []
  for (const tab of Object.values(tabs)) for (const leaf of leaves(tab.tree)) {
    if (leaf.paneKind === 'view' && leaf.viewKind === 'gallery') out.push({ tabId: tab.id, paneId: leaf.id, name: viewPaneName(tab, leaf), viewKind: 'gallery', domainId: tab.domainId })
  }
  return out
}

/** The gallery to show beside a component, or null (a gallery on the stage stands alone). */
export function stagePartner(tabs: Record<string, TerminalTab>, main: StagePane): StagePane | null {
  if (main.viewKind === 'gallery') return null
  const all = galleryPanes(tabs).filter(g => g.paneId !== main.paneId)
  const sameTab = all.find(g => g.tabId === main.tabId)
  if (sameTab) return sameTab
  const key = lead(main.name)
  if (key.split(' ').length < 2) return null
  const named = all.filter(g => lead(g.name) === key)
  return named.find(g => g.domainId === main.domainId) ?? named[0] ?? null
}
