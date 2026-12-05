/**
 * 720 (founder, 28 Nov: "I'm trying to move BirdBite lead and getting failed to move conversation"). Measured on his
 * founder.344: a usage stop at 16:40:16, "Move when idle" queued 18 s later and never run; the pane was then restarted
 * onto Claude's limit menu. A pane stopped at its limit must be movable, unless its composer may hold a human draft.
 *
 * Driven through the real PTYManager (fake node-pty), the 640 harness.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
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
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('./toast', () => ({ pushToast: () => {} }))
vi.mock('./scrollback-journal', () => ({ appendScrollback: () => {}, readScrollback: () => Promise.resolve({ data: '' }) }))
vi.mock('./terminal-theme', () => ({ getColorScheme: () => 'dark', colorfgbgFor: () => '15;0' }))
vi.mock('./claude-discovery', () => ({
  agentResidencyObservation: vi.fn(async () => ({ state: 'unknown', takenAt: Date.now(), shellForeground: false })),
  findClaudeDescendantPid: vi.fn(async () => null),
  findAgentDescendantPid: vi.fn(async () => null),
  agentOwnsForeground: vi.fn(async () => false),
  agentForegroundObservation: vi.fn(async () => ({ owned: false, takenAt: Date.now() })),
}))
vi.mock('../../shared/claude', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../shared/claude')>()),
  claudeEnvPrefix: () => '', claudeThemeFlag: () => '', claudeSpawnPromptFlag: () => '',
}))

import { ptyManager } from './pty-manager'
import { switchRefusal } from './accounts/switch'
import { FEATURES } from '../../shared/feature-flags'

const report = (body: string) => `\x1b]7501;${body}\x07`
const QUERY = '\x1b]7501;?\x07'
const RULE = '─'.repeat(60)
/** Claude's menu at the limit, the rows read from the founder's pane (it replaces the composer). */
const MENU = '\x1b[2J\x1b[H' + [
  "  ⎿  You've hit your weekly limit · resets Dec 1 at 9pm (Europe/Bucharest)", '', RULE, ' What do you want to do?', '',
  ' ❯ 1. Stop and wait for limit to reset', '   2. Wait here, then continue automatically at Dec 1 at 9pm', '   3. Switch to usage credits', '', ' Enter to confirm · Esc to cancel',
].join('\r\n')
/** The composer holding `text` as ink, cursor after it. */
const composer = (text: string) => `\x1b[2J\x1b[H${RULE}\r\n❯ ${text}\r\n${RULE}\x1b[2;${3 + text.length}H`

const ids: string[] = []
function live(tag: string): { id: string; out: (d: string) => void } {
  const at = ptyInstances.length
  const id = ptyManager.create({ cwd: process.cwd(), kind: 'claude', autoCommand: `claude --resume ${tag}` })
  ids.push(id)
  return { id, out: ptyInstances[at].onData.mock.calls[0][0] as (d: string) => void }
}
const settle = () => vi.advanceTimersByTimeAsync(2_000)
const blockedReport = (p: { out: (d: string) => void }) => { p.out(QUERY); p.out(report('state=blocked:app=claude-code')) }

beforeEach(() => { vi.useFakeTimers(); (FEATURES as { programStatus: boolean }).programStatus = true })
afterEach(async () => {
  ;(FEATURES as { programStatus: boolean }).programStatus = false
  ids.splice(0).forEach((id) => ptyManager.kill(id))
  await (ptyManager as unknown as { draftInbox: { failAll(r: string, g: number): Promise<void> } }).draftInbox.failAll('test over', 0)
  vi.useRealTimers(); vi.restoreAllMocks()
})

describe('720: a pane stopped at its usage limit can be moved', () => {
  it('restarted onto the limit menu (the transcript stop is older than the run): the menu itself is the evidence', async () => {
    const p = live('menu-720')
    await settle()
    blockedReport(p)
    p.out(MENU)
    await settle()
    ptyManager.setCapacityStop(p.id, { kind: 'usage', at: Date.now() - 60 * 60_000 })
    const move = ptyManager.getMoveSnapshot(p.id)!
    expect(move).toMatchObject({ state: 'idle', draft: false, capacityStop: { kind: 'usage' } })
    expect(switchRefusal(move, false)).toBeNull()
  })

  it('arrows and Esc on the limit menu are no draft: the composer is still proven empty', async () => {
    const p = live('arrows-720')
    await settle()
    ptyManager.write(p.id, 'carry on')
    ptyManager.write(p.id, '\r')
    blockedReport(p)
    p.out(MENU)
    await settle()
    ptyManager.setCapacityStop(p.id, { kind: 'usage', at: Date.now() })
    ptyManager.write(p.id, '\x1b[B')
    ptyManager.write(p.id, '\x1b[A')
    ptyManager.write(p.id, '\x1b')
    expect(ptyManager.getMoveSnapshot(p.id)).toMatchObject({ state: 'idle', draft: false })
  })

  it('a real draft is never moved over: typed and not sent', async () => {
    const p = live('draft-720')
    await settle()
    blockedReport(p)
    ptyManager.setCapacityStop(p.id, { kind: 'usage', at: Date.now() })
    ptyManager.write(p.id, 'half a sentence')
    expect(switchRefusal(ptyManager.getMoveSnapshot(p.id), false)?.code).toBe('draft')
  })

  it('a recalled line is not proof of empty', async () => {
    const p = live('recall-720')
    await settle()
    blockedReport(p)
    ptyManager.setCapacityStop(p.id, { kind: 'usage', at: Date.now() })
    ptyManager.write(p.id, '\x1b[A')
    ptyManager.write(p.id, '\x15') // the old exemption: the login line tracker read this as an empty line
    expect(ptyManager.getMoveSnapshot(p.id)?.draft).toBe(true)
  })

  it('text visible in the composer vetoes, whatever the keys said', async () => {
    const p = live('ink-720')
    await settle()
    blockedReport(p)
    ptyManager.setCapacityStop(p.id, { kind: 'usage', at: Date.now() })
    p.out(composer('left in the box'))
    await settle()
    expect(ptyManager.getMoveSnapshot(p.id)?.draft).toBe(true)
  })

  it("the menu's words in a reply above a composer are not the menu; a permission prompt stays blocked", async () => {
    const p = live('prose-720')
    await settle()
    blockedReport(p)
    p.out(`\x1b[2J\x1b[H What do you want to do?\r\n 1. Stop and wait for limit to reset\r\n${RULE}\r\n❯ \r\n${RULE}\x1b[4;3H`)
    await settle()
    expect(ptyManager.getMoveSnapshot(p.id)?.capacityStop).toBeUndefined()
    expect(switchRefusal(ptyManager.getMoveSnapshot(p.id), false)?.code).toBe('turn')
  })
})
