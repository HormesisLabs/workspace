/** 201 (founder, 51.png: "these also should not be here"): the map header's per-account quota bars (a wrench icon and
 *  an unlabeled %) and its host pip are gone. Accounts and host health live in the bottom status bar. */
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Domain } from '../../shared/types'
import { useDomainStore } from '../stores/domainStore'
import { HomeActivityMap } from './HomeActivityMap'
import type { HomeAgent } from './home-map-model'

const NOW = 1_800_000_000_000
const domain = { id: 'project', name: 'BirdBite', createdAt: '2026-05-01', parentId: null, icon: null, iconDataUrl: null, colorId: null, isActive: true, trashedAt: null, pinOrder: 0 } as unknown as Domain
const agent: HomeAgent = { paneId: 'pane-1', sessionId: 'pane-1', tabId: 't-1', title: 'Agent 1', state: 'working', projectId: 'project', group: 'Backend' }
const props = { runs: [], receipts: [], query: '', now: NOW, onAgent: vi.fn(), onRun: vi.fn(), onInspect: vi.fn() }
const chip = (id: string, used: number) => ({ id, label: id, isDefault: id === 'a', identity: 'ok', fpShort: null, sameAs: null, email: `${id}@example.com`,
  quota: { observedAt: NOW, stale: false, windows: [], binding: { kind: 'five_hour', usedPercent: used, leftPercent: 100 - used, resetsAt: null, expired: false } }, workers: { live: 1, working: 1 } })
const chips = vi.fn(async () => ({ chips: [chip('a', 43), chip('b', 21)], planUsageEnabled: true }))

beforeEach(() => {
  vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  localStorage.clear(); vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
  useDomainStore.setState({ domains: [domain] })
  ;(window as unknown as { workspace: Record<string, unknown> }).workspace = { accounts: { chips, onChanged: () => () => {} } }
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); useDomainStore.setState({ domains: [] }) })

describe('map header (201)', () => {
  it('shows the fleet counters only: no quota bars, no wrench, no host pip', async () => {
    render(<HomeActivityMap {...props} readiness="live" agents={[agent]} />)
    const strip = screen.getByRole('toolbar', { name: 'Fleet' })
    // Give the accounts fetch its chance to land, so an absence is a verdict and not a race.
    await waitFor(() => expect(chips).toHaveBeenCalled(), { timeout: 200 }).catch(() => undefined)
    await new Promise(r => setTimeout(r, 20))
    expect(strip.querySelector('.rts-bars')).toBeNull()
    expect(strip.textContent).not.toMatch(/%/)
    expect(screen.queryByRole('group', { name: 'Quota and host' })).toBeNull()
    expect(screen.getAllByRole('button', { name: /working|waiting|need you|shipped/ }).length).toBeGreaterThanOrEqual(4)
  })
})
