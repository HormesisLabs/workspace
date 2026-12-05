import { readFile } from 'fs/promises'
import { afterAll, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import type { GcPane, GcSnapshot } from '../agent-gc'
const dir = mkdtempSync(join(tmpdir(), 'hw-lifecycle-host-'))
const NOW = Date.now()
const runPath = join(dir, 'graph-runs', 'r_owned.json')
let pane: GcPane | undefined
let group = 'Ops', role = 'Agent', perma = false, touched = 0, dirty = false, visible = false
let race: (() => void) | undefined
const events: string[] = []
const snap = (): GcSnapshot => ({ now: Date.now(), panes: pane ? [pane] : [], runs: [], assignments: [], interactions: [], isResumable: () => true, hasUnstagedWork: () => dirty })
vi.mock('fs/promises', async original => {
  const fs = await original<typeof import('fs/promises')>()
  const readFile = vi.fn(fs.readFile)
  return { ...fs, readFile, default: { ...fs, readFile } }
})
vi.mock('electron', () => ({ app: { getPath: () => dir } }))
vi.mock('../logger', () => ({ getLogger: () => ({ info: () => {} }) }))
vi.mock('../agent-gc-host', () => ({
  clearDirtyCache: () => {},
  liveGcHost: {
    gather: async () => ({ interactions: [] }),
    snapshotNow: () => snap(),
    prepareClose: async () => { race?.(); return { transcriptPath: '/saved/rollout.jsonl', cwd: '/project' } },
    commitClosed: () => { events.push('record') },
    close: () => { events.push('close'); pane = undefined },
    suspend: () => false,
  },
}))
vi.mock('../pane-archive-host', () => ({
  gatherArchive: async () => ({ gc: { interactions: [] } }),
  archiveSnapshotNow: () => ({ gc: snap(), signals: new Map([['p', { monitor: { active: false, evidence: [] }, focusedTab: visible }]]), shells: [], archived: [] }),
}))
vi.mock('../tab-store', () => ({ tabStore: {
  findPaneById: () => pane ? { tabId: 't', leaf: { sessionId: pane.sessionId, agentIdentity: { role, source: 'user' }, permaAgentId: perma ? 'permanent' : undefined } } : null,
  get: () => ({ group, lastInteractionAt: touched }),
} }))
vi.mock('./runner', () => ({ getRunStatus: (id?: string) => {
  const run = JSON.parse(readFileSync(runPath, 'utf8'))
  return id ? run : [run]
} }))
const { runScheduledPaneCleanup } = await import('./scheduled-pane-lifecycle-host')
beforeEach(() => {
  rmSync(join(dir, 'graph-runs'), { recursive: true, force: true }); mkdirSync(join(dir, 'graph-runs'))
  group = 'Ops'; role = 'Agent'; perma = false; touched = 0; dirty = false; visible = false; race = undefined; events.length = 0
  pane = { paneId: 'p', sessionId: 's', tabId: 't', kind: 'codex', title: 'Worker', projectId: 'project', group: 'Ops', state: 'idle', visible: false, suspended: false, pinned: false, conversationId: 'conv', lastOutputAt: NOW - 1000, lastAgentOutputAt: NOW - 1000, lastHumanInputAt: 0 }
  writeFileSync(runPath, JSON.stringify({ runId: 'r_owned', scheduled: true, startedAt: NOW - 5000, finished: { ok: true, reason: 'completed', at: NOW - 1000 }, nodes: { a: { state: 'passed', paneId: 'p', sessionId: 's', latestReport: 'DELIVERED: /report.md', reportAt: NOW - 2000 } } }))
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))
it('reads persisted ownership and uses real archive policy plus GC record-before-close', async () => {
  expect((await runScheduledPaneCleanup({ dryRun: false }))[0].outcome).toBe('closed')
  expect(events).toEqual(['record', 'close'])
  expect(JSON.parse(readFileSync(runPath, 'utf8')).nodes.a.latestReport).toContain('/report.md')
})
// 191: the project root's uncommitted work is not the completed run's; both the
// GC proposal and the archive policy the host re-applies must let it go.
it('a dirty shared tree does not retain a completed scheduled pane through the actual host guards', async () => {
  dirty = true
  expect((await runScheduledPaneCleanup({ dryRun: false }))[0].outcome).toBe('closed')
  expect(events).toEqual(['record', 'close'])
})
it.each(['lead', 'perma', 'human', 'focused'])('retains %s panes through the actual host guards', async why => {
  if (why === 'lead') role = 'Lead'
  if (why === 'perma') perma = true
  if (why === 'human') touched = NOW
  if (why === 'focused') visible = true
  expect((await runScheduledPaneCleanup({ dryRun: false }))[0].outcome).toBe('kept')
  expect(events).toEqual([])
})
it('rechecks the durable run after asynchronous transcript preparation', async () => {
  race = () => { const run = JSON.parse(readFileSync(runPath, 'utf8')); delete run.finished; writeFileSync(runPath, JSON.stringify(run)) }
  expect((await runScheduledPaneCleanup({ dryRun: false }))[0].outcome).not.toBe('closed')
  expect(events).toEqual([])
})
it('runs the same dry-run policy without side effects', async () => {
  expect((await runScheduledPaneCleanup())[0].outcome).toBe('eligible')
  expect(events).toEqual([])
})

it('334b unchanged records avoid rereading JSON, but a rewritten outcome invalidates the cache', async () => {
  expect((await runScheduledPaneCleanup())[0].outcome).toBe('eligible')
  vi.mocked(readFile).mockClear()
  expect((await runScheduledPaneCleanup())[0].outcome).toBe('eligible')
  expect(readFile).not.toHaveBeenCalled()
  const record = JSON.parse(readFileSync(runPath, 'utf8'))
  record.finished.ok = false
  writeFileSync(runPath, JSON.stringify(record))
  expect(await runScheduledPaneCleanup()).toEqual([])
  expect(readFile).toHaveBeenCalledTimes(1)
  expect(events).toEqual([])
})
