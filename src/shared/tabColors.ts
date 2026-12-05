// Curated tab color palette. Every hue is warm-tinted to harmonize with the
// Hormesis warm-dark identity — no cold blues, no neon. Lightness is roughly
// matched so tabs read as siblings, not a parade.

export interface TabColor {
  id: string       // stable identifier persisted on the tab
  name: string     // human label for the picker
  swatch: string   // hex used for the tab strip and active accents
}

export const TAB_COLORS: TabColor[] = [
  { id: 'amber',      name: 'Amber',      swatch: '#D4A574' }, // matches --accent
  { id: 'sage',       name: 'Sage',       swatch: '#9DAF6B' },
  { id: 'rose',       name: 'Rose',       swatch: '#C2A0B8' },
  { id: 'teal',       name: 'Teal',       swatch: '#8FB8B3' },
  { id: 'slate',      name: 'Slate',      swatch: '#95ADC8' },
  { id: 'brick',      name: 'Brick',      swatch: '#D67878' },
  { id: 'ochre',      name: 'Ochre',      swatch: '#C99A4E' },
  { id: 'moss',       name: 'Moss',       swatch: '#8FA67B' },
  { id: 'plum',       name: 'Plum',       swatch: '#A088B0' },
  { id: 'cream',      name: 'Cream',      swatch: '#C8B898' },
  { id: 'terracotta', name: 'Terracotta', swatch: '#C28570' },
  { id: 'olive',      name: 'Olive',      swatch: '#A8A472' },
]

const ID_TO_SWATCH: Record<string, string> = Object.fromEntries(
  TAB_COLORS.map((c) => [c.id, c.swatch]),
)

export function swatchForColorId(id: string | undefined): string {
  if (!id) return TAB_COLORS[0].swatch
  return ID_TO_SWATCH[id] ?? TAB_COLORS[0].swatch
}

/**
 * The same swatch as an `R G B` triple, for the `rgb(var(--x) / a)` token convention
 * the renderer uses everywhere — so a caller can spend a project's colour at any alpha.
 *
 * Unlike `swatchForColorId` this returns **undefined** when the project has no colour of
 * its own, instead of silently handing back amber. That difference matters: a caller that
 * paints "the project's colour" must fall back to a neutral, not paint every uncoloured
 * project the same hue and imply an identity nobody chose.
 */
export function swatchTripleForColorId(id: string | undefined): string | undefined {
  const hex = id ? ID_TO_SWATCH[id] : undefined
  if (!hex) return undefined
  const n = parseInt(hex.slice(1), 16)
  return `${(n >> 16) & 255} ${(n >> 8) & 255} ${n & 255}`
}

// ── Group colors ──────────────────────────────────────────────────────────
// Groups use the same TAB_COLORS palette as individual tabs/projects so
// the visual language is consistent. The default color is derived from a
// hash of the group name; users can override it via a picker.

/** Deterministic default color ID for a group name. */
export function groupColorId(name: string): string {
  let hash = 0
  for (let i = 0; i < name.length; i++) hash = ((hash << 5) - hash + name.charCodeAt(i)) | 0
  return TAB_COLORS[Math.abs(hash) % TAB_COLORS.length].id
}

/** Deterministic hex color for a group name — same name always → same color. */
export function groupColor(name: string): string {
  return swatchForColorId(groupColorId(name))
}

/**
 * Pick a color id that's not already in use by the supplied set of tabs.
 * When all colors are taken, cycle deterministically based on tab count so
 * repeats follow palette order instead of clustering.
 */
export function pickFreshColor(usedIds: ReadonlyArray<string | undefined>): string {
  const used = new Set(usedIds.filter(Boolean) as string[])
  const free = TAB_COLORS.filter((c) => !used.has(c.id))
  if (free.length > 0) {
    return free[Math.floor(Math.random() * free.length)].id
  }
  // All colors taken → step through the palette so heaviest-used pairs balance
  return TAB_COLORS[usedIds.length % TAB_COLORS.length].id
}
