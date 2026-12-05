import { useOnboardingGuide } from '../../lib/onboarding-guide'
import { useEffect, useId, useState, type RefObject } from 'react'
import { useHome } from '../../lib/open-home'
import { revealHomeNeedsYou } from '../../lib/home-work-slot'

/** Link each setup explanation to its real sidebar destination without crossing the card text. */
export function NeedsYouPointer({ card }: { card: RefObject<HTMLDivElement | null> }) {
  const [paths, setPaths] = useState<{ needs?: string; sessions?: string }>({})
  const marker = useId().replace(/:/g, '')
  useEffect(() => {
    useOnboardingGuide.setState({ needsYou: true })
    useHome.getState().show()
    revealHomeNeedsYou()
    let frame = 0
    const measure = () => {
      frame = 0
      const panel = card.current
      const from = panel?.getBoundingClientRect()
      const body = panel?.querySelector('.onb-body')?.getBoundingClientRect()
      const needs = document.querySelector<HTMLElement>('.home-work-sidebar-slot [data-group="Needs you"] .home-work-group')?.getBoundingClientRect()
      const sessions = document.querySelector<HTMLElement>('.sidebar-type [data-onboarding-target="sessions"]')?.getBoundingClientRect()
      const sentence = panel?.querySelector('[data-onboarding-source="needs-you"]')?.getBoundingClientRect()
      const browse = panel?.querySelector('[data-test="onboarding-browse-sessions"]')?.getBoundingClientRect()
      const visible = (r?: DOMRect): r is DOMRect => !!r && r.width > 0 && r.height > 0 && r.top >= 0 && r.bottom <= window.innerHeight && r.left >= 0 && r.right <= window.innerWidth
      const sourceVisible = (r?: DOMRect): r is DOMRect => visible(r) && !!body && r.top >= body.top && r.bottom <= body.bottom
      const next: { needs?: string; sessions?: string } = {}
      if (from && sourceVisible(sentence) && visible(needs) && from.left >= needs.right + 24) {
        const x = sentence.left - 4, y = sentence.top + sentence.height / 2
        const edge = from.left - 8, endX = needs.right + 8, endY = needs.top + needs.height / 2
        next.needs = `M ${x} ${y} L ${edge} ${y} C ${edge - 48} ${y}, ${endX + 48} ${endY}, ${endX} ${endY}`
      }
      if (from && sourceVisible(browse) && visible(sessions) && from.left >= sessions.right + 24) {
        const x = browse.right + 4, y = browse.top + browse.height / 2
        const edge = from.right + 8, endX = sessions.right + 8, endY = sessions.top + sessions.height / 2
        // The destinations are vertically reversed: a direct line would cross Needs you.
        // Go around the right and bottom of the card instead. Never cross a visible
        // Needs-you corridor or squeeze an arrow outside the viewport.
        const bottom = from.bottom + 12
        const clear = !next.needs || (!!needs && !!sentence && endY > needs.bottom + 8 && bottom > Math.max(sentence.bottom, needs.bottom) + 8)
        if (clear && edge < window.innerWidth - 2 && bottom < window.innerHeight - 8) {
          next.sessions = `M ${x} ${y} L ${edge} ${y} L ${edge} ${bottom} ${bottom === endY ? `L ${endX} ${endY}` : `L ${endX + 24} ${bottom} L ${endX + 24} ${endY} L ${endX} ${endY}`}`
        }
      }
      setPaths(next)
    }
    const schedule = () => { if (!frame) frame = requestAnimationFrame(measure) }
    const sidebar = document.querySelector('.sidebar-type')
    const changes = new MutationObserver(schedule)
    // Only mounted for step 5; no observer or animation loop survives onboarding.
    changes.observe(sidebar ?? document.body, { childList: true, subtree: true })
    const resize = typeof ResizeObserver === 'function' ? new ResizeObserver(schedule) : null
    if (card.current) {
      resize?.observe(card.current)
      changes.observe(card.current, { childList: true, subtree: true })
      for (const source of card.current.querySelectorAll('[data-onboarding-source], [data-test="onboarding-browse-sessions"]')) resize?.observe(source)
    }
    if (sidebar) resize?.observe(sidebar)
    window.addEventListener('resize', schedule)
    window.addEventListener('scroll', schedule, true)
    schedule()
    return () => {
      changes.disconnect(); resize?.disconnect()
      useOnboardingGuide.setState({ needsYou: false })
      window.removeEventListener('resize', schedule)
      window.removeEventListener('scroll', schedule, true)
      if (frame) cancelAnimationFrame(frame)
    }
  }, [card])
  return paths.needs || paths.sessions ? <svg className="onb-needs-you-pointer" aria-hidden="true" data-test="onboarding-needs-you-pointer">
    <defs><marker id={marker} markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto"><path d="M 0 0 L 8 4 L 0 8" fill="none" stroke="currentColor" /></marker></defs>
    {paths.needs && <path data-pointer="needs-you" d={paths.needs} fill="none" stroke="currentColor" strokeWidth="2" markerEnd={`url(#${marker})`} />}
    {paths.sessions && <path data-pointer="sessions" d={paths.sessions} fill="none" stroke="currentColor" strokeWidth="2" markerEnd={`url(#${marker})`} />}
  </svg> : null
}
