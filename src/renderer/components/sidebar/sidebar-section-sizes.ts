/** Keep the dragged edge exact, taking space from the following sections first.
 * All sections retain their header and handle. Unallocated sidebar space is used before shrinking neighbors. */
export function resizeSidebarSections(sizes: number[], index: number, requested: number, minimum = 36, locked: boolean[] = [], unused = 0): number[] {
  const next = [...sizes]
  const others = [...sizes.keys()].filter(i => i !== index && !locked[i])
  const room = others.reduce((n, i) => n + Math.max(0, sizes[i] - minimum), 0)
  let delta = Math.max(minimum, Math.min(sizes[index] + room + Math.max(0, unused), requested)) - sizes[index]
  next[index] += delta
  if (delta > 0) delta -= Math.min(delta, Math.max(0, unused))
  const order = [...others.filter(i => i > index), ...others.filter(i => i < index).reverse()]
  for (const i of order) {
    const take = delta > 0 ? Math.min(delta, next[i] - minimum) : delta
    next[i] -= take; delta -= take
    if (Math.abs(delta) < 0.01) break
  }
  return next
}
