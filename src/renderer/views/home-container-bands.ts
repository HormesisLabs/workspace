import type { HomeContainer } from './home-containers'

export interface BandBox { left: number; top: number; right: number; bottom: number }
/** A container's selectable edge band (the ring between `outer` and `inner`) and its corner resize grip, in world units. */
export interface ContainerBand { key: string; outer: BandBox; inner: BandBox; grip: BandBox }

const SIDES = ['left', 'top', 'right', 'bottom'] as const
const area = (c: BandBox) => (c.right - c.left) * (c.bottom - c.top)
const encloses = (a: BandBox, b: BandBox) => a.left <= b.left && a.top <= b.top && a.right >= b.right && a.bottom >= b.bottom
/** Distance from an enclosing box's side to the same side of an enclosed box. */
const gap = (outer: BandBox, inner: BandBox, side: typeof SIDES[number]) => side === 'left' || side === 'top' ? inner[side] - outer[side] : outer[side] - inner[side]

/**
 * Edge bands are `half` screen pixels either side of a boundary, but each side yields to
 * its neighbours: an enclosing and an enclosed band, or two facing sibling bands, share the
 * gap between their edges equally, so hit bands never stack at any zoom. The grip covers the band's
 * corner square and may extend `grip` screen pixels inward, stopping short of nested bands.
 */
export function containerBands(containers: HomeContainer[], zoom: number, half = 10, grip = 16): ContainerBand[] {
  const h = half / zoom, g = grip / zoom
  // Equal boxes cannot both enclose each other: the earlier (outer) one owns the relationship.
  const nests = (a: number, b: number) => a !== b && encloses(containers[a], containers[b]) && (area(containers[a]) > area(containers[b]) || area(containers[a]) === area(containers[b]) && a < b)
  const inward = containers.map((c, i) => Object.fromEntries(SIDES.map(side => [side, Math.min(h, (side === 'left' || side === 'right' ? c.right - c.left : c.bottom - c.top) / 2, ...containers.flatMap((d, j) => nests(i, j) ? [gap(c, d, side) / 2] : []))])) as Record<typeof SIDES[number], number>)
  const outward = containers.map((c, i) => Object.fromEntries(SIDES.map(side => [side, Math.min(h, ...containers.flatMap((a, j) => nests(j, i) ? [gap(a, c, side) / 2] : []))])) as Record<typeof SIDES[number], number>)
  // Neighbours that are not nested share the gap between them on the axis that separates them.
  // Boxes that cross each other (neither nested nor separated) cannot be kept apart and are left as drawn.
  for (const [i, a] of containers.entries()) for (const [j, b] of containers.entries()) {
    if (j <= i || nests(i, j) || nests(j, i)) continue
    const gx = Math.max(b.left - a.right, a.left - b.right), gy = Math.max(b.top - a.bottom, a.top - b.bottom)
    if (gx < 0 && gy < 0 || gx >= 2 * h || gy >= 2 * h) continue
    if (gx >= gy) { const [l, r] = a.right <= b.left ? [i, j] : [j, i]; outward[l].right = Math.min(outward[l].right, gx / 2); outward[r].left = Math.min(outward[r].left, gx / 2) }
    else { const [t, u] = a.bottom <= b.top ? [i, j] : [j, i]; outward[t].bottom = Math.min(outward[t].bottom, gy / 2); outward[u].top = Math.min(outward[u].top, gy / 2) }
  }
  const outers = containers.map((c, i) => ({ left: c.left - outward[i].left, top: c.top - outward[i].top, right: c.right + outward[i].right, bottom: c.bottom + outward[i].bottom }))
  return containers.map((c, i) => {
    // Grow inward from the corner until the square would reach a nested container's band.
    const reach = Math.max(inward[i].right, inward[i].bottom, Math.min(g, c.right - c.left, c.bottom - c.top, ...outers.flatMap((d, j) => nests(i, j) ? [Math.max(c.right - d.right, c.bottom - d.bottom)] : [])))
    return {
      key: c.key,
      outer: outers[i],
      inner: { left: c.left + inward[i].left, top: c.top + inward[i].top, right: c.right - inward[i].right, bottom: c.bottom - inward[i].bottom },
      grip: { left: c.right - reach, top: c.bottom - reach, right: outers[i].right, bottom: outers[i].bottom },
    }
  })
}

/** Even-odd ring path for a band. */
export const bandPath = ({ outer: o, inner: n }: ContainerBand) => `M${o.left} ${o.top}H${o.right}V${o.bottom}H${o.left}ZM${n.left} ${n.top}V${n.bottom}H${n.right}V${n.top}Z`
