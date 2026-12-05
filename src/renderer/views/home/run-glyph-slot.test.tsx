/**
 * C3 / A1 (verifier G on release210, VERDICT-210-cardsC): when a run step ends with time, the name must not move. r1 reserved
 * the run glyph's 16 px in the card WIDTH only; the name row dropped the glyph and the name slid 16 px left on all 13 run-step
 * cards (t0 vs t0 + 75 s, real Chrome). The slot now stays in the row, empty, so a step ending changes paint only.
 * jsdom has no layout, so this pins the two things the browser measured: the same slot follows the name (281) at t0 and t0 + 75 s,
 * and its CSS box is exactly `RUN_GLYPH_SLOT` wide (12 px + 4 px margin). Browser twin: fix-C/tools/runglyph-probe.mjs.
 */
import { cleanup, render } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { HomeActivityMap } from '../HomeActivityMap'
import { STALE_RUN_MS } from '../home-run-badges'
import { RUN_GLYPH_SLOT } from './card-width'

const NOW = 1_800_000_000_000
// A run whose last progress sits 30 s inside the stale window: on the map at t0, stale (its glyph gone) at t0 + 75 s.
const run = { runId: 'r1', graph: 'pipeline-completion', root: '/a', domainId: 'p', activityCheckedAt: NOW, startedAt: NOW - STALE_RUN_MS + 30_000,
  nodes: { domains: { paneId: 'pane-run', state: 'running', attempts: 1 } }, edges: {}, verifies: {} }
const agents = [{ paneId: 'pane-run', sessionId: 's', tabId: 't', title: 'domains · Pipeline completion', state: 'working', projectId: 'p', group: 'Backend' }]
const props = { receipts: [], query: '', onAgent: vi.fn(), onRun: vi.fn(), onInspect: vi.fn() }

beforeEach(() => { vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} }); localStorage.clear() })
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('a run step ending with time leaves the same 16 px slot after the name (t0 vs t0 + 75 s): paint changes, nothing moves', () => {
  // 281 (ALIGN-BRIEF #3): the slot moved from BEFORE the name to after it, so the name shares the card's one left edge;
  // it is still reserved, filled or empty, so a step ending changes paint only.
  const nameRow = () => document.querySelector('g.home-agent-tile[data-layout-key*="pane-run"] .home-map-name')!
  const { rerender } = render(<HomeActivityMap {...props} runs={[run] as never} agents={agents as never} now={NOW} />)
  const t0 = nameRow().querySelector('.home-run-glyph')
  expect(t0?.classList.contains('home-run-glyph'), 'the run glyph is drawn at t0').toBe(true)
  expect(t0?.hasAttribute('data-empty')).toBe(false)
  rerender(<HomeActivityMap {...props} runs={[run] as never} agents={agents as never} now={NOW + 75_000} />)
  const t1 = nameRow().querySelector('.home-run-glyph')
  expect(t1?.classList.contains('home-run-glyph'), 'the slot stays after the name after the step ends').toBe(true)
  expect(t1?.hasAttribute('data-empty'), 'the glyph itself is gone (paint)').toBe(true)
})

it('the slot is RUN_GLYPH_SLOT wide in CSS, filled or empty (12 px box + 4 px margin before it), so card-width and the row agree', () => {
  const css = readFileSync(resolve(__dirname, 'home-run-badge.css'), 'utf8')
  const rules = css.split('}').filter(r => /^\s*\.home-run-glyph\s*\{/.test(r.split('\n').filter(l => !l.trim().startsWith('/*')).join('\n')))
  const decl = (p: string) => rules.map(r => r.match(new RegExp(`(?:^|[;{\\s])${p}:\\s*([\\d.]+)px`))?.[1]).filter(Boolean).map(Number).pop()
  expect(decl('width')).toBe(12)
  expect(decl('margin-left')).toBe(4)
  expect(decl('width')! + decl('margin-left')!).toBe(RUN_GLYPH_SLOT)
  expect(rules.join('}')).toMatch(/flex:\s*none/)
})
