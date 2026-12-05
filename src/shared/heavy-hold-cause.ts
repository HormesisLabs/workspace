/**
 * 678 (founder, 21 Nov: "Why the heck is it still waiting for a new slot?"): when heavy admission is held, say what
 * drives it in plain words, from numbers the governor already reads: swap, compressed memory, and what runs outside
 * the slots (a VM, Docker, a simulator, runs that took no ticket). Pure: `heavy.status` and Health both read it, so
 * the two never say different things (GUIDELINES §32: a wait explains itself).
 *
 * It states measurements and what clears them. It does not claim a kernel mechanism: the kernel does not say why its
 * pressure level is what it is, so the swap/compressor sentence is offered only when they are large enough to be the
 * likely reason (`SWAP_SHARE`, `COMPRESSED_BYTES`); otherwise the numbers stand without a "because".
 */
import type { UntrackedHeavy } from './heavy-slots'
import type { MemPressure } from './host-governor'

const GB = 1024 ** 3
/** Swap this full, or this much compressed memory, is named as what keeps pressure raised. */
export const HOLD_CAUSE = { swapShare: 0.7, compressedBytes: 4 * GB, outsideMinMb: 256 } as const

export interface HoldCauseInput {
  /** Kernel pressure of the last sample; null when unread. */
  pressure: MemPressure | null
  availableMem: number | null
  swapUsed: number | null
  swapTotal: number | null
  /** Bytes the compressor occupies (vm_stat "Pages occupied by compressor"); null when unread. */
  compressedMem: number | null
  /** What runs without a slot, from the governor's last sample (`HeavySlotsBroker.untracked()`). */
  untracked: UntrackedHeavy[]
}

export interface HoldCause {
  /** One or two sentences for a person: what holds memory, and what clears it. */
  text: string
  /** The measurements behind it, one per line. */
  evidence: string[]
}

const gb1 = (n: number): string => `${(n / GB).toFixed(1)} GB`
const gb0 = (n: number): string => `${Math.round(n / GB)} GB`
const size = (mb: number): string => (mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${Math.round(mb)} MB`)

/** "VM 0.7 GB, Docker 412 MB": the groups and runs outside the slots, biggest first, small ones left out. */
function outsideOf(rows: UntrackedHeavy[]): { text: string; evidence: string[] } | null {
  const byKind = new Map<string, number>()
  for (const r of rows) byKind.set(r.kind, (byKind.get(r.kind) ?? 0) + r.rssMb)
  const big = [...byKind.entries()].filter(([, mb]) => mb >= HOLD_CAUSE.outsideMinMb).sort((a, b) => b[1] - a[1])
  if (!big.length) return null
  return {
    text: big.map(([kind, mb]) => `${kind} ${size(mb)}`).join(', '),
    evidence: rows.filter((r) => r.rssMb >= HOLD_CAUSE.outsideMinMb).sort((a, b) => b.rssMb - a.rssMb).slice(0, 6)
      .map((r) => `${r.kind} · ${size(r.rssMb)} · pid ${r.pid} · ${r.owner ? `pane “${r.owner.title}”` : 'outside any pane'}`),
  }
}

/** What drives the hold, or null when there is nothing measured to say. Call it only while admission is held. */
export function heavyHoldCause(input: HoldCauseInput): HoldCause | null {
  const swapKnown = input.swapUsed != null && input.swapTotal != null && input.swapTotal > 0
  const swapShare = swapKnown ? input.swapUsed! / input.swapTotal! : 0
  const compressed = input.compressedMem != null && input.compressedMem > 0 ? input.compressedMem : null
  const stale = swapShare >= HOLD_CAUSE.swapShare || (compressed ?? 0) >= HOLD_CAUSE.compressedBytes
  const outside = outsideOf(input.untracked)

  const held: string[] = []
  if (swapKnown) held.push(`swap ${gb1(input.swapUsed!)} of ${gb0(input.swapTotal!)} used`)
  if (compressed !== null) held.push(`${gb0(compressed)} compressed`)
  if (!held.length && !outside) return null

  const sentences: string[] = []
  if (held.length) {
    const level = input.pressure === 'warn' || input.pressure === 'critical' ? `Memory pressure is ${input.pressure === 'warn' ? 'raised' : 'critical'}` : 'Memory is tight'
    sentences.push(stale
      ? `${level}: ${held.join(', ')}. That is old memory of long-running apps, not the queued runs; it clears as those apps quit, or on a restart.`
      : `${level}: ${held.join(', ')}.`)
  }
  if (outside) sentences.push(`Outside the heavy slots: ${outside.text}.`)

  return {
    text: sentences.join(' '),
    evidence: [
      ...(input.pressure ? [`kernel memory pressure: ${input.pressure}`] : []),
      ...(input.availableMem != null && input.availableMem > 0 ? [`RAM available: ${gb1(input.availableMem)}`] : []),
      ...(swapKnown ? [`swap: ${gb1(input.swapUsed!)} of ${gb0(input.swapTotal!)} used (${Math.round(swapShare * 100)} %)`] : []),
      ...(compressed !== null ? [`compressed memory: ${gb1(compressed)}`] : []),
      ...(outside?.evidence ?? []),
    ],
  }
}
