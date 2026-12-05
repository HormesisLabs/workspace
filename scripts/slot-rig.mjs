#!/usr/bin/env node
/**
 * 669 · Slot rig: which live slots agents doing nothing hold, on a SECONDARY Workspace (delivery-soak's SoakApp: own
 * userData, ports, invisible window, quit consent) with STUB agents only (scripts/slot-rig-stub.cjs; no real claude, no
 * account, no network). The budget is small (default 6) and filled with one pane per class: 2 at a usage limit, 1 on the
 * trust screen, 1 with no conversation (picker), 1 hung, 1 idle. Then 2 workers are opened (spawn demand) and a message
 * is queued to the second; the rig samples /api/heavy agentSlots + the pane list every 20 s for --minutes, then (unless
 * --no-restart) quits and restarts the app and checks what came back: the queued worker and its message.
 *
 *   node scripts/slot-rig.mjs [--tree <built tree>] [--out <dir>] [--budget 6] [--minutes 34] [--no-restart] [--keep]
 *
 * Output: <out>/timeline.jsonl, <out>/summary.json (per pane: first time held / not held, states seen), the app log under
 * <out>/rig/userData/logs. Exit 0 = ran (the summary is the measurement; the rig asserts nothing), 2 = could not run.
 */
import { mkdirSync, writeFileSync, appendFileSync, readFileSync, readdirSync, symlinkSync, chmodSync, rmSync, existsSync, mkdtempSync } from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { SoakApp, _makeRig as makeRig } from './delivery-soak.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const args = process.argv.slice(2)
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d }
const tree = resolve(opt('--tree', resolve(HERE, '..')))
const out = resolve(opt('--out', mkdtempSync(join(tmpdir(), 'hw-slot-rig-'))))
const budget = Number(opt('--budget', 6))
const minutes = Number(opt('--minutes', 34))
// 669c C1: `--scenario c1` = nothing lost across a restart (budget 3, 3 idle panes, a worker queued with a brief, two
// restarts; a live idle pane's message is the positive control). Default `slots` = the 669b class run above.
const scenario = opt('--scenario', 'slots')
mkdirSync(out, { recursive: true })
const t0 = Date.now()
const timeline = join(out, 'timeline.jsonl')
const ev = (what, data = {}) => {
  const line = { at: new Date().toISOString(), t: Math.round((Date.now() - t0) / 1000), what, ...data }
  appendFileSync(timeline, JSON.stringify(line) + '\n')
  console.log(`[slot-rig +${line.t}s] ${what}${Object.keys(data).length ? ' ' + JSON.stringify(data).slice(0, 400) : ''}`)
}

// The stub's account folder: a fake one inside the rig (nothing of a real account is read or written).
const acctDir = join(out, 'stub-account')
mkdirSync(join(acctDir, 'projects'), { recursive: true })
// Made-up account metadata (no token, no key): the app's sign-in check reads only `oauthAccount.accountUuid` (identity.ts).
writeFileSync(join(acctDir, '.claude.json'), JSON.stringify({ oauthAccount: { accountUuid: '66900000-0000-4000-8000-5107515ab000', emailAddress: 'slot-rig@example.invalid' }, hasCompletedOnboarding: true }, null, 2) + '\n')
const cwdRoot = join(out, 'p')
const stubDir = join(out, 'stub')
const reports = join(out, 'reports')
for (const d of [cwdRoot, stubDir, reports]) mkdirSync(d, { recursive: true })
const link = join(stubDir, 'claude')
rmSync(link, { force: true })
symlinkSync(process.execPath, link)
const rig = makeRig(out, { claude: link, accountConfigDir: acctDir, cwdRoot, model: 'haiku' })
// Pane folders live under the project the app registers (rig.cwdRoot): a secondary scopes history to its projects.
const paneRoot = rig.cwdRoot
// Replace the soak's wrapper: every launch runs the stub (as `claude`), on the fake account, refusing any other app.
const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`
writeFileSync(join(rig.bin, 'claude'), `#!/bin/sh
if [ "$HORMESIS_API_PORT" != ${q(rig.port)} ]; then echo "slot-rig: refusing: not the rig app's port" >&2; exit 97; fi
export CLAUDE_CONFIG_DIR=${q(acctDir)} SLOT_RIG_REPORTS=${q(reports)}
exec ${q(link)} ${q(join(HERE, 'slot-rig-stub.cjs'))} "$@"
`)
chmodSync(join(rig.bin, 'claude'), 0o755)
writeFileSync(join(rig.userData, 'settings.json'), JSON.stringify({ performance: { liveAgentBudget: budget, idleSuspendMinutes: 20 } }, null, 2) + '\n')

const app = new SoakApp({ rig, tree, ev })
const panes = {}
const seen = {}
const stubPids = () => readdirSync(reports).flatMap((f) => { try { return [JSON.parse(readFileSync(join(reports, f), 'utf8')).pid] } catch { return [] } })
async function sample(tag) {
  const [slots, rows] = await Promise.all([app.slots(), app.rows()])
  const held = new Map((slots?.held ?? []).map((h) => [h.paneId, h]))
  const stopped = new Set((slots?.stopped ?? []).map((h) => h.paneId))
  const now = Math.round((Date.now() - t0) / 1000)
  const view = {}
  for (const [name, p] of Object.entries(panes)) {
    const row = rows.find((r) => r.paneId === p.paneId)
    const h = held.get(p.paneId)
    const s = seen[name] ??= { states: {}, firstHeld: null, lastHeld: null, firstFree: null, whys: {} }
    const state = row?.state ?? 'missing'
    s.states[state] = (s.states[state] ?? 0) + 1
    if (h) { s.firstHeld ??= now; s.lastHeld = now; s.whys[h.why] = (s.whys[h.why] ?? 0) + 1 } else if (s.firstHeld !== null && s.firstFree === null) s.firstFree = now
    view[name] = `${state}${h ? ' HELD' : stopped.has(p.paneId) ? ' stopped' : ''}${row?.needs ? ` needs:${row.needs}` : ''}`
  }
  ev('sample', { tag, live: slots?.live, budget: slots?.budget, queued: slots?.queued, stopped: slots?.stopped?.length ?? 0, view })
}

const inbox = async (p) => p?.paneId ? (await app.api('GET', `/api/agents/inbox?paneId=${p.paneId}`)).json : null
let c1Result = null
let c2Result = null
let code = 0
try {
  await app.start()
  if (scenario === 'c1') await c1()
  else if (scenario === 'c2') await c2()
  else await slots()
} catch (err) {
  code = 2
  ev('rig-error', { error: err instanceof Error ? err.message : String(err) })
} finally {
  for (const pid of stubPids()) { try { process.kill(pid, 'SIGTERM') } catch { /* gone */ } }
  await app.stop('end of run').catch(() => {})
  for (const pid of stubPids()) { try { process.kill(pid, 'SIGKILL') } catch { /* gone */ } }
  if (c2Result) {
    const r = receipts(c2Result.tokens.TOKEN)
    const ok = c2Result.reviewerWasAsleep === true && c2Result.spawnStartedAfterSec !== null && c2Result.spawnStartedAfterSec <= 60 && c2Result.turns === 1 && r.length === 1 && r[0] === 'delivered'
    c2Result = { ...c2Result, receipts: r, verdict: ok
      ? `PASS: the spawn started ${c2Result.spawnStartedAfterSec}s after asking (idle ≥ 5 min taken); the brief to the ${c2Result.reviewerWasAsleep ? 'asleep ' : ''}reviewer took ONE turn ${c2Result.briefAcceptedAfterSec}s after sending, receipt delivered`
      : `FAIL: reviewer asleep before the brief=${c2Result.reviewerWasAsleep}, spawn started after ${c2Result.spawnStartedAfterSec}s, brief turns=${c2Result.turns} (after ${c2Result.briefAcceptedAfterSec}s), receipt ${r.join(',') || 'none'}` }
    ev('c2-verdict', c2Result)
    if (!ok && code === 0) code = 1
  }
  if (c1Result) {
    const r = { control: receipts(c1Result.tokens.CONTROL), token: receipts(c1Result.tokens.TOKEN) }
    const ok = c1Result.before.control === 1 && c1Result.after1.token === 1 && c1Result.after2.token === 1
      && r.control.length === 1 && r.control[0] === 'delivered' && r.token.length === 1 && r.token[0] === 'delivered'
    c1Result = { ...c1Result, receipts: r, verdict: ok
      ? 'PASS: the control and the queued brief each took ONE turn, once across two restarts, and each receipt reads delivered'
      : `FAIL: turns control=${c1Result.before.control} brief=${c1Result.after1.token}/${c1Result.after2.token} (after restart 1/2), receipts control=${r.control.join(',') || 'none'} brief=${r.token.join(',') || 'none'}` }
    ev('c1-verdict', c1Result)
    if (!ok && code === 0) code = 1
  }
  writeFileSync(join(out, 'summary.json'), JSON.stringify({ tree, scenario, budget, minutes, code, ...(c1Result ? { c1: c1Result } : {}), ...(c2Result ? { c2: c2Result } : {}), panes: Object.fromEntries(Object.entries(panes).map(([k, p]) => [k, { paneId: p.paneId, ...seen[k] }])) }, null, 2) + '\n')
  ev('done', { code, out })
  process.exit(code)
}

/** 669 r2: how many TURNS the pane's agent took with `token`: user entries in its stub's conversations (what the receiver
 *  accepted, not what was typed at it). */
function acceptedTurns(name, token) {
  const dir = join(acctDir, 'projects', join(paneRoot, name).replace(/[^a-zA-Z0-9]/g, '-'))
  let n = 0
  try {
    for (const f of readdirSync(dir)) if (f.endsWith('.jsonl')) for (const l of readFileSync(join(dir, f), 'utf8').split('\n')) {
      try { const e = JSON.parse(l); if (e.type === 'user' && String(e.message?.content ?? '').includes(token)) n++ } catch { /* partial line */ }
    }
  } catch { /* no conversation yet */ }
  return n
}
/** 669 r2: the receipt of each message carrying `token`, from the rig app's own interactions database (read-only). */
function receipts(token) {
  const r = spawnSync('sqlite3', ['-readonly', join(rig.userData, 'workspace.db'), `SELECT status FROM interactions WHERE normalized_text LIKE '%${token.replace(/'/g, '')}%' ORDER BY seq`], { encoding: 'utf8' })
  return r.status === 0 ? r.stdout.trim().split('\n').filter(Boolean) : [`unreadable: ${(r.stderr || '').trim().slice(0, 120)}`]
}
/** How many times each pane's stub received `token`, over every launch (`<folder>.typed.jsonl`). */
function typedCount(name, token) {
  try { return readFileSync(join(reports, `${name}.typed.jsonl`), 'utf8').split('\n').filter((l) => l.includes(token)).length } catch { return 0 }
}

async function c1() {
  const CONTROL = 'SLOTRIG-CONTROL-669', TOKEN = 'SLOTRIG-C1-669'
  for (const name of ['idle-1', 'idle-2', 'idle-3']) { mkdirSync(join(paneRoot, name), { recursive: true }); panes[name] = await app.spawnAgent(name, { cwd: join(paneRoot, name), title: `rig ${name}` }) }
  await sleep(45_000)
  await sample('filled')
  // Positive control: a live, idle stub takes a typed message (else nothing below means anything).
  const i1 = (await app.rows()).find((x) => x.paneId === panes['idle-1'].paneId)
  const c = await app.raw('POST', '/api/agents/queue-input', { sessionId: i1?.sessionId, prompt: `${CONTROL} for idle-1`, interactionKind: 'message' })
  ev('control-message', { status: c.status, reply: JSON.stringify(c.json).slice(0, 300) })
  // A worker opened at the full budget waits for a slot; its brief waits with it.
  mkdirSync(join(paneRoot, 'work-1'), { recursive: true })
  const w = await app.api('POST', '/api/panes', { kind: 'claude', cwd: join(paneRoot, 'work-1'), projectId: rig.projectId, title: 'rig work-1', account: rig.account })
  ev('spawn-work', { status: w.status, queued: w.json?.queued ?? null, why: w.json?.queuedReason ?? null })
  if (w.json?.paneId) panes['work-1'] = { name: 'work-1', paneId: w.json.paneId, tabId: w.json.tabId, cwd: join(paneRoot, 'work-1') }
  await sleep(5_000)
  const w1 = (await app.rows()).find((x) => x.paneId === panes['work-1']?.paneId)
  const m = await app.raw('POST', '/api/agents/queue-input', { sessionId: w1?.sessionId, prompt: `${TOKEN} brief for work-1`, interactionKind: 'message' })
  ev('message-work-1', { status: m.status, reply: JSON.stringify(m.json).slice(0, 300) })
  await sleep(30_000)
  await sample('before-restart')
  const before = { control: acceptedTurns('idle-1', CONTROL), controlTyped: typedCount('idle-1', CONTROL), token: acceptedTurns('work-1', TOKEN), inbox: JSON.stringify(await inbox(panes['work-1'])).slice(0, 300) }
  ev('before-restart', before)
  await app.stop('restart 1 (rules 6/7)')
  await app.start()
  let deliveredAt = null
  for (let i = 0; i < 16; i++) {
    await sample('after-restart-1')
    if (deliveredAt === null && acceptedTurns('work-1', TOKEN) > 0) deliveredAt = Math.round((Date.now() - t0) / 1000)
    await sleep(15_000)
  }
  const after1 = { token: acceptedTurns('work-1', TOKEN), typed: typedCount('work-1', TOKEN), deliveredAt, inbox: JSON.stringify(await inbox(panes['work-1'])).slice(0, 300) }
  ev('after-restart-1', after1)
  await app.stop('restart 2 (delivered once stays once)')
  await app.start()
  for (let i = 0; i < 6; i++) { await sample('after-restart-2'); await sleep(15_000) }
  const after2 = { token: acceptedTurns('work-1', TOKEN), control: acceptedTurns('idle-1', CONTROL) }
  ev('after-restart-2', after2)
  // The receipts are read once the app has stopped (finally): accepted turns AND receipts decide the verdict there.
  c1Result = { tokens: { CONTROL, TOKEN }, before, after1, after2 }
}

/** 669c C2 (rule 4): queued work takes an idle slot at 5 min, and a reviewer's brief to an ASLEEP reviewer wakes it by
 *  itself (never click-only). Budget 3: work-rev (the reviewer), idle-1, idle-2; after 5.5 min idle a spawn (idle-3) must start at once by
 *  sleeping the oldest idle pane; then a brief to the asleep reviewer must wake it, take ONE turn and settle delivered. */
async function c2() {
  const TOKEN = 'SLOTRIG-C2-REVIEW-669'
  for (const name of ['work-rev', 'idle-1', 'idle-2']) { mkdirSync(join(paneRoot, name), { recursive: true }); panes[name] = await app.spawnAgent(name, { cwd: join(paneRoot, name), title: `rig ${name}` }); await sleep(3_000) }
  const idleFrom = Date.now()
  while (Date.now() - idleFrom < 330_000) { await sample('idle'); await sleep(30_000) }
  mkdirSync(join(paneRoot, 'idle-3'), { recursive: true })
  const spawnAt = Date.now()
  const w = await app.api('POST', '/api/panes', { kind: 'claude', cwd: join(paneRoot, 'idle-3'), projectId: rig.projectId, title: 'rig idle-3', account: rig.account })
  if (w.json?.paneId) panes['idle-3'] = { name: 'idle-3', paneId: w.json.paneId, tabId: w.json.tabId }
  let startedAfter = null
  for (let i = 0; i < 12 && startedAfter === null; i++) {
    await sleep(5_000)
    const row = (await app.rows()).find((x) => x.paneId === panes['idle-3']?.paneId)
    if (row && row.state !== 'queued' && row.state !== 'asleep') startedAfter = Math.round((Date.now() - spawnAt) / 1000)
  }
  await sample('after-spawn')
  // C2 r2 (the agent's review): prove the reviewer was ASLEEP right before the brief, by its stable pane id in the app's own log
  // (`[archive] pane <id> archived (suspend); PTY released`), not by a row state that can lag. No proof: the verdict fails.
  const logFile = join(rig.userData, 'logs', 'main.log')
  // r3 (the agent's review): the reviewer's LATEST archive line decides: released and not resumed since (a released-then-resumed
  // reviewer is awake).
  const released = () => {
    try {
      const id = panes['work-rev'].paneId
      const lines = readFileSync(logFile, 'utf8').split('\n').filter((l) => l.includes(`[archive] pane ${id} `))
      const last = lines[lines.length - 1] ?? ''
      return last.includes('archived (suspend); PTY released')
    } catch { return false }
  }
  for (let i = 0; i < 20 && !released(); i++) await sleep(1_000)
  const rev = (await app.rows()).find((x) => x.paneId === panes['work-rev'].paneId)
  const asleepProof = released()
  ev('reviewer-before-brief', { state: rev?.state, ptyReleased: asleepProof })
  const m = await app.raw('POST', '/api/agents/queue-input', { sessionId: rev?.sessionId, prompt: `${TOKEN} review this lane`, interactionKind: 'message' })
  ev('brief', { status: m.status, reply: JSON.stringify(m.json).slice(0, 300) })
  const briefAt = Date.now()
  let acceptedAfter = null
  for (let i = 0; i < 24 && acceptedAfter === null; i++) { await sleep(5_000); if (acceptedTurns('work-rev', TOKEN) > 0) acceptedAfter = Math.round((Date.now() - briefAt) / 1000) }
  await sample('after-brief')
  c2Result = { tokens: { TOKEN }, reviewerWasAsleep: asleepProof, spawnStartedAfterSec: startedAfter, briefAcceptedAfterSec: acceptedAfter, turns: acceptedTurns('work-rev', TOKEN) }
  ev('c2-measured', c2Result)
}

async function slots() {
  const order = ['limit-1', 'limit-2', 'trust-1', 'picker-1', 'hung-1', 'idle-1']
  for (const name of order) { mkdirSync(join(paneRoot, name), { recursive: true }); panes[name] = await app.spawnAgent(name, { cwd: join(paneRoot, name), title: `rig ${name}` }) }
  await sleep(60_000)
  await sample('filled')
  for (const name of ['work-1', 'work-2']) {
    mkdirSync(join(paneRoot, name), { recursive: true })
    const r = await app.api('POST', '/api/panes', { kind: 'claude', cwd: join(paneRoot, name), projectId: rig.projectId, title: `rig ${name}`, account: rig.account })
    ev('spawn-work', { name, status: r.status, queued: r.json?.queued ?? null, why: r.json?.queuedReason ?? null })
    if (r.json?.paneId) panes[name] = { name, paneId: r.json.paneId, tabId: r.json.tabId, cwd: join(paneRoot, name) }
  }
  await sleep(5_000)
  const w2 = (await app.rows()).find((x) => x.paneId === panes['work-2']?.paneId)
  if (w2) {
    panes['work-2'].sessionId = w2.sessionId
    const m = await app.api('POST', '/api/agents/queue-input', { sessionId: w2.sessionId, prompt: 'SLOT-RIG-TOKEN-1 brief for work-2', interactionKind: 'message' })
    ev('message-work-2', { status: m.status, reply: JSON.stringify(m.json).slice(0, 300) })
  }
  const end = Date.now() + minutes * 60_000
  while (Date.now() < end) { await sample('run'); await sleep(20_000) }
  if (!args.includes('--no-restart')) {
    ev('inbox-before-restart', { work2: JSON.stringify(await inbox(panes['work-2'])).slice(0, 400) })
    for (const pid of stubPids()) { try { process.kill(pid, 0) } catch { /* gone */ } }
    await app.stop('restart (rule 6/7)')
    await app.start()
    for (let i = 0; i < 9; i++) { await sample('after-restart'); await sleep(20_000) }
    ev('inbox-after-restart', { work2: JSON.stringify(await inbox(panes['work-2'])).slice(0, 400) })
    const typed = (() => { try { return JSON.parse(readFileSync(join(reports, 'work-2.json'), 'utf8')).typed } catch { return null } })()
    ev('work-2-typed', { typed })
  }
}
