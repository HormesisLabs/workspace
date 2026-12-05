/** 470: resumed PTY admission at 60/60, using the existing 308 fake-node-pty harness. */
import { visibleAgentStatus } from '../../shared/agent-visible-status'
import { it, expect, vi, afterEach, beforeEach } from 'vitest'
vi.mock('./claude-screen', async (orig) => ({ ...(await orig<typeof import('./claude-screen')>()), screenBlock: () => ({ block: null, composer: '' }), composerShowsBrief: () => ({ ok: true, composer: '' }) }))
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
const ptyInstances = (nodePty as unknown as { __ptyInstances: Array<{ write: ReturnType<typeof vi.fn> }> }).__ptyInstances
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('./toast', () => ({ pushToast: () => {} }))
vi.mock('./scrollback-journal', () => ({ appendScrollback: () => {}, readScrollback: () => Promise.resolve({ data: '' }) }))
vi.mock('./terminal-theme', () => ({ getColorScheme: () => 'dark', colorfgbgFor: () => '15;0' }))
vi.mock('./claude-discovery', () => {
  const agentOwnsForeground = vi.fn(async () => false)
  return {
    agentResidencyObservation: vi.fn(async () => ({ state: 'unknown', takenAt: Date.now(), shellForeground: false })),
    findClaudeDescendantPid: vi.fn(async () => null),
    findAgentDescendantPid: vi.fn(async () => null),
    agentOwnsForeground,
    agentForegroundObservation: vi.fn(async () => ({ owned: false, takenAt: Date.now() })),
  }
})
vi.mock('../../shared/claude', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../shared/claude')>()),
  claudeEnvPrefix: () => '', claudeThemeFlag: () => '', claudeSpawnPromptFlag: () => '',
}))

import { ptyManager } from './pty-manager'

const shown = (id: string) => visibleAgentStatus(ptyManager.getAgentStates()[id] ?? 'gone', false, ptyManager.getSession(id), undefined, Date.now())
/** How many PTYs created since `first` were typed `tag` (= that agent was launched). */
let first = 0
const launched = (tag: string) => ptyInstances.slice(first).filter(p => p.write.mock.calls.some(c => String(c[0]).includes(tag))).length
const ids: string[] = []
const live = (tag: string) => { const id = ptyManager.create({ cwd: process.cwd(), kind: 'claude', autoCommand: `claude --resume ${tag}` }); ids.push(id); return id }
const budgetOf = async (n: number) => {
  const settings = await import('./settings')
  vi.spyOn(settings, 'getPerformancePrefsSync').mockReturnValue({ liveAgentBudget: n, idleSuspendMinutes: 0, scrollbackMB: 16 })
}

beforeEach(() => { first = ptyInstances.length; vi.useFakeTimers() })
afterEach(() => {
  ptyManager.setAgentBudgetReclaimer(null)
  ids.splice(0).forEach(id => ptyManager.kill(id))
  vi.useRealTimers(); vi.restoreAllMocks()
})


it('470: a resumed replacement at 60/60 queues, remains listed, and starts when capacity frees', async () => {
  await budgetOf(60)
  const incumbents = Array.from({ length: 60 }, (_, i) => live(`incumbent-470-${i}`))
  ptyManager.setAgentBudgetReclaimer(vi.fn(async () => {}))
  const replacement = ptyManager.create({ cwd: process.cwd(), kind: 'claude', autoCommand: 'claude --resume conversation-470', deferAutoCommand: true })
  ids.push(replacement)
  ptyManager.triggerDeferredAutoCommand(replacement)
  expect(shown(replacement)).toEqual({ state: 'queued', availability: 'launch-deferred', budget: { live: 60, budget: 60, position: 1, priority: 'fifo', level: 'background' } })
  expect(ptyManager.listSessions().some(s => s.id === replacement)).toBe(true)
  expect(launched('conversation-470')).toBe(0)
  ptyManager.kill(ids.splice(ids.indexOf(incumbents[0]), 1)[0])
  await vi.advanceTimersByTimeAsync(4000)
  expect(ptyManager.budgetHold(replacement)).toBeNull()
  expect(launched('conversation-470')).toBe(1)
  expect(ptyManager.listSessions().some(s => s.id === replacement)).toBe(true)
  expect(shown(replacement).availability).not.toBe('launch-deferred')
})
