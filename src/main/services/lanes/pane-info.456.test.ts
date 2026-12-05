import { afterEach, expect, it, vi } from 'vitest'
import type { LaneServicePorts } from './service'
import type { LeafNode } from '../../../shared/splitTree'
const f = vi.hoisted(() => ({ ports: null as unknown as LaneServicePorts, tab: null as any, leaf: null as LeafNode | null, runtime: null as any, active: vi.fn(), archived: vi.fn() }))
vi.mock('electron', () => ({ app: { getPath: () => '/synthetic' }, BrowserWindow: {}, ipcMain: {} }))
vi.mock('../database', () => ({ domains: {}, getDb: vi.fn() }))
vi.mock('../logger', () => ({ getLogger: () => ({ info: vi.fn(), warn: vi.fn() }) }))
vi.mock('../pty-manager', () => ({ ptyManager: { getSessionRuntime: () => f.runtime } }))
vi.mock('../tab-store', () => ({ tabStore: { findPaneById: () => f.leaf ? { leaf: f.leaf, tabId: 't' } : null, get: () => f.tab, getTabDomainId: () => f.tab?.domainId, listActiveAgentPanes: f.active, listArchivedAgentPanes: f.archived } }))
vi.mock('../toast', () => ({ pushToast: vi.fn() }))
vi.mock('../surface-service', () => ({}))
vi.mock('../scratch-gc/host', () => ({ diskPressure: () => 'ok', setLaneDeliveryResolver: vi.fn(), setLaneOpenResolver: vi.fn() }))
vi.mock('../awake-clock', () => ({ asleepMs: () => 0 }))
vi.mock('./store', () => ({ FileLaneStore: class {}, fileLeadDigest: () => ({}) }))
vi.mock('./lead-events', () => ({ LEAD_SOURCE: 'test', LeadBus: class {} }))
vi.mock('./service', () => ({ LaneService: class { constructor(ports: LaneServicePorts) { f.ports = ports } } }))
import { lanes } from './host'
lanes()
afterEach(() => { f.active.mockReset(); f.archived.mockReset() })
function seed(over: Partial<LeafNode> = {}, tabOver = {}) {
  f.leaf = { id: 'p', kind: 'leaf', sessionId: 's', paneKind: 'claude', title: 'task', agentIdentity: { name: 'Agent', role: 'Builder', source: 'automatic' }, ...over }
  f.tab = { id: 't', tree: f.leaf, title: 'Tab', userRenamed: false, domainId: 'proj', ...tabOver }
  f.runtime = { lastAgentOutputAt: 42 }
  f.active.mockReturnValue([{ paneId: 'p', displayName: 'Agent', domainId: 'proj' }])
  f.archived.mockReturnValue([])
}
it('resolves one party directly without projecting the whole active/archived fleet', () => {
  seed()
  expect(f.ports.pane('p')).toEqual({ paneId: 'p', sessionId: 's', name: 'Agent', projectId: 'proj', lastOutputAt: 42 })
  expect(f.active).not.toHaveBeenCalled()
  expect(f.archived).not.toHaveBeenCalled()
})
it('preserves explicit single-tab and pane names, split identity and archived names', () => {
  seed({}, { userRenamed: true, title: 'Human tab' }); f.active.mockReturnValue([{ paneId: 'p', displayName: 'Human tab', domainId: 'proj' }])
  expect(f.ports.pane('p')?.name).toBe('Human tab')
  f.leaf!.userTitle = 'Human pane'; f.active.mockReturnValue([{ paneId: 'p', displayName: 'Human pane', domainId: 'proj' }])
  expect(f.ports.pane('p')?.name).toBe('Human pane')
  delete f.leaf!.userTitle
  f.tab.tree = { kind: 'branch', id: 'split', direction: 'horizontal', a: f.leaf, b: { ...f.leaf, id: 'other' } }
  f.active.mockReturnValue([{ paneId: 'p', displayName: 'Agent', domainId: 'proj' }])
  expect(f.ports.pane('p')?.name).toBe('Agent')
  f.runtime = null; f.leaf!.archived = { at: 1, reason: 'manual' } as LeafNode['archived']; f.active.mockReturnValue([]); f.archived.mockReturnValue([{ paneId: 'p', displayName: 'Agent', domainId: 'proj' }])
  expect(f.ports.pane('p')).toMatchObject({ name: 'Agent', lastOutputAt: null })
})
it('keeps fallback behavior for a dead unarchived or non-agent leaf and a missing party', () => {
  seed({ agentIdentity: undefined }); f.runtime = null; f.active.mockReturnValue([])
  expect(f.ports.pane('p')?.name).toBe('p')
  f.leaf!.restoring = true; f.active.mockReturnValue([{ paneId: 'p', displayName: 'task', domainId: 'proj' }])
  expect(f.ports.pane('p')?.name).toBe('task')
  f.leaf!.paneKind = 'shell'; f.active.mockReturnValue([])
  expect(f.ports.pane('p')?.name).toBe('p')
  f.leaf = null
  expect(f.ports.pane('missing')).toBeNull()
})
