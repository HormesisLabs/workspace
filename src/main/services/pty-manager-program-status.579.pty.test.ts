import { it, expect, vi } from 'vitest'
import { randomUUID } from 'crypto'
import { appendFileSync, existsSync, mkdtempSync, symlinkSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { hermeticEnv } from '../../shared/hermetic-env'

// 579: REAL claude in a real PTY, through PTYManager's own spawn and onData, with a stand-in for the renderer's xterm answering
// DA1 a moment late, as it does. Opt-in (skipped without a binary):
//   V579_BIN=<~/.local/share/claude/versions/2.1.x> V579_CWD=<a trusted dir> V579_CONFIG_DIR=<this account's CLAUDE_CONFIG_DIR> [V579_LOG=<file>]
// The account folder is used where it is, never copied. Hooks are off, so what `agents.list` shows here came from the report alone.
vi.mock('./login-env', () => ({ getCachedLoginEnv: () => ({ ...hermeticEnv(process.env), PS1: 'HW_FIXTURE_READY> ' }) }))
vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('./logger', () => ({ getLogger: () => ({ info() {}, warn() {}, error() {}, debug() {} }) }))
vi.mock('./toast', () => ({ pushToast() {} }))
vi.mock('./scrollback-journal', () => ({ appendScrollback() {}, readScrollback: async () => ({ data: '' }) }))
vi.mock('./terminal-theme', () => ({ getColorScheme: () => 'dark', colorfgbgFor: () => '15;0' }))
vi.mock('./tab-store', () => ({ tabStore: { findPaneBySessionId: () => undefined } }))
// HW appends --settings '{"theme":…}' and the last --settings wins; the probe's own carries the theme instead.
vi.mock('../../shared/claude', async (orig) => ({ ...(await orig<typeof import('../../shared/claude')>()), claudeThemeFlag: () => '' }))
import { ptyManager } from './pty-manager'
import { trackTempDir } from '../test-support/temp-dirs'
import { FEATURES } from '../../shared/feature-flags'

const bin = process.env.V579_BIN ?? ''
const cwd = process.env.V579_CWD ?? process.cwd()
const configDir = process.env.V579_CONFIG_DIR ?? ''
const logFile = process.env.V579_LOG
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const marker = `/private/tmp/hw579-e2e-marker-${randomUUID()}`

it.skipIf(!bin)(`579 real claude reports through PTYManager: ${bin}`, async () => {
  ;(FEATURES as { programStatus: boolean }).programStatus = true
  const t0 = Date.now()
  const log = (s: string) => { const l = `+${Date.now() - t0}ms ${s}`; if (logFile) appendFileSync(logFile, `${l}\n`) }
  const dir = trackTempDir(mkdtempSync(join(tmpdir(), 'hw-579-')))
  symlinkSync(bin, join(dir, 'claude')) // comm must read "claude" for the foreground gate
  const settings = JSON.stringify({ theme: 'dark', disableAllHooks: true })
  const id = ptyManager.create({ cwd, kind: 'claude', shell: '/bin/bash', fastShell: true, deferAutoCommand: true, cols: 120, rows: 40,
    autoCommand: `CLAUDE_CONFIG_DIR='${configDir}' '${join(dir, 'claude')}' --session-id ${randomUUID()} --model haiku --permission-mode default --strict-mcp-config --mcp-config '{"mcpServers":{}}' --settings '${settings}'` })
  const sess = ptyManager.getSession(id) as unknown as { pty: { onData(cb: (d: string) => void): { dispose(): void }; write(d: string): void } }

  let raw = ''
  let reply = -1
  let da1 = -1
  const realWrite = sess.pty.write.bind(sess.pty)
  sess.pty.write = (d: string) => { if (d.includes('7501')) { reply = Date.now() - t0; log(`WRITE ${JSON.stringify(d)}`) } return realWrite(d) }
  const tap = sess.pty.onData((d: string) => {
    raw = (raw + d).slice(-20000)
    // The renderer's xterm answers DA1 after an IPC hop. If this reached Claude first, it would call the protocol unsupported.
    if (d.includes('\x1b[c')) setTimeout(() => { da1 = Date.now() - t0; realWrite('\x1b[?1;2c') }, 20)
  })

  const seen: string[] = []
  const read = () => {
    const a = ptyManager.getAgentActivity().get(id)
    const line = `${a?.state} source=${a?.statusSource ?? '-'} reported=${a?.programStatus?.state ?? '-'}${a?.programStatus?.kind ? `/${a.programStatus.kind}` : ''} app=${a?.programStatus?.app ?? '-'}`
    if (seen[seen.length - 1] !== line) { seen.push(line); log(`STATE ${line}`) }
    return a
  }
  const until = async (what: string, pred: (a: ReturnType<typeof read>) => boolean, ms = 60_000) => {
    const end = Date.now() + ms
    while (Date.now() < end) { if (pred(read())) { log(`REACHED ${what}`); return } await sleep(50) }
    throw new Error(`never reached: ${what}; saw ${seen.join(' → ')}`)
  }
  const say = async (text: string) => {
    const h = ptyManager.queueInput(id, text)
    h.delivery.catch(() => {})
    const decided = await h.decided
    expect(decided.parked, `parked: ${decided.reason}`).toBeFalsy()
    await h.delivery
  }

  try {
    const shellDeadline = Date.now() + 15_000
    while (!raw.includes('HW_FIXTURE_READY> ') && Date.now() < shellDeadline) await sleep(50)
    ptyManager.triggerDeferredAutoCommand(id)

    await until('the first report', (a) => a?.statusSource === 'osc7501' && a.programStatus?.state === 'idle')
    expect(reply).toBeGreaterThan(-1)
    expect(da1 === -1 || reply <= da1, `reply at ${reply}, DA1 at ${da1}`).toBe(true)
    expect(ptyManager.getAgentActivity().get(id)?.programStatus?.app).toBe('claude-code')
    expect(ptyManager.getAgentActivity().get(id)?.lastHumanInputAt).toBeNull()

    await say('Reply with the single word OK. Do not use any tools.')
    await until('working', (a) => a?.state === 'working' && a.statusSource === 'osc7501')
    await until('done', (a) => a?.programStatus?.state === 'done' && a.state === 'idle')

    await say(`Use the Bash tool to run exactly this command and nothing else: touch ${marker}`)
    await until('blocked on a permission, with no hook', (a) => a?.state === 'blocked' && a.programStatus?.kind === 'permission')
    await sleep(1_500)
    ptyManager.write(id, '\x1b')
    await until('back at rest after Esc', (a) => a?.state === 'idle' && a.statusSource === 'osc7501')
    expect(existsSync(marker)).toBe(false)

    await say('/exit')
    await until('the report is gone once it exits', (a) => a?.statusSource === undefined, 30_000)
    log(`TIMELINE\n  ${seen.join('\n  ')}`)
  } finally {
    tap.dispose()
    ptyManager.kill(id)
  }
}, 240_000)
