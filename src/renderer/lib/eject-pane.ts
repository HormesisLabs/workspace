/**
 * Pull a single pane out of its split into a brand-new tab (undo an accidental
 * drag-merge), then navigate to the freshly-created tab so it lands in focus.
 *
 * Shared by the pane context menu (right-click → "Eject to new tab") and the
 * pane-header eject button, so both entry points behave identically. The
 * pane's live PTY is preserved by the main process — this only re-homes the
 * leaf into its own tab.
 *
 * Navigation mirrors reopenLastTab: the main-side `added` broadcast only
 * auto-activates a new tab when the domain has no active tab, which isn't the
 * case here, so we dispatch `workspace-navigate` to bring the new tab into
 * focus explicitly.
 */
export async function ejectPaneToNewTab(tabId: string, paneId: string): Promise<void> {
  const res = await window.workspace.tabs.ejectPane(tabId, paneId).catch(() => null)
  if (res?.newTab) {
    window.dispatchEvent(
      new CustomEvent('workspace-navigate', {
        detail: { domainId: res.newTab.domainId, tabId: res.newTab.id },
      }),
    )
  }
}
