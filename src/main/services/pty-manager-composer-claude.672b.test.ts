import { it, expect, vi, beforeEach, afterEach, describe } from 'vitest'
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
  findClaudeDescendantPid: vi.fn(async () => null),
  findAgentDescendantPid: vi.fn(async () => null),
  agentResidencyObservation: vi.fn(async () => ({ state: 'present', shellForeground: false, takenAt: Date.now() })),
  agentOwnsForeground: vi.fn(async () => true),
  agentForegroundObservation: vi.fn(async () => ({ owned: true, takenAt: Date.now() })),
}))
vi.mock('../../shared/claude', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../shared/claude')>()),
  claudeEnvPrefix: () => '', claudeThemeFlag: () => '', claudeSpawnPromptFlag: () => '',
}))
import { ptyManager } from './pty-manager'

/**
 * 672b, Claude side (founder, 20 Nov: "we're showing send my draft then redeliver when i haven't actually written
 * anything"). Claude 2.1.329 draws its own FAINT text in an empty composer (measured, tmp/next191/672-false-draft-and-
 * messaging-standard/probe/run2): `Try "…"` after Backspace/Esc/clearing, `Press up to edit queued messages` after an
 * Enter while it works. The composer state machine reads that as empty — but only from a redraw AFTER the human's key.
 */
const internal = ptyManager as any
const ids: string[] = []
const RULE = '─'.repeat(60)
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-11-25T07:00:00Z')) })
afterEach(async () => {
  ids.splice(0).forEach(id => ptyManager.kill(id)); await internal.draftInbox.failAll('test over', 0)
  vi.useRealTimers(); vi.clearAllMocks()
})

function claudePane() {
  const id = ptyManager.create({ cwd: process.cwd(), kind: 'claude' }); ids.push(id)
  const pty = ptyInstances.at(-1)!
  const out = (s: string) => pty.onData.mock.calls[0][0](s)
  out('\x1b[?2004h')
  /** Claude's composer box: `❯ ` and its content (faint when `faint`), the cursor after typed text or at column 2
   *  (`cursorCol` puts it elsewhere: a screen the reader cannot call empty). */
  const draw = (content: string, opts: { faint?: boolean; working?: boolean; cursorCol?: number } = {}) => out(
    `\x1b[2J\x1b[1;1H⏺ an earlier reply${opts.working ? '\x1b[8;1H✻ Pondering… (esc to interrupt)' : ''}`
    + `\x1b[10;1H${RULE}\x1b[11;1H❯ ${opts.faint ? `\x1b[2m${content}\x1b[22m` : content}\x1b[12;1H${RULE}`
    + `\x1b[13;1H  ? for shortcuts\x1b[11;${(opts.cursorCol ?? (opts.faint ? 2 : 2 + content.length)) + 1}H`)
  const writes = () => pty.write.mock.calls.map(c => String(c[0]))
  const typed = (text: string) => writes().filter(w => w.includes(text)).length
  return { id, draw, typed, chip: () => ptyManager.getInboxSnapshot()[id] }
}

describe('672b · Claude: its own faint text is an empty composer, its human text never is', () => {
  it('RED on 2162485e: typed, deleted, Claude draws its faint `Try` placeholder: delivered at once, nothing asked', async () => {
    const p = claudePane()
    p.draw('Try "refactor the inbox"', { faint: true })
    ptyManager.write(p.id, 'x'); p.draw('x'); await vi.advanceTimersByTimeAsync(50)
    ptyManager.write(p.id, '\x7f'); p.draw('Try "refactor the inbox"', { faint: true }); await vi.advanceTimersByTimeAsync(50)
    ptyManager.queueInput(p.id, 'CLAUDE-1')
    await vi.advanceTimersByTimeAsync(200)
    expect(!!p.chip()?.draft).toBe(false)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(p.typed('CLAUDE-1')).toBe(1)
  })

  it('RED on 2162485e: Enter while Claude works queues the line; its faint `Press up to edit queued messages` is no draft', async () => {
    const p = claudePane()
    p.draw('', { working: true })
    ptyManager.write(p.id, 'and also check the docs'); p.draw('and also check the docs', { working: true }); await vi.advanceTimersByTimeAsync(50)
    ptyManager.write(p.id, '\r'); p.draw('Press up to edit queued messages', { faint: true, working: true }); await vi.advanceTimersByTimeAsync(50)
    ptyManager.queueInput(p.id, 'CLAUDE-2')
    await vi.advanceTimersByTimeAsync(5_000)
    expect(!!p.chip()?.draft).toBe(false)
  })

  it('text the human typed, drawn: a draft; Deliver now types nothing beside it', async () => {
    const p = claudePane()
    p.draw('Try "x"', { faint: true })
    ptyManager.write(p.id, 'half a thought'); p.draw('half a thought'); await vi.advanceTimersByTimeAsync(50)
    ptyManager.queueInput(p.id, 'CLAUDE-3')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(p.chip()).toMatchObject({ draft: true })
    const click = ptyManager.deliverInboxChecked(p.id)
    await vi.advanceTimersByTimeAsync(3_000)
    expect((await click).outcome).toBe('held')
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(p.typed('CLAUDE-3')).toBe(0)
  })

  it('Workspace\'s own typing into a touched composer (a click after Esc): its echo is never read as the human\'s draft', async () => {
    const p = claudePane()
    // r4: Claude's empty composer, readable (a touched, unreadable one is never written into). Esc proves nothing typed;
    // the click comes within the settle window, so the composer is still "touched" (noText) when Workspace types.
    p.draw('Try "x"', { faint: true }); await vi.advanceTimersByTimeAsync(50)
    ptyManager.write(p.id, '\x1b') // touched: no text can have come from it
    await vi.advanceTimersByTimeAsync(100)
    ptyManager.queueInput(p.id, 'CLAUDE-5A')
    ptyManager.queueInput(p.id, 'CLAUDE-5B')
    await vi.advanceTimersByTimeAsync(100)
    expect(internal.sessions.get(p.id).composer.phase).toBe('noText')
    const click = ptyManager.deliverInboxChecked(p.id)
    for (let i = 0; i < 200 && p.typed('CLAUDE-5A') === 0; i++) await vi.advanceTimersByTimeAsync(50)
    expect(p.typed('CLAUDE-5A')).toBe(1)
    p.draw('CLAUDE-5A') // the echo of Workspace's own paste, before its Enter
    await vi.advanceTimersByTimeAsync(10)
    expect(internal.sessions.get(p.id).composer.hold()).not.toBe('draft')
    await vi.advanceTimersByTimeAsync(3_000); await click
  })

  it('text typed with no echo yet (the old placeholder still on screen): a draft, for good', async () => {
    const p = claudePane()
    p.draw('Try "x"', { faint: true }); await vi.advanceTimersByTimeAsync(50)
    ptyManager.write(p.id, 'typed while Claude is busy')
    ptyManager.queueInput(p.id, 'CLAUDE-4')
    await vi.advanceTimersByTimeAsync(30 * 60_000)
    expect({ draft: !!p.chip()?.draft, typed: p.typed('CLAUDE-4') }).toEqual({ draft: true, typed: 0 })
  })
})
