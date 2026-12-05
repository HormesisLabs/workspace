import { HOST_THRESHOLDS, type HostLevel, type MemPressure } from './host-governor'

/**
 * The status bar's host chip (tmp/next177/BRIEF-janitor.md item 4): disk and
 * load, with an action listing what a GC would take.
 *
 * Pure: main fills `HostBar` from the governor's last sample and the janitor's
 * last scan and pushes it with the Health report; the chip only renders it.
 * The founder watched "RED — 14 GB free" scroll past in a log for hours on
 * 20 Sep — the number belongs where he is already looking.
 */

export interface HostBarEntry {
  path: string
  bytes: number
  reason: string
  /** A candidate tree or an unregistered path: listed, but only a human confirm deletes it. */
  needsConfirm: boolean
}

export interface HostBar {
  level: HostLevel
  load1: number
  cores: number
  /** Bytes free on the volume the app's data lives on; null when statfs failed. */
  freeDisk: number | null
  availableMem: number
  /** What a GC would take now — `delete` plus the entries needing a confirm. */
  reclaimableBytes: number
  /** Of that, what a pass would take on its own. */
  deletableBytes: number
  /** Newest LAST: the list is read upward from the thing you cut ten minutes ago. */
  preview: HostBarEntry[]
  /** `measured: false` means the volume delta could not be read and `freedBytes` is a `du` estimate. */
  lastRun: { at: number; freedBytes: number; deleted: number; measured?: boolean } | null
  /** The scan could not read processes or open files, so nothing is deletable. */
  incomplete: boolean
  /** 231: bytes only the human may delete (may hold unique work), and entries kept because their open-file check failed. */
  reportBytes?: number
  unchecked?: number
  /** 201: the rest of the machine, for the status bar's Host chip. Absent on a report from before 201. */
  totalMem?: number
  swapUsed?: number | null
  swapTotal?: number | null
  memPressure?: MemPressure | null
  /** The governor's top consumers (CPU, then RSS), three at most. */
  top?: HostConsumer[]
  /** 381: the public build's bar (`publicHealthReport`): the chip's hover says nothing about cleanup. */
  plain?: boolean
}

export interface HostConsumer {
  /** `shortCommand`: "node vitest run src", "Hormesis Workspace". */
  name: string
  /** 381: the program's name from its executable (`programName`), never from the command line: what a public build shows. */
  exe?: string
  cpu: number
  rss: number
  /** pane “the agent” / Workspace itself / outside Workspace. */
  where: string
}

export const gb = (n: number): string => `${n >= 10 * 1024 ** 3 ? Math.round(n / 1024 ** 3) : Math.round((n / 1024 ** 3) * 10) / 10} GB`
export const mb = (n: number): string => `${Math.round(n / 1024 ** 2)} MB`
export const bytesText = (n: number): string => (n >= 1024 ** 3 ? gb(n) : mb(n))

/** "load 29 · 20 GB free" — the two numbers, in the order the founder asks about them. */
export function hostBarLabel(h: HostBar): string {
  const load = `load ${h.load1 < 10 ? Math.round(h.load1 * 10) / 10 : Math.round(h.load1)}`
  return h.freeDisk === null ? load : `${load} · ${gb(h.freeDisk)} free`
}

/** The chip's own level: the governor's, but disk alone can raise it. */
export function hostBarTone(h: HostBar): HostLevel { return h.level }

/** The real volume delta reads as a fact; a `du` fallback is marked an estimate (r3). */
export const freedText = (run: { freedBytes: number; measured?: boolean }): string =>
  (run.measured === false ? `~${bytesText(run.freedBytes)} (estimate)` : bytesText(run.freedBytes))

export function hostBarTooltip(h: HostBar): string {
  const parts = [`load ${Math.round(h.load1 * 10) / 10} on ${h.cores} cores`]
  if (h.freeDisk !== null) parts.push(`${gb(h.freeDisk)} free on disk`)
  parts.push(`${gb(h.availableMem)} RAM available`)
  if (h.incomplete) parts.push('scan incomplete — nothing is deletable until processes and open files can be read')
  else if (h.reclaimableBytes > 0) parts.push(`${bytesText(h.reclaimableBytes)} reclaimable`)
  if (h.lastRun) parts.push(`last reap ${new Date(h.lastRun.at).toTimeString().slice(0, 5)} freed ${freedText(h.lastRun)}`)
  parts.push('click: what would be freed')
  return parts.join(' · ')
}

/**
 * The action's heading. `du` counts a clone's blocks once per clone, so a
 * total over cloned trees over-reports — say estimate rather than pretend
 * (the agent, INBOX 10:36: the 146 GB figure was a `du` artefact; the 138
 * directories actually deleted moved free space by ~22 MB each).
 */
export function freeSpaceHeading(h: HostBar): string {
  if (h.incomplete) return 'Nothing is deletable: this scan could not read processes or open files'
  if (!h.preview.length) return 'Nothing to free — every scratch path here is in use or inside its keep window'
  const confirm = h.preview.filter((e) => e.needsConfirm).length
  return `~${bytesText(h.reclaimableBytes)} across ${h.preview.length} path${h.preview.length === 1 ? '' : 's'} (estimate: clones share blocks)${confirm ? `, ${confirm} needing your confirm` : ''}`
}

/**
 * 231: what the janitor did, in the chip the founder already reads (GUIDELINES §32). On 26 Sep it
 * failed every 15 min for hours ("0 B reclaimable" at 13 GB free) and the only trace was main.log.
 */
export function janitorText(h: Pick<HostBar, 'lastRun' | 'incomplete' | 'reportBytes' | 'unchecked' | 'deletableBytes'>): string {
  const hhmm = (t: number) => new Date(t).toTimeString().slice(0, 5)
  const parts: string[] = []
  if (h.incomplete) parts.push('janitor: last scan FAILED (could not read processes or open files) — nothing freed')
  else if (h.lastRun) parts.push(`janitor: last run ${hhmm(h.lastRun.at)} freed ${freedText(h.lastRun)} (${h.lastRun.deleted} entr${h.lastRun.deleted === 1 ? 'y' : 'ies'})`)
  else parts.push(`janitor: nothing reaped yet${h.deletableBytes ? ` (${bytesText(h.deletableBytes)} due)` : ''}`)
  if (h.unchecked) parts.push(`${h.unchecked} kept: open files could not be checked`)
  if (h.reportBytes) parts.push(`${bytesText(h.reportBytes)} waits for your review (may hold work)`)
  return parts.join(', ')
}

// ── 201: the status bar's Host chip ─────────────────────────────────────────

const PRESSURE: Record<string, MemPressure> = { '1': 'normal', '2': 'warn', '4': 'critical' }
const UNIT: Record<string, number> = { K: 1024, M: 1024 ** 2, G: 1024 ** 3 }

/**
 * `sysctl -n vm.swapusage kern.memorystatus_vm_pressure_level` →
 * "total = 10240.00M  used = 9521.44M  free = 718.56M  (encrypted)\n2". A missing value is null, never 0.
 */
export function parseMemSysctl(text: string): { swapTotal: number | null; swapUsed: number | null; memPressure: MemPressure | null } {
  const size = (name: string) => {
    const m = new RegExp(`${name} = ([\\d.]+)([KMG])`).exec(text)
    return m ? Math.round(Number(m[1]) * UNIT[m[2]]) : null
  }
  const level = /^\s*([124])\s*$/m.exec(text)?.[1]
  return { swapTotal: size('total'), swapUsed: size('used'), memPressure: level ? PRESSURE[level] : null }
}

export interface HostChipPart { text: string; level: HostLevel }
export interface HostChipView { load: HostChipPart; mem: HostChipPart; disk: HostChipPart; tone: HostLevel; title: string }

const worst = (...levels: HostLevel[]): HostLevel => levels.includes('red') ? 'red' : levels.includes('amber') ? 'amber' : 'green'
const one = (n: number) => (n < 10 ? String(Math.round(n * 10) / 10) : String(Math.round(n)))

/**
 * The Host chip: load against cores, memory, disk free, each with its own level; the chip's tone is the worst of
 * them and the governor's sticky level. Memory's level is the KERNEL's pressure (swap alone is not an alarm: macOS
 * grows swap by itself); with no pressure reading it falls back to the governor's available-RAM thresholds.
 * Disk free is statfs f_bavail × f_bsize — the number `df` prints as Avail.
 */
export function hostChipView(h: HostBar): HostChipView {
  const t = HOST_THRESHOLDS
  const loadLevel: HostLevel = h.load1 > t.red.loadPerCore * h.cores ? 'red' : h.load1 > t.amber.loadPerCore * h.cores ? 'amber' : 'green'
  const pressure = h.memPressure ?? null
  const memLevel: HostLevel = pressure ? (pressure === 'critical' ? 'red' : pressure === 'warn' ? 'amber' : 'green')
    : h.availableMem < t.red.availableMem ? 'red' : h.availableMem < t.amber.availableMem ? 'amber' : 'green'
  const diskLevel: HostLevel = h.freeDisk === null ? 'green' : h.freeDisk < t.red.freeDisk ? 'red' : h.freeDisk < t.amber.freeDisk ? 'amber' : 'green'
  const swapKnown = h.swapUsed != null && h.swapTotal != null
  const parts = [`Host · load ${one(h.load1)} on ${h.cores} cores`]
  parts.push(`memory pressure ${pressure ?? 'unread'}${h.totalMem ? `, ${gb(h.availableMem)} of ${gb(h.totalMem)} RAM available` : `, ${gb(h.availableMem)} RAM available`}`)
  parts.push(swapKnown ? `swap ${gb(h.swapUsed!).replace(' GB', '')} of ${gb(h.swapTotal!)}` : 'swap unread')
  parts.push(h.freeDisk === null ? 'disk free unreadable' : `${gb(h.freeDisk)} free on disk${h.plain ? '' : ' (df Avail)'}`)
  if (h.top?.length) parts.push(`top: ${h.top.slice(0, 3).map((c) => `${c.name} ${Math.round(c.cpu)}% CPU ${gb(c.rss)} (${c.where})`).join(', ')}`)
  if (!h.plain) parts.push(janitorText(h))
  parts.push('click: Workspace health')
  return {
    load: { text: `${one(h.load1)}/${h.cores}`, level: loadLevel },
    mem: { text: swapKnown ? gb(h.swapUsed!) : '—', level: memLevel },
    disk: { text: h.freeDisk === null ? '—' : gb(h.freeDisk), level: diskLevel },
    tone: worst(h.level, loadLevel, memLevel, diskLevel),
    title: parts.join(' · '),
  }
}
