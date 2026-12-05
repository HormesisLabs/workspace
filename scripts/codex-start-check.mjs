#!/usr/bin/env node
/**
 * 445 · Codex release check: real Codex panes in a SECONDARY instance of the tree just built, through what broke for
 * the founder on 20 Oct (FINDINGS: tmp/next191/445-codex-resume/FINDINGS.md): fresh spawns take their first brief,
 * each pane is bound to its own conversation, a sleeping pane woken by a message / unarchive / reveal resumes ITS
 * conversation (`codex resume <its id>`, and its answer names its word), and so after quit + reopen. A Codex start
 * that dies on the way (Codex 0.159.2: "account/read failed during TUI bootstrap") must be recovered by the app.
 *
 *   node scripts/codex-start-check.mjs [--tree <built tree>] [--out <dir>] [--cwd-root <dir Codex trusts>]
 *
 * Exit 0 = every scenario passed (report.md says so); 1 = a scenario failed; 2 = the check could not run.
 *
 * Isolation (LANE-RULES): its own userData, API and CDP ports, an invisible window (delivery-soak's guard); the
 * launching pane's HORMESIS_* / ZDOTDIR / CODEX_HOME / CLAUDE_CONFIG_DIR are dropped. A secondary never writes
 * ~/.codex (instance.ts), so the founder's hooks and config stay as they are; the panes' Codex runs the installed
 * hooks, which report to the pane's own route (this instance). Every `codex` a pane starts goes through a wrapper that
 * refuses any pane route but this check's and logs its argv. The only rollouts read are the ones this check's own
 * codex processes hold open (lsof of their exact pids). A wake's answer is judged from those rollouts (the pane's own
 * conversation id, its last agent message), never from the screen: Codex streams a reply in frames, and the journal
 * holds fragments of it ("AR-445B-BACK2" of "CEDAR-445B-BACK2", release308, r3). The screen is diagnostic only.
 * s2 (release309 attempt 6, "socket hang up"): lsof runs with -n -P (its reverse-DNS lookups of codex's network
 * sockets took ~30 s per pid, with the event loop held), and every API call has its own connection (a pooled
 * keep-alive socket closed by the app during such a hold killed the next request). An API call the app does not answer
 * is a rig error (exit 2), never a scenario FAIL; only a GET is retried, once. r2 (Codex review): a FAIL measured
 * before such a stop stands (exit 1), including one proven by a wake's or a brief's evidence just before the stop. r3:
 * and a pane's binding read that completed before a later pane's read stopped the run.
 * Teardown: the app's process group and this check's codex pids.
 * Pane cwds must be a folder Codex trusts (a trust prompt is never answered): HW_SOAK_CWD_ROOT, else the founder's
 * workspace repo's tmp/codex-start-check.
 * 332 (577's wall): those cwds are SUBFOLDERS of a trusted folder, so every Codex start and resume there stops at
 * "Open restricted", which Workspace never answers (src/main/services/accounts/CLAUDE.md); the human does. In this
 * secondary rig only, the check plays that human: Enter through the renderer's own terminal write IPC, once per screen
 * (`answerRestricted`), and a pane counts as up only after its screen was answered. Each first start must show it.
 * 643 (641c): last, a message to a WORKING pane (a fresh one, busy writing a long list) must be held and typed when the
 * turn ends, once, with no click; and with the human's text in the composer at the turn's end (typed through the
 * renderer's human key path), nothing may be typed onto it, the draft is never sent, and once the human clears it
 * (backspaces) the message goes by itself. Judged from the pane's own rollout (turns, user prompts), never the screen.
 */
import { spawn, execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync, readFileSync, appendFileSync, existsSync, chmodSync, openSync, statSync, readSync, closeSync, mkdtempSync } from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { loadavg, tmpdir, homedir } from 'node:os'
import { request as httpRequest } from 'node:http'
import { randomBytes } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import * as lib from './delivery-soak-lib.mjs'
import { parseArgvLog, plainScreen, bootErrors as bootErrorLines, resumeVerdict, freshVerdict, checkVerdict, apiRequest, stoppedExitCode, resumeEstablishedFailure, restrictedVerdict, codexReady, codexTurns, codexPromptsWith, turnEndVerdict } from './codex-start-check-lib.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const args = (() => {
  const a = { tree: resolve(HERE, '..') }
  const v = process.argv.slice(2)
  for (let i = 0; i < v.length; i += 2) {
    const k = v[i].replace(/^--/, '')
    if (!['tree', 'out', 'cwd-root', 'data'].includes(k)) { console.error(`unknown argument ${v[i]}`); process.exit(2) }
    a[k] = resolve(v[i + 1])
  }
  a.out ??= mkdtempSync(resolve(tmpdir(), 'hw-codex-start-check-'))
  a.data ??= join(a.out, 'rig')
  a.cwdRoot = a['cwd-root'] ?? (process.env.HW_SOAK_CWD_ROOT ? resolve(process.env.HW_SOAK_CWD_ROOT) : resolve(homedir(), 'Work/HormesisWorkspace/tmp/codex-start-check'))
  a.label = 'check'
  return a
})()
const RUN_DEADLINE = Date.now() + 60 * 60_000
const REAL_CODEX = spawnSync('/bin/sh', ['-c', 'command -v codex'], { encoding: 'utf8' }).stdout.trim()
if (!REAL_CODEX) { console.error('no `codex` on PATH: the Codex release check cannot run'); process.exit(2) }
const REAL_CODEX_DIR = dirname(REAL_CODEX)

mkdirSync(join(args.out, 'screens'), { recursive: true })
const timeline = join(args.out, 'timeline.jsonl')
const ev = (kind, detail = {}) => {
  const row = { at: new Date().toISOString(), load: loadavg()[0].toFixed(1), kind, ...detail }
  appendFileSync(timeline, JSON.stringify(row) + '\n')
  console.log(`  ${row.at.slice(11, 19)} ${kind} ${JSON.stringify(detail).slice(0, 200)}`)
}
class RigError extends Error {}

async function waitUntil(fn, ms, every = 1000) {
  const end = Math.min(Date.now() + ms, RUN_DEADLINE)
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() > end) return null
    await sleep(every)
  }
}

function freePortSync(avoid = []) {
  for (let i = 0; i < 20; i++) {
    const r = spawnSync(process.execPath, ['-e', "const s=require('net').createServer();s.listen(0,'127.0.0.1',()=>{process.stdout.write(String(s.address().port));s.close()})"], { encoding: 'utf8' })
    const p = Number(r.stdout)
    if (p && p !== 7020 && !avoid.includes(p)) return p
  }
  throw new RigError('no free port')
}

const strip = plainScreen
// ── the rig ─────────────────────────────────────────────────────────────────
const base = args.data
const dirs = { userData: join(base, 'userData'), bin: join(base, 'bin'), zdot: join(base, 'zdot') }
for (const d of Object.values(dirs)) mkdirSync(d, { recursive: true })
writeFileSync(join(base, 'package.json'), JSON.stringify({ name: 'hw-codex-start-check-rig', private: true, type: 'commonjs' }, null, 2) + '\n')
const runId = `${args.label}-${new Date().toISOString().slice(11, 16).replace(':', '')}-${randomBytes(2).toString('hex')}`
const cwdRun = join(args.cwdRoot, runId)
const cwds = { shared: join(cwdRun, 'shared'), solo: join(cwdRun, 'solo') }
for (const d of Object.values(cwds)) mkdirSync(d, { recursive: true })
const port = freePortSync()
const cdpPort = freePortSync([port])
const argvLog = join(args.out, 'codex-argv.log')
writeFileSync(argvLog, '')
const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`
writeFileSync(join(dirs.bin, 'codex'), `#!/bin/sh
# 445 Codex release check: the panes' codex (generated; one run only).
if [ "$HORMESIS_API_PORT" != ${q(port)} ]; then
  echo "codex-start-check: refusing to start codex: this pane's route ($HORMESIS_API_PORT) is not the rig's (${port})" >&2
  exit 97
fi
unset CODEX_HOME
ARGS=''
for a in "$@"; do ARGS="$ARGS$(printf '\\037')$a"; done
printf '%s\\t%s\\t%s\\t%s\\t%s\\n' "$(date +%s)" "$$" "\${HORMESIS_PANE_ID:-}" "$PWD" "$ARGS" >> ${q(argvLog)}
PATH=${q(REAL_CODEX_DIR)}:"$PATH"
export PATH
exec codex "$@"
`)
chmodSync(join(dirs.bin, 'codex'), 0o755)
for (const [f, body] of Object.entries(lib.zdotFiles({ bin: dirs.bin }))) writeFileSync(join(dirs.zdot, f), body.replace(/324 delivery soak rig/g, '445 codex resume rig').replace("PS1='soak %# '", "PS1='rig %# '"))
const env = lib.appEnv(process.env, { userData: dirs.userData, port, zdot: dirs.zdot })
delete env.CLAUDE_CONFIG_DIR
const windowGuard = join(base, 'rig-window.cjs')
writeFileSync(windowGuard, lib.RIG_WINDOW_JS)
const windowStatus = join(base, 'rig-window-status.json')
env.NODE_OPTIONS = `--require ${JSON.stringify(windowGuard)}`
env.HW_SOAK_WINDOW_STATUS = windowStatus

// ── the app ─────────────────────────────────────────────────────────────────
const app = { proc: null, pgid: null, exited: true, key: null, projectId: null, starts: 0 }

/** s2: one connection per call (apiRequest); an API that does not answer while the app runs is a rig error (exit 2). */
async function raw(method, path, body, headers = {}) {
  try {
    return await apiRequest({ port, method, path, body,
      headers: { 'content-type': 'application/json', ...(app.key ? { authorization: `Bearer ${app.key}` } : {}), ...headers } })
  } catch (err) {
    if (err.transport && !app.exited) throw new RigError(`${err.message}: nothing was measured from this step on`)
    throw err
  }
}

async function cdpPage() {
  const body = await new Promise((res, rej) => {
    const r = httpRequest({ hostname: '127.0.0.1', port: cdpPort, path: '/json/list', timeout: 5000, agent: false }, (s) => { let b = ''; s.on('data', (c) => { b += c }); s.on('end', () => res(b)) })
    r.on('error', rej); r.end()
  })
  const page = JSON.parse(body).find((p) => p.type === 'page' && lib.isRendererPage(p.url, args.tree))
  if (!page) throw new Error('no rig page on the CDP port')
  return page
}

async function evaluate(expression) {
  const page = await cdpPage()
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('CDP socket failed')) })
  try {
    const reply = await new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error('CDP evaluate timed out')), 20_000)
      ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id === 1) { clearTimeout(t); res(d) } }
      ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }))
    })
    if (reply.result?.exceptionDetails) throw new Error(`renderer threw: ${JSON.stringify(reply.result.exceptionDetails).slice(0, 300)}`)
    return reply.result?.result?.value
  } finally { ws.close() }
}

async function assertInvisible(when) {
  const read = () => { try { return JSON.parse(readFileSync(windowStatus, 'utf8')) } catch { return null } }
  const status = await waitUntil(() => { const st = read(); return st?.windows?.length && st.windows.some((w) => w.shown) ? st : null }, 30_000, 500) ?? read()
  const problems = lib.rigWindowProblems(status)
  if (!status?.windows?.length) problems.push('no rig window reported')
  ev('rig-window', { when, problems })
  if (problems.length) throw new RigError(`a rig window may be on the founder's screen (${when}): ${problems.join('; ')}`)
}

async function startApp() {
  const electron = join(args.tree, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron')
  if (!existsSync(electron) || !existsSync(join(args.tree, 'dist/main/index.js'))) throw new RigError(`${args.tree} is not a built tree`)
  app.starts++
  const log = join(base, `electron-${app.starts}.log`)
  const fd = openSync(log, 'a')
  app.proc = spawn(electron, [args.tree, `--remote-debugging-port=${cdpPort}`], { cwd: args.tree, env, detached: true, stdio: ['ignore', fd, fd] })
  app.pgid = app.proc.pid
  app.exited = false
  app.proc.on('exit', (code, sig) => { app.exited = true; ev('app-exit', { pid: app.pgid, code, sig }) })
  ev('app-start', { pid: app.pgid, port, cdpPort, start: app.starts })
  const keyPath = join(dirs.userData, 'api-key')
  const up = await waitUntil(async () => {
    if (app.exited) throw new RigError(`the app exited during startup (${log})`)
    const r = await raw('GET', '/api/agents/active', null, { authorization: 'Bearer rig-bootstrap' }).catch(() => null)
    return r && existsSync(keyPath)
  }, 180_000)
  if (!up) throw new RigError(`the app's API never answered on ${port}`)
  app.key = readFileSync(keyPath, 'utf8').trim()
  if (!await waitUntil(() => cdpPage().catch(() => null), 90_000)) throw new RigError('no renderer page on the CDP port')
  await assertInvisible(`after start ${app.starts}`)
  if (!app.projectId) {
    const p = await raw('POST', '/api/projects', { name: 'Codex start check', projectPath: cwdRun })
    app.projectId = p.json?.id ?? p.json?.projectId
    if (!app.projectId) throw new RigError(`could not register the rig project: ${p.status} ${JSON.stringify(p.json).slice(0, 200)}`)
    ev('project', { id: app.projectId, path: cwdRun })
  }
}

async function stopApp(why) {
  if (!app.proc || app.exited) return
  try { await assertInvisible(`before stop: ${why}`) } catch (err) { ev('window-problem', { err: String(err) }) }
  ev('app-stop', { why, pid: app.pgid })
  try { process.kill(app.pgid, 'SIGTERM') } catch { /* gone */ }
  if (!await waitUntil(() => app.exited, 45_000, 250)) ev('app-stop-timeout', { pid: app.pgid })
  let left = []
  try { left = execFileSync('pgrep', ['-g', String(app.pgid)], { encoding: 'utf8' }).split('\n').filter(Boolean).map(Number) } catch { /* empty */ }
  for (const p of left) { try { process.kill(p, 'SIGKILL') } catch { /* gone */ } }
  if (left.length) ev('reaped-app', { pids: left })
  await waitUntil(() => app.exited, 5000, 250)
  app.proc = null
}

// ── evidence ────────────────────────────────────────────────────────────────
function argvRows() { return parseArgvLog(readFileSync(argvLog, 'utf8')) }
const argvSince = (pane, since) => argvRows().filter((r) => pane.ptyIds.has(r.pane) && r.at >= since - 2000)
const alive = (pid) => { try { process.kill(pid, 0); return true } catch { return false } }
const childPids = (pid) => { try { return execFileSync('pgrep', ['-P', String(pid)], { encoding: 'utf8' }).split('\n').filter(Boolean).map(Number) } catch { return [] } }

/** The rollouts this codex (and its children) hold open: names only, from lsof of exact pids. s2: each pid once, and
 *  no host or port name lookups (-n -P: only file paths are read); a slow lsof is put on the timeline. */
function openRollouts(pid) {
  const children = childPids(pid)
  const pids = [...new Set([pid, ...children, ...children.flatMap(childPids)])]
  const out = new Set()
  const t = Date.now()
  for (const p of pids) {
    try {
      for (const l of execFileSync('lsof', ['-n', '-P', '-p', String(p), '-Fn'], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }).split('\n')) {
        if (l.startsWith('n') && l.includes('/.codex/sessions/') && l.endsWith('.jsonl')) out.add(l.slice(1))
      }
    } catch { /* gone */ }
  }
  if (Date.now() - t > 2000) ev('slow-lsof', { pid, pids: pids.length, ms: Date.now() - t })
  return [...out]
}

/** The first record of a rollout THIS rig's codex holds: what codexCliSessionMeta checks (source, cwd, size). */
function rolloutMeta(path) {
  let fd
  try {
    fd = openSync(path, 'r')
    const buf = Buffer.alloc(Math.min(statSync(path).size, 4 * 1024 * 1024))
    const n = readSync(fd, buf, 0, buf.length, 0)
    const text = buf.subarray(0, n).toString('utf8')
    const end = text.indexOf('\n')
    const first = end < 0 ? text : text.slice(0, end)
    const rec = JSON.parse(first)
    const m = rec.payload ?? {}
    return { type: rec.type, id: m.id, source: m.source, originator: m.originator, cliVersion: m.cli_version, cwd: m.cwd,
      sourceRaw: JSON.stringify(m.source ?? null).slice(0, 200), threadSource: m.thread_source, firstLineBytes: Buffer.byteLength(first), lines: text.split('\n').filter(Boolean).length }
  } catch (err) { return { error: String(err).slice(0, 200) } }
  finally { if (fd !== undefined) closeSync(fd) }
}

/** The last agent message in a rollout this rig's codex holds (to read the answer). */
function lastAgentText(path) {
  try {
    const lines = readFileSync(path, 'utf8').split('\n').filter(Boolean)
    for (let i = lines.length - 1; i >= 0; i--) {
      const r = JSON.parse(lines[i])
      const p = r.payload ?? {}
      if (r.type === 'event_msg' && p.type === 'agent_message' && typeof p.message === 'string') return p.message.slice(0, 200)
      if (r.type === 'response_item' && p.role === 'assistant') return JSON.stringify(p.content ?? '').slice(0, 200)
    }
  } catch { /* unreadable */ }
  return null
}

const journal = (pane) => { try { return readFileSync(join(dirs.userData, 'scrollback', `${pane.paneId}.log`), 'utf8') } catch { return '' } }
/** The journal from byte `from` on; the whole journal if it was cut or started over since. */
const journalFrom = (pane, from) => { const j = journal(pane); return j.length >= from ? j.slice(from) : j }
function screen(step, pane, fromBytes = 0) {
  const text = strip(journalFrom(pane, fromBytes))
  writeFileSync(join(args.out, 'screens', `${step}-${pane.name}.txt`), text)
  return text
}

/** Read the actual classifier in the secondary app. When answering, check the pane and send the key
 *  in the same renderer call, with no journal replay or session lookup between them. */
async function classifiedPane(pane, answer = false) {
  return evaluate(`(async () => {
    const rows = await window.workspace.agentPanes()
    const p = rows.find(r => r.paneId === ${JSON.stringify(pane.paneId)} && r.provider === 'codex')
    if (!p) return null
    const occurrence = p.sessionId + ':' + p.dialogSince
    const answered = ${answer} && p.dialog === 'codex-restricted' && Number.isFinite(p.dialogSince)
      && occurrence !== ${JSON.stringify(pane.lastRestricted ?? null)}
    if (answered) window.workspace.writeTerminal(p.sessionId, '\\r')
    return { sessionId: p.sessionId, dialog: p.dialog, occurrence, answered }
  })()`)
}

const human = { panes: [], timer: null, busy: false }
async function answerRestricted(pane) {
  const to = journal(pane).length
  const live = await classifiedPane(pane, true)
  if (!live?.answered) return false
  pane.sessionId = live.sessionId
  pane.ptyIds.add(live.sessionId)
  pane.lastRestricted = live.occurrence
  pane.restrictedTo = to
  pane.restricted.push(Date.now())
  ev('human-enter', { name: pane.name, screen: 'open restricted', count: pane.restricted.length })
  return true
}
function watchRestricted() {
  human.timer = setInterval(async () => {
    if (human.busy || app.exited) return
    human.busy = true
    try { for (const p of human.panes) await answerRestricted(p).catch((e) => ev('human-enter-failed', { name: p.name, err: String(e) })) }
    finally { human.busy = false }
  }, 1500)
}

async function rows() {
  const r = await raw('GET', '/api/agents/active?archived=include')
  return Array.isArray(r.json) ? r.json : (r.json?.agents ?? r.json?.panes ?? [])
}
const row = async (pane) => (await rows()).find((x) => x.paneId === pane.paneId) ?? null

async function leafOf(pane) {
  const tab = await evaluate(`window.workspace.tabs.get(${JSON.stringify(pane.tabId)})`).catch((e) => ({ error: String(e) }))
  const walk = (n) => !n ? null : n.id === pane.paneId ? n : n.kind === 'branch' ? walk(n.a) ?? walk(n.b) : null
  const leaf = walk(tab?.tree)
  return leaf ? { codexSessionId: leaf.codexSessionId ?? null, codexSessionSource: leaf.codexSessionSource ?? null, codexRolloutPath: leaf.codexRolloutPath ?? null, archived: leaf.archived ?? null } : { tree: tab?.error ?? 'leaf not found' }
}

/** s2 r3: each pane's entry lands in `out` once its reads complete, so what was measured survives a later pane's stop. */
async function snapshot(step, panes, out = {}) {
  for (const p of panes) {
    const r = await row(p)
    if (r?.sessionId) p.ptyIds.add(r.sessionId)
    const live = argvRows().filter((x) => p.ptyIds.has(x.pane) && alive(x.pid)).at(-1)
    const rollouts = live ? openRollouts(live.pid) : []
    out[p.name] = {
      state: r?.state ?? null, archived: r?.archived ?? null, liveness: r?.liveness ?? null, sessionId: r?.sessionId ?? null,
      codexSessionId: r?.codexSessionId ?? null, leaf: await leafOf(p),
      codexPid: live?.pid ?? null, rollouts: rollouts.map((f) => ({ file: f.split('/').slice(-4).join('/'), meta: rolloutMeta(f) })),
    }
  }
  ev('snapshot', { step, panes: out })
  return out
}

// ── panes ───────────────────────────────────────────────────────────────────
async function showTab(pane) {
  const r = await raw('POST', `/api/tabs/${pane.tabId}/activate`, {})
  return r.status
}

async function spawnCodex(name, cwd) {
  const r = await raw('POST', '/api/panes', { kind: 'codex', cwd, projectId: app.projectId, title: `rig ${name}`, isolate: false })
  if (r.status !== 200 || !r.json?.paneId) throw new RigError(`could not open ${name}: ${r.status} ${JSON.stringify(r.json).slice(0, 300)}`)
  const pane = { name, cwd, paneId: r.json.paneId, tabId: r.json.tabId, ptyIds: new Set(), restricted: [], restrictedTo: 0 }
  human.panes.push(pane)
  const x = await waitUntil(async () => { const w = await row(pane); return w?.sessionId ? w : null }, 60_000)
  if (!x) throw new RigError(`${name} never listed`)
  pane.sessionId = x.sessionId
  pane.ptyIds.add(x.sessionId)
  ev('pane', { name, paneId: pane.paneId, tabId: pane.tabId, sessionId: pane.sessionId, cwd })
  return pane
}

/** Codex is up and drawing: a codex process for this PTY, and its screen has painted its composer. */
async function waitCodexUp(pane, since, why) {
  await showTab(pane)
  const ok = await waitUntil(async () => {
    if (app.exited) throw new RigError('the app exited')
    const w = await row(pane)
    if (w?.sessionId) { pane.sessionId = w.sessionId; pane.ptyIds.add(w.sessionId) }
    const live = await classifiedPane(pane)
    if (!w || !live || live.sessionId !== w.sessionId) return null
    if (live.dialog === 'trust') throw new RigError(`${pane.name}: Codex asks to trust ${pane.cwd} (never answered by the rig)`)
    const launched = argvSince(pane, since).at(-1)
    // 332: up only once this launch's "Open restricted" was answered (its composer arrow drew before the screen did,
    // build 1), nothing after that answer is another screen, and Codex is past "loading" (codexReady; Codex review r1).
    const answered = pane.restricted.some((t) => t >= since)
    const after = strip(journalFrom(pane, pane.restrictedTo ?? 0))
    if (live.dialog) return null
    return launched && alive(launched.pid) && !['starting', 'asleep'].includes(w.state) && answered && codexReady(after) ? launched : null
  }, 150_000, 1500)
  ev('codex-up', { name: pane.name, why, ok: !!ok, argv: ok?.argv ?? null, pid: ok?.pid ?? null, state: (await row(pane))?.state })
  return ok
}

async function ask(pane, prompt, expect, step, by = {}) {
  const from = journal(pane).length
  const sentAt = Date.now()
  const r = await raw('POST', '/api/agents/queue-input', { paneId: pane.paneId, prompt, ...(by.message ? { interactionKind: 'message' } : {}) })
  ev('ask', { name: pane.name, step, status: r.status, reply: JSON.stringify(r.json).slice(0, 300) })
  const seen = await waitUntil(() => {
    const s = strip(journalFrom(pane, from))
    return expect.test(s) ? true : null
  }, 240_000, 2000)
  const text = screen(step, pane, from)
  return { sentAt, status: r.status, reason: r.json?.reason ?? null, parked: !!r.json?.parked, matched: !!seen, tail: text.slice(-600) }
}

async function sleepPane(pane, step) {
  const live = argvRows().filter((x) => pane.ptyIds.has(x.pane) && alive(x.pid)).at(-1)
  const out = await evaluate(`window.workspace.tabs.archivePane(${JSON.stringify(pane.tabId)}, ${JSON.stringify(pane.paneId)})`).catch((e) => ({ error: String(e) }))
  const gone = live ? await waitUntil(() => !alive(live.pid), 60_000) : true
  // s2 r3: a refused sleep says why (the app's keeps); release312's live run had C "skipped" with no reason on record.
  ev('sleep', { name: pane.name, step, outcome: out?.outcome ?? out, detail: out?.detail ?? null, keeps: out?.keeps ?? null, codexPid: live?.pid ?? null, codexExited: !!gone })
  return out?.outcome === 'archived'
}

const suffixOf = (step) => `-BACK${step.replace(/\D/g, '')}`

/** r2: the pane's newest codex has stayed up for `ms` (a failed TUI bootstrap exits ~16 s in; 307 relaunches a resume
 *  once). Null when no codex is running for the pane any more (a bare shell: nothing is typed into it). */
async function settled(pane, since, ms = 30_000) {
  return waitUntil(async () => {
    const w = await row(pane)
    if (w?.sessionId) { pane.sessionId = w.sessionId; pane.ptyIds.add(w.sessionId) }
    const last = argvSince(pane, since).at(-1)
    return last && alive(last.pid) && Date.now() - last.at >= ms ? last : null
  }, 120_000, 1500)
}
const bootErrors = (pane, from) => bootErrorLines(strip(journalFrom(pane, from)))

/** `since`: launches from then on count as this wake's (after a reopen: the reopen, since the app may already have
 *  restored the pane live, e.g. its focused tab, before the wake). */
async function wakeAndAsk(pane, how, step, since = Date.now()) {
  const from = journal(pane).length
  let wake = null
  const suffix = suffixOf(step)
  const question = `445 rig check (${step}): which word did I ask you to remember earlier in this conversation? Reply with that word followed by ${suffix}. If you do not know it, reply with the word NOPE followed by ${suffix}.`
  const expect = new RegExp(`(?:[A-Z]+-445[ABC]|NOPE)${suffix}`)
  const attempts = []
  if (how === 'message') {
    // The message itself wakes the pane (437 r17): it is delivered to the resumed agent.
    const r = await raw('POST', '/api/agents/queue-input', { paneId: pane.paneId, prompt: question, interactionKind: 'message' })
    wake = { status: r.status, reply: JSON.stringify(r.json).slice(0, 300) }
    attempts.push({ via: 'the waking message', status: r.status, reason: r.json?.reason ?? null })
  } else if (how === 'unarchive') {
    const r = await raw('POST', '/api/agents/unarchive', { paneIds: [pane.paneId] })
    wake = { status: r.status, reply: JSON.stringify(r.json).slice(0, 300) }
  } else {
    wake = await evaluate(`window.workspace.tabs.revealPane(${JSON.stringify(pane.paneId)})`).catch((e) => ({ error: String(e) }))
  }
  ev('wake', { name: pane.name, how, step, wake })
  let original = null, waited = false, seen = null, stop = null
  try {
    await waitCodexUp(pane, since, `${step} ${how}`)
    // Review r1: a wake BY a message passes only when that message is answered, through the app's own delivery and
    // relaunches (time for two dying starts and their backoff). The asks below are then diagnostic only.
    original = how === 'message' ? await waitUntil(() => expect.test(strip(journalFrom(pane, from))) || null, 150_000, 2000) : null
    waited = true
    seen = original
    // Ask (again) once the pane's codex has stayed up; a second time if that brief was not taken either.
    for (let i = 0; !seen && i < 2; i++) {
      const up = await settled(pane, since)
      if (!up) { attempts.push({ via: 'no codex running: not typed into the bare shell' }); break }
      const a = await ask(pane, question, expect, `${step}-ask${i + 1}`)
      attempts.push({ via: `ask ${i + 1}`, status: a.status, reason: a.reason, matched: a.matched })
      seen = a.matched
    }
  } catch (err) {
    // s2 r2 (Codex review): the API failed (a rig error) after this wake's evidence may already decide it. Keep what
    // is proven (below), then stop the run with the error; a wake with nothing proven stops at once.
    if (!(err instanceof RigError)) throw err
    stop = err
    attempts.push({ via: 'stopped', error: err.message })
  }
  const launched = argvSince(pane, since)
  const live = launched.filter((x) => alive(x.pid)).at(-1)
  const rollouts = live ? openRollouts(live.pid) : []
  // r3: the verdict's answer, from Codex's own record (each open rollout's session_meta id and last agent message).
  const answers = rollouts.map((f) => ({ id: rolloutMeta(f).id ?? null, text: lastAgentText(f) }))
  const rolloutAnswer = answers.map((a) => a.text).filter(Boolean)
  // Diagnostic only: the screen's LAST match. Codex streams a reply, so earlier matches can be fragments of it.
  const said = [...strip(journalFrom(pane, from)).matchAll(new RegExp(expect.source, 'g'))].at(-1)?.[0] ?? null
  const cameBack = answers.some((a) => (!pane.firstId || a.id === pane.firstId) && a.text?.includes(`${pane.word}${suffix}`))
  const wakeMessage = how === 'message' && waited ? { answered: !!original, resentAnswered: !original && !!seen } : undefined
  if (stop && !resumeEstablishedFailure({ name: pane.name, firstId: pane.firstId, launches: launched, wakeMessage })) throw stop
  const result = { name: pane.name, how, step, suffix, wake: wake?.reply ?? wake, attempts, wakeMessage,
    launches: launched.map((x) => ({ at: new Date(x.at).toISOString().slice(11, 19), argv: x.argv.join(' '), pid: x.pid, alive: alive(x.pid) })),
    bootErrors: bootErrors(pane, from), resumedIds: [...new Set(launched.map((x) => (x.argv[0] === 'resume' ? x.argv[1] : 'fresh codex')))],
    firstId: pane.firstId ?? null, said, rollouts: rollouts.map((f) => f.split('/').slice(-1)[0]), answers, rolloutAnswer, cameBack }
  screen(step, pane, from)
  ev('wake-result', result)
  return stop ? { ...result, stop } : result
}

/** r2: fresh spawns, as a lead spawns a worker: one brief each; was it taken, did Codex start, did it answer? */
async function freshSpawn(name, cwd, word) {
  const t = Date.now()
  const pane = await spawnCodex(name, cwd)
  pane.word = word
  await waitCodexUp(pane, t - 5000, 'fresh spawn')
  const a = await ask(pane, `445 rig: remember the word ${word}. Reply with that word in lower case and nothing else.`, new RegExp(word.toLowerCase()), `fresh-${name}`)
  await sleep(20_000)
  // s2 r2 (Codex review): an unanswered brief is a FAIL already; a failing API after it only stops the run (below).
  let stop = null
  const rowNow = await row(pane).then((r) => ({ state: r?.state, liveness: r?.liveness, availability: r?.availability, codexSessionId: r?.codexSessionId }))
    .catch((err) => { if (!(err instanceof RigError) || a.matched) throw err; stop = err; return { error: err.message } })
  const result = { name, cwd, brief: { status: a.status, reason: a.reason, matched: a.matched },
    launches: argvSince(pane, t - 5000).map((x) => ({ at: new Date(x.at).toISOString().slice(11, 19), argv: x.argv.join(' '), pid: x.pid, alive: alive(x.pid) })),
    bootErrors: bootErrors(pane, 0), row: rowNow }
  ev('fresh-result', result)
  // 643: the pane rides along (out of the report) for the turn-end step.
  return stop ? { ...result, stop, pane } : { ...result, pane }
}

/**
 * 643 (641c): a message sent while the pane's turn runs. The turn is a long list (no tools, so no approval can stop it);
 * the message is sent once the pane reads working and its rollout shows the turn started and not ended. `draft`: the
 * human's text goes into the composer first; after the turn ends nothing may be typed for 45 s, then the human clears it
 * (backspaces, the human key path) and the message must go by itself. Nothing is clicked. A retry (attempt 2) only when
 * the turn ended before the send, with a longer list.
 */
async function turnEndDelivery(pane, { draft = false, startBy = 'brief', attempt = 1 } = {}) {
  const live = argvRows().filter((x) => pane.ptyIds.has(x.pane) && alive(x.pid)).at(-1)
  const rollout = live ? openRollouts(live.pid)[0] : null
  if (!rollout) throw new RigError(`${pane.name}: no codex rollout open for the turn-end step`)
  const lines = () => { try { return readFileSync(rollout, 'utf8').split('\n').filter(Boolean) } catch { return [] } }
  const hex = randomBytes(3).toString('hex')
  const token = `TURNEND-${draft ? 'D' : 'C'}-${hex}`
  const step = `turn-end-${startBy}${draft ? '-draft' : ''}${attempt > 1 ? '-2' : ''}`
  const from = journal(pane).length
  const askedAt = Date.now()
  const list = `643 rig: write the whole numbers from 1 to ${300 * attempt}, one per line, and nothing else. Then a last line with exactly: DONE`
  // `brief`: Workspace types it (a lead's brief: what follows waits on the serial fence); `human`: the human types it and
  // presses Enter in the composer (renderer key path: what follows waits on the working hold).
  if (startBy === 'human') {
    await evaluate(`(window.workspace.writeTerminal(${JSON.stringify(pane.sessionId)}, ${JSON.stringify(list)}), true)`)
    await sleep(500)
    await evaluate(`(window.workspace.writeTerminal(${JSON.stringify(pane.sessionId)}, '\\r'), true)`)
    ev('turn-end-ask', { name: pane.name, step, by: 'human keys' })
  } else {
    const go = await raw('POST', '/api/agents/queue-input', { paneId: pane.paneId, prompt: list })
    ev('turn-end-ask', { name: pane.name, step, status: go.status, reply: JSON.stringify(go.json).slice(0, 200) })
  }
  const turnOf = () => codexTurns(lines()).find((t) => t.startedAt != null && t.startedAt >= askedAt - 2_000) ?? null
  const working = await waitUntil(async () => { const t = turnOf(); const w = await row(pane); return t && t.endedAt == null && w?.state === 'working' ? { turn: t, state: w.state } : null }, 120_000, 300)
  const f = { name: `${pane.name} (${draft ? 'a message held behind the human\'s draft at turn end' : `a message to a pane working on ${startBy === 'human' ? 'the human\'s' : 'Workspace\'s'} prompt, typed at turn end`})`, step, token, startBy, rollout: rollout.split('/').at(-1) }
  if (!working) return { ...f, precondition: 'the pane was never seen working on its turn', busy: turnOf() }
  if (draft) {
    f.draftText = `rig human draft ${hex}`
    await evaluate(`(window.workspace.writeTerminal(${JSON.stringify(pane.sessionId)}, ${JSON.stringify(f.draftText)}), true)`)
    await sleep(500)
  }
  f.sentAt = Date.now()
  const r = await raw('POST', '/api/agents/queue-input', { paneId: pane.paneId, prompt: `Message ${token} for you. Reply with exactly: ACK ${token}`, interactionKind: 'message' })
  f.sent = { status: r.status, parked: r.json?.parked === true, reason: r.json?.reason ?? null, deliverOn: r.json?.deliverOn ?? null }
  ev('turn-end-sent', { name: pane.name, step, ...f.sent, turn: turnOf() })
  const ended = await waitUntil(() => turnOf()?.endedAt ?? null, 240_000, 1_000)
  if (draft && ended) {
    await sleep(45_000)
    f.heldWhileDraft = codexPromptsWith(lines(), token).count === 0
    await evaluate(`(window.workspace.writeTerminal(${JSON.stringify(pane.sessionId)}, ${JSON.stringify('\x7f'.repeat(f.draftText.length))}), true)`)
    f.clearedAt = Date.now()
    ev('turn-end-draft-cleared', { name: pane.name, heldWhileDraft: f.heldWhileDraft })
  }
  if (ended) {
    const landed = await waitUntil(() => codexPromptsWith(lines(), token).count > 0 || null, draft ? 120_000 : 180_000, 1_000)
    // Let it answer, so the pane is idle for whatever follows; the answer is diagnostic only.
    f.answered = landed ? !!await waitUntil(() => (codexTurns(lines()).at(-1)?.endedAt ? true : null), 120_000, 2_000) : false
    await sleep(3_000)
  }
  const prompts = codexPromptsWith(lines(), token)
  f.busy = turnOf()
  f.midTurnAtSend = !!f.busy && (f.busy.endedAt == null || f.busy.endedAt > f.sentAt)
  f.promptCount = prompts.count
  f.prompts = prompts.prompts.map((p) => ({ at: p.at, text: p.text.slice(0, 400) }))
  if (f.draftText) f.draftSubmitted = codexPromptsWith(lines(), f.draftText).count > 0
  screen(step, pane, from)
  ev('turn-end-result', f)
  if (!f.midTurnAtSend && f.busy?.endedAt && attempt === 1) {
    ev('turn-end-retry', { name: pane.name, step, why: 'the turn ended before the message was sent' })
    return turnEndDelivery(pane, { draft, startBy, attempt: 2 })
  }
  return f
}

// ── teardown ────────────────────────────────────────────────────────────────
function reapCodex() {
  const pids = new Set()
  for (const r of argvRows()) if (alive(r.pid)) { pids.add(r.pid); for (const c of childPids(r.pid)) pids.add(c) }
  for (const p of pids) { try { process.kill(p, 'SIGKILL') } catch { /* gone */ } }
  if (pids.size) ev('reaped-codex', { pids: [...pids] })
}

function copyCodexLog() {
  try {
    const log = readFileSync(join(dirs.userData, 'logs', 'main.log'), 'utf8')
    writeFileSync(join(args.out, 'main-codex.log'), log.split('\n').filter((l) => /codex|resume|relaunch|launch fail|exited/i.test(l)).join('\n') + '\n')
  } catch (err) { ev('no-main-log', { err: String(err) }) }
}

// ── the run ─────────────────────────────────────────────────────────────────
const report = { tree: args.tree, runId, cwdRun, codex: spawnSync(REAL_CODEX, ['--version'], { encoding: 'utf8', timeout: 20_000 }).stdout?.trim(), steps: {} }
let exitCode = 0
const results = []
/** One verdict, named after its scenario (the report lists each). */
const judged = (fn, input) => results.push({ scenario: input.name, ...fn(input) })
try {
  if (!existsSync(args.cwdRoot)) throw new RigError(`${args.cwdRoot} does not exist: pass --cwd-root <a folder Codex trusts> (or HW_SOAK_CWD_ROOT)`)
  await startApp()
  watchRestricted()
  const A = await spawnCodex('A', cwds.shared)
  const B = await spawnCodex('B', cwds.shared)
  const C = await spawnCodex('C', cwds.solo)
  const panes = [A, B, C]
  A.word = 'MAPLE-445A'; B.word = 'CEDAR-445B'; C.word = 'BIRCH-445C'
  const t0 = Date.now()
  for (const p of panes) { await waitCodexUp(p, t0 - 60_000, 'first start'); screen('start', p) }
  // 332 (577's wall): every first start here is in a subfolder of a trusted folder, so each must have shown the screen.
  for (const p of panes) judged(restrictedVerdict, { name: `${p.name} (first start in a subfolder of a trusted folder shows "Open restricted")`, answered: p.restricted.length })
  // B before A: briefs landing out of spawn order is the shape that once cross-bound same-cwd panes (269 #133).
  report.steps.turn1 = {}
  report.steps.bound1 = {}
  const judgeFresh = (p) => judged(freshVerdict, { name: `${p.name} (fresh)`, answered: report.steps.turn1[p.name].matched, codexSessionId: report.steps.bound1[p.name]?.codexSessionId ?? null, bootErrors: bootErrors(p, 0) })
  try {
    for (const p of [B, A, C]) {
      await showTab(p)
      report.steps.turn1[p.name] = await ask(p, `codex-start-check: remember the word ${p.word}. Reply with that word in lower case and nothing else.`, new RegExp(p.word.toLowerCase()), 'turn1')
    }
    await sleep(35_000) // the hook binds at the turn; the guess at +3/+10 s and the 15 s sweep
    await snapshot('bound1', panes, report.steps.bound1)
  } catch (err) {
    // s2 r2/r3 (Codex reviews): what was measured before the stop is judged: a first brief already unanswered, and an
    // answered pane whose binding read completed. An answered pane whose read never completed is not judged.
    if (err instanceof RigError) for (const p of panes) if (report.steps.turn1[p.name] && (!report.steps.turn1[p.name].matched || report.steps.bound1[p.name])) judgeFresh(p)
    throw err
  }
  for (const p of panes) {
    const b = report.steps.bound1[p.name]
    p.firstId = b.rollouts[0]?.meta?.id ?? b.codexSessionId ?? null
    judgeFresh(p)
  }
  // Sleep, then wake A by a message, B by unarchive, C by a message.
  for (const p of panes) await sleepPane(p, 'sleep2')
  await sleep(5000)
  report.steps.wake2 = {}
  for (const [p, how] of [[A, 'message'], [B, 'unarchive'], [C, 'message']]) {
    const { stop, ...r } = await wakeAndAsk(p, how, 'wake2')
    report.steps.wake2[p.name] = r
    judged(resumeVerdict, { name: `${p.name} (asleep, woken by ${how})`, firstId: p.firstId, word: p.word, suffix: r.suffix, said: r.said, rollouts: r.answers, launches: r.launches.map((l) => ({ argv: l.argv.split(' ') })), bootErrors: r.bootErrors, wakeMessage: r.wakeMessage })
    if (stop) throw stop // s2 r2: its proven FAIL is recorded; the API is gone
  }
  await sleep(20_000)
  // Quit with the panes live, reopen on the same userData: they come back asleep; wake A and C by reveal, B by message.
  report.steps.beforeQuit = await snapshot('before-quit', panes)
  await stopApp('quit')
  reapCodex()
  await sleep(5000)
  const reopenAt = Date.now()
  await startApp()
  await sleep(10_000)
  report.steps.reopened = await snapshot('reopened', panes)
  report.steps.wake3 = {}
  for (const [p, how] of [[A, 'reveal'], [B, 'message'], [C, 'reveal']]) {
    const { stop, ...r } = await wakeAndAsk(p, how, 'wake3', reopenAt)
    report.steps.wake3[p.name] = r
    judged(resumeVerdict, { name: `${p.name} (after reopen, woken by ${how})`, firstId: p.firstId, word: p.word, suffix: r.suffix, said: r.said, rollouts: r.answers, launches: r.launches.map((l) => ({ argv: l.argv.split(' ') })), bootErrors: r.bootErrors, wakeMessage: r.wakeMessage })
    if (stop) throw stop
  }
  // Fresh spawns after the restart, one beside A and B, one alone.
  mkdirSync(join(cwdRun, 'solo2'), { recursive: true })
  const fresh = {}
  for (const [name, cwd, word] of [['D', cwds.shared, 'ASPEN-445D'], ['E', join(cwdRun, 'solo2'), 'OAK-445E']]) {
    const { stop, pane, ...f } = await freshSpawn(name, cwd, word)
    fresh[name] = pane
    report.steps[`fresh${name}`] = f
    judged(freshVerdict, { name: `${name} (fresh after reopen)`, answered: f.brief.matched, codexSessionId: f.row.codexSessionId, bootErrors: f.bootErrors })
    if (stop) throw stop
  }
  // 643 (641c): typed at turn end with no click (D: behind Workspace's brief, then behind the human's prompt), and never
  // onto the human's text (E).
  report.steps.turnEnd = {}
  for (const [p, startBy, draft] of [[fresh.D, 'brief', false], [fresh.D, 'human', false], [fresh.E, 'brief', true]]) {
    const t = await turnEndDelivery(p, { draft, startBy })
    report.steps.turnEnd[t.step] = t
    judged(turnEndVerdict, t)
  }
  report.verdict = checkVerdict(results)
  exitCode = report.verdict.pass ? 0 : 1
} catch (err) {
  // s2 r2 (Codex review): a FAIL recorded before the stop stands (1); only with none is a rig error "could not run".
  exitCode = stoppedExitCode({ rigError: err instanceof RigError, results })
  report.error = String(err?.stack ?? err).slice(0, 2000)
  ev('error', { err: report.error })
} finally {
  clearInterval(human.timer)
  report.restricted = Object.fromEntries(human.panes.map((p) => [p.name, p.restricted.length]))
  copyCodexLog()
  await stopApp('end of run').catch((e) => ev('stop-failed', { err: String(e) }))
  reapCodex()
  report.verdict ??= checkVerdict(results)
  writeFileSync(join(args.out, 'report.json'), JSON.stringify(report, null, 2) + '\n')
  const v = report.verdict
  writeFileSync(join(args.out, 'report.md'), [
    `# Codex release check: ${exitCode === 0 ? 'PASS' : exitCode === 2 ? 'COULD NOT RUN' : 'FAIL'}`, '',
    `Tree ${args.tree}, ${report.codex ?? 'codex ?'}, ${new Date().toISOString()}.`, '',
    ...(report.error ? ['## Error', '',
      ...(v.failures.length ? ['The run stopped on this error after the failures below were measured: they stand; the error is context.', ''] : []),
      '```', report.error, '```', ''] : []),
    `## Scenarios (${results.length})`, '',
    ...results.map((r) => `- ${r.pass ? 'PASS' : 'FAIL'}: ${r.pass ? r.scenario : r.why}${r.note ? ` (${r.note})` : ''}`), '',
    ...(v.notes.length ? ['## Notes', '', ...v.notes.map((n) => `- ${n}`), ''] : []),
    `Evidence: timeline.jsonl, codex-argv.log, main-codex.log, screens/ in ${args.out}.`, '',
  ].join('\n'))
  ev('done', { exitCode, failures: v.failures })
}
process.exit(exitCode)
