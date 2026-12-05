interface SigilProps {
  className?: string
  size?: number
  strokeWidth?: number
  title?: string
}

/**
 * The Hormesis Sigil — a caduceus-inspired mark: vertical spine + a
 * constrained spiral that tightens as it rises. Used as the workspace logo.
 *
 * Always rendered in `--accent` (warm gold). Never animated. Never centered.
 * Reference: Hormesis Labs VISUAL_IDENTITY.md.
 *
 * The SVG width:height ratio is ~3:5 to match the sigil's natural aspect
 * (it's a tall mark — spine 84 units tall, spiral ~50 wide). Rendering it
 * in a square box left lots of empty horizontal space and made the glyph
 * look smaller than it was. We now ask for a tight bounding box.
 */
export function Sigil({ className, size = 18, strokeWidth = 1.5, title }: SigilProps) {
  // `size` is the height; width is auto-derived from the aspect ratio so the
  // glyph fills its vertical space without optical padding.
  const aspectRatio = 0.6 // width / height
  const width = Math.round(size * aspectRatio)

  return (
    <svg
      width={width}
      height={size}
      // Tight viewBox — content lives at x≈25-75, y≈8-92 in the original 100×100
      // canvas. Cropping the padding makes the rendered glyph occupy its box.
      viewBox="24 6 52 88"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      role={title ? 'img' : 'presentation'}
      aria-label={title}
      style={{ display: 'inline-block', verticalAlign: 'middle' }}
    >
      {/* Vertical axis — the spine */}
      <line
        x1="50"
        y1="8"
        x2="50"
        y2="92"
        stroke="currentColor"
        strokeWidth={strokeWidth}
        strokeLinecap="round"
      />
      {/* Constrained spiral — tightening as it rises */}
      <path
        d={`
          M 50 88
          C 72 88, 76 80, 76 74
          C 76 68, 68 62, 50 62
          C 32 62, 28 56, 28 50
          C 28 44, 36 38, 50 38
          C 64 38, 68 32, 68 26
          C 68 20, 60 16, 50 16
          C 44 16, 40 14, 38 12
        `}
        stroke="currentColor"
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        fill="none"
      />
    </svg>
  )
}
