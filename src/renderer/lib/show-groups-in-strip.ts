import { useEffect, useState } from 'react'

/**
 * `ui.showGroupsInTabStrip` — does the tab strip draw groups, or only the
 * sidebar?
 *
 * Off by default. Groups were in the strip once and were removed (eeacc54)
 * because the pills ate horizontal width and competed with the tabs; the
 * counter-argument — that the sidebar drawing a folder while the strip shows
 * the same tabs flat makes an open group read as ungrouped up top — is equally
 * real. The flag is how both can be true without one surface losing.
 *
 * A hook rather than a prop threaded down from the layout: the strip is the
 * only consumer, and threading a boolean through TerminalGrid for one branch
 * would put the setting in three files that do not care about it.
 *
 * Live-updating on the same custom event the settings overlay dispatches, so
 * toggling it repaints the strip without a reload — the same shape the Recent
 * row-count control uses. Defaults to false while the read is in flight, so a
 * slow settings round-trip never flashes groups in for a frame.
 */
export const SHOW_GROUPS_EVENT = 'workspace-show-groups-in-strip-changed'

export function useShowGroupsInTabStrip(): boolean {
  const [on, setOn] = useState(false)
  useEffect(() => {
    let cancelled = false
    void window.workspace.settings
      ?.get()
      .then((s) => {
        if (!cancelled) setOn(s?.ui?.showGroupsInTabStrip ?? false)
      })
      .catch(() => undefined)
    const onChanged = (e: Event) => {
      const next = (e as CustomEvent<{ on: boolean }>).detail?.on
      if (typeof next === 'boolean') setOn(next)
    }
    window.addEventListener(SHOW_GROUPS_EVENT, onChanged)
    return () => {
      cancelled = true
      window.removeEventListener(SHOW_GROUPS_EVENT, onChanged)
    }
  }, [])
  return on
}

/** Persist the choice and tell every strip at once. One writer, so the setting
 *  and the on-screen state cannot disagree. */
export function setShowGroupsInTabStrip(on: boolean): void {
  void window.workspace.settings?.setUi?.({ showGroupsInTabStrip: on })
  window.dispatchEvent(new CustomEvent(SHOW_GROUPS_EVENT, { detail: { on } }))
}
