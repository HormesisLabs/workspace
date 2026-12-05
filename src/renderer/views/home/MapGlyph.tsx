import type { ComponentType, SVGProps } from 'react'

/**
 * The one way to put an icon INSIDE the map's SVG (hr-live-2 §8, founder.151: the surfaces badge's window glyph
 * was drawn at ~1,500 world units). An inner `<svg>` sizes itself from its `width`/`height` ATTRIBUTES; the icon
 * set's Tailwind size classes (`w-3 h-3`) are HTML sizing and do nothing here, so an icon dropped into the world
 * falls back to 100 % of the map's viewport. Every map glyph goes through this component, which always writes the
 * attributes, never larger than `MAP_GLYPH_MAX` world units.
 */
export const MAP_GLYPH_MAX = 32

export function MapGlyph({ icon: Icon, size = 12, x = 0, y = 0, className, ...rest }: {
  icon: ComponentType<SVGProps<SVGSVGElement>>
  /** World units (screen-constant glyphs live inside a `scale(1/zoom)` group). Clamped to MAP_GLYPH_MAX. */
  size?: number
  x?: number
  y?: number
  className?: string
} & Omit<SVGProps<SVGSVGElement>, 'width' | 'height' | 'x' | 'y' | 'className'>) {
  const s = Math.max(1, Math.min(MAP_GLYPH_MAX, size))
  return <Icon {...rest} x={x} y={y} width={s} height={s} className={`home-map-glyph ${className ?? ''}`.trim()} data-map-glyph="" />
}
