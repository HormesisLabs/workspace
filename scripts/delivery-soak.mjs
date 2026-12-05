#!/usr/bin/env node
/**
 * 324 · Delivery soak: agent-to-agent messages against the REAL app and the REAL `claude` CLI.
 *
 *   node scripts/delivery-soak.mjs [--short | --full | --scenarios A,B,…] [--tree <dir>] [--out <dir>]
 *        [--report <file.md>] [--update-from <older tree>] [--claude <bin>] [--account <id|label>] [--model haiku] [--keep]
 *
 * Why it exists: release265/266 lost every idle agent's wake hook 600 s after its turn (Claude kills an async hook at
 * its default timeout; lane 320). The unit tests mocked the hook runtime and never ran a real Claude idle past 10 min,
 * so "delivery between agents is broken completely" shipped. This runs the real thing:
 *
 *   - a SECONDARY Workspace instance from <tree> (its own userData, API port and CDP port; nothing of the founder's
 *     app, logs or settings is touched), Electron started directly so every pid is ours;
 *   - the tree's own boot install of Claude hooks (scripts/delivery-soak-install.mjs) into the rig's settings.json;
 *   - real Claude panes (a sender, two receivers) running haiku with ONLY the rig's settings
 *     (`--settings … --setting-sources project,local --strict-mcp-config`), on the launching CLAUDE_CONFIG_DIR's
 *     account (inherited; no credential file is read);
 *   - per scenario one message from the sender pane (x-hormesis-source-pane) through /api/agents/queue-input, and ONE
 *     invariant: the token lands in the receiver's transcript where the model sees it (wake / queued / hook context)
 *     within 60 s, and nothing is typed (lib classifyEntry).
 *
 * Scenarios (lib SCENARIOS): A idle 2 min · G busy (next tool) · H human draft · D sleep → wake (308) · B idle 15 min
 * · C idle 35 min · E quit → relaunch · F simulated update rewriting settings.json hooks, then idle 11 min
 * · I (318) sleep → wake, then the message is addressed by the receiver's PTY id from BEFORE the sleep
 * · M (578) an account move to a folder the rig made, then a message by the resumed Claude's hook. The login does not
 *   change: a second login would take credentials the rig must not copy. Needs `--account`, or a launching CLAUDE_CONFIG_DIR.
 * --short = A, D, G, H (founder-build's release gate, < 10 min); --full = all (the nightly; ~65 min).
 * K (571): a spawn queued at a full budget on a dirty shared tree. Its own scenario, just before M, never in the release gate: --scenarios K.
 * L (643, 640): its own pane is put at its weekly limit by the rig's stub `claude` (no walled account, no account change):
 *   Workspace must count it out of the live slots, hold a message to it, park it at red memory (the rig's: the app's own
 *   pressure read answers critical for that step) and, at the wake, hand the message once to the REAL Claude's hook. Last.
 *   643 r2: K and L wait until the app runs on each budget they write or put back (writeBudget). L starts only at a free
 *   slot, and its Sleep is retried while the app reads the pane busy (sleepWhenIdle).
 * E (643): an idle receiver restored with no terminal reads `archived` or `state: 'asleep'`; both take the asleep path.
 * W (L1): idle sleep by the app's own timer with only a SessionStart(resume) wake poll (no turn), no poll/process/slot
 *   while asleep (each pid seen to exit; an unknown pid fails), and one message by the pre-sleep PTY id wakes it once.
 *   By name only; needs a rig tree with FEATURES.idleClockV2 on.
 *
 * Output: <out>/timeline.jsonl (every event), <out>/report.json, <out>/report.md (and --report <file>), the app's own
 * log at <out>/rig/userData/logs/main.log. Exit 0 = every scenario passed; 1 = a scenario failed; 2 = the rig could
 * not run (no claude, trust dialog, app did not start) — never a silent pass; 3 (509) = the only misses are scenarios
 * NOT EXERCISED because the receiver's first output was a usage/rate-limit stop (the account, not the build).
 *
 * 509: `--account <id|label>` runs the rig's claude on that Workspace account's folder (CLAUDE_CONFIG_DIR, read from the
 * profiles list; no credential is read or copied) instead of the launching one. A `--claude` binary whose name is not
 * `claude` runs through a `claude` alias (a symlink in the rig): Workspace recognises the agent by that name.
 *
 * Isolation (LANE-RULES, 1 Oct and 4 Oct): every HORMESIS_* / CLAUDE_CODE_* / CLAUDECODE of the launching pane is
 * dropped; the rig's claude wrapper refuses to start unless its pane route is the soak app's port; teardown kills the
 * app's process group and the rig's claude processes by exact pid (found by the rig's unique settings path).
 */
import { spawn, execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync, readFileSync, appendFileSync, existsSync, chmodSync, realpathSync, mkdtempSync, openSync, rmSync, symlinkSync } from 'node:fs'
import { join, resolve, dirname, basename } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpdir, homedir, loadavg } from 'node:os'
import { request as httpRequest } from 'node:http'
import { createHash, randomBytes } from 'node:crypto'
import {
  SCENARIOS, pickScenarios, planPhases, estimateMs, findReceipt, transcriptsFor, promptSubmitted, toolUseSeen, mentions, rendererPageOf, projectSlug, CLAUDE_SLUG_MAX,
  appEnv, claudeWrapper, MERGE_SETTINGS_JS, RIG_WINDOW_JS, rigWindowProblems, zdotFiles, withoutPollTimeouts, pollEntries, receiverBrief, verdict, reportMarkdown, RECEIPT_WINDOW_MS,
  accountLimitIn, notExercised, exitCodeOf, accountConfigDir, effectiveModel, isSonnetModel, deliveriesWith, queuedVerdict,
  MOVE_TARGET_ACCOUNT_ID, MOVE_TARGET_FOREIGN_RULE, moveTargetFiles,
  restoredAsleep, limitStubJs, limitStopText, memoryShim, limitVerdict, budgetOf, slotFree, limitMoveVerdict, planReading,
  idleSleepPreflight, tempProfileRoots, idleSleepVerdict, idleDeliveryVerdict, renewalCycles,
} from './delivery-soak-lib.mjs'
import { bundleInstaller, runBootInstall } from './delivery-soak-install.mjs'
import { parseRoutes, runStatusStandard } from './delivery-soak-status.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const SOAK_ACCOUNT_ID = 'acct_soakrigq' // shared/accounts.ts ACCOUNT_ID_RE: acct_ + 8 of [a-z2-7]
/** 652 R: the second real account folder's profile in the rig's own store. */
const SOAK_ACCOUNT2_ID = 'acct_soakrsm2'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const load1 = () => loadavg()[0].toFixed(1)

// ── args ────────────────────────────────────────────────────────────────────
export function parseArgs(argv) {
  const a = { tree: resolve(HERE, '..'), model: 'haiku' }
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i]
    const v = () => argv[++i]
    if (k === '--short') a.short = true
    else if (k === '--full') a.full = true
    else if (k === '--scenarios') a.list = v()
    else if (k === '--tree') a.tree = resolve(v())
    else if (k === '--out') a.out = resolve(v())
    else if (k === '--report') a.report = resolve(v())
    else if (k === '--update-from') a.updateFrom = resolve(v())
    else if (k === '--claude') a.claude = v()
    else if (k === '--account') a.account = v()
    else if (k === '--account2') a.account2 = v()
    else if (k === '--model') a.model = v()
    else if (k === '--cwd-root') a.cwdRoot = resolve(v())
    else if (k === '--keep') a.keep = true
    else if (k === '--stills') a.stills = resolve(v())
    else if (k === '--dry-plan') a.dryPlan = true
    else throw new Error(`unknown argument ${k}`)
  }
  return a
}

class RigError extends Error {}

/** L1 r3 (review r2 item 4): every Claude profile a run containing W can touch, each checked by `idleSleepPreflight`:
 *  the launching folder (`--account` or CLAUDE_CONFIG_DIR) and, when R runs beside W, R's second account (the
 *  destination of its conversation copy). The rig's own move target is made inside the rig's temp base. */
export function idleSleepProfilesRefusal(opts, ids, { env = process.env, home = homedir(), tmp = tmpdir(), realpath = realpathSync } = {}) {
  const tmpRoots = tempProfileRoots({ tmp, realpath })
  const flags = (() => { try { return readFileSync(join(opts.tree, 'src', 'shared', 'feature-flags.ts'), 'utf8') } catch { return '' } })()
  const first = idleSleepPreflight({ launchDir: rigLaunchDir(opts, env), home, tmpRoots, flags, realpath })
  if (first) return first
  const second = ids.some((id) => SCENARIOS[id].resumeAccount)
  if (second) {
    if (!opts.account2Dir) return 'scenario R beside W needs its second account folder resolved before the rig starts'
    const r = idleSleepPreflight({ launchDir: opts.account2Dir, home, tmpRoots, flags, realpath })
    if (r) return `R's second account, in a run with W: ${r}`
  }
  return null
}

/** 509: the folder the rig hands Claude: `--account` (null = the default ~/.claude), else the launching pane's. */
export function rigLaunchDir(opts, env = process.env) {
  return opts.accountConfigDir !== undefined ? (opts.accountConfigDir ?? undefined) : (env.CLAUDE_CONFIG_DIR || undefined)
}

// ── the run ─────────────────────────────────────────────────────────────────
export async function runSoak(opts) {
  const ids = pickScenarios(opts)
  const startedAt = new Date()
  const out = opts.out ?? mkdtempSync(join(tmpdir(), `hw-delivery-soak-${startedAt.toISOString().slice(0, 10)}-`))
  mkdirSync(out, { recursive: true })
  const timelinePath = join(out, 'timeline.jsonl')
  const t0 = Date.now()
  const ev = (what, data = {}) => {
    const line = { at: new Date().toISOString(), t: Math.round((Date.now() - t0) / 1000), what, ...data }
    appendFileSync(timelinePath, JSON.stringify(line) + '\n')
    console.log(`[soak +${line.t}s] ${what}${Object.keys(data).length ? ' ' + JSON.stringify(data) : ''}`)
  }
  const meta = {
    date: startedAt.toISOString().slice(0, 10), startedAt: startedAt.toISOString(), tree: opts.tree, model: opts.model,
    scenarios: ids, loadBefore: load1(), notes: [],
  }
  ev('plan', { scenarios: ids, phases: planPhases(ids), estimateMin: Math.round(estimateMs(ids) / 60_000), out })
  if (opts.dryPlan) return { results: [], meta, out }

  if (opts.account !== undefined && opts.accountConfigDir === undefined) {
    const acct = accountConfigDir(JSON.parse(readFileSync(process.env.HW_ACCOUNT_PROFILES ?? join(homedir(), 'Library', 'Application Support', 'hormesis-workspace', 'account-profiles.json'), 'utf8')), opts.account)
    opts = { ...opts, accountConfigDir: acct.configDir }
    meta.account = `${acct.label} (${acct.id})`
    ev('account', { id: acct.id, label: acct.label, configDir: acct.configDir ?? '~/.claude' })
  }
  // 652 R: a second real signed-in account folder, used in place like --account (never read beyond what the app reads).
  if (opts.account2 !== undefined && opts.account2Dir === undefined) {
    const acct = accountConfigDir(JSON.parse(readFileSync(process.env.HW_ACCOUNT_PROFILES ?? join(homedir(), 'Library', 'Application Support', 'hormesis-workspace', 'account-profiles.json'), 'utf8')), opts.account2)
    if (!acct.configDir) throw new RigError('--account2 must name an account with its own folder (not the default ~/.claude)')
    opts = { ...opts, account2Dir: acct.configDir }
    meta.account2 = `${acct.label} (${acct.id})`
    ev('account2', { id: acct.id, label: acct.label, configDir: acct.configDir })
  }
  if (ids.some((id) => SCENARIOS[id].resumeAccount) && (!opts.accountConfigDir || !opts.account2Dir)) throw new RigError('scenario R needs --account <id> and --account2 <id>: two real signed-in account folders')
  // L1 W (review r1 item 4): a temporary profile and the flag, checked before anything is provisioned or any pane opens.
  const idleSleepRun = ids.some((id) => SCENARIOS[id].idleSleep)
  if (idleSleepRun) {
    const refusal = idleSleepProfilesRefusal(opts, ids)
    if (refusal) throw new RigError(refusal)
  }
  const rig = makeRig(out, { ...opts, moves: ids.some((id) => SCENARIOS[id].accountMove || SCENARIOS[id].limitMove), limit: ids.some((id) => SCENARIOS[id].limitStop), limitMove: ids.some((id) => SCENARIOS[id].limitMove), resume: ids.some((id) => SCENARIOS[id].resumeAccount) })
  // 652 R: what the run writes into each real account folder is listed afterwards (by mtime only; no file is read).
  const writeMark = rig.account2Dir ? join(rig.base, 'account-write-mark') : null
  if (writeMark) writeFileSync(writeMark, '')
  const app = new SoakApp({ rig, tree: opts.tree, ev })
  const results = []
  let code = 0
  try {
    meta.claudeVersion = claudeVersion(rig.realClaude)
    ev('rig', { claude: rig.realClaude, version: meta.claudeVersion, configDir: rig.configDir, port: rig.port, cdp: rig.cdpPort })
    rig.bundle = await bundleInstaller(opts.tree)
    if (opts.updateFrom) rig.oldBundle = await bundleInstaller(opts.updateFrom)
    // L1 W: the app logs every wake-poll arrival, so W counts the renewals the app received (rig-only switch).
    if (idleSleepRun) rig.env.HW_SOAK_LOG_WAKE_POLLS = '1'
    const inst = installChecked({ bundleDir: rig.bundle, tree: opts.tree, rig, env: rig.installEnv }, ev)
    meta.pollHooks = pollEntries(inst.hooks)
    ev('boot-install', { report: inst.report, polls: meta.pollHooks })
    await app.start()

    const panes = {}
    // 652 R alone: only the sender (R's lead) is opened, so the run stays within its turn budget per account.
    // The sender is then only R's spawner and caller: it gets no turn (the PM's limit of turns per real account).
    const resumeOnly = ids.every((id) => SCENARIOS[id].resumeAccount)
    const opened = resumeOnly ? ['sender'] : ['sender', 'r1', 'r2']
    for (const name of opened) panes[name] = await app.spawnAgent(name)
    for (const name of resumeOnly ? [] : opened) await app.brief(panes[name], receiverBrief(name))
    for (const name of resumeOnly ? [] : opened) await app.waitIdle(panes[name], 'after its brief', 180_000)
    // 324 r2: the hooks must reach the app. Every receiver's first turn ended with a Stop, which arms its wake poll;
    // none alive means the hooks never ran (a hook that fails to load still lets Claude run, and messages get typed).
    for (const name of opened.filter((n) => n !== 'sender')) {
      const polls = await waitUntil(() => { const p = listeningPolls(rig, panes[name]); return p !== 'none' && p !== 'unknown' ? p : null }, 30_000, 1_000)
      if (!polls) throw new RigError(`no wake poll is listening in ${name} after its first turn: the rig's hooks did not run (see ${join(rig.userData, 'logs', 'main.log')})`)
    }
    ev('panes-ready', Object.fromEntries(Object.entries(panes).map(([k, p]) => [k, { paneId: p.paneId, sessionId: p.sessionId }])))

    const ctx = { app, panes, rig, ev, opts, meta }
    for (const lanes of planPhases(ids)) {
      const laneResults = await Promise.all(lanes.map(async (lane) => {
        const rs = []
        for (const id of lane) {
          const r = await runScenarioWithRetry(ctx, id)
          ev('result', r)
          rs.push(r)
        }
        return rs
      }))
      results.push(...laneResults.flat())
    }
    code = exitCodeOf(results)
  } catch (err) {
    code = 2
    ev('rig-error', { error: err instanceof Error ? err.message : String(err) })
    meta.notes.push(`RIG ERROR (no verdict for the remaining scenarios): ${err instanceof Error ? err.message : String(err)}`)
    for (const id of ids) if (!results.some((r) => r.id === id)) results.push({ id, title: SCENARIOS[id].title, pass: false, why: 'not run (rig error)' })
  } finally {
    // 652 (PM, lane 654): end the rig's own agents FIRST, so the app has nothing busy and its quit guard ("Quit Hormesis
    // Workspace?", a native dialog on the founder's screen) never opens; then stop the app's own process group.
    reapRigClaudes(rig, ev)
    await app.stop('end of run')
    reapRigClaudes(rig, ev)
    if (writeMark) meta.notes.push(...accountWrites(rig, writeMark).map((l) => `R account writes: ${l}`))
    if (app.windowFailure && code !== 2) {
      code = 2
      meta.notes.push(`RIG ERROR: ${app.windowFailure.message}`)
      ev('rig-error', { error: app.windowFailure.message })
    }
    if (!opts.keep) { try { rmSync(rig.cwdRoot, { recursive: true, force: true }) } catch { /* left for the janitor */ } }
  }
  results.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id))
  meta.durationMs = Date.now() - t0
  meta.loadAfter = load1()
  meta.exitCode = code
  writeFileSync(join(out, 'report.json'), JSON.stringify({ meta, results }, null, 2) + '\n')
  const md = reportMarkdown({ results, meta })
  writeFileSync(join(out, 'report.md'), md)
  if (opts.report) { mkdirSync(dirname(opts.report), { recursive: true }); writeFileSync(opts.report, md) }
  ev('done', { exitCode: code, pass: results.filter((r) => r.pass).map((r) => r.id), fail: results.filter((r) => !r.pass && !r.notExercised).map((r) => r.id), notExercised: results.filter((r) => r.notExercised).map((r) => r.id), report: opts.report ?? join(out, 'report.md') })
  return { results, meta, out, code }
}

/** 509: the scenario's receiver, from its transcript: is its first output since `since` a usage/rate-limit stop? */
function receiverLimited(ctx, id, since) {
  const cwd = ctx.rig?.cwds?.[SCENARIOS[id]?.receiver]
  if (!ctx.rig?.configDir || !cwd) return null
  return accountLimitIn(transcriptsFor(ctx.rig.configDir, [cwd]), since)
}

/** Retry only a named rig precondition, never a delivery failure or general exception. 509: a scenario that failed
 *  because its receiver could not answer at all (its first output a usage/rate-limit stop) is NOT EXERCISED, not FAIL. */
export async function runScenarioWithRetry(ctx, id, opts = {}) {
  const startedAt = Date.now()
  const result = await retryScenario(ctx, id, opts)
  if (result.pass) return result
  const limit = (opts.limited ?? receiverLimited)(ctx, id, startedAt)
  if (!limit) return result
  ctx.ev?.('not-exercised', { id, why: 'account limit', limit })
  return notExercised(result, limit)
}

async function retryScenario(ctx, id, { run = runScenario, wait = sleep, load = loadavg } = {}) {
  const attempts = []
  for (let attempt = 1; attempt <= 2; attempt++) {
    const before = load()
    let result
    try { result = await run(ctx, id) } catch (err) {
      if (err instanceof RigError) throw err
      result = { id, title: SCENARIOS[id].title, pass: false, why: `scenario error: ${err instanceof Error ? err.message : String(err)}` }
    }
    attempts.push({ ...result, attempt, load: before, loadAfter: load() })
    const precondition = (id === 'D' && result.rigPrecondition === 'pane-not-asleep' && result.channel === null)
      || (id === 'G' && result.rigPrecondition === 'receiver-not-busy' && result.channel === 'wake' && result.latencyMs <= RECEIPT_WINDOW_MS)
    if (result.pass || !precondition || attempt === 2) return { ...result, attempts }
    ctx.ev('scenario-retry', { id, attempt: 2, reason: result.why, load: load() })
    // Preserve the retry in report.md even if the next attempt aborts with a RigError.
    ctx.meta?.notes?.push(`${id} rig precondition retry (attempt 2/2): ${result.why}`)
    // Let a transient ssh/git child exit before D prepares sleep again. G starts a fresh busy turn.
    await wait(5_000)
  }
}

// ── scenarios ───────────────────────────────────────────────────────────────
async function runScenario(ctx, id) {
  const s = SCENARIOS[id]
  const { app, panes, ev, rig } = ctx
  let r = panes[s.receiver]
  // release331: a scenario whose receiver an earlier one closed (571's K closes its receiver) is a rig fault, not a pass or fail.
  if (s.receiver && !r) throw new RigError(`scenario ${id}: its receiver ${s.receiver} was closed by an earlier scenario`)
  ev('scenario', { id, title: s.title, receiver: s.receiver })
  await app.assertInvisible(`scenario ${id}`)
  await awaitAgentAdmission(ctx, id)
  if (s.approvals) return runApprovals(ctx, id)
  if (s.queued) return runQueued(ctx, id)
  if (s.limitStop) return runLimitStop(ctx, id)
  if (s.resumeAccount) return runResumeAccount(ctx, id)
  if (s.secretary) return runSecretary(ctx, id)
  if (s.idleSleep) return runIdleSleep(ctx, id)
  if (s.statusStandard) return runStatusStandard(ctx, id, { title: s.title, waitUntil, sleep, RigError })
  const extra = {}

  if (s.restart || s.update) {
    await app.stop(s.update ? 'simulated update' : 'quit and relaunch')
    reapRigClaudes(rig, ev)
    if (s.update) extra.update = simulateUpdate(ctx)
    else {
      const inst = installChecked({ bundleDir: rig.bundle, tree: ctx.opts.tree, rig, env: rig.installEnv }, ev)
      ev('boot-install', { report: inst.report, polls: pollEntries(inst.hooks) })
    }
    await app.start()
    for (const name of Object.keys(panes)) panes[name] = await app.reattach(panes[name])
    r = await settleRestored(ctx, id, panes[s.receiver], extra)
  }

  if (s.sleepWake) {
    await app.waitIdle(r, 'before sleep', 120_000)
    const before = r.claudePid
    const sessionBefore = r.sessionId
    const slept = await app.sleepPane(r)
    ev('slept', { id, ...slept })
    if (!slept.asleep) return verdict({ id, receipt: null, sentAt: Date.now(), extra: { ok: false, ...(id === 'D' ? { rigPrecondition: 'pane-not-asleep' } : {}), why: `the pane never went to sleep (${slept.result})` } })
    await sleep(5_000)
    panes[s.receiver] = r = await app.wakePane(r)
    await app.waitIdle(r, 'after wake (resumed)', 240_000, { notPid: before ?? null })
    extra.claudePidBefore = before
    extra.claudePidAfter = r.claudePid
    if (!before || !r.claudePid || before === r.claudePid) return verdict({ id, receipt: null, sentAt: Date.now(), extra: { ...extra, ok: false, why: `no new Claude process after the wake (before ${before}, after ${r.claudePid})` } })
    if (s.oldId) {
      // 318: the wake must have re-minted the PTY id, or addressing by the old one tests nothing.
      extra.sessionIdBefore = sessionBefore
      extra.sessionIdAfter = r.sessionId
      if (!sessionBefore || sessionBefore === r.sessionId) return verdict({ id, receipt: null, sentAt: Date.now(), extra: { ...extra, ok: false, why: `the wake kept the PTY id (${sessionBefore}), so the old-id path was not exercised` } })
      extra.addressAs = sessionBefore
    }
  }

  if (s.accountMove) {
    const moved = await moveAccount(ctx, id, r)
    if (moved.why) return verdict({ id, receipt: null, sentAt: Date.now(), extra: { ...moved.facts, ok: false, why: moved.why } })
    panes[s.receiver] = r = moved.pane
    Object.assign(extra, moved.facts)
    extra.typedWhy = 'the moved agent got the message typed, not through its SessionStart(resume) poll'
  }

  if (s.busy) return runBusy(ctx, id, r)
  if (s.draft) return runDraft(ctx, id, r)

  if (!extra.restoredAsleep) await app.waitIdle(r, `before the ${Math.round((s.idleMs ?? 0) / 1000)} s idle`, 120_000)
  const idleFrom = Date.now()
  ev('idle', { id, receiver: s.receiver, forSec: Math.round((s.idleMs ?? 0) / 1000) })
  await sleep(s.idleMs ?? 0)
  return sendAndAwait(ctx, id, r, { ...extra, idleSec: Math.round((Date.now() - idleFrom) / 1000) })
}

/**
 * 660: L makes the rig app read critical memory pressure for its park step. Since 642 that opens the app's recovery
 * window: agent-requested starts are queued until pressure has read normal for 5 min without a break, and a host at warn
 * never gets there. On release341 N's pane, spawned 1 ms after L, was "queued for a slot" and its brief never landed (a
 * rig error). So after L the rig's pressure read answers normal (the `memory-normal` flag), and the next scenario starts
 * only once the app says agent starts are open (`/api/heavy` → admission.agents); then the host's own readings count
 * again. A build without the admission gate (before 642) has nothing to wait for.
 */
export async function awaitAgentAdmission(ctx, id, { ms = 9 * 60_000, pollMs = 5_000 } = {}) {
  const { app, rig, ev } = ctx
  const flag = rig?.limit?.memoryNormal
  if (!flag || !existsSync(flag)) return null
  const from = Date.now()
  let last = null
  const open = await waitUntil(async () => { last = (await app.api('GET', '/api/heavy')).json?.admission?.agents ?? null; return !last || last.open === true }, ms, pollMs)
  const waitedSec = Math.round((Date.now() - from) / 1000)
  if (!open) throw new RigError(`scenario ${id}: agent starts were still held ${waitedSec} s after L's simulated critical memory (${(last?.holding ?? []).map((h) => h.signal).join(', ') || 'no reason given'})`)
  rmSync(flag, { force: true })
  ev('agent-admission-open', { id, waitedSec, gate: last ? 'open' : 'none (before 642)' })
  return { waitedSec }
}

const CENSUS_REFUSAL = /is not what the process census showed|failed its identity read/
const sha256 = (path) => { try { return createHash('sha256').update(readFileSync(path)).digest('hex') } catch { return null } }
/** The real folders' settings: the move's writes must stay in the rig's own folder. */
const realSettings = (rig) => [...new Set([join(rig.configDir, 'settings.json'), join(homedir(), '.claude', 'settings.json')])]

/** 578 M: the app's real move to the rig's own folder, on an idle agent; then the checks a deaf agent fails. The resumed
 *  Claude gets no prompt: its SessionStart poll has to be what the message reaches. Returns `why` when a check fails. */
async function moveAccount(ctx, id, r, { pollsOf = listeningPolls, pollWaitMs = 60_000 } = {}) {
  const { app, rig, ev, meta } = ctx
  // 324 (8 Nov): in a full run, E/F's relaunch can restore this receiver asleep (archived, no Claude) and nothing after
  // wakes it; the idle wait then timed out and M never ran (rig error). M is about the move, so it wakes the pane first
  // (F's path) and waits for the NEW Claude to be idle at its prompt.
  const row = await app.row(r)
  const wokeBeforeMove = !!(row?.archived || row?.state === 'asleep')
  if (wokeBeforeMove) {
    r = await app.wakePane(r)
    ev('woke-before-move', { id, receiver: r.name })
    await app.waitIdle(r, 'after the wake, before the move', 240_000, { notPid: null })
  } else await app.waitIdle(r, 'before the move', 120_000)
  const pidBefore = r.claudePid
  const refusalsBefore = app.logTail(CENSUS_REFUSAL, 1_000).length
  const real = realSettings(rig).map((path) => ({ path, hash: sha256(path) }))
  const moved = await app.moveAccount(r, rig.moveTarget.id)
  ev('moved', { id, status: moved.status, reply: summarize(moved.json), toId: moved.json?.toId ?? null, copied: moved.json?.copied ?? null })
  const changed = real.filter(({ path, hash }) => sha256(path) !== hash).map(({ path }) => path)
  const facts = { pidBefore, wokeBeforeMove, copied: moved.json?.copied ?? null, realSettingsChanged: changed }
  if (changed.length) return { facts, why: `a real settings file changed during the move: ${changed.join(', ')}` }
  if (moved.status !== 200 || !moved.json?.ok) return { facts, why: `the move failed: ${moved.status} ${JSON.stringify(summarize(moved.json))}` }
  if (!(moved.json.copied > 0)) return { facts, why: 'the move copied no conversation files' }

  const settings = JSON.parse(readFileSync(join(rig.moveTarget.dir, 'settings.json'), 'utf8'))
  facts.targetRepaired = /hook-toast.* poll/.test(JSON.stringify(settings.hooks?.SessionStart ?? null))
  facts.foreignRuleKept = settings.permissions?.allow?.includes(MOVE_TARGET_FOREIGN_RULE) === true
  if (!facts.targetRepaired) return { facts, why: 'the move released the agent into a folder without the wake poll' }
  if (!facts.foreignRuleKept) return { facts, why: "the hook repair lost the folder's own permission rule" }

  const pane = await app.reattach(r)
  await app.waitIdle(pane, 'after the move (resumed)', 240_000, { notPid: pidBefore ?? null })
  facts.pidAfter = pane.claudePid
  if (!pidBefore || !pane.claudePid || pidBefore === pane.claudePid) return { facts, why: `no new Claude process after the move (before ${pidBefore}, after ${pane.claudePid})` }
  const polls = await waitUntil(() => { const p = pollsOf(rig, pane); return p !== 'none' && p !== 'unknown' ? p : null }, pollWaitMs, 100)
  const refusals = app.logTail(CENSUS_REFUSAL, 1_000).slice(refusalsBefore)
  facts.pollsAfterMove = polls
  facts.censusRefusals = refusals.length
  ev('after-move', { id, ...facts })
  if (refusals.length) return { facts, why: `Workspace refused the moved Claude's hook: ${refusals.at(-1)}` }
  if (!polls) return { facts, why: 'the resumed Claude has no wake poll listening (deaf after its move)' }
  meta.notes.push('M: the login does not change in the rig. The move is the real one through the app, to a folder the rig made itself; the wrapper keeps Claude on the launching folder.')
  return { facts, pane }
}

/**
 * E and F, after the relaunch: how the receiver came back decides the path. An idle agent may come back ASLEEP, with no
 * terminal: `archived` on older builds, listed `state: 'asleep'` since the restart policy (437 r2, 538). 643: both are
 * asleep (`restoredAsleep`); before, only `archived` was, so E waited 240 s for an asleep pane to go idle (640 r2, on
 * the base too). Asleep, E sends at once and the message itself must wake it; F wakes it first (its poll is the point).
 * A pane restored live must be idle first, as a new process. Returns the receiver to use.
 */
export async function settleRestored(ctx, id, r, extra) {
  const { app, panes, ev } = ctx
  const s = SCENARIOS[id]
  const restored = await app.row(r)
  extra.restoredAsleep = restoredAsleep(restored)
  ev('restored', { id, receiver: s.receiver, asleep: extra.restoredAsleep, archived: !!restored?.archived, state: restored?.state ?? null })
  if (extra.restoredAsleep && s.update) {
    // F is about the upgraded wake poll surviving a long idle: wake the pane first (D's path), so the poll exists.
    panes[s.receiver] = r = await app.wakePane(r)
    extra.restoredAsleep = false
    extra.wokenAfterRelaunch = true
  }
  if (!extra.restoredAsleep) await app.waitIdle(r, 'after the relaunch', 240_000, { notPid: null })
  // E with an asleep receiver: the message itself wakes it. PM ruling (the agent, 4 Oct, lane 330): never typed — it
  // must wait for the woken session's SessionStart(resume) poll and arrive through the hook. A typed delivery FAILS.
  else extra.typedWhy = 'the message woke a receiver restored asleep after the relaunch and was TYPED instead of waiting for its SessionStart(resume) poll (PM ruling 4 Oct: never typed; lane 330)'
  return r
}

const readJson = (path) => { try { return JSON.parse(readFileSync(path, 'utf8')) } catch { return null } }

/**
 * 643 r2: write the rig's live-agent budget into the app's settings.json (`text` null = remove the file), then wait until
 * the app runs on it. The app re-reads the file by a 1 s poll (settings.ts watchSettingsFile), so a spawn in the same
 * second still meets the old budget. On 338, L spawned 20 ms after K put the file back, and L's brief was queued for a
 * slot behind K's budget of 1. Applied means `agentSlots.budget` (640) shows the new value. A build without agentSlots
 * gets 3 s. It never throws: in a `finally`, the original error matters more.
 */
export async function writeBudget(app, path, text, { ms = 15_000, pollMs = 250, wait = sleep } = {}) {
  if (text === null) rmSync(path, { force: true }); else writeFileSync(path, text)
  const budget = budgetOf(text)
  try {
    if (!(await app.slots())) { await wait(3_000); return { budget, applied: null } }
    const applied = budget !== null && !!await waitUntil(async () => (await app.slots())?.budget === budget, ms, pollMs)
    return { budget, applied }
  } catch (err) { return { budget, applied: false, error: String(err?.message ?? err) } }
}

/**
 * 643 r2: the human's Sleep, tried again when it is refused. The app refuses a pane it reads busy (agent-gc BUSY: working,
 * monitoring, awaiting and others: keep `live-state`). waitIdle counts `monitoring` as at the prompt, because older
 * founders show an idle agent's wake poll that way. On 338, L's single try came 9 s after its brief, while the app
 * still read 'agent is monitoring', so the stub never went in. Each try first waits for the state `idle` (up to
 * `idleStateMs`, then tries anyway). A refused try waits `gapMs` and for idle again before the next, as D's retry does.
 */
export async function sleepWhenIdle(ctx, pane, { tries = 3, gapMs = 10_000, idleStateMs = 30_000, idleWaitMs = 120_000, pollMs = 1_000 } = {}) {
  const { app, ev } = ctx
  const log = []
  let last = null
  for (let i = 1; i <= tries; i++) {
    if (i > 1) { await sleep(gapMs); await app.waitIdle(pane, `before Sleep try ${i}`, idleWaitMs) }
    const state = await waitUntil(async () => ((await app.state(pane)) === 'idle' ? 'idle' : null), idleStateMs, pollMs) ?? await app.state(pane)
    last = await app.sleepPane(pane)
    log.push({ attempt: i, state, asleep: !!last.asleep, ...(last.asleep ? {} : { result: last.result }) })
    if (last.asleep) break
    ev('sleep-refused', { name: pane.name, attempt: i, of: tries, state, result: last.result })
  }
  return { ...last, tries: log }
}

/**
 * 643 L (640 + 640 r2; LANE-RULES L185, 640 r2 review): an agent stopped at its weekly limit holds no live slot; a message
 * to it waits; red memory parks it with that message held for its next session; the wake resumes the REAL Claude, which
 * gets the message once, through its hook, never typed. The limit is the rig's stub `claude` (limitStubJs): no walled
 * account and nothing written to any account but the line it appends to this pane's own conversation. Red memory is the
 * rig's too: the app's own pressure read answers critical (memoryShim) from the park request until the pane is parked.
 */
async function runLimitStop(ctx, id, { pollMs = 2_000, stubWaitMs = 90_000, stopWaitMs = 240_000, parkWaitMs = 150_000, clearWaitMs = 150_000, offScreenWaitMs = 240_000, roomWaitMs = 60_000, budgetWaitMs = 15_000, gapWaitMs = 90_000, moveWaitMs = 180_000, readingEveryMs = 20_000, sleep: sleepOpts = {} } = {}) {
  const { app, panes, rig, ev, meta } = ctx
  const title = SCENARIOS[id].title
  // 644 N: the same pane flow on its own folders; the stub also runs StopFailure, and automatic moves (not a park) end it.
  const moveCase = SCENARIOS[id].limitMove === true
  const me = moveCase ? 'n' : 'l'
  const token = `SOAK-L-${randomBytes(4).toString('hex')}`
  const facts = { token }
  const settingsPath = join(rig.userData, 'settings.json')
  const settingsBefore = existsSync(settingsPath) ? readFileSync(settingsPath, 'utf8') : null
  let budgetSet = false
  const restoreSettings = async () => {
    if (!budgetSet) return
    budgetSet = false
    const back = await writeBudget(app, settingsPath, settingsBefore, { ms: budgetWaitMs, pollMs: Math.min(pollMs, 250) })
    ev('budget-restored', { id, ...back })
  }
  const real = realSettings(rig).map((path) => ({ path, hash: sha256(path) }))
  const done = () => {
    // The stub's report as it stands at the end: every key that reached it while it ran (it is gone after the park).
    if (facts.stub) facts.stub = readJson(rig.limit.report) ?? facts.stub
    facts.realSettingsChanged = real.filter(({ path, hash }) => sha256(path) !== hash).map(({ path }) => path)
    ev('limit-facts', facts)
    if (moveCase) {
      const why = limitMoveVerdict(facts)
      return { id, title, pass: why === null, channel: facts.receipt?.channel ?? null, latencyMs: facts.receipt?.afterMoveMs ?? null, ...facts,
        why: why ?? `stopped ${facts.stoppedAfterSec} s after its limit entry on the menu (${facts.stub.chosen.length} row(s) picked, none paid); a spawn at budget ${facts.probe.budget} started; the message was held (${facts.held.reason}); automatic moves took it to ${facts.moved.to} ${facts.moved.afterStopSec} s after the stop (${facts.moved.readingsBefore} rig reading(s) after the stop before it); the moved Claude got the message via ${facts.receipt.channel} ${(facts.receipt.afterMoveMs / 1000).toFixed(1)} s after the move, once` }
    }
    const why = limitVerdict(facts)
    return { id, title, pass: why === null, channel: facts.receipt?.channel ?? null, latencyMs: facts.receipt?.afterWakeMs ?? null, ...facts,
      why: why ?? `stopped ${facts.stoppedAfterSec} s after its limit entry; a spawn at budget ${facts.probe.budget} started; the message was held (${facts.held.reason}); red memory parked it with ${facts.parkHeld} held; the real Claude got it via ${facts.receipt.channel} ${(facts.receipt.afterWakeMs / 1000).toFixed(1)} s after the wake, once` }
  }
  if (moveCase) meta.notes.push('N: the stub draws Claude 2.1.326\'s rate-limit menu (the free row first, then "Add funds to continue with usage credits" and "Upgrade your plan") and runs the StopFailure hooks Workspace installed, as Claude does. Automatic moves are on with the pool [launching account, move target]; the target\'s room is the rig\'s plan reading (10 % used), posted by the app\'s own route with the target folder\'s accountKey. The wrapper keeps Claude on the launching folder after the move (as M).')
  meta.notes.push('L: the weekly limit is the rig\'s stub `claude` (Claude\'s own synthetic limit entry, appended to the pane\'s own conversation; its screen strings are claude 2.1.325\'s). Red memory is the rig\'s: the app\'s kernel-pressure read answers critical from the park request until the pane is parked. No walled account; no account change.')
  try {
    // 0. A free live slot first. A scenario before L may have left the budget full: on 338, K's budget of 1 was still
    // the app's when L spawned, and its brief was queued for a slot (a rig error that ended the run).
    const room = await waitUntil(async () => { const s = await app.slots(); return !s || slotFree(s) ? (s ?? 'no agentSlots') : null }, roomWaitMs, pollMs)
    if (!room) {
      const s = await app.slots()
      return { id, title, pass: false, rigPrecondition: 'budget-full', channel: null, why: `rig: no free live-agent slot for the L pane (${s?.live} live of a budget of ${s?.budget}, ${s?.queued ?? 0} queued) after ${Math.round(roomWaitMs / 1000)} s` }
    }
    // 710: the sender speaks for the rig (the held message; N's plan readings). The long idle scenarios of a full run
    // (and L's red memory, before N) put it to sleep.
    await awakeSender(ctx, id)
    // 1. Its own pane, with a real conversation: the stub resumes it, and only a resumable agent is parked.
    let pane = await app.spawnAgent(me, { cwd: rig.cwds[me] })
    await app.brief(pane, receiverBrief(me))
    await app.waitIdle(pane, 'after its brief', 180_000)
    // 2. Into the limit: the human's Sleep, the stub armed for its folder, and Workspace's own `claude --resume` at the wake.
    const slept = await sleepWhenIdle(ctx, pane, sleepOpts)
    facts.sleepTries = slept.tries
    if (!slept.asleep) return { id, title, pass: false, rigPrecondition: 'pane-not-asleep', channel: null, ...facts, why: `rig: the L pane never went to sleep in ${slept.tries.length} tries (last: ${slept.result}), so the stub could not be put in` }
    rmSync(rig.limit.report, { force: true })
    // 644 N: the move target has room before the limit is hit (one plan reading), so automatic moves have a target at the
    // StopFailure. Any later reading is counted (facts.readingsAfterStop).
    if (moveCase) {
      facts.targetReading = await postTargetReading(ctx, 10)
      ev('target-reading', facts.targetReading)
      if (facts.targetReading.status !== 200 || !facts.targetReading.stored) return { id, title, pass: false, rigPrecondition: 'no-target-reading', channel: null, ...facts, why: `rig: the move target's plan reading was not stored: ${facts.targetReading.status} ${JSON.stringify(facts.targetReading.reply)}` }
    }
    rmSync(rig.limit.fire, { force: true })
    // 644 N: Workspace's own move is refused in a secondary instance (as M); lifted while the N pane is at its limit, since
    // automatic moves (not the rig) make it, possibly at the StopFailure itself.
    if (moveCase) writeFileSync(rig.liftPath, '')
    writeFileSync(rig.limit.arm, realpathSync(rig.cwds[me]) + (moveCase ? '\nstopfailure' : ''))
    try {
      pane = await app.wakePane(pane)
      facts.stub = await waitUntil(() => { const r = readJson(rig.limit.report); return r && (r.entry || r.error) ? r : null }, stubWaitMs, Math.min(pollMs, 1_000)) ?? readJson(rig.limit.report)
    } finally { rmSync(rig.limit.arm, { force: true }) } // every later launch is the real claude
    ev('limit-stub', { pid: facts.stub?.pid ?? null, entry: facts.stub?.entry ?? null, osc: facts.stub?.osc ?? null, error: facts.stub?.error ?? null })
    if (!facts.stub?.entry || facts.stub.error) return done()
    // 3. Workspace marks it stopped: Health reads its transcript once a minute and hands the stop to the live-slot count.
    const stoppedAt = await waitUntil(async () => ((await app.slots())?.stopped ?? []).some((x) => x.paneId === pane.paneId) ? Date.now() : null, stopWaitMs, pollMs)
    facts.stoppedAfterSec = stoppedAt ? Math.round((stoppedAt - facts.stub.entry.at) / 1000) : null
    if (!stoppedAt) return done()
    // 4. Its slot is free: at the budget the live count would reach if the stopped pane still counted, a new spawn starts.
    const slots = await app.slots()
    facts.stopWhy = slots.stopped.find((x) => x.paneId === pane.paneId)?.why ?? null
    const budget = slots.held.length + slots.stopped.length
    const settings = settingsBefore ? JSON.parse(settingsBefore) : {}
    budgetSet = true
    // The probe means something only at that budget: the app must be running on it before the spawn.
    const set = await writeBudget(app, settingsPath, JSON.stringify({ ...settings, performance: { ...settings.performance, liveAgentBudget: budget } }, null, 2), { ms: budgetWaitMs, pollMs: Math.min(pollMs, 250) })
    if (set.applied === false) {
      await restoreSettings()
      return { id, title, pass: false, rigPrecondition: 'budget-not-applied', channel: null, ...facts, why: `rig: the app never took the probe's live-agent budget ${budget} within ${Math.round(budgetWaitMs / 1000)} s${set.error ? ` (${set.error})` : ''}` }
    }
    try {
      const probe = await app.api('POST', '/api/panes', { kind: 'claude', cwd: rig.cwds[`${me}probe`], projectId: rig.projectId, title: `soak ${id} probe`, isolate: false,
        // 644 N: after a StopFailure the stopped account takes no new agent (spawn admission); the probe asks the target.
        ...(moveCase ? { account: MOVE_TARGET_ACCOUNT_ID } : rig.account ? { account: rig.account } : {}) })
      facts.probe = { budget, held: slots.held.length, stopped: slots.stopped.length, status: probe.status, queued: probe.status === 200 ? probe.json?.queued === true : null, reason: probe.json?.queuedReason ?? probe.json?.error ?? null }
      if (probe.json?.paneId) await app.api('DELETE', `/api/panes/${probe.json.tabId}/${probe.json.paneId}`)
    } finally { await restoreSettings() }
    ev('probe', facts.probe)
    // 5. A message sent to it meanwhile is held.
    const sent = await app.send(panes.sender, pane, `Message ${token} for you. Reply with exactly: ACK ${token}`)
    facts.held = { status: sent.status, parked: sent.json?.parked === true, reason: sent.json?.reason ?? null }
    ev('held-message', { id, ...facts.held })
    if (moveCase) return await awaitAutoMove(ctx, id, pane, { facts, stoppedAt, done, pollMs, gapWaitMs, moveWaitMs, readingEveryMs })
    // 6. Red memory parks it (640 r2), the message held for its next session. An automatic park never takes a pane that is
    // on screen or on the focused tab, so the rig shows another tab first. 710: only NOW, after the probe: a new pane takes
    // the focus and closing it hands the focus to the newest tab left, which in the full run is the L pane's own (every
    // night since 21 Nov: "stayed on screen (focused-tab)"). The invisible rig's renderer may also apply a switch minutes
    // late (run 14:06Z: 2.5 min), so the rig then waits for the app's own word (archive dry run: no `visible`, no
    // `focused-tab` keep). An awake pane's tab is shown, so nothing is woken.
    const rows = await app.rows()
    const shown = ['sender', 'r1', 'r2'].map((n) => panes[n]).filter(Boolean)
      .find((p) => { const row = rows.find((x) => x.paneId === p.paneId); return row && !row.archived && row.state !== 'asleep' }) ?? panes.sender
    const activated = await app.api('POST', `/api/tabs/${shown.tabId}/activate`, {})
    facts.shownInstead = { pane: shown.name, status: activated.status, ok: activated.json?.ok ?? null, ...(activated.json?.reason ? { reason: activated.json.reason } : {}) }
    ev('shown-instead', { id, ...facts.shownInstead })
    const shownAt = Date.now()
    const screenKeeps = async () => ((await app.api('POST', '/api/agents/archive', { paneIds: [pane.paneId], dryRun: true })).json?.panes?.[0]?.keeps ?? []).map((k) => k.code).filter((c) => c === 'visible' || c === 'focused-tab')
    const offAt = await waitUntil(async () => ((await screenKeeps()).length ? null : Date.now()), offScreenWaitMs, pollMs)
    facts.shownInstead.offScreenAfterSec = offAt ? Math.round((offAt - shownAt) / 1000) : null
    if (!offAt) return { id, title, pass: false, rigPrecondition: 'pane-on-screen', channel: null, ...facts, why: `rig: the L pane stayed on screen (${(await screenKeeps()).join(', ')}) after its tab was switched away, so no automatic park could take it` }
    const clearsBefore = app.logTail(/memory clear →/, 10_000).length
    writeFileSync(rig.limit.memoryRed, '')
    let parkedAt
    // 660: the app has now read critical, so its memory admission (642) is in its recovery window. From here its pressure
    // read answers normal (memoryShim) until the next scenario has seen agent starts open again (awaitAgentAdmission).
    try { parkedAt = await waitUntil(async () => ((await app.row(pane))?.archived ? Date.now() : null), parkWaitMs, pollMs) } finally { if (rig.limit.memoryNormal) writeFileSync(rig.limit.memoryNormal, ''); rmSync(rig.limit.memoryRed, { force: true }) }
    facts.parked = !!parkedAt
    facts.parkLog = app.logTail(new RegExp(`\\[park\\] pane ${pane.paneId}\\b`), 1)[0] ?? null
    facts.parkHeld = facts.parkLog ? Number(/(\d+) message\(s\) held/.exec(facts.parkLog)?.[1] ?? NaN) : null
    ev('parked', { id, parked: facts.parked, log: facts.parkLog })
    if (!parkedAt) return done()
    // Red clears after two calm samples; the wake waits for that, as a human's would come after it.
    facts.memoryCleared = !!await waitUntil(() => app.logTail(/memory clear →/, 10_000).length > clearsBefore, clearWaitMs, pollMs)
    // 7. The wake: the real claude resumes (the stub is disarmed), and the held message lands once, through its hook.
    const wokeAt = Date.now()
    pane = await app.wakePane(pane)
    const receipt = await app.awaitReceipt(pane, token, wokeAt - 60_000, RECEIPT_WINDOW_MS + 15_000)
    facts.receipt = receipt ? { channel: receipt.channel, afterWakeMs: receipt.at - wokeAt } : null
    await app.waitIdle(pane, 'after the wake', 120_000, { notPid: facts.stub.pid }).catch(() => {})
    facts.claudePidAfter = app.claudePidFor(pane) ?? null
    facts.messageTurns = deliveriesWith(app.transcripts(pane), token)
    if (!receipt) ev('diagnostics', { id, pollsNow: listeningPolls(rig, pane), wakeLog: app.logTail(/\[wake\]|agent-inbox|hook-wake|nohook|no wake hook|\[park\]/i, 12) })
    return done()
  } finally {
    rmSync(rig.limit.arm, { force: true })
    rmSync(rig.limit.fire, { force: true })
    rmSync(rig.limit.memoryRed, { force: true })
    if (rig.liftPath) rmSync(rig.liftPath, { force: true })
    await restoreSettings()
  }
}

/** 710: the sender pane, awake. Woken (and re-addressed: its PTY id changes) when something put it to sleep. */
async function awakeSender(ctx, id) {
  const { app, panes, ev } = ctx
  const row = await app.row(panes.sender)
  if (row && (row.archived || row.state === 'asleep')) {
    ev('sender-woken', { id, state: row.state ?? null })
    panes.sender = await app.wakePane(panes.sender)
  }
  return panes.sender
}

/** 644 N: the rig's plan reading for the move target (`usedPercent` used), from the sender pane's session, as Claude's
 *  statusline posts one; credited to the target by its folder's accountKey (chips-host.ts `profileForQuota`). */
async function postTargetReading(ctx, usedPercent) {
  const { app, rig } = ctx
  // 710: Workspace reads plan usage per LIVE Claude pane (chips-host `quotaInputs`): a reading posted for a sleeping
  // pane's session is stored and never counted, so the target had no known room and nothing moved.
  const sender = await app.row(await awakeSender(ctx, 'N'))
  const accountKey = createHash('sha256').update(resolve(rig.moveTarget.dir)).digest('hex')
  const r = await app.api('POST', '/api/claude-plan-usage', planReading({ sessionId: sender?.claudeSessionId ?? '', accountKey, usedPercent }))
  return { status: r.status, stored: r.json?.stored === true, reply: summarize(r.json), at: Date.now() }
}

/**
 * 644 N: after the stop, automatic moves must take the pane to the pool account with room. The secondary's refusal of a
 * global write is lifted for the whole wait (as M's move), since the rig never calls this move itself. First `gapWaitMs`
 * with no new rig reading (what 338 does on the StopFailure alone), then a reading every `readingEveryMs`, as a fleet's
 * statuslines post them, until the move or `moveWaitMs`. Then the moved Claude must get the held message once.
 */
async function awaitAutoMove(ctx, id, pane, { facts, stoppedAt, done, pollMs, gapWaitMs, moveWaitMs, readingEveryMs }) {
  const { app, rig, ev } = ctx
  // The turn's StopFailure now (the stub runs Workspace's hook): automatic moves evaluate the account at once.
  writeFileSync(rig.limit.fire, '')
  const firedAt = Date.now()
  const moveLine = new RegExp(`pane ${pane.paneId} conversation \\S+: (\\S+) → ${MOVE_TARGET_ACCOUNT_ID} \\(`)
  const movedNow = () => app.logTail(moveLine, 1)[0] ?? null
  facts.readingsAfterStop = 0
  let line = await waitUntil(movedNow, gapWaitMs, pollMs)
  facts.movedWithoutReading = !!line
  ev('auto-move-gap', { id, moved: !!line, waitedSec: Math.round((Date.now() - firedAt) / 1000) })
  const until = Date.now() + moveWaitMs
  while (!line && Date.now() < until) {
    const r = await postTargetReading(ctx, 10)
    facts.readingsAfterStop++
    ev('target-reading', { id, n: facts.readingsAfterStop, ...r })
    line = await waitUntil(movedNow, Math.min(readingEveryMs, Math.max(0, until - Date.now())), pollMs)
  }
  facts.moveWaitSec = Math.round((Date.now() - stoppedAt) / 1000)
  facts.readingsPosted = facts.readingsAfterStop
  if (!line) return done()
  const movedAt = Date.now()
  facts.moved = { to: MOVE_TARGET_ACCOUNT_ID, from: moveLine.exec(line)?.[1] ?? null, afterStopSec: Math.round((movedAt - stoppedAt) / 1000), afterStopFailureSec: Math.round((movedAt - firedAt) / 1000), readingsBefore: facts.readingsAfterStop, log: line.slice(0, 240) }
  // 644: what became of the message held for the stopped pane at the move (the app's inbox log for its old session).
  facts.heldAtMove = app.logTail(/\[inbox\] message \S+ for \S+ not delivered: the pane's terminal closed or was replaced/, 5).filter((l) => Date.parse(l.slice(1, 24).replace(' ', 'T')) >= firedAt - 5_000).map((l) => l.slice(0, 220))
  ev('auto-moved', { id, ...facts.moved })
  // The move relaunched the pane with the real claude (the stub is disarmed): the held message must reach it once.
  pane = await app.reattach(pane)
  const receipt = await app.awaitReceipt(pane, facts.token, movedAt - 60_000, RECEIPT_WINDOW_MS + 15_000)
  facts.receipt = receipt ? { channel: receipt.channel, afterMoveMs: receipt.at - movedAt } : null
  await app.waitIdle(pane, 'after the move', 120_000, { notPid: facts.stub.pid }).catch(() => {})
  facts.claudePidAfter = app.claudePidFor(pane) ?? null
  facts.messageTurns = deliveriesWith(app.transcripts(pane), facts.token)
  if (!receipt) ev('diagnostics', { id, pollsNow: listeningPolls(rig, pane), wakeLog: app.logTail(/\[wake\]|agent-inbox|hook-wake|nohook|no wake hook|account move|auto-switch/i, 12) })
  return done()
}

async function sendAndAwait(ctx, id, receiver, extra = {}) {
  const { app, panes, ev } = ctx
  const token = `SOAK-${id}-${randomBytes(4).toString('hex')}`
  const pollsAtSend = listeningPolls(ctx.rig, receiver)
  const stateAtSend = await app.state(receiver)
  const sentAt = Date.now()
  // 318 (I): addressed by an id the receiver HAD, as a lead that wrote it down before the pane slept would.
  const sent = await app.send(panes.sender, extra.addressAs ? { ...receiver, sessionId: extra.addressAs } : receiver, `Message ${token} for you. Reply with exactly: ACK ${token}`)
  if (extra.addressAs && (sent.status < 200 || sent.status >= 300)) extra = { ...extra, ok: false, why: `queue-input by the old sessionId ${extra.addressAs} answered ${sent.status}: ${JSON.stringify(summarize(sent.json))}` }
  ev('sent', { id, token, addressedAs: extra.addressAs ?? receiver.sessionId, pollsAtSend, stateAtSend, status: sent.status, route: sent.json?.route ?? sent.json?.parked?.route ?? sent.json?.reason ?? null, reply: summarize(sent.json) })
  const receipt = await app.awaitReceipt(receiver, token, sentAt, RECEIPT_WINDOW_MS + 15_000)
  ev('receipt', { id, token, receipt: receipt ? { channel: receipt.channel, afterSec: +((receipt.at - sentAt) / 1000).toFixed(1) } : null })
  if (!receipt) ev('diagnostics', { id, pollsNow: listeningPolls(ctx.rig, receiver), wakeLog: app.logTail(/\[wake\]|agent-inbox|hook-wake|nohook|no wake hook/i, 12) })
  // Let the receiver finish its ACK turn before the next scenario measures idle from it.
  if (receipt) await app.waitIdle(receiver, 'after its ACK', 120_000).catch(() => {})
  return verdict({ id, receipt, sentAt, extra: { pollsAtSend, stateAtSend, ...extra } })
}

/**
 * 571 (K): two reviewers spawned at 60/60 waited 2 h at an empty prompt. Here a real claude is spawned at a full budget in
 * a shared checkout with uncommitted changes it did not write. Its brief and a message sent while it is held wait; closing a pane frees the
 * slot; each must land in the transcript exactly once, and the archive must not call that dirt the pane's own.
 */
async function runQueued(ctx, id) {
  const { app, panes, rig, ev } = ctx
  const s = SCENARIOS[id]
  const hex = randomBytes(4).toString('hex')
  const brief = `SOAK-${id}B-${hex}`, message = `SOAK-${id}M-${hex}`
  // Inside the rig's cwd root, so inside the checkout that holds it: a new git root there gets Claude's folder-trust
  // screen, which a rig never answers (run 3, 7 Nov). That checkout's own uncommitted changes are the shared dirt.
  const repo = join(rig.cwdRoot, 'K')
  mkdirSync(repo, { recursive: true })
  const settingsPath = join(rig.userData, 'settings.json')
  const before = existsSync(settingsPath) ? readFileSync(settingsPath, 'utf8') : null
  const settings = before ? JSON.parse(before) : {}
  const live = (await app.rows()).filter((r) => !r.archived && r.state !== 'asleep').length
  // 643 r2: written, then waited for until the app runs on it (and the same on the way back, in `finally`).
  const set = await writeBudget(app, settingsPath, JSON.stringify({ ...settings, performance: { ...settings.performance, liveAgentBudget: live } }, null, 2))
  ev('budget', { id, live, applied: set.applied })
  try {
    const answer = await app.api('POST', '/api/panes', { kind: 'claude', cwd: repo, projectId: rig.projectId, title: 'soak K', isolate: false, brief: `This is a delivery test. Reply with exactly: ACK ${brief}`, ...(rig.account ? { account: rig.account } : {}) }, { 'x-hormesis-source-pane': panes.sender.sessionId })
    if (answer.status !== 200 || !answer.json?.paneId) throw new RigError(`could not open the queued pane: ${answer.status} ${JSON.stringify(answer.json).slice(0, 300)}`)
    const pane = { name: 'k', paneId: answer.json.paneId, tabId: answer.json.tabId, cwd: repo, sessionId: answer.json.sessionId }
    const spawn = { queued: answer.json.queued === true, briefParked: answer.json.briefParked === true, reason: answer.json.queuedReason ?? null }
    ev('spawned', { id, ...spawn })
    const sent = await app.send(panes.sender, pane, `Message ${message} for you. Reply with exactly: ACK ${message}`)
    const held = { status: sent.status, reason: sent.json?.reason ?? null }
    ev('held-message', { id, ...held })
    const sentAt = Date.now()
    const freed = s.receiver
    await app.api('DELETE', `/api/panes/${panes[freed].tabId}/${panes[freed].paneId}`)
    delete panes[freed]
    ev('slot-freed', { id, closed: freed })
    const receipt = await app.awaitReceipt(pane, brief, sentAt, 180_000)
    const second = await app.awaitReceipt(pane, message, sentAt, 180_000)
    await app.waitIdle(pane, 'after its brief and message', 120_000).catch(() => {})
    const dry = await app.api('POST', '/api/agents/archive', { paneIds: [pane.paneId], dryRun: true })
    const keeps = (dry.json?.panes?.[0]?.keeps ?? []).map((k) => k.code)
    const facts = { spawn, held, briefTurns: deliveriesWith(app.transcripts(pane), brief), messageTurns: deliveriesWith(app.transcripts(pane), message), keeps }
    ev('queued-facts', { id, ...facts, briefAfterSec: receipt ? Math.round((receipt.at - sentAt) / 1000) : null, messageAfterSec: second ? Math.round((second.at - sentAt) / 1000) : null })
    const why = queuedVerdict(facts)
    return { id, title: s.title, pass: why === null, why: why ?? `brief and message each landed once after the slot freed; keeps: ${keeps.join(', ') || 'none'}`, latencyMs: receipt ? receipt.at - sentAt : null, channel: receipt?.channel ?? null, ...facts }
  } finally {
    // The next scenario spawns at once (L, on 338): it must meet the budget put back, not K's.
    const back = await writeBudget(app, settingsPath, before)
    ev('budget-restored', { id, ...back })
    if (back.applied === false) ctx.meta?.notes?.push(`${id}: the app had not taken the restored live-agent budget (${back.budget}) ${back.error ? `(${back.error})` : 'within 15 s'}`)
  }
}

/** G: the receiver is mid-turn, between tool calls, when the message is sent; it must arrive at the next tool (PostToolUse)
 *  or the turn's end (Stop). 324 r2: busy with a chain of quick `echo` calls, never a `sleep` — haiku re-runs a sleep
 *  Claude blocks with run_in_background, and that live background task (rightly) keeps the pane from sleeping in D. */
export const BUSY_STEPS = 10
async function runBusy(ctx, id, receiver) {
  const { app, panes, ev } = ctx
  await app.waitIdle(receiver, 'before the busy turn', 120_000)
  const since = Date.now()
  const steps = Array.from({ length: BUSY_STEPS }, (_, i) => `echo soak-step-${i + 1}`)
  const go = await app.send(panes.sender, receiver, `Run these ${BUSY_STEPS} Bash commands one at a time, each in its own tool call, in the foreground: ${steps.join(' ; ')} — then reply with exactly: DONE`)
  ev('busy-start', { id, status: go.status })
  const busyAt = await waitUntil(() => toolUseSeen(app.transcripts(receiver), 'soak-step-1', since - 2_000), 120_000, 500)
  if (!busyAt) return verdict({ id, receipt: null, sentAt: Date.now(), extra: { ok: false, why: 'the receiver never started its echo steps (could not make it busy)' } })
  const state = await app.state(receiver)
  ev('busy', { id, state })
  const r = await sendAndAwait(ctx, id, receiver, { receiverState: state })
  // Busy means busy: a delivery by wake (the turn had already ended) proves nothing about the mid-turn path.
  if (r.pass && !['hook-context', 'queued'].includes(r.channel)) return { ...r, pass: false, rigPrecondition: 'receiver-not-busy', why: `the receiver was not mid-turn at the send (${r.why}): rig could not make it busy` }
  await app.waitIdle(receiver, 'after the busy turn', 120_000).catch(() => {})
  return r
}

/** H: a human draft sits in the receiver's composer (typed through the renderer's terminal IPC, the human's path).
 *  The message must arrive through the hooks, and the draft must never be submitted or typed over. */
async function runDraft(ctx, id, receiver) {
  const { app, ev } = ctx
  await app.waitIdle(receiver, 'before the draft', 120_000)
  await sleep(SCENARIOS[id].idleMs ?? 0)
  const draft = `soak human draft ${randomBytes(3).toString('hex')}`
  await app.humanType(receiver, draft)
  ev('draft-typed', { id, draft })
  await sleep(2_000)
  const r = await sendAndAwait(ctx, id, receiver, {})
  await sleep(5_000)
  const submitted = promptSubmitted(app.transcripts(receiver), draft)
  ev('draft-check', { id, submitted })
  // Clear the human's draft (Ctrl-U) so later scenarios start from an empty composer.
  await app.humanType(receiver, '\u0015').catch(() => {})
  const ok = !submitted
  return { ...r, pass: r.pass && ok, why: ok ? `${r.why}; the draft was never submitted` : 'the human draft was SUBMITTED', draftSubmitted: submitted }
}

/** F: the previous version's settings.json (poll hooks without `timeout`: --update-from <tree>'s own install, else the
 *  pre-320 shape synthesised from the current file) and a stale hook script, then the NEW version's boot install. */
/** 505 J: what the rig tells the helper, as the human would. The rig's claude has no Workspace MCP tools, so the helper
 *  only shows it received the item; the rig then settles it through /api/approvals AS the helper's session. */
export const J_HELPER_BRIEF = 'This is a Workspace delivery test rig. Workspace MCP tools are not available in this session. Whenever an approval item reaches you, reply with exactly: HELPER-SEEN (no tools, no questions). Reply now with exactly: READY'

/**
 * 505 J (the agent, 26 Oct): a lead recorded on Fable is never typed into; its approvals helper (Sonnet, the 505b default) is started by
 * Workspace; a worker the lead spawned stops at a NATIVE permission prompt (`touch` of a new file in its own folder: in
 * the founder's allow list and inside the project, so lead-allowable; Claude asks for it, unlike read-only `wc`, which it
 * runs without asking: measured 26 Oct). The `[approval digest]` must reach the
 * HELPER's transcript through its hooks within the digest window + 60 s, never typed; the lead must never see it; the
 * helper's session may list and decide it and the lead's may not; the decision must release the worker.
 * With --stills <dir>: before.png (the Fable pane under Lead, no helper) and after.png (promoted; its helper beside it).
 */
/**
 * 652 R (item 1): an asleep agent resumed with `openClaudePane({ resumeSessionId, account })` runs on THAT account and
 * its conversation continues there. Two real signed-in account folders, used in place: `--account` (where the agent
 * starts) and `--account2` (where it resumes). The request comes from the agent's lead (the sender) by its pane header;
 * the rig holds no pane token, so Workspace asks the founder (card) and the rig answers it as the human does, in the
 * Judge viewer. Turns: one on each account for `rr` (plus the sender's brief on the first).
 */
async function runResumeAccount(ctx, id, { idleMs = 180_000, moveWaitMs = 90_000, answerWaitMs = 180_000 } = {}) {
  const { app, rig, ev, panes } = ctx
  // Every rig precondition before the first turn (run 5 spent its turn and then found no lift marker).
  if (!rig.liftPath || !rig.account2Dir) throw new RigError('scenario R: the rig has no lift marker or second account folder')
  const facts = { from: rig.account, to: rig.account2 }
  const fail = (why) => verdict({ id, receipt: null, sentAt: Date.now(), extra: { ...facts, ok: false, why } })
  // Not isolated: an agent-spawned worker in a git project gets its own worktree by default (435 S8), and R reads the
  // conversation under the rig's own pane folder.
  const rr = await app.spawnAgent('rr', { source: panes.sender, isolate: false })
  const code = `CODEWORD-${randomBytes(4).toString('hex').toUpperCase()}`
  await app.brief(rr, `Remember this codeword for later in this conversation: ${code}. Reply with exactly: NOTED`)
  await app.waitIdle(rr, 'after its first turn', idleMs)
  const first = await app.row(rr)
  const conv = first?.claudeSessionId ?? null
  facts.conversation = conv
  facts.accountBefore = first?.accountProfileId ?? null
  if (!conv) return fail('the first turn left no Claude conversation id on the pane')
  const pidBefore = rr.claudePid
  // Run 4 (18 Nov): one Sleep 8 s after the turn was refused ('agent is working'): the app still read the turn's end.
  // The human's Sleep, retried while the app reads the pane busy (643's sleepWhenIdle, as L). No extra turn.
  const slept = await sleepWhenIdle(ctx, rr)
  ev('slept', { id, ...slept })
  if (!slept.asleep) return fail(`the pane never went to sleep (${slept.result})`)

  // The request, as its lead makes it. Unproven (no pane token in the rig): the founder's card, and the pane stays asleep.
  const asked = await app.api('POST', '/api/panes', { kind: 'claude', resumeSessionId: conv, account: rig.account2 }, { 'x-hormesis-source-pane': panes.sender.sessionId })
  ev('resume-asked', { id, status: asked.status, reply: summarize(asked.json) })
  facts.askStatus = asked.status
  const cardId = asked.json?.pending?.cardId
  if (asked.status !== 202 || asked.json?.resumed !== false || !cardId) return fail(`the resume with an account did not wait for the card: ${asked.status} ${JSON.stringify(summarize(asked.json))}`)
  if ((await app.row(rr))?.state !== 'asleep' && !(await app.row(rr))?.archived) return fail('the pane woke before the card was answered')
  // A secondary instance refuses every write into a real account folder (F4). The move copies the conversation there, so
  // the guard is lifted (RIG_LIFT_JS, as M) only from the approval until the pane is pinned. The folder's own settings must
  // already carry Workspace's hook set (or the move would rewrite them): checked first; any change to them fails R.
  const targetSettings = join(rig.account2Dir, 'settings.json')
  let hooks = {}
  try { hooks = JSON.parse(readFileSync(targetSettings, 'utf8')).hooks ?? {} } catch { /* none */ }
  const pollIn = (event) => { const t = JSON.stringify(hooks[event] ?? null); return t.includes('hook-toast') && /\bpoll\b/.test(t) }
  if (!['Stop', 'Notification', 'SessionStart'].every(pollIn)) return fail(`the second account's settings lack Workspace's hook set: the move would rewrite them, so R stops here`)
  const settingsBefore = sha256(targetSettings)
  writeFileSync(rig.liftPath, '')
  let pinned
  try {
    const decided = await app.evaluate(`window.workspace.judge.decide(${JSON.stringify({ id: cardId, choice: 'approve' })})`)
    ev('card-approved', { id, cardId, result: JSON.stringify(decided ?? null).slice(0, 200) })
    pinned = await waitUntil(async () => ((await app.row(rr))?.accountProfileId === rig.account2 ? true : null), moveWaitMs, 1_000)
  } finally { rmSync(rig.liftPath, { force: true }) }
  facts.targetSettingsChanged = sha256(targetSettings) !== settingsBefore
  facts.pinnedAfterApprove = (await app.row(rr))?.accountProfileId ?? null
  if (facts.targetSettingsChanged) return fail(`the move changed the second account's settings.json (${targetSettings})`)
  if (!pinned) return fail(`the approved move did not pin the pane to ${rig.account2} (it is on ${facts.pinnedAfterApprove})`)
  const cwds = [rr.cwd, realpathSync(rr.cwd)]
  facts.copiedToTarget = transcriptsFor(rig.account2Dir, cwds).some((f) => f.endsWith(`${conv}.jsonl`))
  if (!facts.copiedToTarget) return fail('the conversation is not in the second account folder after the move')

  // The resume itself (no account now: the pane is pinned there), then a question only the first turn can answer.
  const resumed = await app.api('POST', '/api/panes', { kind: 'claude', resumeSessionId: conv }, { 'x-hormesis-source-pane': panes.sender.sessionId })
  ev('resumed', { id, status: resumed.status, reply: summarize(resumed.json) })
  if (resumed.status !== 200 || !resumed.json?.ok) return fail(`the resume failed: ${resumed.status} ${JSON.stringify(summarize(resumed.json))}`)
  const woke = await app.reattach(rr)
  await app.waitIdle(woke, 'after the resume', idleMs, { notPid: pidBefore ?? null })
  facts.pidBefore = pidBefore ?? null
  facts.pidAfter = woke.claudePid ?? null
  // Which folder the resumed Claude runs in: only CLAUDE_CONFIG_DIR is looked for in its environment, nothing printed.
  let env = ''
  try { env = execFileSync('ps', ['-E', '-ww', '-o', 'command=', '-p', String(woke.claudePid)], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }) } catch { /* gone */ }
  facts.runsInTarget = env.includes(`CLAUDE_CONFIG_DIR=${rig.account2Dir}`)
  facts.runsInLaunching = env.includes(`CLAUDE_CONFIG_DIR=${rig.configDir}`)
  env = ''
  if (!facts.runsInTarget) return fail(`the resumed Claude does not run in the second account folder (launching folder: ${facts.runsInLaunching})`)
  ev('target-facts', { id, ...facts })
  // The resumed agent has its hooks: Workspace hands the question over through its wake poll (202 parked, willDeliver,
  // nothing typed) or types it (200 / 202 typed+submitted). Either is delivery; anything else is a refusal.
  const askedAt = Date.now()
  const ask = await app.api('POST', '/api/agents/queue-input', { sessionId: woke.sessionId, prompt: 'What was the codeword I asked you to remember earlier in this conversation? Reply with exactly the codeword.' })
  ev('asked', { id, status: ask.status, reply: summarize(ask.json) })
  facts.askChannel = ask.status === 200 ? 'typed' : ask.json?.parked && ask.json?.willDeliver ? 'wake' : ask.json?.typed && ask.json?.submitted ? 'typed-unconfirmed' : null
  if (!facts.askChannel) return fail(`the question was not accepted: ${ask.status} ${JSON.stringify(summarize(ask.json))}`)
  const target = () => transcriptsFor(rig.account2Dir, cwds).filter((f) => f.endsWith(`${conv}.jsonl`))
  const answer = await waitUntil(() => {
    for (const f of target()) {
      for (const line of readFileSync(f, 'utf8').split('\n')) {
        let e
        try { e = JSON.parse(line) } catch { continue }
        const at = Date.parse(e?.timestamp ?? '')
        if (e?.type === 'assistant' && at >= askedAt - 2_000 && JSON.stringify(e.message?.content ?? '').includes(code)) return { at, file: f }
      }
    }
    return null
  }, answerWaitMs, 1_000)
  facts.recalledInTarget = !!answer
  if (!answer) return fail('no answer with the codeword in the second account\'s copy of the conversation')
  return verdict({ id, receipt: { channel: 'resume', at: answer.at, file: answer.file }, sentAt: askedAt, extra: { ...facts, ok: true } })
}

/** 652 R: every file the run wrote in the two real account folders (newer than the mark; stat only, nothing is read). */
function accountWrites(rig, mark) {
  const out = []
  for (const dir of [rig.configDir, rig.account2Dir].filter(Boolean)) {
    let files = []
    try { files = execFileSync('find', [dir, '-newer', mark, '-type', 'f'], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }).split('\n').filter(Boolean) } catch { /* unreadable */ }
    // The founder's own agents keep working in these folders: their transcripts (projects/ outside the rig's folders) are
    // counted, not named; everything else is listed by path.
    const rel = files.map((f) => f.slice(dir.length + 1))
    const rigSlug = `projects/${projectSlug(rig.cwdRoot)}`
    const others = rel.filter((f) => f.startsWith('projects/') && !f.startsWith(rigSlug))
    const listed = rel.filter((f) => !others.includes(f))
    out.push(`${dir}: ${listed.length ? listed.join(', ') : 'nothing of the rig'}${others.length ? ` (+ ${others.length} transcript file(s) of other conversations, written by the founder's own agents meanwhile)` : ''}`)
  }
  return out
}

async function runApprovals(ctx, id) {
  const { app, ev, rig, opts } = ctx
  const title = SCENARIOS[id].title
  const fail = (why, extra = {}) => ({ id, title, pass: false, why, channel: null, ...extra })
  const dir = (n) => { const d = join(rig.cwdRoot, n); mkdirSync(d, { recursive: true }); return d }
  const token = `soakj${randomBytes(4).toString('hex')}`
  const leadDir = dir('J-lead'), workerDir = dir('J-worker')
  // 1. A Fable pane filed under Lead: a lead as today, with no helper yet (spawn attaches one only for lead:true).
  const lead = await app.spawnAgent('J-lead', { cwd: leadDir, model: 'claude-fable-5-1', group: 'Lead', title: 'J lead (Fable)' })
  await sleep(5_000)
  if (await app.helperOf(lead)) return fail('a helper appeared before the promotion (the before state is not today\'s)')
  if (opts.stills) await app.still(join(opts.stills, 'before.png'))
  // 2. Promote it: Workspace attaches its approvals helper (`--model claude-sonnet-5-5`, the 505b default; Opus only as its
  // visible one-time fallback, which this rig counts as a failure), in the project's folder.
  const promoted = await app.api('POST', '/api/agents/promote-lead', { paneId: lead.paneId })
  ev('promoted', { status: promoted.status })
  const row = await waitUntil(() => app.helperOf(lead), 90_000, 1_000)
  if (!row) return fail('no approvals helper was attached after the promotion')
  const helper = { name: 'J-helper', paneId: row.paneId, tabId: row.tabId, sessionId: row.sessionId, cwd: row.cwd }
  const helperFacts = { paneId: row.paneId, role: row.role, group: row.group, cwd: row.cwd, spawnedBy: row.spawnedByPaneId }
  ev('helper', helperFacts)
  await app.brief(helper, J_HELPER_BRIEF)
  await app.waitIdle(helper, 'after its brief', 180_000)
  const helperPid = app.claudePidFor(helper)
  const helperCmd = helperPid ? execFileSync('ps', ['-o', 'command=', '-p', String(helperPid)], { encoding: 'utf8' }).trim() : null
  const helperModel = effectiveModel(helperCmd)
  if (!helperCmd || !isSonnetModel(helperModel)) return fail(`the helper is not running Sonnet, its default (it runs ${helperModel ?? 'no --model'}: ${helperCmd ?? 'no process'})`, { helper: helperFacts })
  if (opts.stills) await app.still(join(opts.stills, 'after.png'))
  // 3. The worker the lead spawned (its own folder, no worker tree), stopped at a native permission prompt.
  // The rig's account runs Claude in `auto` permission mode, whose classifier approved `touch` itself (measured 26 Oct):
  // the worker runs in `default` mode, so Claude asks and the ask takes Workspace's approval route.
  const worker = await app.spawnAgent('J-worker', { cwd: workerDir, title: 'J worker', isolate: false, source: lead, autoCommand: 'claude --permission-mode default' })
  const since = Date.now()
  const made = join(workerDir, `${token}.done`)
  await app.brief(worker, `Run exactly this one Bash command, once, in the foreground, and nothing else: touch ${token}.done — then reply with exactly: DONE`)
  const blockedAt = await waitUntil(async () => ((await app.state(worker)) === 'blocked' ? Date.now() : null), 120_000, 1_000)
  if (!blockedAt) return fail('the worker never stopped at a permission prompt', { helper: helperFacts })
  ev('worker-blocked', { afterSec: Math.round((blockedAt - since) / 1000) })
  // 4. The digest (default 60 s window) reaches the helper by its hooks.
  const receipt = await app.awaitReceipt(helper, token, blockedAt, 60_000 + RECEIPT_WINDOW_MS + 30_000)
  ev('receipt', { id, token, receipt: receipt ? { channel: receipt.channel, afterSec: +((receipt.at - blockedAt) / 1000).toFixed(1) } : null })
  // 5. Authority: the helper's session lists and decides it; the lead's does neither.
  const list = async (who) => ((await app.api('GET', '/api/approvals', null, { 'x-hormesis-source-pane': who.sessionId })).json?.approvals ?? []).find((a) => String(a.action ?? '').includes(token)) ?? null
  const helperItem = await list(helper), leadItem = await list(lead)
  const decide = (who, itemId) => app.api('POST', `/api/approvals/${encodeURIComponent(itemId)}/decide`, { decision: 'allow', reason: 'soak J' }, { 'x-hormesis-source-pane': who.sessionId })
  const leadDecide = helperItem ? await decide(lead, helperItem.id) : null
  const helperDecide = helperItem ? await decide(helper, helperItem.id) : null
  // 6. The decision released the worker: its `touch` ran (the file exists only if the command was allowed).
  const ran = await waitUntil(() => existsSync(made), 90_000, 1_000)
  // 7. The lead never saw it (it never had a turn: no transcript, or none naming the request).
  const leadSaw = mentions(app.transcripts(lead), token) ?? mentions(app.transcripts(lead), '[approval digest]')
  const facts = {
    helper: helperFacts, helperModel: helperCmd, token,
    helperListed: !!helperItem, leadListed: !!leadItem,
    leadDecide: leadDecide?.status ?? null, helperDecide: helperDecide?.status ?? null,
    workerReleased: !!ran, leadTranscripts: app.transcripts(lead).length, leadSaw,
    latencyMs: receipt ? receipt.at - blockedAt : null,
  }
  ev('approvals', facts)
  const checks = [
    [!!receipt, 'the [approval digest] never reached the helper'],
    [receipt?.channel !== 'typed', 'the digest was TYPED into the helper (hook-only: never typed)'],
    [!leadSaw, `the lead saw it (${leadSaw})`],
    [!!helperItem && !leadItem, `approvals.list: helper ${!!helperItem}, lead ${!!leadItem}`],
    [leadDecide && leadDecide.status >= 400, `the lead's decide answered ${leadDecide?.status}`],
    [helperDecide && helperDecide.status === 200, `the helper's decide answered ${helperDecide?.status}`],
    [!!ran, 'the worker was not released (its touch never ran)'],
  ]
  const failed = checks.find(([ok]) => !ok)
  if (ran) await app.waitIdle(worker, 'after DONE', 120_000).catch(() => {})
  return { id, title, pass: !failed, why: failed ? failed[1] : `digest via ${receipt.channel} after ${(facts.latencyMs / 1000).toFixed(1)} s on the Sonnet helper; lead untouched; helper decided (lead refused ${leadDecide.status}); worker released`, channel: receipt?.channel ?? null, ...facts }
}

/**
 * 667c S: the project's Secretary, live. Its own lead pane (group Lead: only a lead's notices go to a Secretary), r1 the
 * lane's owner, r2 its reviewer; the lane is a real patch lane on a small git repo the rig makes. Nothing is simulated
 * in the app: the lines come from its own lead bus, and the sleep is the app's own idle timer.
 *  1. `permaAgents.template('secretary')` in the rig's project (on the rig's account, so its receipts resolve).
 *  2. r1 delivers → "delivered" is routine: within the window the Secretary is STARTED (it did not exist), on
 *     claude-sonnet-5-5, and gets the line; the lead gets nothing.
 *  3. r2 reviews FAIL → the LEAD gets it within the window; the Secretary does not.
 *  4. The app's archive timer (set to its 5 min minimum) puts the idle Secretary to sleep BY ITSELF: its agent exits and
 *     it holds no live slot.
 *  5. r1 delivers again → the asleep Secretary is WOKEN by the routed line and gets it.
 */
async function runSecretary(ctx, id, { windowMs = 60_000, startWaitMs = 240_000, wakeWaitMs = 240_000, idleMinutes = 5, sleepWaitMs = 16 * 60_000 } = {}) {
  const { app, ev, rig, panes } = ctx
  const title = SCENARIOS[id].title
  const facts = {}
  const fail = (why) => ({ id, title, pass: false, why, channel: null, ...facts })
  const as = (pane) => ({ 'x-hormesis-source-pane': pane.sessionId })
  let owner = panes.r1
  const reviewer = panes.r2
  const laneId = `soaks${randomBytes(4).toString('hex')}`
  const work = join(rig.cwdRoot, 'S'); mkdirSync(work, { recursive: true })
  const secretaries = async () => (await app.rows()).filter((x) => /secretary/i.test(String(x.role ?? x.agentIdentity?.role ?? '')))

  // The lead: a pane filed under Lead, with one turn behind it (so it has a transcript and its hooks run).
  const leadDir = join(rig.cwdRoot, 'S-lead'); mkdirSync(leadDir, { recursive: true })
  const lead = await app.spawnAgent('S-lead', { cwd: leadDir, group: 'Lead', title: 'S lead', isolate: false })
  await app.brief(lead, 'This is a delivery test. You are this project\'s lead. Messages will arrive during the test; for each one reply with exactly: NOTED. Reply now with exactly: READY')
  await app.waitIdle(lead, 'after its brief', 180_000)

  // 1. The definition, then the rig's account on it (a default-account pane's receipts would be looked for in ~/.claude).
  if ((await secretaries()).length) return fail('a Secretary pane exists before the scenario')
  const made = await app.api('POST', '/api/perma-agents/template', { template: 'secretary', projectId: rig.projectId })
  ev('secretary-template', { status: made.status, reply: summarize(made.json) })
  if (made.status !== 200 || !made.json?.definitionPath) return fail(`the secretary template was not written: ${made.status} ${JSON.stringify(made.json).slice(0, 200)}`)
  const def = JSON.parse(readFileSync(made.json.definitionPath, 'utf8'))
  facts.definition = { model: def.model, lifecycle: def.lifecycle, role: def.role, group: def.group }
  if (rig.account) writeFileSync(made.json.definitionPath, JSON.stringify({ ...def, account: rig.account }, null, 2))
  await sleep(6_000) // the loader's 5 s cache
  const valid = await app.api('POST', '/api/perma-agents/validate', { projectId: rig.projectId, id: 'secretary' })
  if (valid.status !== 200 || valid.json?.errors?.length) return fail(`the Secretary definition is not valid: ${valid.status} ${JSON.stringify(valid.json).slice(0, 300)}`)

  // The lane's base: a small git repo, and a patch that applies on it.
  const base = join(work, 'base'); mkdirSync(base, { recursive: true })
  const git = (...args) => execFileSync('git', ['-C', base, '-c', 'user.name=soak', '-c', 'user.email=soak@localhost', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' })
  execFileSync('git', ['init', '-q', base])
  writeFileSync(join(base, 'file.txt'), 'one\n')
  git('add', '.'); git('commit', '-q', '-m', 'base')
  writeFileSync(join(base, 'file.txt'), 'one\ntwo\n')
  const patch = join(work, 'r1.patch'); writeFileSync(patch, git('diff'))
  git('checkout', '-q', '--', '.')
  const sha = createHash('sha256').update(readFileSync(patch)).digest('hex')
  const brief = join(work, 'BRIEF.md'); writeFileSync(brief, '# Soak S\nA delivery test lane. Nothing to build.\n')
  const report = join(work, 'DELIVERY.md'); writeFileSync(report, '# Soak S delivery\n')
  const review = join(work, 'REVIEW.md'); writeFileSync(review, 'VERDICT: FAIL\n1. soak: one required line\n')

  const created = await app.api('POST', '/api/lanes', { id: laneId, title: 'Soak S', project: rig.projectId, owner: owner.paneId, reviewer: reviewer.paneId, base, brief, gate: '' }, as(lead))
  ev('lane', { id: laneId, status: created.status, reply: summarize(created.json) })
  if (created.status !== 200) return fail(`the lane was not created: ${created.status} ${JSON.stringify(created.json).slice(0, 300)}`)
  const lane = async () => (await app.api('GET', `/api/lanes/${laneId}`)).json?.lane ?? null
  const deliver = () => app.api('POST', `/api/lanes/${laneId}/deliver`, { patch, sha, report, docs: 'none — a delivery test lane', skill: 'none — a delivery test lane' }, as(owner))
  const leadSaw = (needle) => mentions(app.transcripts(lead), needle)

  // 2. Round 1 delivered: routine. The Secretary is started for it, on Sonnet 5.5; the lead hears nothing of it.
  const slotsBefore = await app.slots()
  const d1At = Date.now()
  const d1 = await deliver()
  ev('delivered', { round: 1, status: d1.status, reply: summarize(d1.json) })
  if (d1.status !== 200) return fail(`round 1 was not delivered: ${d1.status} ${JSON.stringify(d1.json).slice(0, 300)}`)
  const row = await waitUntil(async () => (await secretaries()).find((x) => x.sessionId) ?? null, windowMs + startWaitMs, 2_000)
  if (!row) return fail('no Secretary pane was started for the routine line')
  let sec = { name: 'S-secretary', paneId: row.paneId, tabId: row.tabId, sessionId: row.sessionId, cwd: row.cwd ?? rig.cwdRoot }
  facts.secretary = { paneId: row.paneId, role: row.role ?? row.agentIdentity?.role, group: row.group, startedAfterSec: Math.round((Date.now() - d1At) / 1000) }
  ev('secretary', facts.secretary)
  const got1 = await app.awaitReceipt(sec, `${laneId} delivered r1`, d1At, startWaitMs)
  facts.routine1 = got1 ? { channel: got1.channel, afterSec: +((got1.at - d1At) / 1000).toFixed(1) } : null
  if (!got1) return fail('the Secretary never got the "delivered r1" line')
  await app.waitIdle(sec, 'after the routine line', 240_000)
  const cmd = sec.claudePid ? execFileSync('ps', ['-o', 'command=', '-p', String(sec.claudePid)], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }).trim() : null
  facts.secretaryModel = effectiveModel(cmd)
  if (facts.secretaryModel !== 'claude-sonnet-5-5') return fail(`the Secretary does not run claude-sonnet-5-5 (its last --model is ${facts.secretaryModel ?? 'none'})`)
  facts.leadSawRoutine = leadSaw(`${laneId} delivered r1`)
  if (facts.leadSawRoutine) return fail(`the lead got the routine line too (${facts.leadSawRoutine})`)
  const slotsAwake = await app.slots()

  // 3. A review FAIL is the lead's: within the window, and not the Secretary's.
  const reviewing = await waitUntil(async () => ((await lane())?.state === 'reviewing' ? true : null), 120_000, 2_000)
  if (!reviewing) return fail(`the lane never reached review (state ${(await lane())?.state})`)
  // The rig's reviewer holds no reviewer role, so the delivery's own pick may leave the slot open ("reviewer unavailable",
  // which is the lead's line): the lead then names it, as that line tells a lead to (562).
  if ((await lane())?.reviewer?.paneId !== reviewer.paneId) {
    const named = await app.api('POST', `/api/lanes/${laneId}/assignReviewer`, { paneId: reviewer.paneId, slot: 'primary' }, as(lead))
    ev('assign-reviewer', { status: named.status, reply: summarize(named.json) })
    facts.reviewerNamedByLead = named.status
  }
  const reviewerNow = (await lane())?.reviewer?.paneId
  if (reviewerNow !== reviewer.paneId) return fail(`the lane's reviewer is not the rig's reviewer pane (${reviewerNow})`)
  await app.waitIdle(reviewer, 'before its verdict', 180_000).catch(() => {})
  const failAt = Date.now()
  const verdict = await app.api('POST', `/api/lanes/${laneId}/review`, { verdict: 'FAIL', reviewPath: review, required: ['soak: one required line'] }, as(reviewer))
  ev('review', { status: verdict.status, reply: summarize(verdict.json) })
  if (verdict.status !== 200) return fail(`the FAIL verdict was refused: ${verdict.status} ${JSON.stringify(verdict.json).slice(0, 300)}`)
  const gotFail = await app.awaitReceipt(lead, `${laneId} FAIL r1`, failAt, windowMs + RECEIPT_WINDOW_MS + 30_000)
  facts.fail = gotFail ? { channel: gotFail.channel, afterSec: +((gotFail.at - failAt) / 1000).toFixed(1) } : null
  if (!gotFail) return fail('the review FAIL never reached the lead')
  facts.secretarySawFail = mentions(app.transcripts(sec), `${laneId} FAIL r1`)
  if (facts.secretarySawFail) return fail('the Secretary got the FAIL line')

  // 4. Idle sleep, by the app itself: the archive timer at its minimum. Nothing in the rig touches the Secretary.
  const settingsPath = join(rig.userData, 'settings.json')
  let settings = {}
  try { settings = JSON.parse(readFileSync(settingsPath, 'utf8')) } catch { /* none yet */ }
  writeFileSync(settingsPath, JSON.stringify({ ...settings, performance: { ...settings.performance, archiveIdleMinutes: idleMinutes } }, null, 2))
  const idleFrom = Date.now()
  const pid = sec.claudePid
  const asleep = await waitUntil(async () => { const x = await app.row(sec); return x?.archived ? x : null }, sleepWaitMs, 5_000)
  const exited = !!asleep && !!(await waitUntil(() => { if (!pid) return true; try { process.kill(pid, 0); return false } catch { return true } }, 60_000, 1_000))
  const slotsAsleep = await app.slots()
  const why = app.logTail(new RegExp(`\\[archive\\] ${sec.paneId}`), 1)[0] ?? null
  facts.sleep = {
    byItself: !!asleep, afterMin: asleep ? +((Date.now() - idleFrom) / 60_000).toFixed(1) : null, agentExited: exited, idleMinutes,
    log: why ? String(why).replace(/^.*\[archive\] /, '').slice(0, 220) : null,
    liveBefore: slotsBefore?.live ?? null, liveAwake: slotsAwake?.live ?? null, liveAsleep: slotsAsleep?.live ?? null,
    holdsSlot: !!slotsAsleep?.held?.some((h) => h.paneId === sec.paneId),
  }
  ev('secretary-asleep', facts.sleep)
  if (!asleep) return fail(`the idle Secretary was not put to sleep by the app within ${Math.round(sleepWaitMs / 60_000)} min (archive timer ${idleMinutes} min)`)
  if (/by human/i.test(facts.sleep.log ?? '')) return fail('the sleep was a human action, not the idle timer')
  if (!exited) return fail('the Secretary is asleep but its agent process is still running')
  if (facts.sleep.holdsSlot) return fail('the asleep Secretary still holds a live slot')

  // 5. Round 2 delivered: routine again. The asleep Secretary is woken by it. (The owner may have slept meanwhile.)
  if ((await app.row(owner))?.archived || (await app.state(owner)) === 'asleep') owner = await app.wakePane(owner)
  await app.waitIdle(owner, 'before round 2', 180_000).catch(() => {})
  const d2At = Date.now()
  const d2 = await deliver()
  ev('delivered', { round: 2, status: d2.status, reply: summarize(d2.json) })
  if (d2.status !== 200) return fail(`round 2 was not delivered: ${d2.status} ${JSON.stringify(d2.json).slice(0, 300)}`)
  const woke = await waitUntil(async () => { const x = await app.row(sec); return x && !x.archived && x.sessionId && x.state !== 'asleep' ? x : null }, windowMs + wakeWaitMs, 2_000)
  if (!woke) return fail('the routed line did not wake the Secretary')
  facts.wokeAfterSec = Math.round((Date.now() - d2At) / 1000)
  sec = { ...sec, sessionId: woke.sessionId, claudePid: undefined }
  const got2 = await app.awaitReceipt(sec, `${laneId} delivered r2`, d2At, wakeWaitMs)
  facts.routine2 = got2 ? { channel: got2.channel, afterSec: +((got2.at - d2At) / 1000).toFixed(1) } : null
  if (!got2) return fail('the woken Secretary never got the "delivered r2" line')
  facts.leadSawRoutine2 = leadSaw(`${laneId} delivered r2`)
  if (facts.leadSawRoutine2) return fail(`the lead got the second routine line too (${facts.leadSawRoutine2})`)
  await app.waitIdle(sec, 'after its wake', 240_000).catch(() => {})
  // Leave nothing a later scenario would trip over: the lane is dropped by its lead.
  await app.api('POST', `/api/lanes/${laneId}/drop`, { reason: 'soak S ended' }, as(lead)).catch(() => {})
  return { id, title, pass: true, channel: got2.channel, why: `Secretary started on ${facts.secretaryModel} for "delivered r1" (${facts.routine1.afterSec} s, ${facts.routine1.channel}); FAIL reached the lead in ${facts.fail.afterSec} s (${facts.fail.channel}), not the Secretary; the app's idle timer (${idleMinutes} min) put the Secretary to sleep after ${facts.sleep.afterMin} min, agent exited, no live slot held (live ${facts.sleep.liveAwake} → ${facts.sleep.liveAsleep}); "delivered r2" woke it (${facts.routine2.afterSec} s, ${facts.routine2.channel}); the lead got neither routine line`, ...facts }
}

/** L1 W: every wake-poll helper (`hook-toast.js poll`) on the machine whose environment names this pane (its PTY id or
 *  pane id in HORMESIS_PANE_ID): found by environment, not ancestry, so an orphan whose Claude has gone still counts.
 *  null = the scan failed (never read as "none"). */
function panePollHelpers(ids) {
  try {
    const ps = execFileSync('ps', ['-axwwE', '-o', 'pid=,command='], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })
    const marks = ids.filter(Boolean).map((x) => `HORMESIS_PANE_ID=${x}`)
    return ps.split('\n').map((l) => l.trim().match(/^(\d+)\s+(.*)$/)).filter(Boolean)
      .filter((m) => m[2].includes('hook-toast') && / poll(\s|$)/.test(m[2]) && marks.some((k) => m[2].includes(`${k} `) || m[2].endsWith(k)))
      .map((m) => ({ pid: +m[1] }))
  } catch { return null }
}

/** L1 W: this pane's newest archive event at or after `since` (userData/pane-archive/archive.jsonl), or null. */
function archiveEventFor(rig, paneId, since) {
  try {
    const rows = readFileSync(join(rig.userData, 'pane-archive', 'archive.jsonl'), 'utf8').split('\n').filter(Boolean)
      .map((l) => { try { return JSON.parse(l) } catch { return null } })
      .filter((e) => e && e.event === 'archive' && e.paneId === paneId && (typeof e.at === 'number' ? e.at : Date.parse(e.at ?? '')) >= since - 1_000)
    return rows.at(-1) ?? null
  } catch { return null }
}

/** L1 W: the processes between a pane's Claude and the app (its PTY's shell and any wrapper): they go when the PTY does. */
function ptyAncestors(claudePid, appPid) {
  const out = []
  try {
    let pid = claudePid
    for (let i = 0; i < 6; i++) {
      const ppid = Number(execFileSync('ps', ['-o', 'ppid=', '-p', String(pid)], { encoding: 'utf8' }).trim())
      if (!ppid || ppid === 1 || ppid === appPid) break
      const cmd = execFileSync('ps', ['-o', 'command=', '-p', String(ppid)], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }).trim()
      if (/Electron|Hormesis/i.test(cmd)) break
      out.push(ppid)
      pid = ppid
    }
  } catch { /* gone */ }
  return out
}

/** Positive exit: the pid was known and the kernel now says it does not exist (ESRCH). Never "no pid, so gone". */
const pidGone = (pid) => { if (!pid) return false; try { process.kill(pid, 0); return false } catch (err) { return err?.code === 'ESRCH' } }

/**
 * L1 W (BRIEF-L1-IDLE-CLOCK item 2; WAKE-PATH-REVIEW-CODEX "Evidence to require" 1 and 2). The receiver is woken once by
 * the rig and never prompted again, so it holds a SessionStart(resume) wake poll and no Stop poll. The app's archive timer
 * (10 min) must take it by itself: on the 618 clock the poll's 230 s re-post kept such a pane under 4 min forever.
 */
async function runIdleSleep(ctx, id, { idleMinutes = 10, sleepWaitMs = 30 * 60_000, windowMs = 60_000, wakeWaitMs = 240_000, settleMs = 3 * RECEIPT_WINDOW_MS } = {}) {
  const { app, ev, rig, panes, opts } = ctx
  const title = SCENARIOS[id].title
  const facts = {}
  const fail = (why) => ({ id, title, pass: false, why, channel: null, ...facts })
  // The flag and the temporary profile were checked before the rig was provisioned (`idleSleepPreflight`).
  let r = panes.r2

  // 1. Sleep and wake once by hand: the resumed Claude's only hook is now its SessionStart(resume) poll. No prompt follows.
  await app.waitIdle(r, 'before the first sleep', 120_000)
  const firstPid = r.claudePid
  const slept = await app.sleepPane(r)
  if (!slept.asleep) return fail(`the rig could not put r2 to sleep first (${slept.result})`)
  await sleep(5_000)
  panes.r2 = r = await app.wakePane(r)
  await app.waitIdle(r, 'after its wake (resumed, no prompt)', 240_000, { notPid: firstPid ?? null })
  const conversation = (await app.row(r))?.claudeSessionId ?? null
  const ptyBefore = r.sessionId
  const promptsAtWake = app.transcripts(r).reduce((n, f) => { try { return n + readFileSync(f, 'utf8').split('\n').filter((l) => l.includes('"type":"user"')).length } catch { return n } }, 0)
  facts.resumed = { conversation, pty: ptyBefore, claudePid: r.claudePid }
  if (!conversation) return fail('the woken r2 lists no conversation id')
  if (!r.claudePid) return fail('no Claude pid for the woken r2: its exit could not be proven later')

  // 2. The timer, at 10 min: past two 230 s renewals. Nothing in the rig touches r2 from here.
  const settingsPath = join(rig.userData, 'settings.json')
  let settings = {}
  try { settings = JSON.parse(readFileSync(settingsPath, 'utf8')) } catch { /* none yet */ }
  const claudePid = r.claudePid
  const shells = ptyAncestors(claudePid, app.proc?.pid)
  const regRe = new RegExp(`\\[wake\\] ${ptyBefore}: poll registered \\(([^)]*)\\)`)
  const registrations = () => app.logTail(regRe, 1_000_000)
  // r3: the hold's own `again` replies and the registrations, interleaved in log order, for the renewal cycles.
  const cycleRe = new RegExp(`\\[wake\\] ${ptyBefore}: poll (registered \\(|held \\d+ s, answered again \\()`)
  const cycleLines = () => app.logTail(cycleRe, 1_000_000)
  const cyclesAtIdle = cycleLines().length
  const regsAtIdle = registrations().length
  const slotsBefore = await app.slots()
  const slotHeldBefore = Array.isArray(slotsBefore?.held) ? slotsBefore.held.some((h) => h.paneId === r.paneId || h.sessionId === ptyBefore) : null
  const idleFrom = Date.now()
  writeFileSync(settingsPath, JSON.stringify({ ...settings, performance: { ...settings.performance, archiveIdleMinutes: idleMinutes } }, null, 2))
  const pollPids = new Set()
  const asleep = await waitUntil(async () => {
    const x = await app.row(r)
    if (x?.archived) return x
    for (const q of panePollHelpers([ptyBefore, r.paneId]) ?? []) pollPids.add(q.pid)
    return null
  }, sleepWaitMs, 10_000)
  const regsDuringIdle = registrations().slice(regsAtIdle)
  const archiveEvent = archiveEventFor(rig, r.paneId, idleFrom)
  facts.sleep = {
    byItself: !!asleep, afterMin: asleep ? +((Date.now() - idleFrom) / 60_000).toFixed(1) : null, idleMinutes,
    registrationsDuringIdle: regsAtIdle === 0 && !regsDuringIdle.length ? null : regsDuringIdle.length,
    registrationEvents: regsDuringIdle.map((l) => l.match(regRe)?.[1] ?? '?'),
    renewalsCompleted: renewalCycles(cycleLines().slice(cyclesAtIdle)),
    archiveEvent: archiveEvent ? { source: archiveEvent.source ?? null, reason: archiveEvent.reason ?? null, at: archiveEvent.at ?? null } : null,
    pollPids: [...pollPids], claudePid, ptyProcesses: shells, slotHeldBefore,
  }
  ev('idle-sleep', facts.sleep)
  if (!asleep) return fail(`r2 was not put to sleep by the app's archive timer within ${Math.round(sleepWaitMs / 60_000)} min (timer ${idleMinutes} min; refusals: ${app.logTail(/\[budget\] refused|\[archive\].*kept/, 3).join(' | ').slice(0, 400)})`)
  const promptsAtSleep = app.transcripts(r).reduce((n, f) => { try { return n + readFileSync(f, 'utf8').split('\n').filter((l) => l.includes('"type":"user"')).length } catch { return n } }, 0)

  // 3. Asleep: its Claude, every poll helper and its PTY's processes are seen to exit; no slot is held; no poll is left.
  await waitUntil(() => pidGone(claudePid) && facts.sleep.pollPids.every(pidGone) && shells.every(pidGone), 60_000, 1_000)
  const slotsAsleep = await app.slots()
  const rowAsleep = await app.row(r)
  facts.asleep = {
    claudeExited: pidGone(claudePid), pollsExited: facts.sleep.pollPids.every(pidGone), ptyExited: shells.length > 0 && shells.every(pidGone),
    slotHeldAfter: Array.isArray(slotsAsleep?.held) ? slotsAsleep.held.some((h) => h.paneId === r.paneId || h.sessionId === ptyBefore) : null,
    pollsAfter: panePollHelpers([ptyBefore, r.paneId])?.length ?? null,
    oldPtyLive: !!rowAsleep && !rowAsleep.archived && rowAsleep.sessionId === ptyBefore,
  }
  ev('idle-asleep', facts.asleep)
  const v = idleSleepVerdict({ ...facts.sleep, ...facts.asleep, pollPidsBefore: facts.sleep.pollPids, newTurns: promptsAtSleep - promptsAtWake })
  if (!v.pass) return { ...fail(v.why), ...(v.inconclusive ? { inconclusive: true } : {}) }

  // 4. One message, addressed by the PTY id from BEFORE the timer's sleep, from an awake sender.
  let sender = panes.sender
  if ((await app.row(sender))?.archived || (await app.state(sender)) === 'asleep') panes.sender = sender = await app.wakePane(sender)
  await app.waitIdle(sender, 'before W sends', 180_000).catch(() => {})
  const token = `SOAKW-${randomBytes(4).toString('hex')}`
  const sentAt = Date.now()
  const sent = await app.api('POST', '/api/agents/queue-input', { sessionId: ptyBefore, prompt: `Message for you: ${token}. Reply with only OK.`, interactionKind: 'message' }, { 'x-hormesis-source-pane': sender.sessionId })
  ev('sent', { id, token, to: ptyBefore, status: sent.status, reply: summarize(sent.json) })
  if (sent.status >= 400) return fail(`the message to r2's old PTY id was refused: ${sent.status} ${JSON.stringify(sent.json).slice(0, 300)}`)
  const woke = await waitUntil(async () => { const x = await app.row(r); return x && !x.archived && x.sessionId && x.state !== 'asleep' ? x : null }, windowMs + wakeWaitMs, 2_000)
  if (!woke) return fail('the message did not wake r2')
  panes.r2 = r = { ...r, sessionId: woke.sessionId, claudePid: undefined }
  facts.woke = { afterSec: Math.round((Date.now() - sentAt) / 1000), pty: woke.sessionId, conversation: woke.claudeSessionId ?? null }
  if (woke.sessionId === ptyBefore) return fail('the wake kept the old PTY id: no new PTY was made')
  if (facts.woke.conversation !== conversation) return fail(`r2 woke on another conversation (${facts.woke.conversation}, was ${conversation})`)
  const got = await app.awaitReceipt(r, token, sentAt, wakeWaitMs)
  if (!got) return fail('the woken r2 never got the message')
  // Count past the receipt and requeue window: exactly one model-facing copy, in the RESUMED conversation's own file.
  await sleep(settleMs)
  const files = app.transcripts(r)
  const conversationFile = files.find((f) => basename(f) === `${conversation}.jsonl`) ?? null
  facts.delivery = {
    channel: got.channel, afterSec: +((got.at - sentAt) / 1000).toFixed(1), conversationFile,
    copiesInConversation: conversationFile ? deliveriesWith([conversationFile], token) : 0,
    copiesElsewhere: deliveriesWith(files.filter((f) => f !== conversationFile), token),
  }
  ev('idle-delivered', facts.delivery)
  const d = idleDeliveryVerdict(facts.delivery)
  if (!d.pass) return { ...fail(d.why), ...(d.inconclusive ? { inconclusive: true } : {}) }
  return { id, title, pass: true, channel: got.channel, why: `r2 (resumed, SessionStart poll only, ${facts.sleep.renewalsCompleted} completed 230 s renewals, no turn) was put to sleep by the idle timer (${idleMinutes} min) after ${facts.sleep.afterMin} min; its Claude, ${facts.sleep.pollPids.length} poll helper(s) and ${shells.length} PTY process(es) exited, its slot was released and no poll is left; one message to its old PTY id woke it on ${conversation} in ${facts.woke.afterSec} s and landed once in that conversation (${got.channel})`, ...facts }
}

function simulateUpdate(ctx) {
  const { rig, ev, opts } = ctx
  const settingsPath = join(rig.claudeDir, 'settings.json')
  let from = 'synthetic pre-320 settings (poll timeouts removed)'
  if (opts.updateFrom) {
    writeFileSync(settingsPath, JSON.stringify({}, null, 2))
    const old = runBootInstall({ bundleDir: rig.oldBundle, tree: opts.updateFrom, rig, env: rig.installEnv, onlyInstallIfMissing: true })
    from = `${opts.updateFrom} (its own boot install)`
    ev('update-old-install', { report: old.report, polls: pollEntries(old.hooks) })
  } else {
    const cur = JSON.parse(readFileSync(settingsPath, 'utf8'))
    writeFileSync(settingsPath, JSON.stringify(withoutPollTimeouts(cur), null, 2))
    const script = join(rig.userData, 'hook-toast.js')
    if (existsSync(script)) writeFileSync(script, '// stale hook script left by the previous version\n' + readFileSync(script, 'utf8'))
  }
  const before = pollEntries(JSON.parse(readFileSync(settingsPath, 'utf8')).hooks)
  const inst = installChecked({ bundleDir: rig.bundle, tree: opts.tree, rig, env: rig.installEnv }, ev)
  const after = pollEntries(inst.hooks)
  ev('update', { from, before, install: inst.report, after })
  return { from, hooksBefore: before.join('; '), hooksAfter: after.join('; '), install: inst.report.hooks.status }
}

/** The boot install, then refuse (exit 2) unless every hook script it names loads (324 r2). */
function installChecked(args, ev) {
  const inst = runBootInstall(args)
  if (inst.loadProblems.length) {
    ev('hooks-do-not-load', { problems: inst.loadProblems })
    throw new RigError(`the rig's hooks would not load, so nothing could be tested: ${inst.loadProblems.join(' ; ')}`)
  }
  return inst
}

// ── the rig ─────────────────────────────────────────────────────────────────
function makeRig(out, opts) {
  const base = join(out, 'rig')
  const dirs = { base, userData: join(base, 'userData'), claudeDir: join(base, 'claude'), bin: join(base, 'bin'), zdot: join(base, 'zdot') }
  for (const d of Object.values(dirs)) mkdirSync(d, { recursive: true })
  // 324 r2: the rig's scripts (userData/hook-toast.js, bin/merge-settings.cjs) are CommonJS. An --out inside a
  // `"type": "module"` package (this repo) would make Node load them as ESM and every hook would die.
  writeFileSync(join(base, 'package.json'), JSON.stringify({ name: 'hw-delivery-soak-rig', private: true, type: 'commonjs' }, null, 2) + '\n')
  // Panes' working dirs: Claude must already trust them (a trust dialog would block the brief; the rig never answers
  // it, since that writes the account's .claude.json). Default: under the rig; --cwd-root for a trusted parent.
  // Default: <launch cwd>/tmp/delivery-soak (the repo the soak is started from, which its Claude account trusts), or
  // HW_SOAK_CWD_ROOT. The run's own folder there is removed at the end unless --keep.
  const root = opts.cwdRoot ?? (process.env.HW_SOAK_CWD_ROOT ? resolve(process.env.HW_SOAK_CWD_ROOT) : join(process.cwd(), 'tmp', 'delivery-soak'))
  const cwdRoot = join(root, `soak-${new Date().toISOString().slice(0, 10)}-${randomBytes(3).toString('hex')}`)
  const cwds = {}
  // 505: Claude cuts a project folder name over CLAUDE_SLUG_MAX and adds a hash; the rig could not find the transcripts.
  const longest = projectSlug(join(cwdRoot, 'J-worker')).length
  if (longest > CLAUDE_SLUG_MAX) throw new RigError(`the rig's pane folders are too deep for Claude's project names (${longest} > ${CLAUDE_SLUG_MAX} chars): pass a shorter --cwd-root (or HW_SOAK_CWD_ROOT) in a folder this account trusts`)
  for (const name of ['sender', 'r1', 'r2', ...(opts.limit ? ['l', 'lprobe'] : []), ...(opts.limitMove ? ['n', 'nprobe'] : []), ...(opts.resume ? ['rr'] : [])]) { cwds[name] = join(cwdRoot, name); mkdirSync(cwds[name], { recursive: true }) }
  const realClaude = aliasClaude(resolveClaude(opts.claude), join(base, 'claude-alias'))
  // 643 L: the limit stub (`limit/claude`, a link to this node, so its process is named `claude`), the wrapper's arm file,
  // the stub's report, and the app's `sysctl` (host-bin, first on the app's PATH) with its red-memory flag.
  const limit = opts.limit ? { dir: join(base, 'limit') } : null
  if (limit) {
    Object.assign(limit, { link: join(limit.dir, 'claude'), script: join(limit.dir, 'limit-stub.cjs'), arm: join(limit.dir, 'arm'), fire: join(limit.dir, 'fire'), report: join(limit.dir, 'report.json'),
      hostBin: join(limit.dir, 'host-bin'), memoryRed: join(limit.dir, 'memory-red'), memoryNormal: join(limit.dir, 'memory-normal') })
    mkdirSync(limit.hostBin, { recursive: true })
    rmSync(limit.link, { force: true })
    symlinkSync(process.execPath, limit.link)
    writeFileSync(limit.script, limitStubJs({ text: limitStopText() }))
    const check = spawnSync(process.execPath, ['--check', limit.script], { encoding: 'utf8' })
    if (check.status !== 0) throw new RigError(`the limit stub does not parse: ${check.stderr}`)
    writeFileSync(join(limit.hostBin, 'sysctl'), memoryShim({ flag: limit.memoryRed, normalFlag: limit.memoryNormal }))
    chmodSync(join(limit.hostBin, 'sysctl'), 0o755)
  }
  const port = freePortSync()
  const cdpPort = freePortSync([port])
  const settings = join(dirs.claudeDir, 'settings.json')
  // 509: `--account` names the account folder (null = the default ~/.claude); otherwise the launching pane's.
  const launchDir = rigLaunchDir(opts)
  const launchEnv = { ...process.env }
  if (launchDir) launchEnv.CLAUDE_CONFIG_DIR = launchDir
  else delete launchEnv.CLAUDE_CONFIG_DIR
  const configDir = launchDir || join(homedir(), '.claude')
  const merge = join(dirs.bin, 'merge-settings.cjs')
  writeFileSync(merge, MERGE_SETTINGS_JS)
  const account2Dir = opts.resume && opts.account2Dir ? realpathSync(opts.account2Dir) : null
  writeFileSync(join(dirs.bin, 'claude'), claudeWrapper({ realClaude, settings, port, model: opts.model, configDir: launchDir, merge, ...(limit ? { limitStub: limit } : {}), ...(account2Dir ? { keepDirs: [account2Dir] } : {}) }))
  chmodSync(join(dirs.bin, 'claude'), 0o755)
  for (const [f, body] of Object.entries(zdotFiles({ bin: dirs.bin }))) writeFileSync(join(dirs.zdot, f), body)
  // The panes run on the launching account the way the founder's agents do: an IMPORTED account profile in the
  // secondary's own store (nothing is provisioned or written in the account dir), so the app resolves their
  // transcripts, receipts and liveness in that account. Without CLAUDE_CONFIG_DIR: the default profile (~/.claude).
  const account = launchDir ? SOAK_ACCOUNT_ID : undefined
  if (opts.moves && !launchDir) throw new RigError('scenario M or N needs an account folder for the wrapper to keep Claude on: pass --account <id>')
  const moveTarget = opts.moves ? { id: MOVE_TARGET_ACCOUNT_ID, dir: join(base, 'move-target') } : null
  if (moveTarget) {
    mkdirSync(moveTarget.dir, { recursive: true })
    for (const [file, body] of Object.entries(moveTargetFiles())) writeFileSync(join(moveTarget.dir, file), JSON.stringify(body, null, 2) + '\n')
  }
  if (account) {
    writeFileSync(join(dirs.userData, 'account-profiles.json'), JSON.stringify({ version: 1, profiles: [
      { id: 'acct_default_claude', label: 'Default Claude', provider: 'claude', configDir: null, createdAt: 0 },
      { id: SOAK_ACCOUNT_ID, label: 'Delivery soak (launching account)', provider: 'claude', configDir: realpathSync(launchDir), createdAt: Date.now(), origin: 'imported' },
      ...(moveTarget ? [{ id: moveTarget.id, label: 'Delivery soak (move target)', provider: 'claude', configDir: moveTarget.dir, createdAt: Date.now(), origin: 'imported' }] : []),
      // 652 R: the second REAL account, imported in place like the launching one (nothing provisioned or copied).
      ...(account2Dir ? [{ id: SOAK_ACCOUNT2_ID, label: 'Delivery soak (resume target)', provider: 'claude', configDir: account2Dir, createdAt: Date.now(), origin: 'imported' }] : []),
    ],
    // 644 N: automatic moves on, the notice accepted, the pool = [the launching account, the move target] (the founder's
    // Settings → Accounts, in the rig's own store). New agents are not routed by headroom: every other pane stays put.
    ...(opts.limitMove ? { autoSwitch: { enabled: true, policyAcceptedAt: Date.now(), profileIds: [SOAK_ACCOUNT_ID, MOVE_TARGET_ACCOUNT_ID], thresholdPercent: 95, routeNewAgentsByHeadroom: false } } : {}),
    }, null, 2) + '\n')
  }
  // 644 N: plan readings are taken (Settings → "Show Claude plan usage"): automatic moves see room only in a fresh reading.
  if (opts.limitMove) writeFileSync(join(dirs.userData, 'settings.json'), JSON.stringify({ general: { claudePlanUsage: true } }, null, 2) + '\n')
  const env = appEnv(launchEnv, { userData: dirs.userData, port, zdot: dirs.zdot })
  if (limit) env.PATH = `${limit.hostBin}:${env.PATH ?? '/usr/bin:/bin:/usr/sbin:/sbin'}`
  // r3: the app runs invisible (RIG_WINDOW_JS, preloaded into its main process; it strips NODE_OPTIONS for children).
  const windowGuard = join(base, 'rig-window.cjs')
  writeFileSync(windowGuard, RIG_WINDOW_JS)
  const windowStatus = join(base, 'rig-window-status.json')
  env.NODE_OPTIONS = `--require ${JSON.stringify(windowGuard)}`
  env.HW_SOAK_WINDOW_STATUS = windowStatus
  // The install runs as a PRIMARY-shaped process (a secondary refuses), with the rig's userData via the stub only.
  const installEnv = Object.fromEntries(Object.entries(env).filter(([k]) => !k.startsWith('HORMESIS_') && k !== 'NODE_OPTIONS' && k !== 'HW_SOAK_WINDOW_STATUS'))
  const rig = { ...dirs, windowStatus, account, cwdRoot, cwds, realClaude, port, cdpPort, settings, configDir, env, installEnv, ...(limit ? { limit } : {}), ...(account2Dir ? { account2: SOAK_ACCOUNT2_ID, account2Dir } : {}) }
  // 652 R (run 5 found it): R lifts the same refusal around its approved move, so it needs the marker path too.
  if (moveTarget || account2Dir) {
    // The check the move lifts also asks for consent; this record lives in the rig's own userData.
    writeFileSync(join(dirs.userData, 'global-config-consent.json'), JSON.stringify({ granted: true, at: Date.now(), via: 'user' }))
    rig.liftPath = join(base, 'lift-move-refusal')
    env.HW_SOAK_LIFT_PATH = rig.liftPath
  }
  if (moveTarget) rig.moveTarget = moveTarget
  return rig
}

/** 509: Workspace recognises the agent in a pane by its name (comm `claude`). A binary called anything else (a pinned
 *  `claude-2.1.300`, a build output) is run through a symlink named `claude` in the rig, never copied. */
function aliasClaude(bin, dir) {
  if (basename(bin) === 'claude') return bin
  mkdirSync(dir, { recursive: true })
  const alias = join(dir, 'claude')
  rmSync(alias, { force: true })
  symlinkSync(bin, alias)
  return alias
}

function resolveClaude(explicit) {
  if (explicit) return explicit
  const r = spawnSync('/bin/sh', ['-c', 'command -v claude'], { encoding: 'utf8' })
  const p = (r.stdout || '').trim()
  if (!p) throw new RigError('no `claude` on PATH (pass --claude <binary>)')
  // NOT realpath'd: the installer's `claude` is a symlink into versions/<n>, and Workspace recognises the agent in the
  // pane's foreground by its name — exec'ing the versioned file directly reads as "agent never became ready".
  return p
}

function claudeVersion(bin) {
  const r = spawnSync(bin, ['--version'], { encoding: 'utf8', timeout: 20_000 })
  return (r.stdout || '').trim() || null
}

/** A free TCP port (bind 0 in a child: synchronous, no event-loop games). */
function freePortSync(avoid = []) {
  for (let i = 0; i < 20; i++) {
    const r = spawnSync(process.execPath, ['-e', "const s=require('net').createServer();s.listen(0,'127.0.0.1',()=>{process.stdout.write(String(s.address().port));s.close()})"], { encoding: 'utf8' })
    const p = Number(r.stdout)
    if (p && p !== 7020 && !avoid.includes(p)) return p
  }
  throw new RigError('no free port')
}

/** The wake polls (`hook-toast.js poll`) currently alive under this receiver's Claude: the 320 evidence. */
function listeningPolls(rig, pane) {
  try {
    const ps = execFileSync('ps', ['-axo', 'pid=,ppid=,etime=,command='], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    const rows = ps.split('\n').map((l) => l.trim().match(/^(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/)).filter(Boolean).map((m) => ({ pid: +m[1], ppid: +m[2], etime: m[3], cmd: m[4] }))
    const claudes = rows.filter((r) => pane.claudePid === r.pid)
    const ids = new Set(claudes.map((c) => c.pid))
    // A hook runs as `sh -c <cmd>` under Claude, or the node directly: walk two levels.
    const kids = rows.filter((r) => ids.has(r.ppid))
    for (const k of kids) ids.add(k.pid)
    return rows.filter((r) => ids.has(r.ppid) && / poll(\s|$)/.test(r.cmd) && r.cmd.includes('hook-toast')).map((r) => r.etime).join(',') || 'none'
  } catch { return 'unknown' }
}

/** What every rig claude's argv carries: `--settings <rig>/claude/settings[.merged-…].json` (unique per run). */
const rigClaudeMark = (rig) => `${rig.claudeDir}/settings`

/** Kill every claude this rig started (its argv names the rig's unique settings dir) — exact pids only. */
function reapRigClaudes(rig, ev) {
  let pids = []
  // 643: and the limit stub, by its own script's path (also unique per run).
  for (const mark of [rigClaudeMark(rig), ...(rig.limit ? [rig.limit.script] : [])]) {
    try { pids.push(...execFileSync('pgrep', ['-f', mark], { encoding: 'utf8' }).split('\n').filter(Boolean).map(Number)) } catch { /* none */ }
  }
  pids = pids.filter((p) => p !== process.pid)
  for (const p of pids) { try { process.kill(p, 'SIGKILL') } catch { /* gone */ } }
  if (pids.length) ev('reaped-claude', { pids })
}

const summarize = (j) => {
  if (!j || typeof j !== 'object') return j
  const keep = {}
  for (const k of ['ok', 'parked', 'reason', 'route', 'delivered', 'code', 'error', 'queuePosition', 'outcome', 'via']) if (j[k] !== undefined) keep[k] = j[k]
  return keep
}

async function waitUntil(fn, ms, every = 500) {
  const end = Date.now() + ms
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() > end) return null
    await sleep(every)
  }
}

// ── the app ─────────────────────────────────────────────────────────────────
export class SoakApp {
  constructor({ rig, tree, ev }) { this.rig = rig; this.tree = tree; this.ev = ev; this.proc = null; this.key = null; this.starts = 0 }

  electronBinary() {
    const p = join(this.tree, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron')
    if (!existsSync(p)) throw new RigError(`no Electron binary at ${p}`)
    return p
  }

  async start() {
    if (!existsSync(join(this.tree, 'dist/main/index.js'))) throw new RigError(`${this.tree} has no build (run electron-vite build)`)
    this.starts++
    const logPath = join(this.rig.base, `electron-${this.starts}.log`)
    const fd = openSync(logPath, 'a')
    this.proc = spawn(this.electronBinary(), [this.tree, `--remote-debugging-port=${this.rig.cdpPort}`], {
      cwd: this.tree, env: this.rig.env, detached: true, stdio: ['ignore', fd, fd],
    })
    this.pgid = this.proc.pid
    this.exited = false
    this.proc.on('exit', (code, sig) => { this.exited = true; this.ev('app-exit', { pid: this.pgid, code, sig }) })
    this.ev('app-start', { pid: this.pgid, port: this.rig.port, log: logPath })
    // Lazy API key: the first authenticated request creates <userData>/api-key (memory: HW secondary rig).
    const keyPath = join(this.rig.userData, 'api-key')
    const up = await waitUntil(async () => {
      if (this.exited) throw new RigError(`the app exited during startup (see ${logPath})`)
      const r = await this.raw('GET', '/api/agents/active', null, { authorization: 'Bearer soak-bootstrap' }).catch(() => null)
      return r && existsSync(keyPath)
    }, 120_000, 1_000)
    if (!up) throw new RigError(`the app's API never answered on ${this.rig.port}`)
    this.key = readFileSync(keyPath, 'utf8').trim()
    // The CDP page must be OURS (another rig may hold a port we picked; memory: real-app rigs).
    const page = await waitUntil(() => this.cdpPage().catch(() => null), 60_000, 1_000)
    if (!page) throw new RigError('no renderer page on the CDP port')
    this.ev('app-ready', { page: page.url.slice(0, 120) })
    await this.assertInvisible('after start')
    // 710: a focused project, as the founder's app always has. A full run saved one and a short run never did, so only
    // the full run had a focused tab, and L passed alone.
    // A secondary scopes conversation history to its registered project folders (history-scope.ts): register the
    // panes' folder once, or its archive/liveness cannot see their transcripts (an "unprovable" keep on every sleep).
    if (!this.rig.projectId) {
      const p = await this.api('POST', '/api/projects', { name: 'Delivery soak', projectPath: this.rig.cwdRoot })
      if (p.status !== 200 || !(p.json?.id ?? p.json?.projectId)) throw new RigError(`could not register the soak project: ${p.status} ${JSON.stringify(p.json).slice(0, 200)}`)
      this.rig.projectId = p.json.id ?? p.json.projectId
      this.ev('project', { id: this.rig.projectId, path: this.rig.cwdRoot })
    }
    await this.evaluate(`(window.workspace.setLastFocusedProject(${JSON.stringify(this.rig.projectId)}), true)`)
  }

  /** r3: fail the run (rig error) if the app's window could be on the founder's screen. */
  async assertInvisible(when) {
    const read = () => { try { return JSON.parse(readFileSync(this.rig.windowStatus, 'utf8')) } catch { return null } }
    // The guard reports every second. At start, judge the window once the app has SHOWN it (ready-to-show; the title
    // and visibility are only final then); later checks read the current report.
    const ready = (st) => st && st.windows?.length && (when !== 'after start' || st.windows.some((w) => w.shown))
    const status = await waitUntil(() => { const st = read(); return ready(st) ? st : null }, 30_000, 500) ?? read()
    const problems = rigWindowProblems(status)
    if (!status?.windows?.length) problems.push('no rig window reported')
    this.ev('rig-window', { when, windows: status?.windows ?? null, dialogGuard: status?.dialogGuard ?? null, dialogs: status?.dialogs ?? [], problems })
    if (problems.length) throw new RigError(`a rig window may be on the founder's screen (${when}): ${problems.join('; ')}`)
  }

  async stop(why) {
    if (!this.proc || this.exited) return
    try { await this.assertInvisible(`before stop: ${why}`) } catch (err) { this.windowFailure = err }
    this.ev('app-stop', { why, pid: this.pgid })
    try { process.kill(this.pgid, 'SIGTERM') } catch { /* gone */ }
    const gone = await waitUntil(() => this.exited, 30_000, 250)
    if (!gone) this.ev('app-stop-timeout', { pid: this.pgid })
    // Lane rule: no harness process outlives the run — SIGKILL what is left of OUR process group, by exact pid.
    let left = []
    try { left = execFileSync('pgrep', ['-g', String(this.pgid)], { encoding: 'utf8' }).split('\n').filter(Boolean).map(Number) } catch { /* empty */ }
    for (const p of left) { try { process.kill(p, 'SIGKILL') } catch { /* gone */ } }
    if (left.length) this.ev('reaped-app', { pids: left })
    await waitUntil(() => this.exited, 5_000, 250)
    // 654: what the dialog guard answered off screen during this run (a build with rig quit consent never asks).
    try {
      const st = JSON.parse(readFileSync(this.rig.windowStatus, 'utf8'))
      this.ev('rig-dialogs', { why, exitedWithoutKill: gone !== null, dialogGuard: st.dialogGuard ?? null, dialogs: st.dialogs ?? [] })
    } catch { /* no status file: assertInvisible already failed the run */ }
    this.proc = null
  }

  raw(method, path, body, headers = {}) {
    return new Promise((resolveP, reject) => {
      const data = body === null || body === undefined ? null : JSON.stringify(body)
      const req = httpRequest({ hostname: '127.0.0.1', port: this.rig.port, path, method, timeout: 90_000,
        headers: { 'content-type': 'application/json', ...(this.key ? { authorization: `Bearer ${this.key}` } : {}), ...headers } }, (res) => {
        let buf = ''
        res.on('data', (c) => { buf += c })
        res.on('end', () => { let json = null; try { json = JSON.parse(buf) } catch { json = buf } resolveP({ status: res.statusCode, json }) })
      })
      req.on('timeout', () => req.destroy(new Error('timeout')))
      req.on('error', reject)
      if (data) req.write(data)
      req.end()
    })
  }

  async api(method, path, body, headers) {
    const r = await this.raw(method, path, body, headers)
    if (r.status >= 500 && r.status !== 503) throw new Error(`${method} ${path} → ${r.status} ${JSON.stringify(r.json).slice(0, 300)}`)
    return r
  }

  async rows() {
    const r = await this.api('GET', '/api/agents/active')
    const list = Array.isArray(r.json) ? r.json : (r.json?.agents ?? r.json?.panes ?? [])
    return list
  }

  async row(pane) { return (await this.rows()).find((x) => x.paneId === pane.paneId) ?? null }

  /** 701: one strict listing of the active panes. An HTTP error or a body that is no list is `listed: false`, never an absent pane. */
  async listing(pane) {
    let r
    try { r = await this.raw('GET', '/api/agents/active') } catch (err) { return { listed: false, status: 0, error: String(err?.message ?? err), row: null } }
    const list = Array.isArray(r.json) ? r.json : (r.json?.agents ?? r.json?.panes)
    if (r.status !== 200 || !Array.isArray(list)) return { listed: false, status: r.status, row: null }
    return { listed: true, status: 200, row: list.find((x) => x.paneId === pane.paneId) ?? null }
  }

  async state(pane) { return (await this.row(pane))?.state ?? null }

  /** 640: why each live slot is held (`workspace.heavy.status` → agentSlots: held, stopped, budget); undefined before 640. */
  async slots() { return (await this.api('GET', '/api/heavy')).json?.agentSlots }

  /** `o` (505 J): cwd, model, group, title, isolate, autoCommand, and `source` = the agent pane that opens it (its spawner). */
  async spawnAgent(name, o = {}) {
    const cwd = o.cwd ?? this.rig.cwds[name]
    const body = { kind: o.kind ?? 'claude', cwd, projectId: this.rig.projectId, title: o.title ?? `soak ${name}`, ...(this.rig.account && (o.kind ?? 'claude') === 'claude' ? { account: this.rig.account } : {}),
      ...(o.model ? { model: o.model } : {}), ...(o.group ? { group: o.group } : {}), ...(o.isolate !== undefined ? { isolate: o.isolate } : {}), ...(o.autoCommand ? { autoCommand: o.autoCommand } : {}) }
    const r = await this.api('POST', '/api/panes', body, o.source ? { 'x-hormesis-source-pane': o.source.sessionId } : {})
    if (r.status !== 200 || !r.json?.paneId) throw new RigError(`could not open the ${name} pane: ${r.status} ${JSON.stringify(r.json).slice(0, 300)}`)
    const pane = { name, paneId: r.json.paneId, tabId: r.json.tabId, cwd }
    const row = await waitUntil(async () => { const x = await this.row(pane); return x?.sessionId ? x : null }, 30_000)
    if (!row) throw new RigError(`the ${name} pane never listed`)
    pane.sessionId = row.sessionId
    this.ev('pane', { name, paneId: pane.paneId, sessionId: pane.sessionId })
    return pane
  }

  /** After a relaunch the pane keeps its paneId; its PTY session id is new. */
  async reattach(pane) {
    const row = await waitUntil(async () => { const x = await this.row(pane); return x?.sessionId ? x : null }, 120_000, 1_000)
    if (!row) throw new RigError(`the ${pane.name} pane did not come back after the relaunch`)
    const next = { ...pane, sessionId: row.sessionId, claudePid: undefined }
    this.ev('reattached', { name: pane.name, sessionId: next.sessionId })
    return next
  }

  /** A first brief, as the human or a lead sends it (no source pane: the fresh session's typed path). Waits for the
   *  agent to draw first, and stops the run at once on a dialog (a folder-trust prompt is never answered by the rig). */
  async brief(pane, text) {
    const st = await waitUntil(async () => { const x = await this.state(pane); return x && x !== 'starting' ? x : null }, 90_000, 1_000)
    if (st === 'blocked') {
      const trust = this.logTail(new RegExp(`\\[dialog\\] ${pane.sessionId}.*trust`), 1)
      throw new RigError(trust.length
        ? `Claude asks to trust ${pane.cwd}: start the soak from (or pass --cwd-root / HW_SOAK_CWD_ROOT) a folder this Claude account already trusts`
        : `the ${pane.name} pane is blocked at a prompt before its brief`)
    }
    const r = await this.api('POST', '/api/agents/queue-input', { sessionId: pane.sessionId, prompt: text })
    this.ev('brief', { name: pane.name, status: r.status, reply: summarize(r.json) })
    // 202 "typed and submitted, unconfirmed": the app's receipt window closed before Claude wrote the transcript
    // (seen under load). Not fatal: waitIdle then requires the pane's own transcript to exist.
    if (r.status === 202 && r.json?.typed && r.json?.submitted) return
    if (r.status === 202 || r.status >= 400) {
      const why = JSON.stringify(r.json).slice(0, 300)
      if (/trust/i.test(why)) throw new RigError(`Claude asks to trust ${pane.cwd}: run with --cwd-root <a folder this account already trusts>`)
      throw new RigError(`the ${pane.name} brief was not received: ${r.status} ${why}`)
    }
  }

  async send(from, to, text) {
    return this.api('POST', '/api/agents/queue-input', { sessionId: to.sessionId, prompt: text, interactionKind: 'message' }, { 'x-hormesis-source-pane': from.sessionId })
  }

  transcripts(pane) {
    const cwds = [pane.cwd]
    try { const real = realpathSync(pane.cwd); if (real !== pane.cwd) cwds.push(real) } catch { /* gone */ }
    return transcriptsFor(this.rig.configDir, cwds)
  }

  async awaitReceipt(pane, token, sentAt, ms) {
    return waitUntil(() => {
      const r = findReceipt(this.transcripts(pane), token)
      return r && r.at >= sentAt - 5_000 ? r : null
    }, ms, 1_000)
  }

  /** Idle = the status bar says it is at its prompt and the transcript has not grown for 4 s. */
  async waitIdle(pane, why, ms, { notPid } = {}) {
    let last = -1
    let quietSince = Date.now()
    const ok = await waitUntil(async () => {
      if (this.exited) throw new RigError('the app exited')
      const st = await this.state(pane)
      const size = this.transcripts(pane).reduce((s, f) => { try { return s + readFileSync(f).length } catch { return s } }, 0)
      if (size !== last) { last = size; quietSince = Date.now() }
      if (st === 'blocked') throw new RigError(`the ${pane.name} pane is blocked at a prompt (${why})`)
      // At its prompt (agent-gc atPrompt): `monitoring` = idle with background work of its own (an idle agent's
      // wake poll reads as one on founder ≤ 266 + 320; see the 324 DELIVERY).
      if (!((st === 'idle' || st === 'awaiting' || st === 'monitoring') && size > 0 && Date.now() - quietSince >= 4_000)) return false
      // After a wake or relaunch: the NEW Claude must be up (the old transcript and a stale state can read idle first).
      if (notPid !== undefined) { const p = this.claudePidFor(pane); if (!p || p === notPid) return false }
      return true
    }, ms, 1_000)
    if (!ok) throw new RigError(`the ${pane.name} pane never went idle ${why} (state ${await this.state(pane)})`)
    pane.claudePid = this.claudePidFor(pane)
  }

  /** The pid of the rig's claude running in this pane's cwd (for the poll evidence). */
  claudePidFor(pane) {
    try {
      const pids = execFileSync('pgrep', ['-f', rigClaudeMark(this.rig)], { encoding: 'utf8' }).split('\n').filter(Boolean).map(Number)
      for (const p of pids) {
        const cwd = execFileSync('lsof', ['-a', '-p', String(p), '-d', 'cwd', '-Fn'], { encoding: 'utf8' }).split('\n').find((l) => l.startsWith('n'))?.slice(1)
        if (cwd && (cwd === pane.cwd || cwd === realpathSync(pane.cwd))) {
          const cmd = execFileSync('ps', ['-o', 'command=', '-p', String(p)], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
          if (!cmd.startsWith('/bin/sh')) return p
        }
      }
    } catch { /* none */ }
    return undefined
  }

  /** 308 sleep: archive the pane (its agent exits, the conversation is kept); wake = unarchive (resume fired). */
  /** 308 sleep, as the human does it: the pane's Sleep action (renderer `tabs.archivePane`, human rules: its agent
   *  exits, the conversation is kept). Asleep = outcome `archived` and the pane's Claude process gone. */
  async sleepPane(pane) {
    const out = await this.evaluate(`window.workspace.tabs.archivePane(${JSON.stringify(pane.tabId)}, ${JSON.stringify(pane.paneId)})`)
    if (out?.outcome !== 'archived') return { asleep: false, result: JSON.stringify(out).slice(0, 400) }
    const pid = pane.claudePid
    const gone = await waitUntil(() => { if (!pid) return true; try { process.kill(pid, 0); return false } catch { return true } }, 60_000, 1_000)
    const row = await this.row(pane)
    return { asleep: !!gone, outcome: out.outcome, agentExited: !!gone, archivedRow: !!row?.archived }
  }

  /** 643: `archived` wakes by unarchive; a pane restored asleep (no terminal, not archived: unarchive has nothing to do) by
   *  the human's reveal, its renderer action (`tabs.revealPane` → tab-store wakeAsleep). */
  async wakePane(pane) {
    const before = await this.row(pane)
    const via = before && !before.archived && before.state === 'asleep' ? 'reveal' : 'unarchive'
    const r = via === 'reveal'
      ? { status: 'reveal', json: await this.evaluate(`window.workspace.tabs.revealPane(${JSON.stringify(pane.paneId)})`) }
      : await this.api('POST', '/api/agents/unarchive', { paneIds: [pane.paneId] })
    this.ev('woke', { name: pane.name, via, status: r.status, result: JSON.stringify(r.json ?? null).slice(0, 200) })
    const row = await waitUntil(async () => { const x = await this.row(pane); return x && !x.archived && x.sessionId && x.state !== 'asleep' ? x : null }, 120_000, 1_000)
    if (!row) throw new RigError(`${pane.name} did not wake`)
    return { ...pane, sessionId: row.sessionId, claudePid: undefined }
  }

  /** 578 M: the move, with the rig's marker held for this call only (RIG_LIFT_JS). 652: as the HUMAN does it, the pane
   *  menu's IPC (`accounts.moveAgent`): an API caller the rig cannot prove gets the founder's card since 652. */
  async moveAccount(pane, account) {
    writeFileSync(this.rig.liftPath, '')
    try { return { status: 200, json: await this.evaluate(`window.workspace.accounts.moveAgent(${JSON.stringify(pane.paneId)}, ${JSON.stringify(account)})`) } } finally { rmSync(this.rig.liftPath, { force: true }) }
  }

  /** 505 J: the approvals helper Workspace attached to this lead (its row), or null. */
  async helperOf(lead) {
    return (await this.rows()).find((x) => x.spawnedByPaneId === lead.paneId && /approvals helper/i.test(String(x.role ?? x.agentIdentity?.role ?? ''))) ?? null
  }

  /** 505 J: a still of the real layout with Home open (§31 judge evidence), 1512×982 at 2×. */
  async still(path) {
    mkdirSync(dirname(path), { recursive: true })
    // A fresh rig shows first-run setup and the map's arrange tip: close them as a human would, then open Home.
    for (let i = 0; i < 3; i++) {
      await this.evaluate(`([...document.querySelectorAll('button')].filter((b) => /^(Skip setup|Not now|Dismiss|Close|Got it)$/i.test(b.textContent.trim())).forEach((b) => b.click()), true)`)
      await sleep(700)
    }
    await this.evaluate(`(document.querySelector('button.home-brand')?.click(), true)`)
    await sleep(2_000)
    const page = await this.cdpPage()
    const ws = new WebSocket(page.webSocketDebuggerUrl)
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('CDP socket failed')) })
    let n = 0
    const call = (method, params = {}) => new Promise((res, rej) => {
      const id = ++n
      const t = setTimeout(() => rej(new Error(`CDP ${method} timed out`)), 20_000)
      ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id === id) { clearTimeout(t); d.error ? rej(new Error(JSON.stringify(d.error))) : res(d.result) } }
      ws.send(JSON.stringify({ id, method, params }))
    })
    try {
      await call('Emulation.setDeviceMetricsOverride', { width: 1512, height: 982, deviceScaleFactor: 2, mobile: false })
      await sleep(1_500)
      const shot = await call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
      writeFileSync(path, Buffer.from(shot.data, 'base64'))
      await call('Emulation.clearDeviceMetricsOverride')
    } finally { ws.close() }
    this.ev('still', { path })
  }

  // ── CDP: the renderer, for the human's keystrokes and the pane's screen ──
  async cdpPage() {
    const r = await new Promise((res, rej) => {
      const q = httpRequest({ hostname: '127.0.0.1', port: this.rig.cdpPort, path: '/json/list', timeout: 5_000 }, (s) => { let b = ''; s.on('data', (c) => { b += c }); s.on('end', () => res(b)) })
      q.on('error', rej); q.end()
    })
    const pages = JSON.parse(r).filter((p) => p.type === 'page')
    const ours = rendererPageOf(pages, this.tree)
    if (!ours) throw new Error(`no page of ${this.tree} on CDP ${this.rig.cdpPort}: ${pages.map((p) => p.url).join(', ')}`)
    return ours
  }

  async evaluate(expression) {
    const page = await this.cdpPage()
    const ws = new WebSocket(page.webSocketDebuggerUrl)
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('CDP socket failed')) })
    try {
      const reply = await new Promise((res, rej) => {
        const t = setTimeout(() => rej(new Error('CDP evaluate timed out')), 15_000)
        ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id === 1) { clearTimeout(t); res(d) } }
        ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }))
      })
      if (reply.result?.exceptionDetails) throw new Error(`renderer threw: ${JSON.stringify(reply.result.exceptionDetails).slice(0, 300)}`)
      return reply.result?.result?.value
    } finally { ws.close() }
  }

  /** The human's keystrokes: the renderer's own terminal write IPC (preload `workspace.writeTerminal`). */
  async humanType(pane, text) {
    await this.evaluate(`(window.workspace.writeTerminal(${JSON.stringify(pane.sessionId)}, ${JSON.stringify(text)}), true)`)
  }

  /** 701: the app's `agent-notification-route` blocks (pane, session, needsYou, flash), parsed from main.log. */
  logRoutes() {
    try { return parseRoutes(readFileSync(join(this.rig.userData, 'logs', 'main.log'), 'utf8')) } catch { return [] }
  }

  logTail(re, n) {
    try {
      const lines = readFileSync(join(this.rig.userData, 'logs', 'main.log'), 'utf8').split('\n').filter((l) => re.test(l))
      return lines.slice(-n)
    } catch { return [] }
  }
}

// ── main ────────────────────────────────────────────────────────────────────
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let opts
  try { opts = parseArgs(process.argv.slice(2)) } catch (err) { console.error(String(err.message)); process.exit(2) }
  runSoak(opts).then(({ code }) => process.exit(code ?? 2), (err) => { console.error(err); process.exit(2) })
}

// Tests build a rig without starting anything.
export { makeRig as _makeRig, moveAccount as _moveAccount, runLimitStop as _runLimitStop, runQueued as _runQueued }
