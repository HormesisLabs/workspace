/** 684 (founder 23 Nov: "why when re-arranging all we don't fill more of the surface of the view"): the docked terminal beside
 *  Home takes its width from the map (WorkspaceLayout puts it in the map's row), and it opens and closes with a card selection.
 *  An Arrange packed for the map with the dock open (his: 849 of ~1540 px) was a column that stayed a column once the dock closed.
 *  Arrange packs for the Home view instead: the visible map plus the docked terminal's width, read at the moment of the click.
 *  The dock's geometry (`useHomeDockResize`) publishes its width here; 0 while no terminal is docked. */
let docked = 0

export function publishHomeDockWidth(px: number): void {
  docked = Number.isFinite(px) && px > 0 ? px : 0
}

export function homeDockWidthNow(): number {
  return docked
}

/** The area an explicit Arrange, Re-arrange all, Reset or tidy packs for: the visible map area widened by the docked terminal. */
export function homeArrangeArea(visible: { width: number; height: number }): { width: number; height: number } {
  return docked > 0 && visible.width > 0 ? { width: visible.width + docked, height: visible.height } : visible
}
