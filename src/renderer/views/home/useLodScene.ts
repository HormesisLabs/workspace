/**
 * The render-scale hook for the Home map (hr-lod): the current zoom stop (with
 * hysteresis carried across renders) and, per stop, one in-group pack computed
 * once per model change — never per frame. Everything returned is view-only.
 */
import { useMemo, useRef, useState } from 'react'
import { HOME_LOD, LOD_FAR_STYLE_DEFAULT, STOP_MID, STOP_NEAR, capProjectBelowLeads, packGroup, staggerMs, stopFor, titleFit, titlePx, type LodFarStyle, type LodPlace, type LodStop } from '../../lib/home-lod'
import type { HomeContainer, StopContainerBoxes } from '../home-containers'
import type { HomeMapModel, HomeMapNode } from '../home-map-model'
import { SIZE } from '../../lib/entity-size'
import { contentBox } from '../home-traffic'
import { CARD_BASE_H } from './card-width'
import { isLeadCard } from './lead-card'
import { fitGroup, type FitMember } from './lod-fit'
import { lodScene } from './lod-groups'

export interface LodView {
  stop: LodStop
  farStyle: LodFarStyle
  /** The stop whose Far/Overview visuals are drawn: capped at Mid unless the mock style is on. */
  visualStop: LodStop
  /** A project's header: the §11.3 scale, capped so it overlaps nothing, and the name to draw — shortened when
   *  the strip is narrow, NEVER dropped (founder, 16 Sep). */
  title: (projectKey: string, headerW: number, title: string) => { scale: number; text: string }
  /** Whether the header's counts fit beside the title at this size (§11.7 title.countsMin). */
  titleCounts: boolean
  /** The stop whose in-group arrangement is drawn, and the zoom its screen-constant sizes are computed at.
   *  Default (neutral) style below Mid: the MID arrangement, sized at the Mid zoom and then shrunk with the
   *  camera — leads and working agents stay named cards/chips at every stop (founder, 16 Sep: "leads must never
   *  be anonymous rings"); nothing re-packs into anonymous dots. Far/Overview packs are mock-style only. */
  renderStop: LodStop
  renderZoom: number
  place: (id: string) => LodPlace | undefined
  relevance: (id: string) => number
  delayMs: (id: string) => number
  /** Canonical document rectangles, identical at every zoom stop. */
  containers: HomeContainer[]
}

/** Design-review switch until the founder picks a Far variant: localStorage `hw.home.lod.far-style` = 'mock'. */
export const LOD_FAR_STYLE_KEY = 'hw.home.lod.far-style'
function readFarStyle(): LodFarStyle {
  try { return localStorage.getItem(LOD_FAR_STYLE_KEY) === 'mock' ? 'mock' : LOD_FAR_STYLE_DEFAULT } catch { return LOD_FAR_STYLE_DEFAULT }
}

/** The zoom a stop's arrangement is drawn at (LodAgent's screen-constant sizes are divided by it). Neutral Far/Overview
 *  draws the Mid arrangement sized at the Mid pack zoom and shrinks it with the camera below that zoom; above it (the
 *  Far side of the Mid threshold, inside the hysteresis) it is drawn screen-constant exactly as Mid will draw it:
 *  on-screen size never drops when zooming in (founder 17 Sep: "I zoom in and the main lead agent shrinks"). */
export function lodRenderZoom(stop: LodStop, renderStop: LodStop, zoom: number): number {
  return renderStop === stop ? zoom : Math.max(zoom, HOME_LOD.packZoom[STOP_MID])
}

const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches

/** Explicit saved size ratios retain their existing mapping into the display ladder. */
const packRelevance = (ratio: number) => Math.max(0, Math.min(1, (ratio - SIZE.min) / (SIZE.max - SIZE.min)))

export function useLodScene(
  model: HomeMapModel,
  containers: HomeContainer[],
  zoom: number,
  now: number,
  signals?: (n: HomeMapNode) => { touchedAt?: number },
  squeezeOf?: (n: HomeMapNode) => number | undefined,
  pinOf?: (n: HomeMapNode) => { ratio: number } | undefined,
  /** Legacy callback retained for callers during migration; LOD cannot write container geometry. */
  _rebuild?: (boxes: StopContainerBoxes) => HomeContainer[],
): LodView {
  const [farStyle] = useState(readFarStyle)
  const previous = useRef<LodStop | undefined>(undefined)
  const stop = stopFor(zoom, previous.current)
  previous.current = stop
  // K12, ruled by the founder 24 Sep: "Everything scales down." The map zooms like Figma: the default (neutral) style draws
  // the Near scene at EVERY zoom and lets the camera scale it, so an agent is the same card, in the same slot, at every
  // stop (R-ONE-REP across stops; R-FLOOR: an important agent is always its full card). Nothing is swapped, re-packed or
  // dropped by zoom; only group-resize compression (home-compress) can reduce a quiet member. `stop` still drives the
  // container chrome. The mock style (an opt-in design review) keeps its per-stop packs.
  const renderStop: LodStop = farStyle === 'mock' ? stop : STOP_NEAR
  const renderZoom = farStyle === 'mock' ? lodRenderZoom(stop, renderStop, zoom) : zoom // the camera, and nothing else
  // Founder190: activity changes content, never an agent's display envelope. Reserve
  // the existing fresh-active envelope; only an explicit saved size may override it.
  const pins = new Map(model.nodes.filter(n => n.kind === 'agent').map(n => [n.id, pinOf?.(n)?.ratio]))
  const sizeKey = JSON.stringify([...pins])
  const relevanceOf = (n: HomeMapNode) => { const ratio = pins.get(n.id); return ratio == null ? 1 : packRelevance(ratio) }
  // Containers are rebuilt every render; their geometry signature decides whether packs are stale.
  const geometry = containers.filter((c) => c.kind === 'group').map((c) => `${c.key}:${c.left},${c.top},${c.right},${c.bottom}`).join('|')
  // The display pack depends on geometry, membership, zoom and explicit sizing.
  // Live content is deliberately absent from its sizing policy.
  const scene = useMemo(() => lodScene(model, containers, now, signals, squeezeOf, relevanceOf), [model, geometry, sizeKey]) // eslint-disable-line react-hooks/exhaustive-deps
  const packs = useMemo(() => {
    const byStop = new Map<LodStop, Map<string, LodPlace>>()
    return (s: LodStop) => {
      let pack = byStop.get(s)
      if (!pack) {
        pack = new Map()
        for (const g of scene.groups) for (const [id, p] of packGroup(g, s, scene.winners.get(g.projectKey), farStyle)) pack.set(id, p)
        if (s !== STOP_NEAR) capProjectBelowLeads(pack, scene.groups)
        byStop.set(s, pack)
      }
      return pack
    }
  }, [scene, farStyle])
  const ranks = useMemo(() => {
    const order = [...scene.relevance.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id)
    return new Map(order.map((id, i) => [id, staggerMs(i, order.length, reducedMotion())]))
  }, [scene])
  const packed = packs(renderStop)
  // GAPS 19 / L2 r2: every rep fitted to its free space at the render zoom (no overlap, never outside its group body or
  // over a header). Leads claim room first, then by relevance; a lower member's own footprint is always kept for it.
  const fitMembers = useMemo(() => {
    const out = new Map<string, FitMember>()
    for (const n of model.nodes) {
      if (n.kind !== 'agent') continue
      const box = contentBox(n), lead = (!!n.leadership && !n.pairedWith) || !!n.lead?.roles.some((r) => r.kind === 'lead-group' || r.kind === 'coordinator')
      out.set(n.id, { id: n.id, cx: n.x, cy: n.y, cardW: box.right - box.left, cardH: lead || isLeadCard(n) /* 667b: the Secretary's box is the lead's */ ? CARD_BASE_H.lead : CARD_BASE_H.worker, squeeze: squeezeOf?.(n) })
    }
    return out
  }, [scene]) // eslint-disable-line react-hooks/exhaustive-deps
  const midPack = farStyle === 'mock' ? packs(STOP_MID) : undefined // only the mock style's Near hold reads it
  const pack = useMemo(() => {
    // The Near `hold` (a card held at its Mid screen width while zooming in) is a zoom-driven size change: mock only.
    const raw = (id: string) => { const p = packed.get(id); if (farStyle !== 'mock' || renderStop !== STOP_NEAR || !p) return p; const mid = midPack?.get(id); return mid?.rep === 'card' && mid.wpx ? { ...p, hold: mid.wpx } : p }
    const out = new Map<string, LodPlace>()
    for (const g of scene.groups) for (const [id, p] of fitGroup(g, fitMembers, raw, renderStop, renderZoom, (id) => scene.relevance.get(id) ?? 0, scene.leads)) out.set(id, p)
    return out
  }, [packed, midPack, renderStop, renderZoom, scene, fitMembers, farStyle])
  const counts = titlePx(zoom) >= HOME_LOD.title.countsMin || zoom >= HOME_LOD.stops[STOP_MID].min
  return {
    stop,
    farStyle,
    visualStop: renderStop,
    renderStop,
    renderZoom,
    title: (projectKey, headerW, title) => titleFit(zoom, { gapAbove: scene.gapAbove.get(projectKey) ?? Infinity, headerW, title, counts }),
    titleCounts: counts,
    // Near holds a card at the width Mid drew it until its natural size catches up (no dip at the stop).
    place: (id) => pack.get(id) ?? packed.get(id),
    relevance: (id) => scene.relevance.get(id) ?? 0,
    delayMs: (id) => ranks.get(id) ?? 0,
    containers,
  }
}
