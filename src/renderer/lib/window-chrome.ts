import { useEffect } from 'react'

/**
 * 376: mirror the window's native full-screen state onto `<html data-fullscreen>`. In full screen macOS hides the
 * traffic lights, and the top row's inset for them (index.css: the sidebar header's 96 px, the collapsed rail's
 * spacer, the map toolbar's 44 px) gives the room back. Absent preload (tests, harnesses): never set.
 */
export function applyFullScreen(on: boolean, root: HTMLElement = document.documentElement): void {
  if (on) root.dataset.fullscreen = ''
  else delete root.dataset.fullscreen
}

export function useFullScreenAttribute(): void {
  useEffect(() => {
    const chrome = (window as { workspace?: { windowChrome?: { isFullScreen(): Promise<boolean>; onFullScreen(cb: (on: boolean) => void): () => void } } }).workspace?.windowChrome
    if (!chrome) return
    let live = true
    // Subscribe first: an enter/leave that lands while the mount read is in flight wins over the read's older answer.
    let heard = false
    const off = chrome.onFullScreen((on) => { heard = true; applyFullScreen(on) })
    void chrome.isFullScreen().then((on) => { if (live && !heard) applyFullScreen(on) }).catch(() => undefined)
    return () => { live = false; off(); applyFullScreen(false) }
  }, [])
}
