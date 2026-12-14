/**
 * A pane queued behind the startup scheduler (main/startup-scheduler.ts): the
 * previous process's terminal is gone and the new one has not been spawned
 * yet. Shows one live fact — restoring — and nothing else (GUIDELINES §32);
 * the tab click that revealed it already moved it to the front of the queue.
 */
export function PaneRestoring({ paneKind, visible }: { paneKind?: string; visible: boolean }) {
  const what = paneKind === 'claude' || paneKind === 'codex' || paneKind === 'antigravity' ? 'agent' : 'terminal'
  return (
    <div className="pane-restoring absolute inset-0 flex flex-col items-center justify-center gap-2 text-center px-6" role="status" aria-live="polite" title={`Restoring this ${what} — queued behind the panes you were looking at`}>
      <span className="pane-restoring-glyph" aria-hidden style={{ animationPlayState: visible ? 'running' : 'paused' }} />
      <span className="text-[rgb(var(--fg-faint))] text-[11px]">Restoring {what}…</span>
    </div>
  )
}
