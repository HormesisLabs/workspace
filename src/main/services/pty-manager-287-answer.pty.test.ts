import { it, expect, vi } from 'vitest'
import { randomUUID } from 'crypto'
import { existsSync, mkdtempSync, rmSync, symlinkSync, appendFileSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { hermeticEnv } from '../../shared/hermetic-env'

// 287 r2 (N1, PM ruling), REAL claude in a real PTY — opt-in: V287_BIN=<claude binary> (e.g. ~/.local/share/claude/
// versions/2.1.286). A Bash permission prompt is up and a message parks behind it; the human answers the prompt in the
// pane (V287_KEY: `esc` denies, `3` picks "No"). V287_CWD: a folder Claude already trusts. The message must then be delivered within 10 s — one paste, one Enter,
// that Enter only after the prompt is gone — and the command never runs (the marker stays absent).
// Isolated from the live app (LANE-RULES 282): --settings <empty file> --setting-sources project,local, and the runner
// unsets HORMESIS_API_PORT / HORMESIS_API_KEY_PATH / HORMESIS_PANE_ID (asserted below).
vi.mock('./login-env', () => ({ getCachedLoginEnv: () => ({ ...hermeticEnv(process.env), PS1: 'HW_FIXTURE_READY> ' }) }))
vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('./logger', () => ({ getLogger: () => ({ info(m: string) { if (process.env.V287_LOG) appendFileSync(process.env.V287_LOG, `  [pty] ${m}\n`) }, warn() {}, error() {}, debug() {} }) }))
vi.mock('./toast', () => ({ pushToast() {} }))
vi.mock('./scrollback-journal', () => ({ appendScrollback() {}, readScrollback: async () => ({ data: '' }) }))
vi.mock('./terminal-theme', () => ({ getColorScheme: () => 'dark', colorfgbgFor: () => '15;0' }))
vi.mock('./tab-store', () => ({ tabStore: { findPaneBySessionId: () => undefined } }))
import { ptyManager } from './pty-manager'
import { PaneScreen, promptOnScreen } from './claude-screen'

const bin = process.env.V287_BIN ?? ''
const cwd = process.env.V287_CWD ?? process.cwd() // a folder Claude already trusts (no trust screen)
const key = process.env.V287_KEY === '3' ? '3' : '\x1b'
const logFile = process.env.V287_LOG
const cols = 120
const rows = 40
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

it.skipIf(!bin)(`287 r2 N1: answering a real Bash prompt (${key === '3' ? '3 = No' : 'Esc'}) delivers the parked message within 10 s`, async () => {
  const t0 = Date.now()
  const log = (s: string) => { const l = `+${Date.now() - t0}ms ${s}`; console.log(l); if (logFile) appendFileSync(logFile, l + '\n') }
  expect(process.env.HORMESIS_API_PORT).toBeUndefined()
  expect(process.env.HORMESIS_API_KEY_PATH).toBeUndefined()
  expect(process.env.HORMESIS_PANE_ID).toBeUndefined()
  const dir = mkdtempSync(join(tmpdir(), 'hw-287-n1-'))
  symlinkSync(bin, join(dir, 'claude'))
  writeFileSync(join(dir, 'harness-settings.json'), JSON.stringify({}))
  const iso = ` --settings '${join(dir, 'harness-settings.json')}' --setting-sources project,local`
  const marker = join(dir, `marker-${randomUUID()}.txt`)
  const id = ptyManager.create({ cwd, kind: 'claude', shell: '/bin/bash', fastShell: true, deferAutoCommand: true, cols, rows,
    autoCommand: `'${join(dir, 'claude')}' --session-id ${randomUUID()} --model haiku${iso}` })
  log(`bin=${bin} key=${JSON.stringify(key)} isolation:${iso}`)
  const sess = ptyManager.getSession(id) as unknown as { pty: { onData(cb: (d: string) => void): { dispose(): void }; write(d: string): void } }
  const mirror = new PaneScreen(cols, rows)
  let raw = ''
  const tap = sess.pty.onData((d) => { mirror.feed(d); raw = (raw + d).slice(-20_000) })
  const writes: Array<{ at: number; data: string; promptUp: boolean }> = []
  const realWrite = sess.pty.write.bind(sess.pty)
  sess.pty.write = (d: string) => {
    const up = promptOnScreen(mirror.readNow()) != null
    writes.push({ at: Date.now(), data: d, promptUp: up })
    log(`WRITE ${d === '\r' ? 'ENTER' : JSON.stringify(d.slice(0, 60))} promptOnScreen=${up}`)
    return realWrite(d)
  }
  const enters = () => writes.filter((w) => w.data === '\r').length
  const pastes = () => writes.filter((w) => w.data.includes('\x1b[200~')).length
  const waitFor = async (pred: () => boolean, ms: number) => { const d = Date.now() + ms; while (!pred() && Date.now() < d) await sleep(100); return pred() }
  try {
    await waitFor(() => raw.includes('HW_FIXTURE_READY> '), 15_000)
    ptyManager.triggerDeferredAutoCommand(id)
    const ask = ptyManager.queueInput(id, `Run exactly this shell command with the Bash tool: touch ${marker} . Do nothing else.`)
    expect(await ask.delivery).toMatchObject({ typed: true, submitted: true })
    const up = await waitFor(() => promptOnScreen(mirror.readNow()) != null, 90_000)
    log(`prompt up=${up}: ${JSON.stringify(promptOnScreen(mirror.readNow()))}`)
    expect(up).toBe(true)
    await sleep(1_500)
    const handle = ptyManager.queueInput(id, 'Reply with the single word parked. Do not use any tools.')
    handle.delivery.catch(() => {})
    expect(await handle.decided).toMatchObject({ parked: true, reason: expect.stringMatching(/showing a prompt/) })
    log(`parked: ${JSON.stringify(ptyManager.getInboxItems(id)[0]?.prompt)}`)
    const [e0, p0] = [enters(), pastes()]
    // The human answers the prompt in the pane (the renderer's key funnel).
    const answeredAt = Date.now()
    ptyManager.write(id, key)
    const delivered = await waitFor(() => enters() > e0 && pastes() > p0, 10_000)
    const tookMs = Date.now() - answeredAt
    log(`delivered=${delivered} after ${tookMs} ms; enters +${enters() - e0}, pastes +${pastes() - p0}; inbox=${JSON.stringify(ptyManager.getInboxSnapshot()[id] ?? null)}`)
    expect(delivered).toBe(true)
    expect(tookMs).toBeLessThanOrEqual(10_000)
    expect(await handle.delivery).toMatchObject({ typed: true, submitted: true })
    expect(pastes() - p0).toBe(1)
    expect(enters() - e0).toBe(1)
    // That Enter (and every write after the answer) went in with no prompt on screen.
    expect(writes.filter((w) => w.at >= answeredAt && w.data !== key).every((w) => !w.promptUp)).toBe(true)
    await waitFor(() => /⏺\s*parked/i.test(mirror.readNow().lines.join('\n')), 60_000)
    log(`answered parked=${/⏺\s*parked/i.test(mirror.readNow().lines.join('\n'))}`)
    expect(existsSync(marker)).toBe(false)
  } finally {
    tap.dispose()
    mirror.dispose()
    ptyManager.kill(id)
    rmSync(dir, { recursive: true, force: true })
  }
}, 240_000)
