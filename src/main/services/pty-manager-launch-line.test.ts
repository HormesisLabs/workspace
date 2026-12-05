import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'

// First run polish (QA sentinel, 224): what main actually TYPES into a new agent pane. The first view used to show
// `COLORFGBG="15;0" COLORFGBG="15;0" claude … --settings … --settings … --append-system-prompt "…"`.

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
vi.mock('./terminal-theme', () => ({ getColorScheme: () => 'dark', colorfgbgFor: () => '15;0' }))
vi.mock('./claude-discovery', () => ({
  findClaudeDescendantPid: vi.fn(async () => null),
  findAgentDescendantPid: vi.fn(async () => null),
  agentOwnsForeground: vi.fn(async () => false),
  agentForegroundObservation: vi.fn(async () => ({ owned: false, takenAt: Date.now() })),
}))

import { ptyManager } from './pty-manager'
import { buildClaudeCommand, CLEAN_START_PREFIX } from '../../shared/claude'

const ids: string[] = []
const count = (s: string, sub: string) => s.split(sub).length - 1

/** Start an agent pane the way the renderer does (deferred, command pre-built) and return the line main typed. */
function typedLine(kind: 'claude' | 'codex', autoCommand: string): string {
  io.writes.length = 0
  const id = ptyManager.create({ cwd: process.cwd(), kind, autoCommand, deferAutoCommand: true })
  ids.push(id)
  ptyManager.triggerDeferredAutoCommand(id)
  vi.advanceTimersByTime(300)
  return io.writes.join('')
}

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => {
  for (const id of ids.splice(0)) ptyManager.kill(id)
  vi.useRealTimers()
})

describe('the launch line of a new agent pane', () => {
  it('a new Claude pane: every flag once, behind the clean-start prefix', () => {
    const line = typedLine('claude', buildClaudeCommand('dark', 'posix'))
    expect(count(line, 'COLORFGBG=')).toBe(1)
    expect(count(line, "--settings '{\"theme\":\"dark\"}'")).toBe(1)
    expect(count(line, '--append-system-prompt')).toBe(1)
    // 439: the pane-token file rides on the launch, once, between the clean-start prefix and the rest.
    expect(count(line, 'HORMESIS_PANE_TOKEN_FILE=')).toBe(1)
    expect(line.replace(/HORMESIS_PANE_TOKEN_FILE=[A-Za-z0-9_./-]+ /, '')).toContain(`${CLEAN_START_PREFIX} COLORFGBG="15;0" claude --session-id `)
  })

  it('a new Codex pane is cleaned too', () => {
    const line = typedLine('codex', 'codex')
    expect(count(line, 'HORMESIS_PANE_TOKEN_FILE=')).toBe(1) // 439
    expect(line.replace(/HORMESIS_PANE_TOKEN_FILE=[A-Za-z0-9_./-]+ /, '')).toContain(`${CLEAN_START_PREFIX} codex`)
  })

  it('a resumed pane keeps its screen, and still gets each flag once', () => {
    const line = typedLine('claude', `${buildClaudeCommand('dark', 'posix')} --resume 1234`)
    expect(line).not.toContain(CLEAN_START_PREFIX)
    expect(count(line, 'COLORFGBG=')).toBe(1)
    expect(count(line, '--settings')).toBe(1)
  })

  // 665 (first-run walk 664, snag 2): at relaunch the focused pane starts at once with the bare `claude` restore built.
  // It was taken as "already prepared", so a never-signed-in Claude came back without the theme setting and asked for
  // a text style before the login.
  it('665: a restored pane that starts at once gets the same theme setting as a first start', () => {
    io.writes.length = 0
    ids.push(ptyManager.create({ cwd: process.cwd(), kind: 'claude', autoCommand: 'claude', deferAutoCommand: false, autoCommandPrepared: false }))
    vi.advanceTimersByTime(600)
    const line = io.writes.join('')
    expect(line).toContain('claude --session-id ')
    expect(count(line, "--settings '{\"theme\":\"dark\"}'")).toBe(1)
    expect(count(line, 'COLORFGBG=')).toBe(1)
    expect(count(line, '--append-system-prompt')).toBe(1)
  })

  it('665: an immediate command its caller prepared is typed as given', () => {
    io.writes.length = 0
    ids.push(ptyManager.create({ cwd: process.cwd(), kind: 'claude', autoCommand: 'claude --resume 1234', deferAutoCommand: false }))
    vi.advanceTimersByTime(600)
    expect(io.writes.join('')).toContain('claude --resume 1234')
    expect(count(io.writes.join(''), '--settings')).toBe(0)
  })
})
