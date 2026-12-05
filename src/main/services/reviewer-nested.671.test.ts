import { classifyNeedsYou } from '../../shared/needs-you-class'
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

const report = (body: string) => `\x1b]7501;${body}\x07`
const CLAUDE = (state: string, extra = '') => report(`state=${state}:app=claude-code${extra}`)
const PAINT = '\x1b[2J\x1b[H\x1b[38;2;215;119;87m✻\x1b[39m Welcome to Claude Code\r\n╭──╮\r\n❯ \r\n'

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


  it.each(['question', 'permission'])('preserves an active blocked child of kind %s beside an auth block', async kind => {
    const pane = await booted()
    pane.out(CLAUDE('blocked', ':kind=auth'))
    pane.out(CLAUDE('blocked', ':id=job:kind=' + kind))
    const verdict = classifyNeedsYou({kind:'question', sourceEvent:'claude-hook:stop',
      humanRequest:{basis:'founder-route',reason:'lead question'}, agentReport:ptyManager.programStatusOf(pane.id)})
    expect(verdict).toMatchObject({ask:true})
    expect(verdict?.ask && verdict.calm).toBeUndefined()
  })
})
