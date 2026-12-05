/**
 * Shared predicate for "the user is already looking at the pane this toast came
 * from". A tab-sourced notification (e.g. Claude's "Claude needs you") is
 * redundant when the workspace window is focused AND the toast's source tab is
 * the one currently on screen — the prompt is right there, so we suppress the
 * card (and, on navigation, clear any that arrived while the user was away).
 *
 * Global / local toasts carry no `sourceTabId` and are never suppressed.
 */
export function isToastForVisibleTab(
  sourceTabId: string | null | undefined,
  focused: boolean,
  currentTabId: string | null | undefined,
): boolean {
  return !!sourceTabId && focused && sourceTabId === currentTabId
}
