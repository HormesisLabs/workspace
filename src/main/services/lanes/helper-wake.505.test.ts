import { expect, it, vi } from 'vitest'
import type { LeadBusPorts } from './lead-events'
import type { LeafNode } from '../../../shared/splitTree'

// 505: the live LeadBus ports. A Fable/Codex lane lead's stall lines are routed to its approvals helper, and an ASLEEP
// helper is reported as present (its lines wake it) instead of archived (lines held, nobody told).
const f = vi.hoisted(() => ({ bus: null as unknown as LeadBusPorts, leaf: null as LeafNode | null, routed: vi.fn() }))
vi.mock('electron', () => ({ app: { getPath: () => '/synthetic' }, BrowserWindow: {}, ipcMain: {} }))
vi.mock('../database', () => ({ domains: {}, getDb: vi.fn() }))
vi.mock('../logger', () => ({ getLogger: () => ({ info: vi.fn(), warn: vi.fn() }) }))
vi.mock('../pty-manager', () => ({ ptyManager: { getSessionRuntime: () => null } }))
vi.mock('../tab-store', () => ({ tabStore: { findPaneById: () => (f.leaf ? { leaf: f.leaf, tabId: 't' } : null), get: () => ({ id: 't', tree: f.leaf, title: 'Tab', domainId: 'proj' }), getTabDomainId: () => 'proj', listActiveAgentPanes: () => [], listArchivedAgentPanes: () => [] } }))
vi.mock('../toast', () => ({ pushToast: vi.fn() }))
vi.mock('../surface-service', () => ({}))
vi.mock('../scratch-gc/host', () => ({ diskPressure: () => 'ok', setLaneDeliveryResolver: vi.fn(), setLaneOpenResolver: vi.fn() }))
vi.mock('../awake-clock', () => ({ asleepMs: () => 0 }))
vi.mock('./store', () => ({ FileLaneStore: class {}, fileLeadDigest: () => ({}) }))
vi.mock('./lead-events', () => ({ LEAD_SOURCE: 'test', LeadBus: class { constructor(p: LeadBusPorts) { f.bus = p } } }))
vi.mock('./service', () => ({ LaneService: class {} }))
vi.mock('../approval-helper-host', () => ({ routineOwner: (o: { paneId: string }) => f.routed(o) ?? o, helperBrief: (_s: string, t: string) => t }))
import { lanes } from './host'
lanes()

const leaf = (over: Partial<LeafNode>): LeafNode => ({ id: 'p', kind: 'leaf', sessionId: 's', paneKind: 'claude', agentIdentity: { name: 'Ida A.', role: 'Approvals helper', source: 'automatic' }, ...over })

it('an asleep approvals helper is present for the bus (its lines wake it); any other asleep lead stays archived', () => {
  f.leaf = leaf({ approvalHelperFor: 'lena', archived: { at: 1, reason: 'idle' } as never })
  expect(f.bus.leadPane('p')).toMatchObject({ archived: false })
  f.leaf = leaf({ archived: { at: 1, reason: 'idle' } as never })
  expect(f.bus.leadPane('p')).toMatchObject({ archived: true })
})
it('the routine coordinator port returns the helper pane for a routed lead, the lead otherwise', () => {
  f.leaf = leaf({ id: 'lena' })
  f.routed.mockReturnValueOnce({ paneId: 'helper', sessionId: 's-h', name: 'Ida A.' })
  expect(f.bus.routineCoordinator!('lena')).toBe('helper')
  expect(f.bus.routineCoordinator!('lena')).toBe('lena')
})
