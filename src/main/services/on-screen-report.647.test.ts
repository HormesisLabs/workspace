import { describe, it, expect, vi, afterEach } from 'vitest'

// 647 (339 soak L, founder flags; tmp/next191/647-founder-mode-blocked-visible): the L pane, woken while the rig's window
// was hidden (occluded: no animation frame, so the renderer applied no tab change and mounted no terminal for the new
// session), stayed "on screen" for 240 s after its tab was switched away, so red memory could not park it. Nothing
// reported it visible: main read the spawn-time `visible: true` default as the human looking. On screen is now the
// renderer's word only (`onScreen` in pty-manager.ts), as the budget tier already read it.

vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: vi.fn(() => []) } }))
vi.mock('node-pty', () => ({
  spawn: () => ({ pid: 4242, write: vi.fn(), onData: vi.fn(), onExit: vi.fn(), resize: vi.fn(), kill: vi.fn() }),
}))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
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

const WINDOW = 7
const raw = (id: string) => (ptyManager as unknown as { sessions: Map<string, { visible: boolean }> }).sessions.get(id)!
const snapshotRow = (id: string) => ptyManager.getSuspensionSnapshot(Date.now()).find((r) => r.sessionId === id)!

describe('647 · on screen is what a renderer reported, never the spawn default', () => {
  const ids: string[] = []
  const spawn = () => { const id = ptyManager.create({ cwd: process.cwd(), kind: 'claude', autoCommand: 'claude' }); ids.push(id); return id }
  afterEach(async () => {
    ids.splice(0).forEach((id) => ptyManager.kill(id))
    await (ptyManager as unknown as { draftInbox: { failAll(r: string, g: number): Promise<void> } }).draftInbox.failAll('test over', 0)
  })

  it('a session no renderer has reported is off screen for the reapers (RED before 647: on screen)', () => {
    const id = spawn()
    expect(ptyManager.getSessionRuntime(id)!.visible).toBe(false) // GC `visible`, the archive recheck, monitors, shells
    expect(snapshotRow(id).visible).toBe(false) // suspension, slot holds, GC panes (agent-gc-host)
    // Output batching keeps its default: the pane the human just made gets the fast flush before its first report.
    expect(raw(id).visible).toBe(true)
  })

  it('the renderer\'s word decides: shown is on screen, hidden is not', () => {
    const id = spawn()
    ptyManager.setSessionVisible(id, true, WINDOW)
    expect(ptyManager.getSessionRuntime(id)!.visible).toBe(true)
    expect(snapshotRow(id).visible).toBe(true)
    ptyManager.setSessionVisible(id, false, WINDOW)
    expect(ptyManager.getSessionRuntime(id)!.visible).toBe(false)
    expect(snapshotRow(id).visible).toBe(false)
  })

  it('soak L\'s sequence: the old session was reported hidden; the session its wake made, never reported, is off screen', () => {
    // Before the human's Sleep the renderer had the pane and said hidden (it read "set aside: last-used-in-project").
    const before = spawn()
    ptyManager.setSessionVisible(before, false, WINDOW)
    expect(ptyManager.getSessionRuntime(before)!.visible).toBe(false)
    ptyManager.kill(before)
    // The wake (unarchive) is a new PTY. The hidden window applied no tab change, so no terminal mounted for it.
    const woken = spawn()
    expect(ptyManager.getSessionRuntime(woken)!.visible).toBe(false)
    expect(snapshotRow(woken).visible).toBe(false)
    // When the window shows again and the renderer mounts it on a hidden tab, it says hidden: still off screen.
    ptyManager.setSessionVisible(woken, false, WINDOW)
    expect(ptyManager.getSessionRuntime(woken)!.visible).toBe(false)
  })

  it('a closed window\'s reports are recounted, and count as reported (forgetOutputWindow)', () => {
    const id = spawn()
    ptyManager.setSessionVisible(id, true, WINDOW)
    ptyManager.forgetOutputWindow(WINDOW)
    expect(ptyManager.getSessionRuntime(id)!.visible).toBe(false)
  })
})
