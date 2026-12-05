/**
 * 376: the window's top row and the macOS traffic lights are ONE line.
 *
 * The renderer's top row (index.css `--hw-top-row-h`: the sidebar header, the Home map toolbar, the dock header, the
 * tab strip) centres every chip, icon and title on half its height. The traffic lights are drawn by macOS at
 * `trafficLightPosition`, which names their TOP edge. Before 376 the two were separate numbers (row 44, lights y 12,
 * so the lights' centre sat at 19 and everything else at 22), and the title next to the lights read as misaligned.
 * The founder's ruling (card 7d80322b): "keep what mac os does regarding the buttons". So the lights stay at y 12 and
 * the ROW is fitted to them: 38 px, centre 19. Main still derives the lights' position from these numbers, so a row
 * that changes height takes the lights with it, and a test holds the CSS variable to TOP_ROW_H.
 */
export const TOP_ROW_H = 38
/** Diameter of one traffic-light button (macOS 14 → 26 Tahoe, measured in the founder's capture: 14 px). */
export const TRAFFIC_LIGHT_D = 14
/** The traffic lights' left inset (unchanged since the mac-chrome fix). */
export const TRAFFIC_LIGHT_X = 12

/** Where macOS draws the lights so their centre is the row's centre line. */
export function trafficLightPosition(): { x: number; y: number } {
  return { x: TRAFFIC_LIGHT_X, y: Math.round((TOP_ROW_H - TRAFFIC_LIGHT_D) / 2) }
}
