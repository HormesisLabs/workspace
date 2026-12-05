import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { HomeActivityMap } from './HomeActivityMap'
import type { HomeAgent } from './home-map-model'

/**
 * 553 cut 2: a card flapping idle ↔ working (output in the last 2 s, src/shared/agent-busy.ts:287) restarted its
 * start-of-work motion and its state transitions on every flip. Now only a REAL change animates: a start out of a state
 * held ≥ 60 s wears `data-work-start` (the beats), a change out of a shorter state wears `data-motion-quiet` (no
 * transition, no beats). The stylesheet rules that read the two flags are pinned below.
 */
const T0 = Date.parse('2026-10-31T19:00:00Z')
const agent = (state: HomeAgent['state']): HomeAgent[] => [
  { paneId: 'hw-1', sessionId: 'pty-1', title: 'Worker', state, projectId: 'hw', projectName: 'HormesisWorkspace', group: 'Frontend' },
  { paneId: 'hw-2', sessionId: 'pty-2', title: 'Peer', state: 'idle', projectId: 'hw', projectName: 'HormesisWorkspace', group: 'Frontend' },
]
const props = { runs: [], receipts: [], query: '', onAgent: vi.fn(), onRun: vi.fn(), onInspect: vi.fn() }
const tile = () => screen.getByRole('button', { name: /^Worker · / })
const at = (ms: number) => { vi.setSystemTime(T0 + ms); return T0 + ms }
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(T0)
  vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} }); localStorage.clear(); vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
  const zero = HTMLElement.prototype.getBoundingClientRect
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('home-map-surface') ? ({ x: 0, y: 0, left: 0, top: 0, width: 1440, height: 900, right: 1440, bottom: 900, toJSON() {} } as DOMRect) : zero.call(this)
  })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers() })

it('a real start beats; a quick stop and a quick resume change quietly; a settled card animates again', () => {
  const r = render(<HomeActivityMap {...props} agents={agent('idle')} now={at(0)} />)
  expect(tile().getAttribute('data-work')).toBe('idle')
  r.rerender(<HomeActivityMap {...props} agents={agent('working')} now={at(1_000)} />)
  expect(tile().getAttribute('data-work')).toBe('working')
  expect(tile().hasAttribute('data-work-start')).toBe(true) // first change after it appeared: real
  expect(tile().hasAttribute('data-motion-quiet')).toBe(false)
  r.rerender(<HomeActivityMap {...props} agents={agent('idle')} now={at(14_000)} />) // worked 13 s
  expect(tile().hasAttribute('data-motion-quiet')).toBe(true)
  expect(tile().hasAttribute('data-work-start')).toBe(false)
  r.rerender(<HomeActivityMap {...props} agents={agent('working')} now={at(45_000)} />) // idle 31 s: a quick resume
  expect(tile().getAttribute('data-work')).toBe('working')
  expect(tile().hasAttribute('data-work-start')).toBe(false)
  expect(tile().hasAttribute('data-motion-quiet')).toBe(true)
  r.rerender(<HomeActivityMap {...props} agents={agent('working')} now={at(45_000 + 60_000)} />) // held 60 s: settled
  expect(tile().hasAttribute('data-motion-quiet')).toBe(false)
  r.rerender(<HomeActivityMap {...props} agents={agent('idle')} now={at(45_000 + 61_000)} />)
  r.rerender(<HomeActivityMap {...props} agents={agent('working')} now={at(45_000 + 61_000 + 60_000)} />) // after 60 s idle
  expect(tile().hasAttribute('data-work-start')).toBe(true)
})

it('the stylesheets gate every start motion on the flags (Subtle), and quiet changes drop the transitions', () => {
  const css = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8')
  const working = css('./home/working.css'), lod = css('./home/lod.css'), traces = css('./home/traces.css'), icons = css('../components/icons/home-icons.css')
  expect(working).toContain(".home-arrange [data-map-motion='subtle'] .home-agent-tile[data-work='working']:not([data-work-start], [data-beat]) .home-map-halo { animation: none; }")
  expect(working).toContain(".home-arrange [data-map-motion='subtle'] .home-agent-tile[data-motion-quiet] :is(circle, .home-map-halo) { transition: none; }")
  // Full keeps every transition and loop (Codex r1 P2): no 553 rule outside Subtle.
  for (const sheet of [working, lod]) for (const rule of sheet.replace(/\/\*[\s\S]*?\*\//g, '').match(/[^{}]*\{[^}]*\}/g) ?? [])
    if (/data-(motion-quiet|work-start)/.test(rule.slice(0, rule.indexOf('{')))) expect(rule, 'a 553 gate applies in Subtle only').toMatch(/\[data-map-motion='subtle'\]/)
  expect(lod).toContain("[data-map-motion='subtle'] .home-agent-tile[data-work='working']:not([data-work-start]) .home-lod-glow :is(rect, circle) { animation: none; }")
  expect(traces).toContain("[data-map-motion='subtle'] .home-map-glows > g[data-glow-start]")
  expect(icons).toContain(".hi-count[data-icon='working'][data-start] .hi circle { animation: hi-breathe")
})
