import { expect, it } from 'vitest'
import { spawn } from 'node-pty'
import { closeSync, existsSync, fsyncSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync, writeSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { cleanupScheduledPanes, type ScheduledRunRecord } from './scheduled-pane-lifecycle'
import type { GcPane } from '../agent-gc'

/** Three harmless cat PTYs, no agent CLI, API, app DB, or user worktree.
 * Exercise actual PTY exit plus the real GC's durable-record-before-close path. */
it.skipIf(process.platform === 'win32')('three sequential scheduled completions release real PTYs and retain reports/recovery records', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hw-lifecycle-pty-'))
  const records: ScheduledRunRecord[] = []
  const live: GcPane[] = []
  const terminals = new Map<string, ReturnType<typeof spawn>>()
  const exited: string[] = []
  const exitPromises: Promise<void>[] = []
  const closedPath = join(dir, 'closed.jsonl')
  let dirty = false
  try {
    for (let i = 0; i < 3; i++) {
      const id = `p${i}`, now = Date.now()
      const terminal = spawn('/bin/sh', ['-c', 'exec /bin/cat'], { cwd: dir, env: { PATH: '/usr/bin:/bin', TERM: 'xterm' }, cols: 80, rows: 24 })
      terminals.set(id, terminal)
      const exit = new Promise<void>(resolve => terminal.onExit(() => { exited.push(id); resolve() }))
      exitPromises.push(exit)
      expect(terminal.pid).toBeGreaterThan(0)
      expect(() => process.kill(terminal.pid, 0)).not.toThrow()
      const report = join(dir, `${id}-report.md`)
      writeFileSync(report, `Completed ${id}\n`)
      const record: ScheduledRunRecord = { runId: `r_${id}`, scheduled: true, startedAt: now - 1000,
        finished: { ok: true, reason: 'completed', at: now }, nodes: { a: { paneId: id, sessionId: id, state: 'passed', latestReport: report, reportAt: now } } }
      const path = join(dir, `${record.runId}.json`)
      writeFileSync(path, JSON.stringify(record))
      const fd = openSync(path, 'r'); try { fsyncSync(fd) } finally { closeSync(fd) }
      records.push(record)
      live.push({ paneId: id, sessionId: id, tabId: id, kind: 'codex', title: id, projectId: 'test', group: 'Ops', state: 'idle', visible: i === 0, suspended: false, pinned: false, conversationId: `conv-${i}`, lastHumanInputAt: 0, lastAgentOutputAt: now, lastOutputAt: now })
      const host = {
        records: async () => records,
        guard: () => null,
        gc: {
          gather: async () => ({ interactions: [] }),
          snapshotNow: () => ({ now: Date.now(), panes: live, runs: [], assignments: [], interactions: [], isResumable: () => true, hasUnstagedWork: () => dirty }),
          prepareClose: async () => ({ cwd: dir, transcriptPath: report }),
          commitClosed: (r: unknown) => { const fd = openSync(closedPath, 'a'); try { writeSync(fd, JSON.stringify(r) + '\n'); fsyncSync(fd) } finally { closeSync(fd) } },
          close: (_tab: string, paneId: string) => {
            expect(readFileSync(closedPath, 'utf8')).toContain(paneId)
            terminals.get(paneId)!.kill()
            live.splice(live.findIndex(p => p.paneId === paneId), 1)
          },
          suspend: () => false,
        },
      }
      if (i === 0) {
        expect((await cleanupScheduledPanes(host, { dryRun: false }))[0].outcome).toBe('kept')
        expect(() => process.kill(terminal.pid, 0)).not.toThrow()
        // 191: a dirty shared tree does not hold it; the real PTY is released.
        live[0].visible = false; dirty = true
      }
      expect((await cleanupScheduledPanes(host, { dryRun: false }))[0].outcome).toBe('closed')
      await exit
      expect(live).toHaveLength(0)
      expect(existsSync(path)).toBe(true)
      expect(readFileSync(report, 'utf8')).toContain(`Completed ${id}`)
    }
    expect(exited).toEqual(['p0', 'p1', 'p2'])
    expect(readFileSync(closedPath, 'utf8').trim().split('\n')).toHaveLength(3)
  } finally {
    for (const terminal of terminals.values()) { try { terminal.kill() } catch {} }
    await Promise.all(exitPromises)
    rmSync(dir, { recursive: true, force: true })
  }
}, 10_000)
