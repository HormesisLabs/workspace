import { useEffect, useRef } from 'react'
import type { AgentPaneRow } from '../../stores/agentPaneStates'
import { HomeIcon } from '../icons/HomeIcon'
import { StreamingGlyph } from './AgentStateIcon'
import { collectInstruments } from './ThroughputInstruments'
import { fleetCounts, formatTokensPerMin, sparkPoints } from './statusbar-v2-model'

/**
 * statusbar-v2: ONE fleet chip instead of the per-provider token arrows —
 * "▶ 4 working · ✋ 2 need you" (557: was "⌛ 2 waiting"), tokens/min as a sparkline on hover. Codex is
 * named only when a Codex agent exists. Every glyph has a tooltip.
 */
const HISTORY = 30
/** 485 A v2 (founder on card 3483d661: "consistent sizing and alignment of icons"): the chip's glyphs are drawn, at the
 *  counter rows' ink sizes and centred on the count (AccountChips.css). As text, ▶ and ◔ drew 7 px of ink beside an 11-px
 *  ⌛, and ◔ sat 1 px below the count's middle. ▶ has no Home icon: the same triangle, filled, at the dot's size. */
const Streaming = () => <StreamingGlyph />

export function FleetChip({ rows, hasRow, items }: { rows: readonly AgentPaneRow[]; hasRow?: (row: AgentPaneRow) => boolean; items?: number }) {
  const counts = fleetCounts(rows, hasRow, items)
  const entries = collectInstruments(rows)
  // Fresh tokens per minute across providers (input + output), from the same instruments the old chips read.
  let rate: number | null = null
  for (const e of entries) {
    if (e.instrument.scope !== 'provider' || e.instrument.freshness !== 'fresh') continue
    rate = (rate ?? 0) + (e.instrument.currentRate ?? 0) + (e.instrument.freshInputRate ?? 0)
  }
  const history = useRef<number[]>([])
  useEffect(() => {
    if (rate === null) return
    const h = history.current
    if (h.length && h[h.length - 1] === rate) return
    h.push(rate); if (h.length > HISTORY) h.shift()
  }, [rate])
  const providers = [
    `Claude ${counts.claude}`,
    ...(counts.codex ? [`Codex ${counts.codex}`] : []),
    ...(counts.antigravity ? [`Antigravity ${counts.antigravity}`] : []),
  ].join(' · ')
  const title = `${counts.working} working${counts.monitoring ? `, ${counts.monitoring} monitoring` : ''}, ${counts.waiting} need you${counts.onAgents ? `, ${counts.onAgents} waiting on an ask that is not yours` : ''} (${providers}) · ${rate === null ? 'no throughput sample in the last 5 min' : `${formatTokensPerMin(rate)} over the last minutes`}`
  if (!rows.length) return null
  return (
    <span className="fleet-chip" role="group" aria-label={title} title={title}>
      <span className="fleet-chip-item" title="Agents streaming a reply right now"><Streaming /> <b>{counts.working}</b><span className="fleet-chip-label"> working</span></span>
      {counts.monitoring > 0 && <span className="fleet-chip-item" title="Agents at their prompt with background work of their own: a monitor, a loop or a scheduled wake-up"><HomeIcon id="monitoring" size={12} /> <b>{counts.monitoring}</b><span className="fleet-chip-word"> monitoring</span></span>}
      {/* 557: this count is the Needs-you count (416), so it carries the map's Needs-you hand and words. As "⌛ waiting" it
          read like the cards' "Waiting" (an agent waiting on another agent or a gate): a new user saw "Waiting" on the card
          and "0 waiting" here. */}
      <span className="fleet-chip-item" title="Things that need you: questions, permissions, prompts and decisions you can answer now (each is a row in Needs you)"><HomeIcon id="waits-human" size={12} /> <b>{counts.waiting}</b><span className="fleet-chip-label"> need you</span></span>
      {history.current.length >= 2 && <svg className="fleet-chip-spark" viewBox="0 0 40 10" aria-hidden><polyline points={sparkPoints(history.current)} /></svg>}
    </span>
  )
}
