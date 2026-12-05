import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// Login isolation s2 through the REAL pty-manager human-keystroke funnel: a held
// /login never reaches the agent (no Enter written, the line cleared), anything
// else passes byte for byte, and a guard that throws fails open.

vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: vi.fn(() => []) }, app: { getPath: () => '/tmp' } }))
vi.mock('node-pty', () => {
  const instances: Array<Record<string, unknown>> = []
  return {
    spawn: () => { const inst = { pid: 4242, write: vi.fn(), onData: vi.fn(), onExit: vi.fn(), resize: vi.fn(), kill: vi.fn() }; instances.push(inst); return inst },
    __ptyInstances: instances,
  }
})
import * as nodePty from 'node-pty'
type FakePty = { write: ReturnType<typeof vi.fn>; onData: ReturnType<typeof vi.fn> }
const ptyInstances = (nodePty as unknown as { __ptyInstances: FakePty[] }).__ptyInstances
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('./toast', () => ({ pushToast: () => {} }))
vi.mock('./scrollback-journal', () => ({ appendScrollback: () => {}, readScrollback: () => Promise.resolve({ data: '' }) }))
vi.mock('./terminal-theme', () => ({ getColorScheme: () => 'dark', colorfgbgFor: () => '15;0' }))
vi.mock('./claude-discovery', () => ({
  findClaudeDescendantPid: vi.fn(async () => null), findAgentDescendantPid: vi.fn(async () => null),
  agentOwnsForeground: vi.fn(async () => true), agentForegroundObservation: vi.fn(async () => ({ owned: true, takenAt: Date.now() })),
}))
vi.mock('../../shared/claude', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../shared/claude')>()), claudeEnvPrefix: () => '', claudeThemeFlag: () => '', claudeSpawnPromptFlag: () => '' }))

import { ptyManager } from './pty-manager'

function spawn(kind: 'claude' | 'shell' = 'claude') {
  const id = ptyManager.create({ cwd: process.cwd(), kind })
  const pty = ptyInstances[ptyInstances.length - 1]
  if (kind !== 'shell') (pty.onData.mock.calls[0][0] as (d: string) => void)('\x1b[?2004h')
  pty.write.mockClear()
  return { id, writes: () => pty.write.mock.calls.map((c) => String(c[0])) }
}

describe('pty-manager human submit guard (login intercept)', () => {
  const seen: Array<[string, string]> = []
  beforeEach(() => { vi.useFakeTimers(); seen.length = 0 })
  afterEach(() => { ptyManager.setHumanSubmitGuard(null); vi.useRealTimers() })

  it('a held /login writes no Enter and clears the line; the next line is tracked from empty', () => {
    ptyManager.setHumanSubmitGuard((sid, line) => { seen.push([sid, line]); return line === '/login' })
    const { id, writes } = spawn()
    for (const ch of '/login') ptyManager.write(id, ch)
    ptyManager.write(id, '\r')
    expect(seen).toEqual([[id, '/login']])
    expect(writes()).toEqual(['/', 'l', 'o', 'g', 'i', 'n', '\x15'])
    ptyManager.write(id, 'hi\r')
    expect(seen.at(-1)).toEqual([id, 'hi'])
    expect(writes().at(-1)).toBe('hi\r')
  })

  it('170: keystroke evidence rides with the submit — typed char by char = N keystrokes + bare Enter; a one-chunk "/login\\r" (replay/paste) = no keystrokes, no bare Enter', () => {
    const ev: Array<{ keystrokes: number; bareEnter: boolean }> = []
    ptyManager.setHumanSubmitGuard((_sid, _line, evidence) => { ev.push(evidence); return false })
    const { id } = spawn()
    for (const ch of '/login') ptyManager.write(id, ch)
    ptyManager.write(id, '\r')
    ptyManager.write(id, '/login\r')
    ptyManager.write(id, '/lo'); ptyManager.write(id, 'gin'); ptyManager.write(id, '\r\n')
    expect(ev).toEqual([{ keystrokes: 6, bareEnter: true }, { keystrokes: 0, bareEnter: false }, { keystrokes: 2, bareEnter: true }])
  })

  it('security fix 1 (public: the /login guard is never installed): typing still reaches the CLI, and the session keeps no typed line and no keystroke count', () => {
    ptyManager.setHumanSubmitGuard(null)
    const { id, writes } = spawn()
    for (const ch of 'my plan') ptyManager.write(id, ch)
    ptyManager.write(id, '\r')
    ptyManager.write(id, '/login')
    expect(writes()).toEqual([...'my plan', '\r', '/login'])
    const s = (ptyManager as unknown as { sessions: Map<string, { composerLine?: string | null; composerKeystrokes?: number }> }).sessions.get(id)!
    expect(s.composerLine).toBeUndefined()
    expect(s.composerKeystrokes).toBeUndefined()
  })

  it('170: printNotice shows a line in the pane without writing to the PTY', () => {
    const { id, writes } = spawn()
    ptyManager.printNotice(id, '[workspace] hello')
    expect(writes()).toEqual([])
    ptyManager.printNotice('nope', 'x') // unknown session: no throw
  })

  it('review s2 r1: a meta-Enter newline then "/log …" + Enter is SENT (Enter written, nothing cleared), and the tracker stays unknown', () => {
    ptyManager.setHumanSubmitGuard((sid, line) => { seen.push([sid, line]); return /^\/(log|logi|login)$/.test(line.trim()) })
    const { id, writes } = spawn()
    ptyManager.write(id, 'Please check why the build broke')
    ptyManager.write(id, '\x1b\r')
    ptyManager.write(id, '/log output is empty on 158')
    ptyManager.write(id, '\r')
    ptyManager.write(id, '/login')
    ptyManager.write(id, '\r')
    expect(seen).toEqual([]) // no known single line was ever submitted
    expect(writes()).not.toContain('\x15')
    expect(writes().filter((w) => w === '\r')).toHaveLength(2)
  })

  it('other submits pass unchanged; shell panes are never guarded; a throwing guard fails open', () => {
    ptyManager.setHumanSubmitGuard((_sid, line) => line === '/login')
    const c = spawn()
    ptyManager.write(c.id, 'run the tests\r')
    expect(c.writes()).toEqual(['run the tests\r'])
    const sh = spawn('shell')
    ptyManager.write(sh.id, '/login\r')
    expect(sh.writes()).toEqual(['/login\r'])
    ptyManager.setHumanSubmitGuard(() => { throw new Error('boom') })
    const c2 = spawn()
    ptyManager.write(c2.id, '/login\r')
    expect(c2.writes()).toEqual(['/login\r'])
  })
})
