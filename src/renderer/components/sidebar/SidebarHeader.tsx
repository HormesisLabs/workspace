import { HomeBrand } from './HomeBrand'
import { SidebarToggleIcon } from '../shared/Icons'
import { isMac } from '../../lib/platform'

/**
 * The expanded sidebar's header: the brand (the Home destination) far left, the collapse toggle far right. It is the
 * left third of the window's top row (index.css `.hw-top-row`), so its height, centre line and bottom rule are the
 * row's, never its own.
 *
 * On macOS the left inset clears the traffic lights (96 px: macOS 26 Tahoe grew them, and 78 px jammed the Sigil
 * against the green button; the earlier mac-chrome fix, re-tuned for Tahoe). In native full screen the lights are gone,
 * so `[data-fullscreen]` gives the inset back (index.css `.sidebar-head`). Win/Linux have no lights: 12 px.
 *
 * select-none: a press-and-drag that starts on the words "Hormesis Workspace" would otherwise begin a TEXT SELECTION,
 * which competes with the window drag, so the strip would drag everywhere except across its own label.
 */
export function SidebarHeader({ homeOpen, onOpenHome, onToggle, toggleTitle }: {
  homeOpen: boolean
  onOpenHome: () => void
  onToggle: () => void
  toggleTitle: string
}) {
  return (
    <div data-sidebar-header data-mac={isMac || undefined} className="sidebar-head hw-top-row hw-top-rule draggable-region select-none flex items-center justify-between">
      {/* The app's identity. This belongs HERE — it was removed once as part of clearing chrome out of the STATUS BAR,
          which was the wrong surface: without it the window reads as unfinished. */}
      <HomeBrand variant="expanded" open={homeOpen} onOpen={onOpenHome} />
      <button type="button" onClick={onToggle} className="sidebar-head-toggle" title={toggleTitle} aria-label="Collapse sidebar">
        <SidebarToggleIcon size="xs" />
      </button>
    </div>
  )
}
