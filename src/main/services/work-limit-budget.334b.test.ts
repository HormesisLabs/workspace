import { expect, it } from 'vitest'
import { WorkLimit } from './work-limit'

/** One fan-out of 785 cached jobs on a fresh WorkLimit: the longest gap the 1 ms heartbeat saw. */
async function fanOutGap(): Promise<number> {
  const work = new WorkLimit(4)
  let last = performance.now(), gap = 0
  const timer = setInterval(() => { const now = performance.now(); gap = Math.max(gap, now - last); last = now }, 1)
  try {
    await Promise.all(Array.from({ length: 785 }, (_, i) => work.run(String(i), async () => {
      const until = performance.now() + 0.15
      while (performance.now() < until) { /* bounded synchronous cached work */ }
    })))
    await new Promise(resolve => setTimeout(resolve, 5))
  } finally { clearInterval(timer) }
  return gap
}

it('785 cached jobs yield to the heartbeat even when every job resolves immediately', async () => {
  // release331 build 2 (7 Nov, load ~25): one fan-out's gap was 149 ms; alone it passes. A fan-out that never yields
  // (~118 ms of jobs back to back) gaps on every run, a host stall does not: the bound holds for the best of up to 3.
  const gaps: number[] = []
  while (gaps.length < 3 && !(Math.min(...gaps) < 50)) gaps.push(await fanOutGap())
  console.info('[334b] cached fan-out maximum heartbeat gap ms', gaps)
  expect(Math.min(...gaps), `gaps ${gaps.map(g => g.toFixed(1)).join(', ')} ms`).toBeLessThan(50)
})
