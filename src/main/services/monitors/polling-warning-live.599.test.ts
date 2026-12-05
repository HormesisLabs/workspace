import { mkdtempSync, readFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
const h = vi.hoisted(() => ({ dir: '', now: 10_000_000, context: 400_000, send: vi.fn(), read: vi.fn(), metrics: vi.fn() }))
vi.mock('electron', () => ({ app: { getPath: () => h.dir } }))
vi.mock('../context-caps/live', () => ({ contextCaps: () => ({ metrics: h.metrics }) }))
vi.mock('../pane-archive-signals', () => ({ TranscriptScheduleReader: class { evidenceFor = h.read } }))
vi.mock('../conversation-tail', () => ({ resolveConversationPath: async () => '/transcript' }))
vi.mock('../pty-manager', () => ({ ptyManager: { getSession: () => ({ spawnedAt: 0 }) } }))
vi.mock('../tab-store', () => ({ tabStore: { findPaneById: () => ({ leaf: { spawnedByPaneId: 'lead' } }), listActiveAgentPanes: () => [
  { paneId: 'lead', domainId: 'project', displayName: 'Lead', group: 'Lead', lastActivityMs: 1 },
] } }))
vi.mock('../memory', () => ({ memoryRequest: h.send }))
beforeEach(() => {
  vi.resetModules(); vi.clearAllMocks()
  h.dir = mkdtempSync(join(tmpdir(), 'monitor-warning-599-')); h.now = 10_000_000; h.context = 400_000
  h.metrics.mockImplementation(async () => ({ metrics: [{ paneId: 'worker', name: 'Worker', contextPerTurn: h.context, tokensPerHour: 1000000 }], panes: new Map([
    ['worker', { paneId: 'worker', conversationId: 'conversation', projectId: 'project', cwd: '/project' }],
  ]) }))
  h.read.mockImplementation(async () => ({ active: true, evidence: [], polling: { intervalSeconds: 60, observedAt: h.now, loop: false } }))
})
afterEach(() => rmSync(h.dir, { recursive: true, force: true }))
it('sends the observed warning to the lead once an hour, preserving the throttle across host reload', async () => {
  let host = await import('./polling-warning-live')
  await host.tickPollingWarnings(h.now)
  expect(h.send).toHaveBeenCalledWith(expect.objectContaining({ action: 'publishUpdate', params: expect.objectContaining({ recipientId: 'pane:lead', content: expect.stringContaining('24,000,000 tokens/h') }) }))
  expect(JSON.parse(readFileSync(join(h.dir, 'monitors/polling-warnings.json'), 'utf8'))).toEqual({ worker: h.now })
  vi.resetModules(); host = await import('./polling-warning-live')
  h.now += 60000; await host.tickPollingWarnings(h.now)
  expect(h.send).toHaveBeenCalledTimes(1)
  h.now += 3600000; await host.tickPollingWarnings(h.now)
  expect(h.send).toHaveBeenCalledTimes(2)
})
it('does not read transcripts or send warnings below the context threshold', async () => {
  h.context = 300000
  await (await import('./polling-warning-live')).tickPollingWarnings(h.now)
  expect(h.read).not.toHaveBeenCalled(); expect(h.send).not.toHaveBeenCalled()
})
