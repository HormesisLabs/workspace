import { it, expect, vi } from 'vitest'
import { randomUUID } from 'crypto'
import { mkdtempSync, rmSync, symlinkSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { hermeticEnv } from '../../shared/hermetic-env'

// 278 against the REAL `claude` binary: real PTY, real foreground census, real
// TUI. Its first brief lands; after that turn, Claude (usually) re-asserts its
// terminal modes 1–2 ms after a paste, and that brief is the one release253–255
// left unsent as "the pane went away".
//
// Opt-in, because it signs in and spends three short Haiku turns:
//   HW_REAL_CLAUDE_BINS=~/.local/share/claude/versions/2.1.286,~/.local/share/claude/versions/2.1.285
//   HW_REAL_CLAUDE_CWD=<a folder Claude already trusts> (an untrusted one stops at the trust dialog)
vi.mock('./login-env', () => ({ getCachedLoginEnv: () => ({ ...hermeticEnv(process.env), PS1: 'HW_FIXTURE_READY> ' }) }))
vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('./logger', () => ({ getLogger: () => ({ info() {}, warn() {}, error() {}, debug() {} }) }))
vi.mock('./toast', () => ({ pushToast() {} }))
vi.mock('./scrollback-journal', () => ({ appendScrollback() {}, readScrollback: async () => ({ data: '' }) }))
vi.mock('./terminal-theme', () => ({ getColorScheme: () => 'dark', colorfgbgFor: () => '15;0' }))
vi.mock('./tab-store', () => ({ tabStore: { findPaneBySessionId: () => undefined } }))
import { ptyManager } from './pty-manager'

const bins = (process.env.HW_REAL_CLAUDE_BINS ?? '').split(',').map((b) => b.trim()).filter(Boolean)
const cwd = process.env.HW_REAL_CLAUDE_CWD ?? process.cwd()
const supported = (process.platform === 'darwin' || process.platform === 'linux') && bins.length > 0
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

it.skipIf(!supported).each(supported ? bins : ['(unset)'])('real claude %s: the briefs after its first turn are submitted', async (bin) => {
  // HW panes run `claude`; the foreground census matches that name, and a versioned
  // binary's own name (2.1.286) would never read as the agent. Same binary, its pane name.
  const linkDir = mkdtempSync(join(tmpdir(), 'hw-278-'))
  symlinkSync(bin, join(linkDir, 'claude'))
  const id = ptyManager.create({ cwd, kind: 'claude', shell: '/bin/bash', fastShell: true, deferAutoCommand: true,
    autoCommand: `'${join(linkDir, 'claude')}' --session-id ${randomUUID()} --model haiku --permission-mode auto` })
  const output: string[] = []
  let lastOutputAt = Date.now()
  const tap = (ptyManager.getSession(id) as any).pty.onData((data: string) => { output.push(data); lastOutputAt = Date.now() })
  try {
    const shellDeadline = Date.now() + 15_000
    while (!output.join('').includes('HW_FIXTURE_READY> ') && Date.now() < shellDeadline) await sleep(50)
    expect(output.join('')).toContain('HW_FIXTURE_READY> ')
    ptyManager.triggerDeferredAutoCommand(id)

    const first = await ptyManager.queueInput(id, 'Reply with the single word ok. Do not use any tools.').delivery
    expect(first).toMatchObject({ typed: true, submitted: true })
    // Let the turn finish: the spinner stops and the TUI goes quiet.
    await sleep(3_000)
    const turnDeadline = Date.now() + 60_000
    while (Date.now() - lastOutputAt < 3_000 && Date.now() < turnDeadline) await sleep(100)

    let reasserted = 0
    for (const word of ['two', 'three']) {
      const before = output.join('').split('\x1b[?2004h').length
      const next = await ptyManager.queueInput(id, `Reply with the single word ${word}. Do not use any tools.`).delivery
      if (output.join('').split('\x1b[?2004h').length > before) reasserted++
      expect(next).toMatchObject({ typed: true, submitted: true })
      await sleep(3_000)
      const nextDeadline = Date.now() + 60_000
      while (Date.now() - lastOutputAt < 3_000 && Date.now() < nextDeadline) await sleep(100)
    }
    // The condition this test exists for: Claude re-asserted on a follow-up paste (it
    // usually does; measured 7 of 8) — without one, the test proved nothing.
    expect(reasserted).toBeGreaterThan(0)
  } finally {
    tap.dispose()
    ptyManager.kill(id)
    rmSync(linkDir, { recursive: true, force: true })
  }
}, 240_000)
