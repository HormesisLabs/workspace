/**
 * The `agentPanes` poll on the wire (main → preload → renderer, every 2 s).
 *
 * Every row used to carry the provider AND account throughput instruments —
 * 59 minute samples each, ~7 KB per row — although a fleet has two or three
 * distinct instruments in total. The reply was copied by structured clone
 * across IPC and again across contextBridge, then JSON.stringified per row by
 * the renderer's change check; at 58 live panes that was ~500 KB per tick.
 *
 * Packed: rows reference an instrument by key, the instruments travel once,
 * and a reply whose content matches the caller's last one is `{ etag }` only.
 * Pure, so main packs and the renderer unpacks with the same module.
 */
import type { AgentActivitySnapshot } from './agent-activity'
import type { ThroughputInstrument } from './throughput-instrument'

/** Any row with an optional activity snapshot — the poll's row type lives in
 *  the preload; this module never needs the other fields. */
export interface PackableRow {
  activity?: AgentActivitySnapshot
  /** 655: a row's key in a delta reply (paneId, else sessionId). */
  paneId?: string
  sessionId?: string
}

export type PackedActivity = Omit<AgentActivitySnapshot, 'providerInstrument' | 'accountInstrument'> & {
  /** Key into the reply's `instruments`; absent = the row had none. */
  providerInstrumentRef?: string
  /** Key into `instruments`, or null as the snapshot had it. */
  accountInstrumentRef?: string | null
}

export type PackedRow<R extends PackableRow> = Omit<R, 'activity'> & { activity?: PackedActivity }

export interface AgentPanesPacked<R extends PackableRow> {
  /** Content hash of `rows` + `instruments`. */
  etag: string
  /** Absent when `etag` equals the `since` the caller sent: nothing changed. Absent in a delta reply too. */
  rows?: Array<PackedRow<R>>
  /** A full reply: every instrument the rows reference. A delta reply: only the new or changed ones. */
  instruments?: Record<string, ThroughputInstrument>
  /** 655: a delta reply, against the reply whose etag is `base` (the caller's `since`). */
  delta?: {
    base: string
    /** The rows that are new or changed since `base`, by row key. */
    changed: Record<string, PackedRow<R>>
    /** Every row key in order. Absent when the keys and their order are those of `base`. */
    keys?: string[]
  }
}

/** Provider + scope + the instrument's own key: two instruments with the
 *  same triple describe the same aggregate (ThroughputInstruments dedupes
 *  on the same triple). */
export const instrumentKey = (i: ThroughputInstrument): string => `${i.provider}|${i.scope}|${i.key}`

/** FNV-1a over the JSON text; 32-bit, hex. A content tag, not a security hash. */
export function contentEtag(text: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return `${text.length.toString(36)}-${(h >>> 0).toString(16)}`
}

function packRows<R extends PackableRow>(rows: readonly R[]): { packed: Array<PackedRow<R>>; instruments: Record<string, ThroughputInstrument> } {
  const instruments: Record<string, ThroughputInstrument> = {}
  const packed = rows.map((row): PackedRow<R> => {
    const a = row.activity
    if (!a) return row as PackedRow<R>
    const { providerInstrument, accountInstrument, ...rest } = a
    const activity: PackedActivity = rest
    if (providerInstrument) {
      const key = instrumentKey(providerInstrument)
      instruments[key] = providerInstrument
      activity.providerInstrumentRef = key
    }
    if (accountInstrument) {
      const key = instrumentKey(accountInstrument)
      instruments[key] = accountInstrument
      activity.accountInstrumentRef = key
    } else if (accountInstrument === null) activity.accountInstrumentRef = null
    return { ...row, activity }
  })
  return { packed, instruments }
}

export function packAgentPanes<R extends PackableRow>(rows: readonly R[], since?: string | null): AgentPanesPacked<R> {
  const { packed, instruments } = packRows(rows)
  const etag = contentEtag(JSON.stringify([packed, instruments]))
  if (since && since === etag) return { etag }
  return { etag, rows: packed, instruments }
}

/** A row's key in a delta reply. */
export const agentPaneRowKey = (row: { paneId?: string; sessionId?: string }): string => row.paneId ?? `session:${row.sessionId ?? ''}`

/**
 * 655: what main last sent one caller (one window), so its next reply can carry only what changed. Each row's and each
 * instrument's JSON text, kept per key.
 */
export interface AgentPanesSent {
  etag: string
  keys: string[]
  rowText: Map<string, string>
  instrumentText: Map<string, string>
}

/**
 * 655: the 2 s poll's reply with only what changed. Every poll used to send every row (256 at the founder's shape, ~65 KB)
 * although a working fleet changes a few (14 of 260 in the 655 rig); the reply is structured-cloned across IPC and again
 * across contextBridge, then unpacked whole.
 *
 * When `since` is the etag of `sent` (what this caller holds), the reply is a delta: the changed rows by key, the key
 * list only when membership or order changed, and only the new or changed instruments. Otherwise (first poll, a caller
 * that missed a reply, duplicate keys) it is a full reply, as `packAgentPanes`. `{ etag }` alone when nothing changed.
 * The etag covers the same content as before (every row and instrument), so the caller's change check is unchanged.
 */
export function packAgentPanesDelta<R extends PackableRow>(rows: readonly R[], since: string | null | undefined, sent: AgentPanesSent | undefined): { reply: AgentPanesPacked<R>; sent: AgentPanesSent } {
  const { packed, instruments } = packRows(rows)
  const keys = rows.map(agentPaneRowKey)
  const rowText = new Map<string, string>()
  const texts: string[] = []
  for (let i = 0; i < packed.length; i++) { const t = JSON.stringify(packed[i]); texts.push(t); rowText.set(keys[i], t) }
  const instrumentKeys = Object.keys(instruments).sort()
  const instrumentText = new Map(instrumentKeys.map(k => [k, JSON.stringify(instruments[k])]))
  const etag = contentEtag(`${texts.join('\n')}\u0000${instrumentKeys.map(k => `${k}\u0001${instrumentText.get(k)}`).join('\n')}`)
  const next: AgentPanesSent = { etag, keys, rowText, instrumentText }
  if (since && since === etag) return { reply: { etag }, sent: next }
  const unique = rowText.size === keys.length
  if (!unique || !sent || !since || since !== sent.etag) return { reply: { etag, rows: packed, instruments }, sent: next }
  const changed: Record<string, PackedRow<R>> = {}
  for (let i = 0; i < packed.length; i++) if (sent.rowText.get(keys[i]) !== texts[i]) changed[keys[i]] = packed[i]
  const newInstruments: Record<string, ThroughputInstrument> = {}
  for (const k of instrumentKeys) if (sent.instrumentText.get(k) !== instrumentText.get(k)) newInstruments[k] = instruments[k]
  const sameKeys = keys.length === sent.keys.length && keys.every((k, i) => k === sent.keys[i])
  return { reply: { etag, ...(Object.keys(newInstruments).length ? { instruments: newInstruments } : {}), delta: { base: since, changed, ...(sameKeys ? {} : { keys }) } }, sent: next }
}

/**
 * 655: what a caller holds of the poll: the packed rows by key and the instruments, plus the rows as unpacked last time.
 * A delta reply is applied onto it; an unchanged row keeps its unpacked object, so readers comparing rows by identity
 * see only the changed ones change.
 */
export interface AgentPanesHeld<R extends PackableRow> {
  etag: string
  keys: string[]
  packed: Map<string, PackedRow<R>>
  instruments: Record<string, ThroughputInstrument>
  rows: Map<string, R>
}

/**
 * Applies a reply onto `held`. `unchanged` for an `{ etag }` reply; `resync` for a delta against something the caller
 * no longer holds (it must ask again with no `since`); else the new held state and the rows in order.
 */
export function applyAgentPanes<R extends PackableRow>(held: AgentPanesHeld<R> | null, reply: AgentPanesPacked<R>):
  { kind: 'unchanged' } | { kind: 'resync' } | { kind: 'rows'; held: AgentPanesHeld<R>; rows: R[] } {
  if (reply.rows) {
    const rows = unpackAgentPanes(reply)!
    const keys = rows.map(agentPaneRowKey)
    return { kind: 'rows', rows, held: { etag: reply.etag, keys, packed: new Map(reply.rows.map((r, i) => [keys[i], r])), instruments: reply.instruments ?? {}, rows: new Map(rows.map((r, i) => [keys[i], r])) } }
  }
  if (!reply.delta) return { kind: 'unchanged' }
  const d = reply.delta
  if (!held || d.base !== held.etag) return { kind: 'resync' }
  const changedInstruments = new Set(Object.keys(reply.instruments ?? {}))
  const allInstruments = { ...held.instruments, ...reply.instruments }
  const keys = d.keys ?? held.keys
  const packed = new Map<string, PackedRow<R>>(), unpacked = new Map<string, R>(), referenced = new Set<string>()
  const out: R[] = []
  for (const key of keys) {
    const fresh = d.changed[key], p = fresh ?? held.packed.get(key)
    if (!p) return { kind: 'resync' }
    const a = p.activity, refs = [a?.providerInstrumentRef, a?.accountInstrumentRef].filter((r): r is string => typeof r === 'string')
    for (const r of refs) referenced.add(r)
    const prev = fresh ? undefined : held.rows.get(key)
    const row = prev && !refs.some(r => changedInstruments.has(r)) ? prev : unpackAgentPanes({ etag: reply.etag, rows: [p], instruments: allInstruments })![0]
    packed.set(key, p); unpacked.set(key, row); out.push(row)
  }
  const instruments: Record<string, ThroughputInstrument> = {}
  for (const k of referenced) if (allInstruments[k]) instruments[k] = allInstruments[k]
  return { kind: 'rows', rows: out, held: { etag: reply.etag, keys, packed, instruments, rows: unpacked } }
}

/** Rows with their instruments back in place — SHARED objects across rows,
 *  so a reader comparing instruments can compare by identity within one
 *  reply. Returns null for an unchanged reply. */
export function unpackAgentPanes<R extends PackableRow>(reply: AgentPanesPacked<R>): R[] | null {
  if (!reply.rows) return null
  const instruments = reply.instruments ?? {}
  return reply.rows.map((row): R => {
    const a = row.activity
    if (!a) return row as unknown as R
    const { providerInstrumentRef, accountInstrumentRef, ...rest } = a
    const activity = rest as AgentActivitySnapshot
    if (providerInstrumentRef !== undefined) activity.providerInstrument = instruments[providerInstrumentRef]
    if (accountInstrumentRef !== undefined) activity.accountInstrument = accountInstrumentRef === null ? null : instruments[accountInstrumentRef] ?? null
    return { ...row, activity } as unknown as R
  })
}
