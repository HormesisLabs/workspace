import { useEffect, useRef, useState } from 'react'

/**
 * Numbers that count into place (F1b, P-V7). On first show a value counts up
 * from 0; a later change moves from what is on screen to the new value. Ease
 * out, so the number settles instead of stopping. Reduced motion: the value
 * is shown at once.
 */

export const COUNT_UP_MS = 1200

/** Ease-out cubic between `from` and `to` at `elapsed` of `duration` ms; exactly `to` once done. */
export function countUpAt(from: number, to: number, elapsed: number, duration = COUNT_UP_MS): number {
  if (duration <= 0 || elapsed >= duration) return to
  const t = Math.max(0, elapsed) / duration
  return from + (to - from) * (1 - (1 - t) ** 3)
}

const prefersReducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches

/** The shown value for `target` (null stays null). One rAF loop while moving. */
export function useCountUp(target: number | null, duration = COUNT_UP_MS): number | null {
  const [shown, setShown] = useState<number | null>(() => (target === null ? null : prefersReducedMotion() ? target : 0))
  const shownRef = useRef(shown)
  shownRef.current = shown
  useEffect(() => {
    if (target === null) { setShown(null); return }
    const from = shownRef.current ?? 0
    if (from === target || prefersReducedMotion()) { setShown(target); return }
    const start = performance.now()
    let raf = 0
    const step = () => {
      const v = countUpAt(from, target, performance.now() - start, duration)
      setShown(v)
      if (v !== target) raf = requestAnimationFrame(step)
    }
    raf = requestAnimationFrame(step)
    return () => cancelAnimationFrame(raf)
  }, [target, duration])
  return shown
}
