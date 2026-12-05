/**
 * 283 r2 · no heavy dimming on ANY selection (founder, 1 Oct: "all the other agents are too dark/opaque"; verifier F1).
 * Removing the spotlight veil left a second layer: every card that is not selected, related or in the flow carries
 * `data-selection-dim`, and home-layout.css draws it at a declared opacity. An Open from Work / Needs you / the sidebar
 * selects through the inspection request, so that declaration is what the founder sees on every other card.
 *
 * Same reading as MapSpotlight.283: the effective opacity is the CSS declaration when there is one (here `!important`,
 * so it also beats the card's own `opacity` attribute and the softer `[data-muted]` rule), else the attribute, else 1.
 * The fixture must actually dim cards, so the bound can't pass on an empty selection.
 *
 * 424 (founder, 13 Oct, his pick on card 608b0c82: "Gold ring, others dimmed") supersedes the 1 Oct floor of .8: the step
 * back is the token --selection-dim (index.css), .5 on dark as he picked and .7 on cream, where .5 left a dimmed name
 * unreadable. The floor here is now .5, read per theme through the token; that a dimmed name still measures 4.5:1 on its
 * card in both themes is home/selection-mark.424.test.tsx.
 */
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { HomeActivityMap } from './HomeActivityMap'
import type { HomeAgent } from './home-map-model'
import { useHome } from '../lib/open-home'

/** Every other card keeps at least this much of its contrast, light and dark. */
const SELECTION_DIM_MIN = .5
const W = 1440, H = 900
const fleet: HomeAgent[] = [
  { paneId: 'risk-1', sessionId: 'pty-1', title: 'Checker', state: 'working', projectId: 'risk', projectName: 'Risk', group: 'Checkers' },
  { paneId: 'risk-2', sessionId: 'pty-2', title: 'Placement', state: 'working', projectId: 'risk', projectName: 'Risk', group: 'Checkers' },
  { paneId: 'ops-1', sessionId: 'pty-3', title: 'Residuals', state: 'working', projectId: 'ops', projectName: 'Ops', group: 'Leads' },
  { paneId: 'ops-2', sessionId: 'pty-4', title: 'Ledger', state: 'idle', projectId: 'ops', projectName: 'Ops', group: 'Leads' },
]
const props = { runs: [], receipts: [], query: '', onAgent: vi.fn(), onRun: vi.fn(), onInspect: vi.fn() }
const settle = () => act(async () => { for (let i = 0; i < 4; i++) await Promise.resolve() })

const css = readFileSync(join(__dirname, 'home-layout.css'), 'utf8')
const index = readFileSync(join(__dirname, '..', 'index.css'), 'utf8')
/** --selection-dim as index.css declares it: the base value, and the cream theme's own. */
const DIM_TOKEN = {
  dark: Number(index.match(/^:root \{[^}]*--selection-dim: ([\d.]+);/m)?.[1]),
  light: Number(index.match(/^:root\[data-theme='light'\] \{[^}]*--selection-dim: ([\d.]+);/m)?.[1]),
}
/** The opacity home-layout.css declares for `[data-selection-dim='true']` (a number, or the token resolved for the theme),
 *  with its priority, or null. */
function cssDimDeclaration(theme: keyof typeof DIM_TOKEN): { opacity: number; important: boolean } | null {
  for (const [, sel, body] of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^}]*)\}/g)) {
    if (!/\[data-selection-dim=['"]true['"]\]/.test(sel)) continue
    const m = body.match(/(?:^|;)\s*opacity\s*:\s*([\d.]+|var\(--selection-dim\))\s*(!important)?/)
    if (m) return { opacity: m[1].startsWith('var') ? DIM_TOKEN[theme] : Number(m[1]), important: !!m[2] }
  }
  return null
}

beforeEach(() => {
  vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} }); localStorage.clear()
  vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
  const zero = HTMLElement.prototype.getBoundingClientRect
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('home-map-surface') ? ({ x: 0, y: 0, left: 0, top: 0, width: W, height: H, right: W, bottom: H, toJSON() {} } as DOMRect) : zero.call(this)
  })
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0) as unknown as number)
  useHome.setState({ open: true, bootDefault: false, terminal: undefined, inspectionRequest: 0 })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('283 r2 · a selection leaves every other card readable', () => {
  it(`after an inspection request (Open from Work / Needs you / sidebar), every dimmed card's effective opacity is ≥ ${SELECTION_DIM_MIN}`, async () => {
    const { rerender, container } = render(<HomeActivityMap {...props} agents={fleet} />)
    act(() => useHome.getState().inspect({ tabId: 't', paneId: 'ops-2', title: 'Ledger' }, true))
    rerender(<HomeActivityMap {...props} agents={fleet} selectedPaneId="ops-2" />)
    await settle()
    const dimmed = [...container.querySelectorAll('[data-selection-dim="true"]')]
    expect(dimmed.length).toBeGreaterThan(0) // the dim is really applied: the bound below is not vacuous
    for (const theme of ['dark', 'light'] as const) {
      const declared = cssDimDeclaration(theme)
      if (declared) expect(declared.important).toBe(true) // otherwise the card's opacity attribute / [data-muted] could win
      for (const card of dimmed) {
        const attr = card.getAttribute('opacity')
        const effective = declared?.opacity ?? (attr === null ? 1 : Number(attr)) // SVG default opacity is 1
        expect(effective, `${theme}: ${card.getAttribute('aria-label') ?? card.getAttribute('data-layout-key') ?? ''}`).toBeGreaterThanOrEqual(SELECTION_DIM_MIN)
        expect(effective, theme).toBeLessThan(1) // still a cue: the selection reads, nothing is un-dimmed by accident
      }
    }
  })
})
