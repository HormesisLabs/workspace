import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// 671: what Needs-you routing reads of a pane's OSC 7501 report (`programStatusOf`), who decided a row's state
// (`statusSource` on every agent row), and the per-run handshake diagnostic (D5). The REAL create() → onData path, the 579
// harness. Cause 3 of the audit: PROD Lead's run of 20 Nov asked, got no report through 580 KB of output, and nothing said so.

vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: vi.fn(() => []) } }))
vi.mock('node-pty', () => {
  const instances: Array<Record<string, unknown>> = []
  return {
    spawn: () => {
      const inst = { pid: 4242, write: vi.fn(), onData: vi.fn(), onExit: vi.fn(), resize: vi.fn(), kill: vi.fn() }
      instances.push(inst)
      return inst
    },
    __ptyInstances: instances,
  }
})
import * as nodePty from 'node-pty'
type FakePty = { write: ReturnType<typeof vi.fn>; onData: ReturnType<typeof vi.fn> }
const ptyInstances = (nodePty as unknown as { __ptyInstances: FakePty[] }).__ptyInstances
const logged = vi.hoisted(() => [] as string[])
vi.mock('./logger', () => ({ getLogger: () => ({ info: (m: string) => { logged.push(m) }, warn: (m: string) => { logged.push(`WARN ${m}`) }, error: () => {}, debug: () => {} }) }))
vi.mock('./toast', () => ({ pushToast: () => {} }))
vi.mock('./scrollback-journal', () => ({ appendScrollback: () => {}, readScrollback: () => Promise.resolve({ data: '' }) }))
vi.mock('./terminal-theme', () => ({ getColorScheme: () => 'dark', colorfgbgFor: () => '15;0' }))
vi.mock('./claude-discovery', () => ({
  findClaudeDescendantPid: vi.fn(async () => null),
  findAgentDescendantPid: vi.fn(async () => null),
  agentOwnsForeground: vi.fn(async () => true),
  agentForegroundObservation: vi.fn(async () => ({ owned: true, takenAt: Date.now() })),
}))
vi.mock('../../shared/claude', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../shared/claude')>()),
  claudeEnvPrefix: () => '',
  claudeThemeFlag: () => '',
  claudeSpawnPromptFlag: () => '',
}))
vi.mock('./agent-transcript-at', () => ({ transcriptWrittenAt: vi.fn(() => null) }))

import { ptyManager } from './pty-manager'
import { FEATURES } from '../../shared/feature-flags'

const QUERY = '\x1b[>0q\x1b[?u\x1b]7501;?\x07\x1b[c'
const report = (body: string) => `\x1b]7501;${body}\x07`
const CLAUDE = (state: string, extra = '') => report(`state=${state}:app=claude-code${extra}`)
const PAINT = '\x1b[2J\x1b[H\x1b[38;2;215;119;87m✻\x1b[39m Welcome to Claude Code\r\n╭──╮\r\n❯ \r\n'
const SILENT = /no report 10 s after its answered query/

describe('671 · what the report gives the rest of Workspace', () => {
  const ids: string[] = []
  beforeEach(() => { vi.useFakeTimers(); logged.length = 0; (FEATURES as { programStatus: boolean }).programStatus = true })
  afterEach(async () => {
    ;(FEATURES as { programStatus: boolean }).programStatus = false
    ids.splice(0).forEach((id) => ptyManager.kill(id))
    await (ptyManager as unknown as { draftInbox: { failAll(r: string, g: number): Promise<void> } }).draftInbox.failAll('test over', 0)
    vi.useRealTimers()
  })
  function spawn(kind: 'claude' | 'shell') {
    const id = ptyManager.create({ cwd: process.cwd(), kind, ...(kind === 'shell' ? {} : { autoCommand: kind }) })
    ids.push(id)
    const pty = ptyInstances[ptyInstances.length - 1]
    return { id, out: pty.onData.mock.calls[0][0] as (d: string) => void }
  }
  async function booted() {
    const pane = spawn('claude')
    pane.out(PAINT)
    await vi.advanceTimersByTimeAsync(12_000)
    ptyManager.getAgentStates()
    return pane
  }
  const activity = (id: string) => ptyManager.getAgentActivity().get(id)

  it('programStatusOf: the run\'s report, kind included and msg never; nothing before one, nothing after clear', async () => {
    const pane = await booted()
    expect(ptyManager.programStatusOf(pane.id)).toBeUndefined()
    pane.out(CLAUDE('blocked', ':kind=question:msg=YW5zd2VyOiB0ZWEgb3IgY29mZmVlPw=='))
    expect(ptyManager.programStatusOf(pane.id)).toMatchObject({ state: 'blocked', kind: 'question', app: 'claude-code' })
    expect(ptyManager.programStatusOf(pane.id)).not.toHaveProperty('msg')
    pane.out(CLAUDE('done'))
    expect(ptyManager.programStatusOf(pane.id)).toMatchObject({ state: 'done' })
    pane.out(report('state=clear'))
    expect(ptyManager.programStatusOf(pane.id)).toBeUndefined()
    expect(ptyManager.programStatusOf('no-such-pane')).toBeUndefined()
  })

  it('every agent row names who decided its state, and carries the report beside an inferred one', async () => {
    const pane = await booted()
    expect(activity(pane.id)).toMatchObject({ statusSource: 'inferred' })
    expect(activity(pane.id)).not.toHaveProperty('programStatus')
    pane.out(CLAUDE('done'))
    ptyManager.setAgentHookState(pane.id, 'stop', undefined, true, true)
    await vi.advanceTimersByTimeAsync(3_000)
    // A standing ask (a permission refusal, 701b) holds against a resting report, so Workspace's reading decided this row.
    expect(activity(pane.id)).toMatchObject({ state: 'awaiting', statusSource: 'inferred', programStatus: { state: 'done' } })
    pane.out(CLAUDE('working'))
    expect(activity(pane.id)).toMatchObject({ state: 'working', statusSource: 'osc7501', programStatus: { state: 'working' } })
  })

  describe('D5: a missed handshake is said once per run', () => {
    it('an answered query that a report follows: one line, no warning', async () => {
      const pane = spawn('claude')
      pane.out(QUERY)
      pane.out(CLAUDE('idle'))
      await vi.advanceTimersByTimeAsync(11_000)
      expect(logged.filter((l) => l.includes(`[7501] ${pane.id}: answered`))).toHaveLength(1)
      expect(logged.some((l) => SILENT.test(l))).toBe(false)
    })
    it('an answered query and no report for 10 s: one warning (the PROD Lead run of 20 Nov)', async () => {
      const pane = spawn('claude')
      pane.out(QUERY)
      pane.out(PAINT)
      await vi.advanceTimersByTimeAsync(9_999)
      expect(logged.some((l) => SILENT.test(l))).toBe(false)
      await vi.advanceTimersByTimeAsync(1)
      expect(logged.filter((l) => SILENT.test(l) && l.includes(pane.id))).toHaveLength(1)
      // A second query in the same run says nothing new.
      pane.out(QUERY)
      await vi.advanceTimersByTimeAsync(11_000)
      expect(logged.filter((l) => l.includes(`[7501] ${pane.id}: answered`))).toHaveLength(1)
      expect(logged.filter((l) => SILENT.test(l))).toHaveLength(1)
    })
    it('a query on a shell pane is never answered, and said once', () => {
      const pane = spawn('shell')
      pane.out(QUERY)
      pane.out(QUERY)
      expect(logged.filter((l) => l.includes(`[7501] ${pane.id}: an OSC 7501 query reached a shell pane`))).toHaveLength(1)
    })
    it('the flag off: no lines at all', async () => {
      ;(FEATURES as { programStatus: boolean }).programStatus = false
      const pane = spawn('claude')
      pane.out(QUERY)
      await vi.advanceTimersByTimeAsync(11_000)
      expect(logged.some((l) => l.includes('[7501]'))).toBe(false)
    })
  })
})
