import { expect, it } from 'vitest'
import { WorkLimit } from './work-limit'

it('overlapping 785-pane sweeps share a bounded queue and deduplicate in-flight work', async () => {
  const limit = new WorkLimit(4)
  let active = 0, peak = 0, count = 0
  const sweep = () => Array.from({ length: 785 }, (_, i) => limit.run(String(i), async () => {
    peak = Math.max(peak, ++active); count++
    await new Promise<void>(resolve => setImmediate(resolve))
    active--
    return i
  }))
  const a = sweep(), b = sweep()
  expect(a.every((p, i) => p === b[i])).toBe(true)
  expect(await Promise.all(a)).toHaveLength(785)
  expect(peak).toBeLessThanOrEqual(4)
  expect(count).toBe(785)
  await expect(limit.run('bad', async () => { throw new Error('failed') })).rejects.toThrow('failed')
  await expect(limit.run('bad', async () => 1)).resolves.toBe(1)
})
