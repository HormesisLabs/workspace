import { describe, expect, it } from 'vitest'
import { resolve } from 'path'

/**
 * 293 end to end: a real Electron quits while 60 real PTYs stream output, 50 of
 * them taking ~3.2–3.5 s to exit after SIGHUP (an agent saving its session under
 * load) and 6 ignoring SIGHUP, with a libuv threadpool job still in flight at
 * quit (as an async journal/log write is). That is the founder's crash: the
 * release262 drain (SIGHUP, wait ≤ 3 s) aborts with SIGABRT in
 * Napi::Error::ThrowAsJavaScriptException (measured 4/5 runs); the PtyExitTracker
 * drain must exit 0 every time. Every run's leftover Electron helpers are SIGKILLed by exact pid (scripts/pty-quit-harness.mjs reapRun).
 *
 * Opt-in (it launches Electron up to 6 times, ~40 s, and CRASHES it once or more: each crash shows a macOS
 * "Electron quit unexpectedly" dialog — tell the PM first, see LANE-RULES "Crash harnesses run headless and quiet"):
 *   HW_REAL_QUIT_HARNESS=1 npx vitest run src/main/services/pty-quit.harness.test.ts
 * The same runs from a shell: node scripts/pty-quit-harness.mjs --policy fixed|v262 …
 */

const enabled = process.env.HW_REAL_QUIT_HARNESS === '1' && process.platform === 'darwin'
const SCENARIO = { ptys: 60, slow: 50, slowFromMs: 3150, slowStepMs: 8, windows: 4, inflightMs: 800 }

type Run = { code: number | null; signal: string | null; hung: boolean; aborted: boolean; line: { report?: { stragglers: number[] } } | null }
type Harness = {
  bundleTracker: () => Promise<string>
  runOnce: (o: Record<string, unknown>) => Promise<Run>
}

describe.skipIf(!enabled)('quit with a streaming fleet (real Electron, real PTYs)', () => {
  const load = async () => (await import(/* @vite-ignore */ resolve('scripts/pty-quit-harness.mjs'))) as Harness

  it('the PtyExitTracker drain never aborts or hangs the quit', async () => {
    const h = await load()
    const tracker = await h.bundleTracker()
    for (let i = 0; i < 3; i++) {
      const r = await h.runOnce({ ...SCENARIO, policy: 'fixed', stubborn: 6, tracker })
      expect({ run: i + 1, code: r.code, signal: r.signal, hung: r.hung }).toEqual({ run: i + 1, code: 0, signal: null, hung: false })
      expect(r.line?.report?.stragglers).toEqual([])
    }
  }, 120_000)

  it('the scenario is real: the release262 drain aborts in it (otherwise the pass above proves nothing)', async () => {
    const h = await load()
    const tracker = await h.bundleTracker()
    let aborted = 0
    // Lane rule (2 Oct): each crash pops a macOS "Electron quit unexpectedly" dialog — at most 3 RED runs, stop at the first.
    for (let i = 0; i < 3 && !aborted; i++) {
      const r = await h.runOnce({ ...SCENARIO, policy: 'v262', stubborn: 0, tracker })
      if (r.aborted) aborted++
    }
    expect(aborted).toBeGreaterThan(0)
  }, 120_000)
})
