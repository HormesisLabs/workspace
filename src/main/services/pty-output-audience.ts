/** A window owns a terminal stream once its mounted TerminalPane reports
 * visibility. Hidden retained terminals still consume the stream; windows
 * with no such pane must never receive it. */
export class PtyOutputAudience {
  private windows = new Map<number, Map<string, boolean>>()
  report(window: number, session: string, visible: boolean): boolean {
    let panes = this.windows.get(window)
    if (!panes) this.windows.set(window, panes = new Map())
    panes.set(session, visible)
    return this.visible(session)
  }
  contains(window: number, session: string): boolean { return this.windows.get(window)?.has(session) ?? false }
  visible(session: string): boolean { return [...this.windows.values()].some(panes => panes.get(session) === true) }
  forgetWindow(window: number): string[] {
    const sessions = [...(this.windows.get(window)?.keys() ?? [])]
    this.windows.delete(window)
    return sessions
  }
  forgetSession(session: string): void { for (const panes of this.windows.values()) panes.delete(session) }
}
