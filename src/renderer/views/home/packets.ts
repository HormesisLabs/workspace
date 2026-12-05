// Shared paint geometry: routing must not depend on the React animation layer.
export const DOT_PX = 5
export const PACKET_HALO_PX = DOT_PX * 2.2

import type { AgentInteraction } from '../../../shared/agent-interactions'
import type { FeedItem } from './event-stream'
import { awakeNow, type Asleep } from '../../../shared/awake-age'
import { asleepMs } from '../../stores/sleepSpans'

/**
 * Handoff packets + heartbeat (cockpit BRIEF addendum 1, lane 3): every real agent → agent event drives an animation on
 * the trace between the two — a packet dot travelling sender → recipient over PACKET_MS, then the trace glows GLOW_MS
 * and fades. Messages from the interactions ledger (queueInput) and lane events (delivered / passed / failed) use the
 * same packet in neutral / accent / green / red; a parked message stops at the recipient's port until delivered.
 * ≥ BATCH_PER_SEC events on one trace within a second collapse into one stream with a count. Pure: no DOM.
 */
export type PacketKind = 'message' | 'delivered' | 'passed' | 'failed' | 'parked'
export interface PacketEvent {
  id: string
  /** Sender and recipient as map node ids (pane ids). */
  from: string
  to: string
  kind: PacketKind
  at: number
  /** ≥ 2: a stream — several events on the trace within a second, drawn once with the count. */
  count?: number
}
export const PACKET_MS = 600
export const GLOW_MS = 2000
export const BATCH_PER_SEC = 5

/**
 * The seen-set (hotfix for 170, founder: "packets seem to go repeatedly"): what the map has already observed, keyed by
 * interaction id → the statuses it animated. It lives in a ref across renders AND polls, so a packet animates exactly
 * once — when the event is first observed. On the first observation (mount) anything older than HISTORIC_MS is history
 * and never animates; later, a receipt the set does not know is news, and a known one animates again only when its
 * status moves to something not yet animated (pending → delivered, → failed).
 */
export type SeenReceipts = Map<string, Set<string>>
export const HISTORIC_MS = 10_000
export function observeReceipts(seen: SeenReceipts, receipts: readonly AgentInteraction[], now: number): PacketEvent[] {
  const out: PacketEvent[] = []
  for (const r of receipts) {
    const statuses = seen.get(r.id)
    const fresh = Math.max(r.updatedAt || 0, r.at)
    if (!statuses) {
      seen.set(r.id, new Set([r.status]))
      // Never seen: anything older than HISTORIC_MS is history (on mount and later) and never animates.
      if (now - fresh > HISTORIC_MS) continue
    } else {
      if (statuses.has(r.status)) continue
      statuses.add(r.status)
      if (now - fresh > HISTORIC_MS) continue
    }
    const from = r.source.paneId, to = r.target.paneId
    if (!from || !to || from === to) continue
    if (r.status === 'withdrawn') continue // 524: taken back before it travelled; a packet would say it arrived
    const kind: PacketKind = r.status === 'failed' ? 'failed' : r.status === 'pending' ? 'parked' : r.status === 'uncertain' ? 'message' : 'message'
    out.push({ id: `rcpt:${r.id}:${r.status}`, from, to, kind, at: Math.min(now, Math.max(fresh, now - 5_000)) })
  }
  return out
}

/** @deprecated the snapshot diff replayed on every poll; kept for callers until they move to `observeReceipts`. */
export function packetsFromReceipts(prev: readonly AgentInteraction[] | undefined, next: readonly AgentInteraction[], now: number): PacketEvent[] {
  const seen: SeenReceipts = new Map((prev ?? []).map(r => [r.id, new Set([r.status])]))
  if (!prev?.length) { for (const r of next) seen.set(r.id, new Set([r.status])); return [] }
  return observeReceipts(seen, next, now)
}

/** Lane feed items → packets: delivered owner → reviewer (accent), passed reviewer → integrator (green), failed reviewer → owner (red). */
export function packetsFromFeed(items: readonly FeedItem[], lanesById: ReadonlyMap<string, { owner?: string | null; reviewer?: string | null; integrator?: string | null }>): PacketEvent[] {
  const out: PacketEvent[] = []
  for (const i of items) {
    const lane = i.target?.laneId ? lanesById.get(i.target.laneId) : undefined
    if (!lane) continue
    const pair = i.kind === 'delivered' ? [lane.owner, lane.reviewer] : i.kind === 'passed' ? [lane.reviewer, lane.integrator] : i.kind === 'failed' ? [lane.reviewer, lane.owner] : null
    if (!pair || !pair[0] || !pair[1] || pair[0] === pair[1]) continue
    out.push({ id: `feed:${i.id}`, from: pair[0], to: pair[1], kind: i.kind as PacketKind, at: i.at })
  }
  return out
}

/** Events on one trace within a second (either direction, same kind) collapse into one packet carrying the count. */
export function batchPackets(events: readonly PacketEvent[]): PacketEvent[] {
  const groups = new Map<string, PacketEvent[]>()
  for (const e of [...events].sort((a, b) => a.at - b.at)) {
    const key = `${e.from}|${e.to}|${e.kind}|${Math.floor(e.at / 1000)}`
    groups.set(key, [...(groups.get(key) ?? []), e])
  }
  const out: PacketEvent[] = []
  for (const g of groups.values()) { if (g.length >= BATCH_PER_SEC) out.push({ ...g[0], count: g.length }); else out.push(...g) }
  return out.sort((a, b) => a.at - b.at)
}

/** Where a packet is along its trace at `now`: 0 → 1 with an ease-in-out; a failed one bounces back at the far end
 *  (1 → 0 over the second run); a parked one stops at the port. `null` once it is finished. */
export function packetProgress(e: PacketEvent, now: number): { fraction: number; phase: 'run' | 'back' | 'parked' | 'done' } {
  const t = (now - e.at) / PACKET_MS
  const ease = (s: number) => (s < .5 ? 2 * s * s : 1 - Math.pow(-2 * s + 2, 2) / 2)
  if (t < 0) return { fraction: 0, phase: 'run' }
  if (e.kind === 'failed') {
    if (t <= 1) return { fraction: ease(t), phase: 'run' }
    if (t <= 2) return { fraction: 1 - ease(t - 1), phase: 'back' }
    return { fraction: 0, phase: 'done' }
  }
  if (t < 1) return { fraction: ease(t), phase: 'run' }
  if (e.kind === 'parked') return { fraction: 1, phase: 'parked' }
  return { fraction: 1, phase: 'done' }
}
/** The trace glows from the packet's arrival for GLOW_MS: 1 → 0. */
export function traceGlow(e: PacketEvent, now: number): number {
  const arrived = e.at + PACKET_MS * (e.kind === 'failed' ? 2 : 1)
  if (now < arrived) return 0
  return Math.max(0, 1 - (now - arrived) / GLOW_MS)
}
/** A packet (and its glow) is over this long after it was posted; parked ones stay until the ledger moves them. */
export const packetTtl = (e: PacketEvent): number => e.kind === 'parked' ? Infinity : PACKET_MS * (e.kind === 'failed' ? 2 : 1) + GLOW_MS

/**
 * How long a packet still CHANGES from frame to frame — its run, its bounce-back and its glow fade.
 *
 * This is deliberately not `packetTtl`. A parked packet's TTL is `Infinity` because it must keep showing the
 * port glyph until the ledger moves it, but once it has arrived it is STATIC: the dot is hidden, the port sits
 * at opacity 1 and the trace at a fixed .35. Driving a 60 fps rAF for it forever — which is what keying the
 * animation loop off `packetTtl` did — burns a core to redraw a picture that cannot change. The loop keys off
 * this instead, and stops once every packet is past it.
 */
export const packetAnimationMs = (e: PacketEvent): number => PACKET_MS * (e.kind === 'failed' ? 2 : 1) + GLOW_MS
/** True while this packet still needs a frame. */
export const packetIsAnimating = (e: PacketEvent, now: number): boolean => now - e.at < packetAnimationMs(e)

/**
 * Heartbeat: a working agent pulses once per output burst — the activity snapshot's latest observation changing —
 * capped at HEARTBEAT_MAX_HZ. The pulse token is what the card keys its one-shot animation on. Stalled = working with
 * no output for STALL_MS: amber ring, no pulse.
 */
export const HEARTBEAT_MAX_HZ = 2
export const STALL_MS = 20 * 60_000
export function heartbeat(prevToken: number | null, observedAt: number | null | undefined, lastBeatAt: number | null, now: number): { token: number | null; beatAt: number | null } {
  if (observedAt == null) return { token: prevToken, beatAt: lastBeatAt }
  if (prevToken === observedAt) return { token: prevToken, beatAt: lastBeatAt }
  if (lastBeatAt != null && now - lastBeatAt < 1000 / HEARTBEAT_MAX_HZ) return { token: observedAt, beatAt: lastBeatAt }
  return { token: observedAt, beatAt: now }
}
/** 431: twenty minutes AWAKE. Without that, every agent that was working when the Mac slept wears the ring at the wake. */
export const isStalled = (work: string, observedAt: number | null | undefined, now: number, asleep: Asleep = asleepMs): boolean => work === 'working' && observedAt != null && awakeNow(asleep, observedAt, now) - observedAt > STALL_MS
