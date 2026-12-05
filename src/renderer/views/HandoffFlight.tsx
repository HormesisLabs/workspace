import { useCallback, useEffect, useRef, useState } from 'react'
import type { AgentInteraction } from '../../shared/agent-interactions'
import { handoffPurpose } from './home-handoff'

// A remounted map must not replay deliveries. Bound storage for long sessions.
const seen = new Set<string>()
export function claimHandoff(message: AgentInteraction, now: number, claimed = seen): boolean {
  if (message.status !== 'delivered' || claimed.has(message.id) || now < message.updatedAt || now - message.updatedAt >= 15_000) return false
  claimed.add(message.id)
  if (claimed.size > 2000) claimed.delete(claimed.values().next().value!)
  return true
}
export function handoffTask(message: AgentInteraction): string {
  const line = message.text.trim().split('\n')[0].replace(/^[-*#\s]+/, '').replace(/\s+/g, ' ')
  if (!line || line.length > 100) return handoffPurpose(message)
  const words = line.split(' ')
  const short = words.slice(0, 6).join(' ').slice(0, 44)
  return short + (short.length < line.length ? '…' : '')
}

/** One delivery event travels once; it never claims that the recipient started work. */
export function HandoffFlight({ messages, path, x, y }: { messages: AgentInteraction[]; path: string; x: number; y: number }) {
  const [flight, setFlight] = useState<AgentInteraction>()
  const pending = useRef<AgentInteraction[]>([])
  const active = useRef<AgentInteraction | undefined>(undefined)
  const motion = useRef<SVGAnimateMotionElement>(null)
  const [reduced, setReduced] = useState(() => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false)
  useEffect(() => {
    const media = window.matchMedia?.('(prefers-reduced-motion: reduce)')
    if (!media) return
    const update = () => setReduced(media.matches)
    update()
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])
  const advance = useCallback(() => {
    let next: AgentInteraction | undefined
    while ((next = pending.current.shift())) {
      // Freshness was checked when queued. Claim only a delivery we will show,
      // so another map mount can still show work that never reached the front.
      if (claimHandoff(next, next.updatedAt)) break
    }
    active.current = next
    setFlight(next)
  }, [])
  useEffect(() => {
    const now = Date.now()
    const queued = new Set(pending.current.map(m => m.id))
    for (const message of [...messages].sort((a, b) => a.updatedAt - b.updatedAt)) {
      if (message.status !== 'delivered' || seen.has(message.id) || queued.has(message.id) ||
        now < message.updatedAt || now - message.updatedAt >= 15_000) continue
      pending.current.push(message)
      queued.add(message.id)
    }
    if (!active.current) advance()
  }, [messages, advance])
  useEffect(() => {
    if (!flight) return
    const timer = setTimeout(advance, 3200)
    return () => clearTimeout(timer)
  }, [flight, advance])
  useEffect(() => {
    // SVG animation times are relative to the SVG document, not insertion.
    // Explicitly start each delivery even when the map has been open for hours.
    if (flight && !reduced) motion.current?.beginElement?.()
  }, [flight, reduced])
  if (!flight) return null
  return <g key={flight.id} className="home-handoff-flight" pointerEvents="none" aria-label={`${handoffTask(flight)} · Delivered`}>
    {reduced ? <text x={x} y={y - 18} textAnchor="middle">{handoffTask(flight)} · Delivered</text> : <>
      <g>
        <animateMotion ref={motion} begin="indefinite" path={path} dur="2.4s" repeatCount="1" fill="freeze" />
        <rect x="-168" y="-29" width="336" height="26" rx="13" />
        <text textAnchor="middle" y="-11">{handoffTask(flight)}</text>
        <circle r="4" />
      </g>
      <circle className="home-handoff-arrival" cx={x} cy={y} r="25" />
    </>}
  </g>
}
