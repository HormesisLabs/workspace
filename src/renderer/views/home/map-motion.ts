import { create } from 'zustand'

/**
 * 385: how much the Home map moves (Settings → Workspace → Map motion; default `subtle`).
 *
 *  - `full`:   a hand-off sends a pulse with a short tail down its wire and a ripple where it lands; working cards
 *              keep pulsing;
 *  - `subtle`: one pulse per hand-off, the live wire's glow fades in, and a card pulses a few beats when it starts
 *              working and then rests, so a map where nothing happens draws nothing;
 *  - `off`:    nothing on the map animates (cards included): a hand-off is its wire lit, still, for a moment.
 *
 * The level is one attribute on the map (`data-map-motion`): the styles and PacketLayer read it, so a level nothing
 * reads cannot exist. The system's Reduce motion setting is separate and always wins for travel (PacketLayer's
 * `reducedMotion`). localStorage like the other map preferences; unreadable storage means the default, never a crash.
 */
export type MapMotion = 'full' | 'subtle' | 'off'
export const MAP_MOTIONS: readonly MapMotion[] = ['full', 'subtle', 'off']
export const MAP_MOTION_DEFAULT: MapMotion = 'subtle'
export const MAP_MOTION_KEY = 'hw.home.mapMotion.v1'
export const readMapMotion = (raw: string | null | undefined): MapMotion => (raw === 'full' || raw === 'off' || raw === 'subtle' ? raw : MAP_MOTION_DEFAULT)

/** A wire is LIVE (it glows) for this long after a hand-off on it; a working delegation is live while the work lasts. */
export const TRACE_LIVE_MS = 30_000
/** Live = a hand-off in the last TRACE_LIVE_MS, a coordinator waiting on the run at its far end, or a recipient at work. */
export function traceLive(i: { waiting?: boolean; lastAt?: number | null; recipientWorking?: boolean }, now: number): boolean {
  return !!i.waiting || !!i.recipientWorking || (i.lastAt != null && now - i.lastAt >= 0 && now - i.lastAt < TRACE_LIVE_MS)
}

/**
 * r2: a message wire fades with the age of its last message (`messageOpacity`, halving every 20 min). Fed straight to
 * the wire, that value moved by a hair on every poll, and each hair started the wire's 600 ms opacity transition: about
 * 70 frames per poll on a map where nothing had happened. In steps of .05 the wire fades the same way to the eye, and
 * a step comes every minute or more instead of every poll.
 */
export const steadyOpacity = (opacity: number): number => Math.round(opacity * 20) / 20

/** The wire's bend is a choice. `rounded` (the default since r4: the founder, 9 Oct, "the app should follow" the teaser,
 *  "teaser curves but around cards") is the teaser's thin wire on routes round the cards; `straight` is the map as it was
 *  (a 5 px bend); `curved` (r5, his answer on the next card: cards over the wires is "not such a biggie… have it as
 *  option") is the teaser's free curve between the same ports, passing behind any card in its way. */
export type WireCorners = 'straight' | 'rounded' | 'curved'
export const WIRE_CORNERS: readonly WireCorners[] = ['rounded', 'straight', 'curved']
export const WIRE_CORNERS_DEFAULT: WireCorners = 'rounded'
export const WIRE_CORNERS_KEY = 'hw.home.wireCorners.v1'
/** The teaser's wire (Teaser.tsx: `max(1.4, 1.1 / zoom)`), for Rounded and Curved; screen px (non-scaling stroke). */
export const TEASER_WIRE_PX = 1.4
export const readWireCorners = (raw: string | null | undefined): WireCorners => (raw === 'rounded' || raw === 'straight' || raw === 'curved' ? raw : WIRE_CORNERS_DEFAULT)

export interface MapMotionPrefs { motion: MapMotion; setMotion: (motion: MapMotion) => void; corners: WireCorners; setCorners: (corners: WireCorners) => void }
export const useMapMotion = create<MapMotionPrefs>((set) => ({
  corners: (() => { try { return readWireCorners(localStorage.getItem(WIRE_CORNERS_KEY)) } catch { return WIRE_CORNERS_DEFAULT } })(),
  setCorners: (corners) => {
    try { if (corners === WIRE_CORNERS_DEFAULT) localStorage.removeItem(WIRE_CORNERS_KEY); else localStorage.setItem(WIRE_CORNERS_KEY, corners) } catch { /* private mode / quota */ }
    set({ corners })
  },
  motion: (() => { try { return readMapMotion(localStorage.getItem(MAP_MOTION_KEY)) } catch { return MAP_MOTION_DEFAULT } })(),
  setMotion: (motion) => {
    try { if (motion === MAP_MOTION_DEFAULT) localStorage.removeItem(MAP_MOTION_KEY); else localStorage.setItem(MAP_MOTION_KEY, motion) } catch { /* private mode / quota */ }
    set({ motion })
  },
}))
