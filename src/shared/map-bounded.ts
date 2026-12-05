/** `items.map(fn)` with at most `limit` calls in flight; results keep the input order. (Same shape as agent-adapters'
 *  `mapBounded` and pane-archive-host's `mapLimit`, which predate this one.) */
export async function mapBounded<T, U>(items: readonly T[], limit: number, fn: (item: T) => Promise<U>): Promise<U[]> {
  const results = new Array<U>(items.length)
  let cursor = 0
  const worker = async () => {
    for (let i = cursor++; i < items.length; i = cursor++) results[i] = await fn(items[i])
  }
  await Promise.all(Array.from({ length: Math.min(Math.max(1, limit), items.length) }, worker))
  return results
}
