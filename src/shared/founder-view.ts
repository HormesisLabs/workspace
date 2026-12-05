/**
 * 362 (founder, 7 Oct): "I shouldn't get notifications from the agent currently selected while I'm actually there and the
 * agent is in my focus."
 *
 * The one record of what the founder is looking at, for main's notification choke point (toast.ts pushToast):
 * - the pane the renderer shows him (the focused pane of the tab on screen, or the agent docked on Home), reported over IPC;
 * - whether a Workspace window is focused and not minimised (main asks Electron at the moment it decides);
 * - whether the screen is locked (powerMonitor).
 * A notice about the viewed pane is MUTED at emit: recorded where it belongs (Needs you, the bell history), never a card, a
 * sound or an OS banner. Nothing is stored per item here.
 *
 * r4 (PM ruling, after two overflow bugs in r3's per-ask hold): ONE look-away timer per pane that had a muted ask, so the
 * state is bounded by the pane count. It starts when he looks away from that pane (another pane, Home without that agent,
 * the window unfocused or minimised, the screen locked) and is cancelled if he looks back within the grace. When it fires,
 * `realertPane` derives the alerts from the source of truth AT THAT MOMENT: the pane's asks still pending in Needs you and
 * not yet alerted, each once. Answered or cleared asks are gone from there, so they never alert.
 *
 * Pure (no Electron): main injects the window check and the re-alert.
 */
export const LOOK_AWAY_GRACE_MS = 3_000

export interface FounderViewReport {
  /** The pane on the founder's screen (a tab's focused pane, or Home's docked agent); absent when none is. */
  paneId?: string
  tabId?: string
}

export class FounderView {
  private view: FounderViewReport = {}
  private locked = false
  /** Panes with a muted ask he has not looked away from yet → their look-away timer (absent while he looks at the pane). */
  private readonly panes = new Map<string, ReturnType<typeof setTimeout> | undefined>()
  private readonly graceMs: number

  constructor(private readonly opts: {
    /** A Workspace window is focused and not minimised. */
    windowAttended: () => boolean
    /** He looked away from this pane: alert its still-open, not-yet-alerted asks from the pending state, each once. */
    realertPane: (paneId: string) => void
    graceMs?: number
  }) {
    this.graceMs = opts.graceMs ?? LOOK_AWAY_GRACE_MS
  }

  /** The renderer's report of what it shows. Anything malformed reads as "no pane on screen" (fails toward notifying). */
  setView(report: unknown): void {
    const r = (report && typeof report === 'object' ? report : {}) as Record<string, unknown>
    const str = (v: unknown) => typeof v === 'string' && v.length > 0 && v.length <= 200 ? v : undefined
    this.view = { paneId: str(r.paneId), tabId: str(r.tabId) }
    this.reevaluate()
  }

  setLocked(locked: boolean): void {
    this.locked = locked
    this.reevaluate()
  }

  /** A window gained or lost focus, was minimised or restored. */
  windowChanged(): void { this.reevaluate() }

  /** He is at the Workspace: a window focused and not minimised, the screen unlocked. */
  attended(): boolean {
    if (this.locked) return false
    try { return this.opts.windowAttended() } catch { return false }
  }

  /** The pane he is looking at right now, or undefined when he is not at the Workspace. */
  viewedPane(): string | undefined {
    return this.attended() ? this.view.paneId : undefined
  }

  /** A notice about this pane is one he is already looking at. */
  mutes(paneId: string | undefined): boolean {
    return !!paneId && paneId === this.viewedPane()
  }

  /** An ask about this pane was muted: look-away will recover it from the pending state. One entry per pane. */
  noteMuted(paneId: string): void {
    if (!this.panes.has(paneId)) this.panes.set(paneId, undefined)
    this.reevaluate()
  }

  /** Panes waiting for a look-away (tests and diagnostics). */
  watchedPanes(): string[] { return [...this.panes.keys()] }

  private reevaluate(): void {
    const viewed = this.viewedPane()
    for (const [paneId, timer] of this.panes) {
      if (paneId === viewed) {
        // Back on it inside the grace: the glance away stays silent.
        if (timer) { clearTimeout(timer); this.panes.set(paneId, undefined) }
        continue
      }
      if (timer) continue
      const t = setTimeout(() => {
        if (this.panes.get(paneId) !== t) return
        // Back on it at the deadline without an event (focus regained between checks): disarm; the next change rearms.
        if (this.viewedPane() === paneId) { this.panes.set(paneId, undefined); return }
        this.panes.delete(paneId)
        this.opts.realertPane(paneId)
      }, this.graceMs)
      ;(t as { unref?: () => void }).unref?.()
      this.panes.set(paneId, t)
    }
  }
}
