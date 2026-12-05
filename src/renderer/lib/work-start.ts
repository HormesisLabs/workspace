/**
 * 553 cut 2: motion only on a REAL state change.
 *
 * `classifyAgentPane` calls any output in the last 2 s working (src/shared/agent-busy.ts:287), so an agent that works a
 * few seconds, pauses and resumes flips its card idle → working → idle. Every flip restarted the card's start-of-work
 * motion (the halo's three beats, the glow's two breaths, the header count's breath, the wire glow's fade-in) and ran
 * the glyph and halo transitions both ways. Each of those keeps the whole document's frame pipeline running (553 rig,
 * Home dock at rest: 41 commits/s and 71 paints/s with motion, 9.6 and 6.5 without).
 *
 * The rule (PM ruling 553-cut2, 31 Oct): a change is REAL when the state it leaves had been held at least
 * `SETTLED_MS`. A real change animates as before; a start of work that is real plays the start motion for
 * `START_MOTION_MS`. A change out of a state held for less than that (a flapping card) changes quietly: no
 * transition, no start motion, the steady look of the new state at once. The first time an id is seen counts as real,
 * so a working card that appears (Home opened, a new agent) still plays its start motion as it always did, and the state
 * it first shows counts as settled (how long it was held before is unknown, so its first change is real). Held time is
 * OBSERVED time: the map observes only the cards it draws, so a card coming back from off camera is judged on the last
 * state it was drawn in (Codex r1 P3; bounded: at worst one extra or one missed start motion).
 *
 * Pure and DOM-free: `observe` is called during render with the render's clock; calling it twice with the same
 * state and clock (StrictMode) returns the same answer. Used by the Home map (cards, wire glows) and the icon counts
 * (`IconRow` / `IconCount`: the working count's breath). The CSS that reads the flags: `data-work-start` /
 * `data-motion-quiet` (views/home/working.css, home/lod.css), `data-glow-start` (home/traces.css), `data-start`
 * (components/icons/home-icons.css).
 */
import { useRef } from 'react'

export const SETTLED_MS = 60_000
/** Longer than the longest start motion (the glow's two 3 s breaths), so the flag never cuts one short. */
export const START_MOTION_MS = 7_000

export interface MotionFlags {
  /** The start-of-work motion may play now (a real start in the last START_MOTION_MS). */
  start: boolean
  /** The last change was not real: transitions are off until the state settles. */
  quiet: boolean
}

interface Card { state: string; since: number; quiet: boolean; startAt: number | null }

export class WorkStarts {
  private readonly cards = new Map<string, Card>()
  constructor(private readonly startState = 'working') {}

  observe(id: string, state: string, now: number): MotionFlags {
    let c = this.cards.get(id)
    if (!c) {
      c = { state, since: Number.NEGATIVE_INFINITY, quiet: false, startAt: state === this.startState ? now : null }
      this.cards.set(id, c)
    } else if (c.state !== state) {
      const real = now - c.since >= SETTLED_MS
      c.quiet = !real
      c.startAt = real && state === this.startState ? now : null
      c.state = state
      c.since = now
    } else if (c.quiet && now - c.since >= SETTLED_MS) {
      c.quiet = false // settled: the next change is real again
    }
    return { start: c.startAt != null && now - c.startAt < START_MOTION_MS, quiet: c.quiet }
  }

  /** Forget cards that are no longer on the map. */
  retain(ids: ReadonlySet<string>): void {
    for (const id of this.cards.keys()) if (!ids.has(id)) this.cards.delete(id)
  }

  get size(): number { return this.cards.size }
}

/** One on/off thing in a component (the working count of an icon row): may its start motion play now? */
export function useStartFlag(on: boolean): boolean {
  const ref = useRef<WorkStarts | null>(null)
  ref.current ??= new WorkStarts('on')
  return ref.current.observe('x', on ? 'on' : 'off', Date.now()).start
}
