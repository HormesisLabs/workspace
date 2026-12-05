import { it, expect, vi, afterEach, beforeEach } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// 665 r2 (review r1, required 1; the reviewer's probe, kept): a cold relaunch restores the focused pane before the renderer's
// window exists. With the REAL theme service (every other pty-manager test mocks it as dark) and an isolated saved-theme
// file: after a light session, the restored Claude gets the light theme setting and a light COLORFGBG, as its first start did.

const io = vi.hoisted(() => ({ writes: [] as string[] }))

vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: vi.fn(() => []) } }))
vi.mock('node-pty', () => {
  let pid = 9500
  return {
    spawn: () => {
      let exited: ((event: { exitCode: number }) => void) | undefined
      return {
        pid: ++pid, resize: vi.fn(), onData: vi.fn(),
        write: vi.fn((d: string) => { io.writes.push(d) }),
        onExit: vi.fn(fn => { exited = fn }),
        kill: vi.fn(() => exited?.({ exitCode: 0 })),
      }
    },
  }
})
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('./toast', () => ({ pushToast: () => {} }))
vi.mock('./scrollback-journal', () => ({ appendScrollback: () => {}, readScrollback: () => Promise.resolve({ data: '' }) }))
vi.mock('./claude-discovery', () => ({
  findClaudeDescendantPid: vi.fn(async () => null),
  findAgentDescendantPid: vi.fn(async () => null),
  agentOwnsForeground: vi.fn(async () => false),
  agentForegroundObservation: vi.fn(async () => ({ owned: false, takenAt: Date.now() })),
}))

import { ptyManager } from './pty-manager'
import { buildClaudeCommand } from '../../shared/claude'
import { __resetColorSchemeForTest, __setThemeFilePathForTest } from './terminal-theme'

const ids: string[] = []
const count = (s: string, sub: string) => s.split(sub).length - 1

let dir = ''
beforeEach(() => { vi.useFakeTimers(); dir = mkdtempSync(join(tmpdir(), 'hw665-theme-')); __setThemeFilePathForTest(join(dir, 'term-theme')); __resetColorSchemeForTest() })
afterEach(() => {
  for (const id of ids.splice(0)) ptyManager.kill(id)
  vi.useRealTimers()
  __setThemeFilePathForTest(null); __resetColorSchemeForTest()
  rmSync(dir, { recursive: true, force: true })
})


function restoredLine(saved: string | null): string {
  if (saved !== null) writeFileSync(join(dir, 'term-theme'), saved)
  io.writes.length = 0
  ids.push(ptyManager.create({ cwd: process.cwd(), kind: 'claude', autoCommand: 'claude', deferAutoCommand: false, autoCommandPrepared: false }))
  vi.advanceTimersByTime(600)
  return io.writes.join('')
}

it('a light session comes back light: the same theme setting as its first start, and a light COLORFGBG', () => {
  const first = buildClaudeCommand('light', 'posix').match(/--settings '[^']+'/)?.[0]
  const line = restoredLine('light\n')
  expect(line.match(/--settings '[^']+'/)?.[0]).toBe(first)
  expect(count(line, "--settings '{\"theme\":\"light\"}'")).toBe(1)
  expect(line).toContain('COLORFGBG="0;15"')
})

it('a dark session comes back dark, and so does a first launch with no saved theme', () => {
  expect(restoredLine('dark\n')).toContain("--settings '{\"theme\":\"dark\"}'")
  __resetColorSchemeForTest()
  rmSync(join(dir, 'term-theme'))
  expect(restoredLine(null)).toContain("--settings '{\"theme\":\"dark\"}'")
})
