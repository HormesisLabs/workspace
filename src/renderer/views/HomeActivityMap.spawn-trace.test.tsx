/** GAPS 10: the creator → created trace is drawn — at Near, Mid and Far, and to the group's port when the created
 *  agent's group is collapsed — as its own link kind, never as message traffic. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Domain } from '../../shared/types'
import { useDomainStore } from '../stores/domainStore'
import { HomeActivityMap } from './HomeActivityMap'

// 580: this file pins the line itself, so it runs with the switch that keeps creator lines for good (home/wire-decay.ts);
// the quiet rule is pinned in HomeActivityMap.wire-decay.580.test.tsx.
vi.mock('./home/wire-decay', async importOriginal => { const real = await importOriginal<typeof import('./home/wire-decay')>(); return { ...real, wireStays: (l: Parameters<typeof real.wireStays>[0], now: number) => real.wireStays(l, now, false) } })
import type { HomeAgent } from './home-map-model'

const NOW = 1_800_000_000_000
const domain = (id: string, name: string) => ({ id, name, createdAt: '2026-05-01', parentId: null, icon: null, iconDataUrl: null, colorId: null, isActive: true, trashedAt: null, pinOrder: 0 }) as unknown as Domain
const agent = (i: number, group: string, extra: Partial<HomeAgent> = {}): HomeAgent => ({ paneId: `pane-${i}`, sessionId: `pane-${i}`, tabId: `t-${i}`, title: `Agent ${i}`, state: 'idle', projectId: 'project', group, ...extra })
const props = { runs: [], receipts: [], query: '', now: NOW, onAgent: vi.fn(), onRun: vi.fn(), onInspect: vi.fn() }
const traces = () => [...document.querySelectorAll<SVGPathElement>('.home-map-link[data-kind="spawned"]')]
const zoom = () => { const svg = screen.getByLabelText('Workspace activity map'); return 900 / Number(svg.getAttribute('viewBox')!.split(' ')[2]) }

beforeEach(() => {
  vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  localStorage.clear(); vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
  useDomainStore.setState({ domains: [domain('project', 'HormesisWorkspace')] })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); useDomainStore.setState({ domains: [] }) })

describe('creator → created trace on the map', () => {
  const lead = agent(1, 'Lead', { state: 'working', agentIdentity: { name: 'Lead', role: 'Lead', source: 'user' } })
  const fleet = [lead, agent(2, 'Backend', { spawnedBy: 'pane-1', state: 'working' }), agent(3, 'Backend'), agent(4, 'Frontend')]
  it('exactly one trace for the spawned agent, labelled "created", present at three zooms', () => {
    render(<HomeActivityMap {...props} agents={fleet} />)
    for (const step of [0, 1, 2]) {
      if (step === 1) for (let i = 0; i < 4; i++) fireEvent.click(screen.getByRole('button', { name: 'Zoom out' }))
      if (step === 2) for (let i = 0; i < 8; i++) fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }))
      const t = traces()
      expect(t, `zoom ${zoom().toFixed(2)}`).toHaveLength(1)
      expect(t[0].querySelector('title')?.textContent).toMatch(/Agent 1 → Agent 2 · created/)
      expect(t[0].getAttribute('d')).toMatch(/^M/)
    }
    expect(document.querySelectorAll('.home-relationship-traffic')).toHaveLength(0)
  })
  it('with Backend collapsed the trace still draws, from the lead to the collapsed group', () => {
    localStorage.setItem('home-collapsed-groups', JSON.stringify(['project::Backend']))
    render(<HomeActivityMap {...props} agents={fleet} />)
    const t = traces()
    expect(t).toHaveLength(1)
    expect(t[0].querySelector('title')?.textContent).toMatch(/Agent 1 → Backend · created/)
  })
})
