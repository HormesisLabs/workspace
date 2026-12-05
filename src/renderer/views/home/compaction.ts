/** GAPS 23 cad-compaction: empty bands collapse. Along one axis the units of a container form bands — runs of units
 *  with no empty stretch wider than `gap` + `slack` between them. A band moves back so the empty stretch before it is exactly
 *  `gap` (the first band sits at the container's floor + `floorGap`); a band holding a unit the user placed (`fixed`)
 *  stays where it is, and the bands after it close up toward it. Relative placement inside a band is kept, so a
 *  hand-made arrangement keeps its shape and loses only its voids. Pure, deterministic, idempotent; a layout with no
 *  empty band is a fixed point. */
/** `ghost` (216c / 319): the held extent of something that departed or folded away. It is fixed and opens its own band, so
 *  it never freezes the live units that start before it (they keep their own band's collapse, e.g. the rest pull that puts
 *  a group under its header); units starting inside it, or within the gap after it, join it and stay. */
export interface BandUnit { key: string; left: number; top: number; right: number; bottom: number; fixed?: boolean; ghost?: boolean }

/** Moves per key (≤ 0) along `axis` for the units whose bands collapse. `slack` (default: one gap) is how much wider
 *  than `gap` an empty stretch may be before it counts as a band to close — a gutter from an older arrangement's
 *  metrics (16 px where the tree uses 12) is not a void, and a layout drawn with either is a fixed point. */
export function collapseBands(units: BandUnit[], axis: 'x' | 'y', gap: number, floor?: number, floorGap = 0, slack = gap): Map<string, number> {
  const lo = (u: BandUnit) => axis === 'y' ? u.top : u.left, hi = (u: BandUnit) => axis === 'y' ? u.bottom : u.right
  const ordered = [...units].sort((a, b) => lo(a) - lo(b) || hi(a) - hi(b) || (a.key < b.key ? -1 : 1))
  // Bands: a unit starting more than `gap` past everything before it opens a new band.
  const bands: Array<{ units: BandUnit[]; lo: number; hi: number; fixed: boolean }> = []
  for (const u of ordered) {
    const band = bands[bands.length - 1]
    if (band && !u.ghost && lo(u) <= band.hi + gap + slack + 1e-6) { band.units.push(u); band.hi = Math.max(band.hi, hi(u)); band.fixed ||= !!u.fixed }
    else bands.push({ units: [u], lo: lo(u), hi: hi(u), fixed: !!u.fixed })
  }
  const moves = new Map<string, number>()
  let end: number | undefined = floor === undefined ? undefined : floor + floorGap - gap
  for (const band of bands) {
    const target = end === undefined ? band.lo : end + gap
    const shift = band.fixed || target + slack >= band.lo - 1e-6 ? 0 : band.lo - target
    if (shift > 1e-9) for (const u of band.units) moves.set(u.key, -shift)
    end = band.hi - shift
  }
  return moves
}
