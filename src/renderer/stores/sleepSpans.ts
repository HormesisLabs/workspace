import { asleepBetween, type Asleep, type SleepSpan } from '../../shared/awake-age'

/**
 * 431: the window's copy of the record of sleeps (the record is main's, from lane 428). Read once at start and
 * replaced whenever a sleep begins or ends. Rules that ask "has this waited long enough?" (the bell's 2 hours, a
 * card's "stalled" ring) subtract the sleep; every age shown to a human stays on the wall clock.
 *
 * Until the list arrives, and whenever it cannot be read, there are no spans: the rules behave as before 431.
 */
let spans: readonly SleepSpan[] = []

const isSpan = (s: unknown): s is SleepSpan => {
  const v = s as Partial<SleepSpan> | null
  return !!v && typeof v.suspendAt === 'number' && Number.isFinite(v.suspendAt) && (v.resumeAt === null || (typeof v.resumeAt === 'number' && Number.isFinite(v.resumeAt)))
}

export function setSleepSpans(next: unknown): void {
  spans = Array.isArray(next) ? next.filter(isSpan) : []
}

/** Ms of [from, to] the Mac was asleep, as far as the window knows. */
export const asleepMs: Asleep = (from, to) => asleepBetween(spans, from, to)

export interface SleepSpansBridge {
  sleepSpans(): Promise<unknown>
  onSleepSpans(cb: (spans: unknown) => void): () => void
}

/** Start following main's record; returns the stop. With no bridge it does nothing. */
export function startSleepSpans(bridge: SleepSpansBridge | undefined = (globalThis as { workspace?: { power?: SleepSpansBridge } }).workspace?.power): () => void {
  if (!bridge?.sleepSpans || !bridge.onSleepSpans) return () => {}
  let pushed = false
  const off = bridge.onSleepSpans((next) => { pushed = true; setSleepSpans(next) })
  // A push that lands before the first read is newer than it.
  void bridge.sleepSpans().then((first) => { if (!pushed) setSleepSpans(first) }).catch(() => {})
  return off
}
