import { afterEach, expect, it, vi } from 'vitest'
const io = vi.hoisted(() => ({ feeds: [] as Array<(s: string) => void>, writes: [] as string[], echo: false }))
vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('node-pty', () => ({ spawn: () => {
  let exit: (() => void) | undefined
  return { pid: 98765, write: (s: string) => { io.writes.push(s); if (io.echo && s.startsWith('\x1b[200~')) io.feeds.at(-1)?.(s.slice(6, -6).replace(/\n/g, '\r\n')) }, resize: () => {}, onData: (f: (s: string) => void) => io.feeds.push(f), onExit: (f: () => void) => { exit = f }, kill: () => exit?.() }
} }))
vi.mock('./logger', () => ({ getLogger: () => ({ info() {}, warn() {}, error() {}, debug() {} }) }))
vi.mock('./toast', () => ({ pushToast() {} }))
vi.mock('./scrollback-journal', () => ({ appendScrollback() {}, readScrollback: async () => ({ data: '' }) }))
vi.mock('./terminal-theme', () => ({ getColorScheme: () => 'dark', colorfgbgFor: () => '15;0' }))
vi.mock('./claude-discovery', () => ({ findAgentDescendantPid: async () => null, agentForegroundObservation: async () => ({ owned: true, takenAt: Date.now() }) }))
import { FEATURES } from '../../shared/feature-flags'
import { ptyManager } from './pty-manager'
const ids: string[] = []
afterEach(() => { for (const id of ids.splice(0)) ptyManager.kill(id); (FEATURES as { antigravity: boolean }).antigravity = false; io.writes.length = 0; io.echo = false; vi.useRealTimers() })
it('refuses creation when the public flag is off', () => {
  // 329: founder builds run this suite with the flag ON (founder-build.mjs), so the test sets the public value itself.
  (FEATURES as { antigravity: boolean }).antigravity = false
  expect(() => ptyManager.create({ cwd: process.cwd(), kind: 'antigravity', autoCommand: 'agy' })).toThrow(/disabled/)
})
it('launches agy without Claude settings and parks a human draft', async () => {
  (FEATURES as { antigravity: boolean }).antigravity = true
  const id = ptyManager.create({ cwd: process.cwd(), kind: 'antigravity', autoCommand: 'agy', deferAutoCommand: true })
  ids.push(id)
  ptyManager.triggerDeferredAutoCommand(id)
  io.feeds.at(-1)!('\x1b]133;A\x07')
  await vi.waitFor(() => expect(io.writes.join('')).toContain("agy --log-file"))
  expect(io.writes.join('')).not.toContain('--settings')
  expect(io.writes.join('')).toContain('--log-file')
  expect(ptyManager.getSession(id)!.antigravityLogPath).toMatch(/hw-agy-.*pane\.log$/)
  const s = ptyManager.getSession(id)!
  io.feeds.at(-1)!('\x1b[?2004hAntigravity\r\n> ')
  s.lastHumanKeyAt = Date.now(); s.draftLikely = true
  const before = io.writes.length
  const submit = ptyManager.queueInput(id, 'col\tcode\nlog \x1b[31mred\x1b[0m stop\x03 here')
  expect(await submit.decided).toMatchObject({ parked: true })
  expect(io.writes.length).toBe(before)
})
it('reports missing agy as gone', () => {
  (FEATURES as { antigravity: boolean }).antigravity = true
  const id = ptyManager.create({ cwd: process.cwd(), kind: 'antigravity', autoCommand: 'agy', deferAutoCommand: true })
  ids.push(id); ptyManager.triggerDeferredAutoCommand(id); io.feeds.at(-1)!('\x1b]133;A\x07')
  io.feeds.at(-1)!('zsh: command not found: agy\r\n')
  expect(ptyManager.getAgentStates()[id]).toBe('gone')
})

it('submits one bracketed paste only after agy owns an empty composer', async () => {
  ;(FEATURES as { antigravity: boolean }).antigravity = true
  const id = ptyManager.create({ cwd: process.cwd(), kind: 'antigravity', autoCommand: 'agy', deferAutoCommand: true })
  ids.push(id)
  ptyManager.triggerDeferredAutoCommand(id)
  io.feeds.at(-1)!('\x1b]133;A\x07')
  await new Promise(r => setTimeout(r, 500))
  io.feeds.at(-1)!('\x1b[2J\x1b[H\x1b[?2004hAntigravity fixture\r\n> ')
  await new Promise(r => setTimeout(r, 1200))
  await ptyManager.getSession(id)!.screen!.read()
  expect((ptyManager as any).inboxQuickHold(id)).toMatchObject({ hold: false })
  io.echo = true
  io.writes.length = 0
  const submit = ptyManager.queueInput(id, 'hello agy\nsecond line')
  expect(await submit.delivery).toMatchObject({ typed: true, submitted: true })
  expect(io.writes).toEqual(['\x1b[200~hello agy\nsecond line\x1b[201~', '\r'])
}, 10000)

it('routes the observed agy trust dialog to Needs-you without typing an answer', async () => {
  ;(FEATURES as { antigravity: boolean }).antigravity = true
  const id = ptyManager.create({cwd:process.cwd(),kind:'antigravity',autoCommand:'agy',deferAutoCommand:true}); ids.push(id)
  ptyManager.triggerDeferredAutoCommand(id); io.feeds.at(-1)!('\x1b]133;A\x07')
  const listener = vi.fn(); ptyManager.setDialogListener(listener)
  io.feeds.at(-1)!('Do you trust the contents of this project?\nAntigravity CLI requires permission to read, edit, and execute files here.\n> Yes, I trust this folder\n No, exit\n ↑/↓ Navigate · enter Confirm')
  expect(listener).toHaveBeenCalledWith(expect.objectContaining({id,opened:expect.objectContaining({kind:'trust'})}))
  expect(ptyManager.getAgentStates()[id]).toBe('blocked')
  ptyManager.setDialogListener(null)
})
