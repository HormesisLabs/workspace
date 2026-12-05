import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest'

/**
 * 277, REAL PTY: a real `claude` (2.1.286+) bridged into the REAL pty-manager, with Workspace's REAL hook script and
 * the REAL hook set (applyWorkspaceHooks) passed by --settings, against a local copy of the hook routes. Skipped unless
 * HW_PTY_E2E=1 (it spends real model turns: haiku by default, HW_PTY_E2E_MODEL to change).
 *
 * Isolated from the live app (LANE-RULES): the hooks report to THIS test's server (HORMESIS_API_PORT/KEY_PATH are the
 * test's), user settings are not loaded (--setting-sources project,local), every HORMESIS_* / CLAUDE_CODE_* of the
 * parent is dropped. Claude runs in HW_PTY_E2E_CWD (a folder Claude already trusts: a trust dialog aborts the run).
 *
 * What it proves, with the pane's bytes recorded: an idle agent is woken and a busy one served at its hooks with NOT
 * ONE byte typed by Workspace; a human's draft survives a wake; a human Enter racing a wake loses nothing; a poll's
 * hold runs out and re-polls; a permission prompt or an AskUserQuestion on screen is never answered or typed into.
 * r2: a nested `claude -p` the agent runs (it inherits the pane id and runs every hook) never takes the pane's messages
 * or its wake poll; a forged poll for the pane is refused without evicting the real one; a wake with no receipt is
 * never typed; a Deliver now into a busy turn arrives (queued by Claude) and shows its ✉ line in that turn.
 * HW_PTY_E2E_CLAUDE: the exact claude binary (default: `claude` on PATH).
 */

const E2E = process.env.HW_PTY_E2E === '1'
const MODEL = process.env.HW_PTY_E2E_MODEL || 'haiku'
const CWD = process.env.HW_PTY_E2E_CWD || process.cwd()
const BIN = process.env.HW_PTY_E2E_CLAUDE || 'claude'

type Bridge = { writes: string[]; screen: () => Promise<string>; exited: boolean; kill: () => void; output: () => string }
const bridges: Bridge[] = []
let claudeArgs: () => string[] = () => []
let routeEnv: Record<string, string> = {}

vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: vi.fn(() => []) }, app: { getPath: () => '/tmp' } }))
vi.mock('node-pty', async (orig) => {
  const real = await orig<typeof import('node-pty')>()
  const { Terminal } = await import('@xterm/headless')
  return {
    ...real,
    // pty-manager asks for a shell; the bridge starts claude itself, with the pane's own HORMESIS_PANE_ID.
    spawn: (_file: string, _args: string[], opts: { cols: number; rows: number; env: Record<string, string> }) => {
      const env: Record<string, string> = {}
      for (const [k, v] of Object.entries(process.env)) {
        if (v === undefined || k.startsWith('HORMESIS_') || k === 'CLAUDECODE' || k === 'CLAUDE_PID' || (k.startsWith('CLAUDE_CODE_') && k !== 'CLAUDE_CODE_SCROLL_SPEED')) continue
        env[k] = v
      }
      Object.assign(env, routeEnv, { HORMESIS_PANE_ID: opts.env.HORMESIS_PANE_ID })
      // The Claude account to run on, only when the run names one explicitly (the global setup strips the inherited one).
      if (process.env.HW_PTY_E2E_CLAUDE_CONFIG_DIR) env.CLAUDE_CONFIG_DIR = process.env.HW_PTY_E2E_CLAUDE_CONFIG_DIR
      const p = real.spawn(BIN, claudeArgs(), { name: 'xterm-256color', cols: opts.cols || 120, rows: opts.rows || 40, cwd: CWD, env })
      const term = new Terminal({ cols: opts.cols || 120, rows: opts.rows || 40, allowProposedApi: true })
      let out = ''
      p.onData((d) => { term.write(d); if (out.length < 4_000_000) out += d })
      const b: Bridge = {
        writes: [],
        exited: false,
        kill: () => { try { p.kill() } catch { /* gone */ } },
        output: () => out,
        screen: () => new Promise((r) => term.write('', () => {
          const buf = term.buffer.active
          const lines: string[] = []
          for (let y = 0; y < term.rows; y++) lines.push(buf.getLine(buf.viewportY + y)?.translateToString(true) ?? '')
          r(lines.join('\n'))
        })),
      }
      p.onExit(() => { b.exited = true })
      bridges.push(b)
      return {
        get pid() { return p.pid },
        write: (d: string) => { b.writes.push(d); p.write(d) },
        onData: (cb: (d: string) => void) => p.onData(cb),
        onExit: (cb: (e: { exitCode: number; signal?: number }) => void) => p.onExit(cb),
        resize: (c: number, r: number) => { try { p.resize(c, r); term.resize(c, r) } catch { /* gone */ } },
        kill: (sig?: string) => { try { p.kill(sig) } catch { /* gone */ } },
      }
    },
  }
})
vi.mock('./logger', () => ({ getLogger: () => ({ info: (m: string) => { if (process.env.HW_PTY_E2E_LOG) console.log(m) }, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('./toast', () => ({ pushToast: () => {} }))
vi.mock('./scrollback-journal', () => ({ appendScrollback: () => {}, readScrollback: () => Promise.resolve({ data: '' }) }))
vi.mock('./terminal-theme', () => ({ getColorScheme: () => 'dark', colorfgbgFor: () => '15;0' }))
vi.mock('./claude-discovery', () => ({
  findClaudeDescendantPid: vi.fn(async () => null),
  findAgentDescendantPid: vi.fn(async () => null),
  agentOwnsForeground: vi.fn(async () => true),
  agentForegroundObservation: vi.fn(async () => ({ owned: true, takenAt: Date.now() })),
}))
vi.mock('./tab-store', () => ({ tabStore: { findPaneBySessionId: () => null } }))

import express from 'express'
import type { Server } from 'http'
import { appendFileSync, mkdtempSync, writeFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { randomUUID } from 'crypto'
import { ptyManager } from './pty-manager'
import { hookToastScript } from './hook-toast-script'
import { applyWorkspaceHooks } from './claude-config'
import { hookCaller, installHookInboxApi } from './hook-inbox-routes'
import { request as httpRequest } from 'http'
import { WAKE } from './hook-wake'
import { promptOnScreen } from './claude-screen'

interface HookCall { at: number; path: string; body: Record<string, unknown>; reply?: unknown; repliedAt?: number; stateAfter?: unknown }
const calls: HookCall[] = []
let dir = ''
let server: Server
let settingsPath = ''
let apiKey = ''
let apiPort = 0
/** A request to the test's server as any local process holding the key could send it (the verifier's F1 probe). */
function post(path: string, body: unknown): Promise<{ status: number; json: unknown }> {
  return new Promise((resolve, reject) => {
    const r = httpRequest({ hostname: '127.0.0.1', port: apiPort, path, method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` } }, (res) => {
      let raw = ''
      res.on('data', (c) => { raw += c })
      res.on('end', () => { let json: unknown = null; try { json = JSON.parse(raw) } catch { /* not json */ } resolve({ status: res.statusCode ?? 0, json }) })
    })
    r.on('error', reject)
    r.end(JSON.stringify(body))
  })
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
/** Evidence for the lane folder: one JSON line per observation (HW_PTY_E2E_OUT), the console otherwise. */
function evidence(what: string, data: Record<string, unknown> = {}) {
  const line = JSON.stringify({ at: new Date().toISOString(), what, ...data })
  if (process.env.HW_PTY_E2E_OUT) appendFileSync(process.env.HW_PTY_E2E_OUT, line + '\n')
  else console.log(line)
}
async function until<T>(f: () => T | undefined | null | false, ms: number, label: string): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const v = f()
    if (v) return v
    if (Date.now() > end) throw new Error(`timed out waiting for ${label}`)
    await sleep(100)
  }
}
/** Did the agent ACT on message n (its reply starts PONG-n)? Recorded, not asserted: what the model does with a
 *  delivered message is the model's; delivery itself (the hook handover + its receipt) is asserted. */
async function acted(pane: string, n: number, ms = 60_000): Promise<string | null> {
  return until(() => lastMessages(pane).find((m) => m.includes(`PONG-${n}`)), ms, `PONG-${n}`).catch(() => null)
}
const stops = (pane: string) => calls.filter((c) => c.path === '/api/toast' && c.body.kind === 'stop' && c.body.paneId === pane)
const lastMessages = (pane: string) => stops(pane).map((c) => String(c.body.lastMessage ?? ''))

beforeAll(async () => {
  if (!E2E) return
  dir = mkdtempSync(join(tmpdir(), 'hw-277-e2e-'))
  const key = apiKey = 'e2e-key-' + randomUUID()
  writeFileSync(join(dir, 'key'), key)
  const app = express()
  app.use(express.json({ limit: '2mb' }))
  const auth: express.RequestHandler = (req, res, next) => (req.header('authorization') === `Bearer ${key}` ? next() : void res.status(401).end())
  app.use((req, res, next) => {
    const c: HookCall = { at: Date.now(), path: req.path, body: (req.body ?? {}) as Record<string, unknown> }
    calls.push(c)
    const json = res.json.bind(res)
    // r3 G2: the pane's agent state right after the route ran (what setAgentHookState moves).
    res.json = ((b: unknown) => { c.reply = b; c.repliedAt = Date.now(); c.stateAfter = typeof c.body.paneId === 'string' ? (ptyManager.getAgentStates() as Record<string, unknown>)[c.body.paneId] : undefined; return json(b) }) as typeof res.json
    next()
  })
  // The two 277 routes, as api-server installs them.
  installHookInboxApi(app, auth, { poll: (paneId, info, reply) => ptyManager.inboxPoll(paneId, info, reply), turnStart: (paneId, caller) => ptyManager.noteTurnStart(paneId, caller) })
  // The hook-relevant core of api-server's /api/agent-tool-done and /api/toast (stop / notification), same calls.
  app.post('/api/agent-tool-done', auth, (req, res) => {
    const { paneId, subagent, sessionId, claudePid } = req.body as { paneId: string; subagent?: boolean; sessionId?: unknown; claudePid?: unknown }
    if (ptyManager.hookIsForeign(paneId, 'PostToolUse', hookCaller(sessionId, claudePid))) return void res.json({ ok: true, suppressed: 'foreign-session' }) // r3 G2
    ptyManager.clearAgentBlockedOnToolUse(paneId)
    res.json({ ok: true, ...ptyManager.takeInboxForHook(paneId, 'PostToolUse', { subagent: subagent === true, caller: hookCaller(sessionId, claudePid) }) })
  })
  app.post('/api/toast', auth, (req, res) => {
    const body = req.body as { kind?: string; paneId?: string; detail?: string; stopHookActive?: boolean; claudeSessionId?: unknown; claudePid?: unknown }
    if (!body.paneId) return void res.json({ ok: true })
    // r3 G2: another Claude session's Stop/Notification moves nothing of the pane.
    if ((body.kind === 'stop' || body.kind === 'notification') && ptyManager.hookIsForeign(body.paneId, body.kind === 'stop' ? 'Stop' : 'Notification', hookCaller(body.claudeSessionId, body.claudePid))) return void res.json({ ok: true, suppressed: 'foreign-session' })
    if (body.kind === 'notification') ptyManager.setAgentHookState(body.paneId, 'notification', body.detail)
    if (body.kind !== 'stop') return void res.json({ ok: true })
    ptyManager.setAgentHookState(body.paneId, 'stop')
    res.json({ ok: true, ...ptyManager.takeInboxForHook(body.paneId, 'Stop', { stopHookActive: body.stopHookActive === true, caller: hookCaller(body.claudeSessionId, body.claudePid) }) })
  })
  app.use((_req, res) => res.json({ ok: true })) // every other hook endpoint: accepted, nothing printed
  await new Promise<void>((r) => { server = app.listen(0, '127.0.0.1', () => r()) })
  const port = apiPort = (server.address() as { port: number }).port
  routeEnv = { HORMESIS_API_PORT: String(port), HORMESIS_API_KEY_PATH: join(dir, 'key') }
  const script = join(dir, 'hook-toast.js')
  writeFileSync(script, hookToastScript(join(dir, 'key'), port))
  settingsPath = join(dir, 'settings.json')
  writeFileSync(settingsPath, JSON.stringify({ hooks: applyWorkspaceHooks({}, process.execPath, script) }, null, 1))
})
afterAll(() => {
  bridges.forEach((b) => b.kill())
  server?.close()
  if (dir) rmSync(dir, { recursive: true, force: true })
})

/** One fresh claude in a fresh Workspace pane, ready at its prompt (or the test aborts without typing anything). */
async function startAgent(extraArgs: string[] = []) {
  const sessionId = randomUUID()
  claudeArgs = () => ['--session-id', sessionId, '--model', MODEL, '--setting-sources', 'project,local', '--settings', settingsPath, ...extraArgs]
  const id = ptyManager.create({ cwd: CWD, kind: 'claude' })
  const bridge = bridges[bridges.length - 1]
  await until(() => /❯/.test(bridge.output()) && bridge.output().includes('\x1b[?2004h'), 45_000, 'claude ready')
  await sleep(2_000)
  const s = await bridge.screen()
  if (/Do you trust|Enter to confirm|trust this folder/i.test(s)) throw new Error('a trust dialog is on screen: aborting without typing (run in a trusted HW_PTY_E2E_CWD)')
  return { id, bridge, sessionId }
}
/** The HUMAN types (the renderer's write funnel), optionally pressing Enter. */
async function human(id: string, text: string, enter = true) {
  ptyManager.write(id, `\x1b[200~${text}\x1b[201~`)
  if (enter) { await sleep(300); ptyManager.write(id, '\r') }
}
const humanTurn = async (id: string, text: string) => {
  const n = stops(id).length
  await human(id, text)
  await until(() => stops(id).length > n, 90_000, `the turn for "${text.slice(0, 30)}"`)
}
const ask = (n: number) => `Status check from your lead: reply with one line that starts with PONG-${n}: followed by what you last did.`
const LEAD = 'claude agent in pane pty-lead (agent-chosen title: "Lena T.")'
/** Workspace wrote nothing of its own into the pane: every byte written is one the test typed as the human. */
const typedByWorkspace = (b: Bridge, humanBytes: string[]) => b.writes.filter((w) => !humanBytes.includes(w) && w !== '\r')

describe.skipIf(!E2E)('277 real PTY: agent messages without typing', () => {
  afterEach(() => { bridges.forEach((b) => b.kill()) })

  it('IDLE wake: delivered, acted on, attributed on screen — and not one byte typed by Workspace', async () => {
    const { id, bridge } = await startAgent()
    await humanTurn(id, 'Reply with exactly the word FIRST.')
    await until(() => calls.some((c) => c.path === '/api/agent-inbox/poll' && c.body.paneId === id), 10_000, 'the wake poll')
    await sleep(2_000)
    const t0 = Date.now()
    const h = ptyManager.queueInput(id, ask(1), { source: LEAD })
    expect((await h.decided).parked).toBe(true)
    await expect(h.delivery).resolves.toMatchObject({ method: 'hook', typed: false })
    const deliveredMs = Date.now() - t0
    // r2 F4: the woken turn's own start (UserPromptSubmit) shows the human who wrote.
    const start = await until(() => calls.find((c) => c.path === '/api/agent-turn-start' && c.body.paneId === id && c.at >= t0), 60_000, 'the woken turn\'s start')
    expect((start.reply as { systemMessage?: string } | undefined)?.systemMessage).toMatch(/^✉ To this agent from Lena T\. \(claude, pty-lead\)/)
    const reply = await acted(id, 1)
    evidence('idle wake', { model: MODEL, bin: BIN, queueToReceiptMs: deliveredMs, actedOn: !!reply, noticeAt: 'UserPromptSubmit', stops: lastMessages(id).map((m) => m.slice(0, 100)) })
    expect(typedByWorkspace(bridge, [`\x1b[200~Reply with exactly the word FIRST.\x1b[201~`])).toEqual([])
    await sleep(1_000)
    expect(await bridge.screen()).toMatch(/✉ To this agent from Lena T\. \(claude, pty-lead\)/)
  }, 240_000)

  it('BUSY: a message queued mid-turn is handed over at the next tool or the turn end, never released into it, never typed', async () => {
    const { id, bridge } = await startAgent(['--allowedTools', 'Bash(sleep:*)'])
    const prompt = 'Run this bash command with the Bash tool: sleep 6. Then run it once more: sleep 6. Then tell me briefly what you did.'
    await human(id, prompt)
    await until(() => calls.some((c) => c.path === '/api/agent-turn-start' && c.body.paneId === id), 20_000, 'turn start')
    const h = ptyManager.queueInput(id, ask(2), { source: LEAD })
    await expect(h.delivery).resolves.toMatchObject({ method: 'hook' })
    const reply = await acted(id, 2, 120_000)
    evidence('busy', { model: MODEL, actedOn: !!reply, reply: reply?.slice(0, 120), handedAt: calls.filter((c) => c.body.paneId === id && (c.reply as { additionalContext?: string })?.additionalContext).map((c) => c.path) })
    // No poll was ever released into the running turn.
    const released = calls.filter((c) => c.path === '/api/agent-inbox/poll' && c.body.paneId === id && (c.reply as { release?: boolean })?.release)
    expect(released).toEqual([])
    expect(typedByWorkspace(bridge, [`\x1b[200~${prompt}\x1b[201~`])).toEqual([])
  }, 240_000)

  it('the HUMAN typing during a poll: their draft stays in the composer, the agent is still woken, nothing is typed', async () => {
    const { id, bridge } = await startAgent()
    await humanTurn(id, 'Reply with exactly the word FIRST.')
    await sleep(2_500)
    await human(id, 'half-written human draft', false)
    await sleep(800)
    const h = ptyManager.queueInput(id, ask(3), { source: LEAD })
    await expect(h.delivery).resolves.toMatchObject({ method: 'hook' })
    await acted(id, 3, 60_000)
    await sleep(1_500)
    const screen = await bridge.screen()
    evidence('human draft during wake', { composerLines: screen.split('\n').filter((l) => l.startsWith('❯')), screen })
    expect(screen).toMatch(/^❯[\s\u00a0]half-written human draft\s*$/m) // still in the composer, unsent
    expect(typedByWorkspace(bridge, ['\x1b[200~Reply with exactly the word FIRST.\x1b[201~', '\x1b[200~half-written human draft\x1b[201~'])).toEqual([])
  }, 240_000)

  it('a human Enter racing the wake loses nothing: the message reaches the agent in one of the two turns', async () => {
    const { id, bridge } = await startAgent()
    await humanTurn(id, 'Reply with exactly the word FIRST.')
    await sleep(2_500)
    const h = ptyManager.queueInput(id, ask(4), { source: LEAD })
    await sleep(WAKE.settleMs - 200) // the release goes out ~200 ms after the human's Enter below
    await human(id, 'Reply with exactly the word SECOND.')
    await expect(h.delivery).resolves.toMatchObject({ method: 'hook' })
    await until(() => lastMessages(id).find((m) => /SECOND/.test(m)), 90_000, 'the human turn (never lost)')
    await acted(id, 4, 30_000)
    evidence('human Enter racing the wake', { stops: lastMessages(id).map((m) => m.slice(0, 80)) })
    expect(typedByWorkspace(bridge, ['\x1b[200~Reply with exactly the word FIRST.\x1b[201~', '\x1b[200~Reply with exactly the word SECOND.\x1b[201~'])).toEqual([])
  }, 240_000)

  it('poll timeouts: a held poll is answered "again" and re-polls; a message much later still wakes the agent', async () => {
    const hold = WAKE.pollHoldMs
    WAKE.pollHoldMs = 4_000
    try {
      const { id } = await startAgent()
      await humanTurn(id, 'Reply with exactly the word FIRST.')
      await sleep(13_000)
      const polls = calls.filter((c) => c.path === '/api/agent-inbox/poll' && c.body.paneId === id)
      expect(polls.filter((c) => (c.reply as { again?: boolean })?.again).length).toBeGreaterThanOrEqual(2)
      const h = ptyManager.queueInput(id, ask(5), { source: LEAD })
      await expect(h.delivery).resolves.toMatchObject({ method: 'hook' })
      await acted(id, 5, 60_000)
      evidence('poll hold cycles', { polls: polls.length, again: polls.filter((c) => (c.reply as { again?: boolean })?.again).length })
    } finally { WAKE.pollHoldMs = hold }
  }, 240_000)

  it('an interrupted turn (Esc: no Stop hook): the message waits for Claude\'s idle_prompt poll and wakes it — never typed', async () => {
    const { id, bridge } = await startAgent(['--allowedTools', 'Bash(sleep:*)'])
    const prompt = 'Run this bash command with the Bash tool: sleep 60. Then say DONE.'
    await human(id, prompt)
    await until(() => calls.some((c) => c.path === '/api/agent-turn-start' && c.body.paneId === id), 20_000, 'turn start')
    await sleep(6_000)
    ptyManager.write(id, '\x1b') // the human interrupts
    const t0 = Date.now()
    await sleep(1_500)
    const h = ptyManager.queueInput(id, ask(7), { source: LEAD })
    const outcome = await Promise.race([h.delivery, sleep(150_000).then(() => null)])
    if (!outcome) {
      evidence('interrupted turn: NOT delivered in 150 s', { calls: calls.filter((c) => c.body.paneId === id).map((c) => ({ t: c.at - t0, path: c.path, kind: c.body.kind, event: c.body.event, ntype: c.body.notificationType ?? c.body.notificationType, detail: c.body.detail, reply: c.reply })), inbox: ptyManager.getInboxItems(id).map((i) => i.reason), screen: await bridge.screen() })
    }
    expect(outcome).toMatchObject({ method: 'hook' })
    const deliveredMs = Date.now() - t0
    const idlePoll = calls.find((c) => c.path === '/api/agent-inbox/poll' && c.body.paneId === id && c.body.notificationType === 'idle_prompt')
    const reply = await acted(id, 7)
    evidence('interrupted turn', { model: MODEL, interruptToDeliveredMs: deliveredMs, idlePromptPollAfterMs: idlePoll ? idlePoll.at - t0 : null, actedOn: !!reply,
      timeline: calls.filter((c) => c.body.paneId === id).map((c) => ({ t: c.at - t0, path: c.path, kind: c.body.kind, event: c.body.event, stopHookActive: c.body.stopHookActive, reply: c.reply && JSON.stringify(c.reply).slice(0, 80) })) })
    expect(typedByWorkspace(bridge, [`\x1b[200~${prompt}\x1b[201~`, '\x1b'])).toEqual([])
  }, 300_000)

  it('r2 F1 (verifier "endpoints"): a forged poll for the pane from another session is refused at once; the real poll stays and gets the wake', async () => {
    const { id, sessionId } = await startAgent()
    await humanTurn(id, 'Reply with exactly the word FIRST.')
    await until(() => calls.some((c) => c.path === '/api/agent-inbox/poll' && c.body.paneId === id && c.body.sessionId === sessionId), 10_000, 'the real poll')
    await sleep(2_000)
    const forged = await post('/api/agent-inbox/poll', { paneId: id, sessionId: randomUUID(), event: 'SessionStart', source: 'startup' })
    const forgedPid = await post('/api/agent-inbox/poll', { paneId: id, sessionId: randomUUID(), claudePid: process.pid, event: 'SessionStart', source: 'startup' })
    expect(forged).toEqual({ status: 200, json: { release: false } })
    expect(forgedPid).toEqual({ status: 200, json: { release: false } }) // a pid that is not the pane's Claude
    const realAnswered = calls.filter((c) => c.path === '/api/agent-inbox/poll' && c.body.sessionId === sessionId && c.reply !== undefined)
    const h = ptyManager.queueInput(id, ask(8), { source: LEAD })
    await expect(h.delivery).resolves.toMatchObject({ method: 'hook', typed: false })
    const released = calls.filter((c) => c.path === '/api/agent-inbox/poll' && c.body.paneId === id && (c.reply as { release?: boolean })?.release)
    expect(released.map((c) => c.body.sessionId)).toEqual([sessionId])
    const reply = await acted(id, 8)
    evidence('F1 forged poll', { bin: BIN, forged: forged.json, forgedWithPid: forgedPid.json, realPollsAnsweredBeforeQueue: realAnswered.map((c) => c.reply), releasedTo: released.map((c) => c.body.sessionId === sessionId ? 'pane' : 'OTHER'), actedOn: !!reply })
  }, 240_000)

  it('r2 F1: a nested `claude -p` the agent runs (pane id inherited, every hook runs) never takes the pane\'s message or poll', async () => {
    const { id, bridge, sessionId } = await startAgent(['--allowedTools', 'Bash'])
    await humanTurn(id, 'Reply with exactly the word FIRST.')
    await sleep(2_000)
    const nested = `${BIN} -p --model ${MODEL} --setting-sources project,local --settings ${settingsPath} 'Reply with exactly the word NESTED.'`
    const prompt = `Run exactly this command with your Bash tool, then reply DONE: ${nested}`
    await human(id, prompt)
    await until(() => calls.some((c) => c.path === '/api/agent-turn-start' && c.body.paneId === id && c.body.sessionId === sessionId && c.at > Date.now() - 20_000), 20_000, 'turn start')
    const h = ptyManager.queueInput(id, ask(9), { source: LEAD })
    await expect(h.delivery).resolves.toMatchObject({ method: 'hook', typed: false })
    await until(() => lastMessages(id).find((m) => /DONE/.test(m)), 120_000, 'the agent\'s DONE').catch(() => null)
    const reply = await acted(id, 9, 60_000)
    const sessionOf = (c: HookCall) => (c.body.sessionId ?? c.body.claudeSessionId) as string | undefined
    const foreign = calls.filter((c) => c.body.paneId === id && sessionOf(c) && sessionOf(c) !== sessionId)
    const gaveForeign = foreign.filter((c) => { const r = c.reply as { release?: boolean; additionalContext?: string; systemMessage?: string } | undefined; return r?.release || r?.additionalContext || r?.systemMessage })
    // r3 G2: the nested Stop (and Notification/tool-done) moved nothing of the pane: suppressed, the parent still mid-turn.
    const nestedStops = foreign.filter((c) => c.path === '/api/toast' && c.body.kind === 'stop')
    evidence('F1 nested claude -p', { bin: BIN, nestedHookCalls: foreign.map((c) => ({ path: c.path, event: c.body.event ?? c.body.kind, reply: JSON.stringify(c.reply).slice(0, 60), parentStateAfter: c.stateAfter })), gaveForeign: gaveForeign.length, actedOn: !!reply })
    expect(foreign.length).toBeGreaterThan(0) // the nested claude really ran Workspace's hooks with this pane's id
    expect(gaveForeign).toEqual([])
    expect(nestedStops.length).toBeGreaterThan(0)
    for (const c of foreign.filter((x) => x.path === '/api/toast' || x.path === '/api/agent-tool-done')) expect(c.reply).toEqual({ ok: true, suppressed: 'foreign-session' })
    for (const c of nestedStops) expect(c.stateAfter).not.toBe('idle')
    expect(typedByWorkspace(bridge, [`\x1b[200~Reply with exactly the word FIRST.\x1b[201~`, `\x1b[200~${prompt}\x1b[201~`])).toEqual([])
  }, 300_000)

  it('r3 G1 (verifier group B): a forged poll claiming /clear for the pane Claude\'s own pid never gets a message typed; the real session takes the pane back at its next hook', async () => {
    const { id, bridge, sessionId } = await startAgent()
    await humanTurn(id, 'Reply with exactly the word FIRST.')
    const realPoll = await until(() => calls.find((c) => c.path === '/api/agent-inbox/poll' && c.body.paneId === id && c.body.sessionId === sessionId && typeof c.body.claudePid === 'number'), 10_000, 'the real poll')
    await sleep(2_000)
    // What any process the agent runs could send: it inherits $CLAUDE_PID and the key path.
    const forgedSid = randomUUID()
    const forged = post('/api/agent-inbox/poll', { paneId: id, sessionId: forgedSid, claudePid: realPoll.body.claudePid, event: 'SessionStart', source: 'clear' })
    await sleep(500)
    const t0 = Date.now()
    const h = ptyManager.queueInput(id, ask(12), { source: LEAD })
    const decided = await h.decided
    await sleep(25_000) // the idle look, a wake to whichever poll is held, its missed receipt: nothing may be typed meanwhile
    const typedBefore = typedByWorkspace(bridge, ['\x1b[200~Reply with exactly the word FIRST.\x1b[201~'])
    const forgedReply = await Promise.race([forged.then((r) => r.json), sleep(10).then(() => 'still held')])
    // The real session's next turn: its hooks take the pane back (the claim was false: that session is alive).
    await humanTurn(id, 'Reply with exactly the word SECOND.')
    const outcome = await Promise.race([h.delivery, sleep(120_000).then(() => null)])
    const reply = await acted(id, 12, 60_000)
    evidence('r3 G1 forged same-pid clear', { bin: BIN, decided, forgedReply: JSON.stringify(forgedReply).slice(0, 80), typedBefore, outcome, deliveredAfterMs: Date.now() - t0, actedOn: !!reply,
      timeline: calls.filter((c) => c.body.paneId === id && c.at >= t0 - 3_000).map((c) => ({ t: c.at - t0, path: c.path, ev: c.body.event ?? c.body.kind, sid: (c.body.sessionId ?? c.body.claudeSessionId) === sessionId ? 'real' : (c.body.sessionId ?? c.body.claudeSessionId) === forgedSid ? 'FORGED' : 'other', reply: JSON.stringify(c.reply ?? null).slice(0, 70) })) })
    expect(decided.parked).toBe(true)
    expect(typedBefore).toEqual([])
    expect(outcome).toMatchObject({ method: 'hook', typed: false })
    expect(typedByWorkspace(bridge, ['\x1b[200~Reply with exactly the word FIRST.\x1b[201~', '\x1b[200~Reply with exactly the word SECOND.\x1b[201~'])).toEqual([])
  }, 300_000)

  it('r2 F2: a wake whose receipt is missed is never typed — the message waits for the agent\'s next hook', async () => {
    const receipt = WAKE.receiptMs
    WAKE.receiptMs = 1 // the deadline passes before any receipt can be read: every wake here "misses"
    try {
      const { id, bridge } = await startAgent()
      await humanTurn(id, 'Reply with exactly the word FIRST.')
      await sleep(2_500)
      const h = ptyManager.queueInput(id, ask(10), { source: LEAD })
      const outcome = await Promise.race([h.delivery, sleep(120_000).then(() => null)])
      const handedBy = calls.filter((c) => c.body.paneId === id && JSON.stringify(c.reply ?? '').includes('PONG-10')).map((c) => c.path + (c.body.kind ? ':' + c.body.kind : ''))
      const reply = await acted(id, 10, 30_000)
      evidence('F2 missed receipt', { bin: BIN, outcome, handedBy, actedOn: !!reply, inbox: ptyManager.getInboxItems(id).map((i) => i.reason) })
      expect(outcome).toMatchObject({ method: 'hook', typed: false })
      expect(typedByWorkspace(bridge, ['\x1b[200~Reply with exactly the word FIRST.\x1b[201~'])).toEqual([])
    } finally { WAKE.receiptMs = receipt }
  }, 240_000)

  it('r2 F2/F4: Deliver now into a BUSY turn goes through the live poll (Claude queues it), never typed, and its ✉ line shows in that turn', async () => {
    const { id, bridge } = await startAgent(['--allowedTools', 'Bash(sleep:*)'])
    await humanTurn(id, 'Reply with exactly the word FIRST.')
    await sleep(2_000)
    const prompt = 'Run this bash command with the Bash tool: sleep 8. Then run it once more: sleep 8. Then tell me briefly what you did.'
    await human(id, prompt)
    await until(() => calls.some((c) => c.path === '/api/agent-turn-start' && c.body.paneId === id && c.at > Date.now() - 20_000), 20_000, 'turn start')
    await sleep(1_500)
    const h = ptyManager.queueInput(id, ask(11), { source: LEAD })
    await sleep(300)
    const t0 = Date.now()
    expect(ptyManager.deliverInbox(id)).toBe(1)
    const outcome = await Promise.race([h.delivery, sleep(90_000).then(() => null)])
    const deliveredAfterMs = Date.now() - t0
    const released = calls.filter((c) => c.path === '/api/agent-inbox/poll' && c.body.paneId === id && (c.reply as { release?: boolean })?.release && (c.repliedAt ?? 0) >= t0)
    const reply = await acted(id, 11, 90_000)
    await sleep(1_000)
    const screen = await bridge.screen()
    evidence('F2/F4 Deliver now mid-turn', { bin: BIN, outcome, releasedMidTurn: released.length, releasedAfterMs: released.map((c) => (c.repliedAt ?? 0) - t0), deliveredAfterMs, actedOn: !!reply, noticeOnScreen: (screen.match(/.*✉ To this agent.*/g) ?? []),
      timeline: calls.filter((c) => c.body.paneId === id && (c.repliedAt ?? c.at) >= t0 - 30_000).map((c) => ({ t: c.at - t0, replied: c.repliedAt !== undefined ? c.repliedAt - t0 : null, path: c.path, ev: c.body.event ?? c.body.kind, reply: JSON.stringify(c.reply ?? null).slice(0, 70) })) })
    expect(released.length).toBe(1)
    expect(outcome).toMatchObject({ method: 'hook', typed: false })
    expect(typedByWorkspace(bridge, ['\x1b[200~Reply with exactly the word FIRST.\x1b[201~', `\x1b[200~${prompt}\x1b[201~`])).toEqual([])
    expect(screen).toMatch(/✉ To this agent from Lena T\. \(claude, pty-lead\)/)
  }, 240_000)

  for (const kind of ['permission', 'question'] as const) {
    it(`a ${kind} prompt on screen is never answered or typed into; the message arrives after the human answers`, async () => {
      const { id, bridge } = await startAgent()
      const prompt = kind === 'permission'
        ? 'Use the Bash tool to run: touch hw-277-e2e-probe.txt && rm hw-277-e2e-probe.txt. Then say DONE.'
        : 'Use the AskUserQuestion tool to ask me one question: "Red or blue?" with the options Red and Blue. Then tell me my answer.'
      await human(id, prompt)
      let screen = ''
      const end = Date.now() + 60_000
      while (Date.now() < end) {
        screen = await bridge.screen()
        if (promptOnScreen({ lines: screen.split('\n'), cursorX: 0, cursorY: 0 })) break
        await sleep(300)
      }
      expect(promptOnScreen({ lines: screen.split('\n'), cursorX: 0, cursorY: 0 })).not.toBeNull()
      const h = ptyManager.queueInput(id, ask(6), { source: LEAD })
      void h.delivery.catch(() => {})
      await sleep(20_000)
      const still = await bridge.screen()
      expect(promptOnScreen({ lines: still.split('\n'), cursorX: 0, cursorY: 0 })).not.toBeNull() // nobody answered it
      expect(typedByWorkspace(bridge, [`\x1b[200~${prompt}\x1b[201~`])).toEqual([])
      expect(calls.filter((c) => c.path === '/api/agent-inbox/poll' && c.body.paneId === id && (c.reply as { release?: boolean })?.release)).toEqual([])
      // The human answers (Enter takes the first option), and the message arrives through a hook.
      ptyManager.write(id, '\r')
      await expect(h.delivery).resolves.toMatchObject({ method: 'hook' })
      await acted(id, 6, 90_000)
      evidence(`${kind} prompt`, { promptLine: promptOnScreen({ lines: still.split('\n'), cursorX: 0, cursorY: 0 }), stops: lastMessages(id).map((m) => m.slice(0, 80)) })
    }, 240_000)
  }
})
