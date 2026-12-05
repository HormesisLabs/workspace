/** Founder, 16 Sep (live 150, BRIEF §3): titles at every LOD stop — project and group — and leads/working agents
 *  named at Mid and below; only idle compresses to dots. Real-length names, a lead present, the founder's Mid and
 *  "Far-but-called-Mid" zooms (0.6, 0.4, 0.3). */
import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HomeActivityMap } from './HomeActivityMap'
import { HOME_LAYOUT_KEY } from './home-layout'

const now = Date.now()
const agents = [
  { paneId: 'pm', sessionId: 's-pm', tabId: 't-pm', title: 'Hormesis Workspace PM', state: 'working', projectId: 'workspace', projectName: 'HormesisWorkspace', group: 'Lead' },
  { paneId: 'big', sessionId: 's-big', tabId: 't-big', title: 'BIG LEAD', state: 'working', projectId: 'workspace', projectName: 'HormesisWorkspace', group: 'Lead' },
  { paneId: 'rel', sessionId: 's-rel', tabId: 't-rel', title: 'Maya A. — release integrator', state: 'working', projectId: 'workspace', projectName: 'HormesisWorkspace', group: 'Lead' },
  ...[0, 1, 2, 3, 4].map(i => ({ paneId: `be${i}`, sessionId: `s-be${i}`, tabId: `t-be${i}`, title: `Backend worker ${i} — long agent title`, state: i === 0 ? 'working' : 'idle', projectId: 'workspace', projectName: 'HormesisWorkspace', group: 'Backend' })),
  { paneId: 'bb-lead', sessionId: 's-bb', tabId: 't-bb', title: 'BirdBite PROD Lead', state: 'working', projectId: 'birdbite', projectName: 'BirdBite', group: 'Lead' },
  { paneId: 'bb-cg', sessionId: 's-cg', tabId: 't-cg', title: 'Content gen + reels', state: 'idle', projectId: 'birdbite', projectName: 'BirdBite', group: 'Marketing' },
  { paneId: 'rs-act', sessionId: 's-act', tabId: 't-act', title: '[ ] Action', state: 'idle', projectId: 'roboshop', projectName: 'Roboshop', group: 'Ops' },
]
const props = { runs: [] as never, agents: agents as never, receipts: [], query: '', now, onAgent: vi.fn(), onRun: vi.fn(), onInspect: vi.fn() }
const svg = () => document.querySelector('svg[aria-label="Workspace activity map"]')!


beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
  localStorage.clear()
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe.each([1, 0.6, 0.4, 0.3])('Home LOD titles at zoom %s', zoom => {
  beforeEach(() => localStorage.setItem(HOME_LAYOUT_KEY, JSON.stringify({ version: 1, positions: {}, viewport: { x: 0, y: 0, zoom } })))

  it('every project header draws its name (shortened at word boundaries when narrow, never empty, never mid-word)', () => {
    render(<HomeActivityMap {...props} />)
    const headers = [...svg().querySelectorAll('.home-map-project-header')]
    expect(headers.length).toBe(3)
    for (const h of headers) {
      const name = h.querySelector('.project-identity-name')?.textContent?.trim() ?? ''
      expect(name.length, h.textContent ?? '').toBeGreaterThan(0)
      expect(name).not.toContain('…')
      expect(h.querySelector('.project-identity-name')).not.toBeNull()
      expect(getComputedStyle(h.querySelector('.project-identity-name')!).display).not.toBe('none')
    }
    expect(headers.map(h => h.querySelector('.project-identity-name')!.getAttribute('title'))).toEqual(expect.arrayContaining(['HormesisWorkspace', 'BirdBite', 'Roboshop']))
  })

  it('every expanded group draws its header strip with its name', () => {
    render(<HomeActivityMap {...props} />)
    const names = [...svg().querySelectorAll('.home-map-group-header .home-map-group-name')].map(e => e.textContent?.trim())
    for (const g of ['Leads', 'Backend', 'Marketing', 'Ops']) expect(names, `zoom ${zoom}`).toContain(g)
  })

  it('leads and working agents are named (card, chip or micro-chip), never anonymous rings; idle may compress', () => {
    render(<HomeActivityMap {...props} />)
    for (const id of ['pm', 'big', 'rel', 'bb-lead', 'be0']) {
      const tile = svg().querySelector(`[data-layout-key='node:["pane","${id}"]'] .home-lod-agent`)!
      expect(tile, id).not.toBeNull()
      // 273: below 70 % every card is its compact one-row variant (glyph · name), which names it too.
      expect(['card', 'chip', 'micro', 'compact'], `${id} at ${zoom}`).toContain(tile.getAttribute('data-lod-rep'))
      const shown = tile.querySelector('.home-lod-rep[data-shown="true"]')!
      const text = shown.textContent ?? ''
      expect(text.trim().length, `${id} at ${zoom}: a name is drawn`).toBeGreaterThan(0)
      // A retains a separate state row; it must never replace the person's name.
      expect(text).toContain(agents.find(a => a.paneId === id)!.title.split(' — ')[0])
    }
  })
})
