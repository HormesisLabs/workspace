import { Sigil } from '../shared/Sigil'

/**
 * The Hormesis Workspace brand IS the Home destination: one control, no separate
 * Home row. The Sigil itself stays still (VISUAL_IDENTITY: never animated); the
 * button around it answers hover, press and selection. Sized to its content so
 * the header around it stays window-draggable (see DRAG_SAFE_CONTROL).
 */
export function HomeBrand({ open, onOpen, variant }: { open: boolean; onOpen: () => void; variant: 'expanded' | 'rail' }) {
  return (
    <button
      type="button"
      className="home-brand"
      data-variant={variant}
      data-selected={open}
      aria-current={open ? 'page' : undefined}
      aria-label="Hormesis Workspace — Home"
      title="Hormesis Workspace — Home"
      onClick={onOpen}
    >
      <span className="home-brand-mark" aria-hidden>
        <Sigil size={variant === 'rail' ? 20 : 20} strokeWidth={1.6} />
      </span>
      {/* 729 (founder): the brand reads "Hormesis Workspace" again; 557 had made it "Home" because it was cut to
          "Hormesi…" at the default width. It now shows whole or not at all: the macOS default width fits it
          (WorkspaceLayout SIDEBAR_DEFAULT_WIDTH), and a narrower sidebar shows the Sigil alone (index.css
          `@container sidebar-head`). The label and tooltip keep 557's point: this is the way back to Home. */}
      {variant === 'expanded' && <span className="home-brand-name">Hormesis Workspace</span>}
    </button>
  )
}
