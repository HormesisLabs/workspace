/**
 * 553 cut 4: a HIDDEN document pauses every CSS animation (`:root[data-doc-hidden]`, index.css). Hidden means
 * `document.visibilityState === 'hidden'` (minimised, on another Space, fully covered), never a mere blur: the founder
 * watches the map while typing elsewhere (PM correction, 31 Oct).
 *
 * Chromium already stops drawing a hidden page while `backgroundThrottling` is on (src/main/index.ts:191). This is the one
 * switch every looping animation obeys besides that (the Home map's own `data-motion-visible`, PacketLayer's `paused`),
 * so nothing advances or wakes style when a frame is forced or throttling is off.
 *
 * Limits (Codex r1): before the main window is first shown (`show: false`, src/main/index.ts:168) Electron reports
 * 'visible', so that short pre-show moment is not paused; and a countdown that mirrors a wall-clock timer is exempt
 * (index.css, the report arrival's `.rp-timer`), so its bar ends when its timer does.
 */
export function installDocVisibility(doc: Document = document): () => void {
  const root = doc.documentElement
  const sync = () => root.toggleAttribute('data-doc-hidden', doc.visibilityState === 'hidden')
  sync()
  doc.addEventListener('visibilitychange', sync)
  return () => { doc.removeEventListener('visibilitychange', sync); root.removeAttribute('data-doc-hidden') }
}
