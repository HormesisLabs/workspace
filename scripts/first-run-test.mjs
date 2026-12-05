#!/usr/bin/env node
/**
 * First-run test (lane 369): what a NEW USER meets, on this Mac, without
 * touching the founder's install.
 *
 *   node scripts/first-run-test.mjs --dmg <Hormesis-Workspace-<arch>.dmg> --out <evidence dir> [--no-update]
 *
 * 1. INSTALL like a user: the DMG gets a browser-style quarantine flag, is
 *    attached read-only (-nobrowse, under the run folder, never /Volumes), the
 *    .app is copied to a temporary Applications folder, the image is detached.
 *    Gatekeeper is asked about the quarantined copy (spctl, stapler, codesign).
 * 2. FIRST LAUNCH as a new user, of a TWIN of that copy: same bytes, its own
 *    bundle id (com.hormesislabs.workspace.firstruntest) and an ad-hoc seal,
 *    because macOS keys user defaults, notification permission and
 *    LaunchServices by bundle id (measured: cfprefsd ignores a temp HOME).
 *    Temp HOME (+ CFFIXED_USER_HOME, so ~/Library is the temp one too), own
 *    userData, an environment built from scratch (no HORMESIS_*, CLAUDE_CONFIG_DIR,
 *    CODEX_HOME, NODE_OPTIONS from the caller), PATH without claude or codex,
 *    no API server (the primary's port 7020 is the founder's), its update feed
 *    pointed at a localhost server. A main-process rig keeps the window
 *    invisible and click-through, answers the folder dialog, records (never
 *    opens) external links, and refuses safeStorage/notifications so the login
 *    keychain is never asked. The guards are inside the copy: its entry point
 *    is a barrier that proves every guard in place and only then loads the
 *    app's code; on any doubt the process ends itself with the app's code
 *    never loaded. No debugger or controller has to stay attached
 *    (scripts/first-run-lib.mjs, proven by scripts/first-run.test.mjs).
 *    Driven over CDP:
 *      onboarding → claude missing (install link) → a not-signed-in `claude`
 *      appears in ~/.local/bin → detected → consent writes only under the temp
 *      HOME → first project (a folder with a space) → Start Claude reaches the
 *      sign-in screen → a shell pane runs a command → quit (every PID gone) →
 *      relaunch (project still there).
 * 3. UPDATE (unless --no-update): the twin, as v1.0.0, is relaunched against a
 *    localhost feed offering 1.0.1. A signed install cannot be proven with an
 *    ad-hoc twin (the app refuses an unsigned running app, by design).
 *
 * The founder's files are compared before and after, byte for byte:
 * ~/.claude/settings.json, ~/.claude.json, ~/.codex, the app's userData (plus
 * ~/.agents, the app's prefs, /Applications/Hormesis Workspace.app, the
 * safe-storage keychain item's metadata, never its secret, and the founder's
 * app PIDs). Any difference fails the run. With --founder-live the files his
 * own running Workspace and Codex sessions write (FOUNDER_VOLATILE in
 * first-run-lib.mjs) may differ; the report then says the byte identity is NOT
 * certified, never that it holds. Everything the run creates is deleted
 * at the end; screenshots and report.json go to --out.
 * Never `open`; every process it stops is one it started, by exact PID.
 */
import { chromium } from 'playwright'
import { spawn, spawnSync } from 'node:child_process'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { createServer as createNetServer } from 'node:net'
import {
  appendFileSync, chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync,
  rmSync, statfsSync, writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import {
  armedProblem, barrierVerdict, cleanOwnedLibrary, compareFounder, createOwner, detachVerified, founderTargets, fuseProblems, guiSessionProblem,
  installBarrier, launchOwned, libraryEntries, readFuses, removeRunRoot, retireWatchdogs, snapshotFounder, stopProblem, WATCHDOG_SOURCE,
} from './first-run-lib.mjs'

const args = process.argv.slice(2)
const flag = (name) => args.includes(name)
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined }
const dmgArg = opt('--dmg')
const outArg = opt('--out')
if (!dmgArg || !outArg) throw new Error('usage: first-run-test.mjs --dmg <path.dmg> --out <evidence dir> [--no-update] [--keep] [--founder-live]')
// Before anything is created, mounted or started: this needs the logged-in desktop session.
const noGui = guiSessionProblem()
if (noGui) throw new Error(`first-run test refused: ${noGui}`)
const DMG = resolve(dmgArg)
const OUT = resolve(outArg)
const DO_UPDATE = !flag('--no-update')
const KEEP = flag('--keep')
// Default: ANY byte that differs in the founder's files fails the run. --founder-live (to be
// chosen deliberately, while his app is running) lets his live-state files differ and reports
// the byte identity as NOT certified.
const FOUNDER_LIVE = flag('--founder-live')
// Self-test of the checks (RED): `relaunch` wipes the app's data between launches, `claude-path`
// installs claude before the first launch. Each must make its check fail.
const RED = opt('--red')
if (RED && !['relaunch', 'claude-path'].includes(RED)) throw new Error('--red relaunch | claude-path')

const REAL_HOME = homedir()
// Unique per run: macOS keys user defaults by bundle id, outside any temp HOME. A run may only
// ever remove entries named after its own id.
const TWIN_ID = `com.hormesislabs.workspace.firstruntest.r${randomBytes(4).toString('hex')}`
const TWIN_NAME = 'HW First Run Test'
const FOUNDER_APP = '/Applications/Hormesis Workspace.app'
const LSREGISTER = '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister'
const t0 = Date.now()
const phases = []
const report = { startedAt: new Date(t0).toISOString(), dmg: DMG, steps: {}, findings: [], phases, screenshots: [] }
const errors = []

mkdirSync(OUT, { recursive: true })
const free = statfsSync('/private/tmp')
if ((free.bavail * free.bsize) / 1024 ** 3 < 3) throw new Error('under 3 GB free; the run needs about 1 GB (more with the update zip)')

const ROOT = mkdtempSync('/private/tmp/hw-first-run-')
const HOME = join(ROOT, 'home')
const USERDATA = join(HOME, 'Library', 'Application Support', 'hormesis-workspace')
const APPS = join(ROOT, 'Applications')
const MNT = join(ROOT, 'mnt')
const CONTROL = join(ROOT, 'control')
const PROJECT = join(HOME, 'Projects', 'My First Project')
for (const d of [HOME, APPS, MNT, CONTROL, join(ROOT, 'tmp'), join(ROOT, 'feed'), PROJECT]) mkdirSync(d, { recursive: true })

// The run's own names (its folder, its bundle id) never leave the run folder: not on stdout, not in
// the report or the saved logs. So if one turns up in a founder file, the test copy wrote it there.
const redact = (text) => String(text).replaceAll(ROOT, '<run>').replaceAll(ROOT.replace('/private', ''), '<run>').replaceAll(basename(ROOT), '<run>').replaceAll(TWIN_ID, '<test bundle id>')
function log(...m) { console.log(`[first-run ${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...m.map((x) => redact(typeof x === 'string' ? x : JSON.stringify(x)))) }
function run(cmd, argv, opts = {}) {
  const r = spawnSync(cmd, argv, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...opts })
  return { code: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}`.trim() }
}
function must(cmd, argv, opts) {
  const r = run(cmd, argv, opts)
  if (r.code !== 0) throw new Error(`${cmd} ${argv.join(' ')} → ${r.code}\n${r.out}`)
  return r.out
}
async function phase(name, fn) {
  const start = Date.now()
  log(`▶ ${name}`)
  try { return await fn() } finally { phases.push({ name, ms: Date.now() - start }) }
}
function check(step, name, ok, detail) {
  ;(report.steps[step] ??= []).push({ name, ok: !!ok, ...(detail === undefined ? {} : { detail }) })
  if (!ok) errors.push(`${step}: ${name}${detail === undefined ? '' : ` — ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`}`)
  log(`${ok ? '✓' : '✗'} ${step}: ${name}`)
  return !!ok
}
const finding = (text) => { report.findings.push(text); log(`! ${text}`) }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function until(fn, ms, step = 200) {
  const end = Date.now() + ms
  let last
  while (Date.now() < end) { try { last = await fn(); if (last) return last } catch (e) { if (e?.fatal) throw e } await sleep(step) }
  return last
}

// ── Founder state outside the files: keychain item, notification prefs, processes, volumes ──
function founderProcesses() {
  const ps = run('ps', ['-axo', 'pid=,command=']).out.split('\n')
  return ps.map((l) => l.trim().match(/^(\d+)\s+(.*)$/)).filter(Boolean)
    .filter(([, , cmd]) => /Hormesis Workspace\.app\/Contents\/MacOS\/Hormesis Workspace(\s|$)/.test(cmd) && !cmd.includes(ROOT))
    .map(([, pid, cmd]) => `${pid} ${cmd.slice(0, 160)}`).sort()
}
function ncEntries() {
  const p = join(REAL_HOME, 'Library/Preferences/com.apple.ncprefs.plist')
  if (!existsSync(p)) return []
  try {
    const j = JSON.parse(must('plutil', ['-convert', 'json', '-o', '-', p]))
    return (j.apps ?? []).filter((a) => /hormesislabs/i.test(a['bundle-id'] ?? '')).map((a) => `${a['bundle-id']} flags=${a.flags}`)
  } catch (e) { return [`unreadable: ${e.message.split('\n')[0]}`] }
}
function founderSnapshot() {
  const s = {}
  // Metadata only (no -w): the item's attributes, never its secret; no prompt.
  const kc = run('security', ['find-generic-password', '-s', 'Hormesis Workspace Safe Storage'])
  s['keychain:Hormesis Workspace Safe Storage'] = kc.code === 0 ? createHash('sha256').update(kc.out).digest('hex') : `absent (${kc.code})`
  s['notification-prefs'] = ncEntries().join(' | ') || 'none'
  s['founder-app-pids'] = founderProcesses().join(' | ') || 'none running'
  s['/Volumes'] = readdirSync('/Volumes').sort().join(' | ')
  return s
}

// ── Embedded fixtures ──
// A stand-in for Claude Code, installed but NOT signed in: it replays the theme and
// login-method screens a fresh Claude Code shows and contacts nothing. Compiled so the
// process is named `claude` (Workspace recognises agents by process name).
const STUB_C = String.raw`
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
int main(int argc, char **argv) {
  const char *home = getenv("HOME");
  char logp[4096]; snprintf(logp, sizeof logp, "%s/.first-run-stub-claude.log", home ? home : "/tmp");
  FILE *log = fopen(logp, "a");
  if (log) { fprintf(log, "start pid=%d argv:", getpid()); for (int i = 1; i < argc; i++) fprintf(log, " %s", argv[i]); fprintf(log, "\n"); fclose(log); }
  for (int i = 1; i < argc; i++) {
    if (!strcmp(argv[i], "--version") || !strcmp(argv[i], "-v")) { puts("2.1.0 (Claude Code)"); return 0; }
    if (!strcmp(argv[i], "-p") || !strcmp(argv[i], "--print") || !strcmp(argv[i], "mcp") || !strcmp(argv[i], "auth")) { fputs("Not logged in · Please run /login\n", stderr); return 1; }
  }
  /* The welcome banner Claude Code draws in a rounded box. */
  #define BANNER "\r\n \xe2\x95\xad\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x95\xae\r\n \xe2\x94\x82 \xe2\x9c\xbb Welcome to Claude Code \xe2\x94\x82\r\n \xe2\x95\xb0\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\xe2\x95\xaf\r\n"
  int themeGiven = 0;
  for (int i = 1; i + 1 < argc; i++) if (!strcmp(argv[i], "--settings") && strstr(argv[i + 1], "\"theme\"")) themeGiven = 1;
  char c;
  printf("\x1b[?2004h");
  if (!themeGiven) {
    printf(BANNER "\r\n Let's get started.\r\n\r\n Choose the text style that looks best with your terminal\r\n To change this later, run /theme\r\n\r\n \xe2\x9d\xaf 1. Dark mode \xe2\x9c\x94\r\n   2. Light mode\r\n   3. Dark mode (colorblind-friendly)\r\n   4. Light mode (colorblind-friendly)\r\n\r\n Enter to confirm \xc2\xb7 Esc to exit\r\n");
    fflush(stdout);
    while (read(0, &c, 1) == 1) {
      log = fopen(logp, "a"); if (log) { fprintf(log, "theme-screen input byte 0x%02x\n", (unsigned char)c); fclose(log); }
      if (c == '\r' || c == '\n') break;
    }
    printf("\x1b[2J\x1b[H");
  }
  printf(BANNER "\r\n Claude Code can be used with your Claude subscription or billed based on API usage through your Console account.\r\n\r\n Select login method:\r\n\r\n \xe2\x9d\xaf 1. Claude account with subscription \xc2\xb7 Pro, Max, Team, or Enterprise\r\n   2. Anthropic Console account \xc2\xb7 API usage billing\r\n\r\n Enter to confirm \xc2\xb7 Esc to exit\r\n");
  fflush(stdout);
  log = fopen(logp, "a"); if (log) { fprintf(log, "login-method screen shown\n"); fclose(log); }
  while (read(0, &c, 1) == 1) { log = fopen(logp, "a"); if (log) { fprintf(log, "login-screen input byte 0x%02x\n", (unsigned char)c); fclose(log); } }
  return 0;
}
`

// ── Local update feed (localhost only; the twin's app-update.yml points here) ──
const feedDir = join(ROOT, 'feed')
const feedRequests = []
const server = createServer((req, res) => {
  const name = basename(new URL(req.url, 'http://127.0.0.1').pathname)
  feedRequests.push({ at: new Date().toISOString(), path: req.url })
  const file = join(feedDir, name)
  if (!name || !existsSync(file)) { res.writeHead(404); res.end(); return }
  res.setHeader('Cache-Control', 'no-cache')
  res.end(readFileSync(file))
})
let FEED_URL = ''
const feedYml = (version, zipName, bytes) => {
  const sha512 = bytes ? createHash('sha512').update(bytes).digest('base64') : 'none'
  return `version: ${version}\nfiles:\n  - url: ${zipName}\n    sha512: ${sha512}\n    size: ${bytes?.length ?? 0}\npath: ${zipName}\nsha512: ${sha512}\nreleaseDate: '${new Date().toISOString()}'\n`
}

async function freePort() {
  const s = createNetServer()
  await new Promise((r) => s.listen(0, '127.0.0.1', r))
  const port = s.address().port
  await new Promise((r) => s.close(r))
  return port
}
// Every process this run starts is registered here the moment it exists, with its descendants.
const owner = createOwner()
owner.startSampling(1000)
const watchdogs = []
function rigEvents() {
  const f = join(CONTROL, 'rig-events.jsonl')
  return existsSync(f) ? readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []
}
// Built from scratch: nothing of the caller's environment reaches the twin.
function twinEnv() {
  return {
    HOME, CFFIXED_USER_HOME: HOME, USER: process.env.USER ?? 'tester', LOGNAME: process.env.LOGNAME ?? process.env.USER ?? 'tester',
    SHELL: '/bin/zsh', PATH: '/usr/bin:/bin:/usr/sbin:/sbin', TMPDIR: join(ROOT, 'tmp') + '/', LANG: 'en_US.UTF-8',
    // User defaults read and written as files under CFFIXED_USER_HOME instead of through the
    // per-user daemon (which writes the real ~/Library/Preferences). The run fails if it finds
    // an entry of its bundle id in the real ~/Library anyway.
    __CFPREFERENCES_AVOID_DAEMON: '1',
    // Its own data dir: the same path a new user's app picks, set explicitly so it can never be the founder's.
    HORMESIS_USERDATA_OVERRIDE: USERDATA,
    // The primary API port 7020 is the founder's running app; this copy serves none.
    HORMESIS_DISABLE_API_SERVER: '1',
  }
}

let twin = null // { rec, child, pid, browser, page, port }
const rigAcks = []
async function launchTwin(label) {
  const exe = join(TWIN_APP, 'Contents', 'MacOS', 'Hormesis Workspace')
  const port = await freePort()
  const env = twinEnv()
  for (const k of Object.keys(env)) if (/^(CLAUDE_CONFIG_DIR|CODEX_HOME|HORMESIS_API_PORT|HORMESIS_API_KEY_PATH|HORMESIS_PANE_ID|HORMESIS_SECONDARY_INSTANCE)$/.test(k)) throw new Error(`env leak: ${k}`)
  const started = Date.now()
  let output = ''
  // The copy guards itself: its entry point is the barrier (installBarrier), which proves the
  // guards and only then loads the app. Nothing here holds or releases it; this process observes.
  // The child belongs to `owner` from the moment it exists: any failure below (barrier refused,
  // CDP error, no page) stops its whole tree before the error leaves.
  const { rec, value } = await launchOwned({
    owner, label,
    // --use-mock-keychain: Chromium's own switch; its OSCrypt never opens the login keychain.
    spawnChild: () => spawn(exe, [`--user-data-dir=${USERDATA}`, `--remote-debugging-port=${port}`, '--use-mock-keychain', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding'],
      { env, cwd: HOME, stdio: ['ignore', 'pipe', 'pipe'] }),
    startup: async (child, rec) => {
      child.stdout.on('data', (b) => { output += b })
      child.stderr.on('data', (b) => { output += b })
      child.on('exit', (code, sig) => log(`twin ${child.pid} exited code=${code} sig=${sig}`))
      log(`launched twin (${label}) pid ${child.pid}, CDP ${port}`)
      // If this test process dies, the watchdog stops the twin and every child it has seen (pid + start time).
      const lstart = run('/bin/ps', ['-p', String(child.pid), '-o', 'lstart=']).out.replace(/\s+/g, ' ').trim()
      if (!lstart) throw new Error(`twin ${child.pid} is not running\n${output.slice(-3000)}`)
      const dog = spawn(process.execPath, ['-e', WATCHDOG_SOURCE, String(process.pid), String(child.pid), lstart], { detached: true, stdio: 'ignore', env: { PATH: '/usr/bin:/bin' } })
      dog.unref()
      watchdogs.push(dog)
      const held = (p) => {
        if (!owner.rootAlive(rec)) throw Object.assign(new Error(`twin exited\n${output.slice(-3000)}`), { fatal: true })
        const r = run('lsof', ['-nP', `-iTCP:${p}`, '-sTCP:LISTEN', '-t'])
        return r.code === 0 && r.out.split('\n').includes(String(child.pid))
      }
      // The barrier's own record: passed (guards proven, app loading) or refused (it ended itself).
      const verdict = await until(() => { if (!owner.rootAlive(rec)) return 'gone'; return barrierVerdict(rigEvents(), started, child.pid) }, 30_000, 100)
      if (verdict !== 'passed') throw new Error(`the test copy did not pass its barrier (${verdict === 'gone' ? barrierVerdict(rigEvents(), started, child.pid) ?? 'it exited without a record' : verdict ?? 'no record within 30 s'})\n${output.slice(-3000)}`)
      // The guards' own durable record must name every required guard (the same check the probes run on rigMain's real output).
      rigAcks.push({ label, verified: rigEvents().findLast((e) => e.event === 'rig-armed' && e.at >= started)?.verified })
      const unarmed = armedProblem(rigEvents(), started)
      if (unarmed) throw new Error(unarmed)
      // The CDP port must be held by THIS process, not another agent's rig.
      if (!await until(() => held(port), 60_000, 250)) throw new Error(`CDP port ${port} never held by pid ${child.pid}\n${output.slice(-3000)}`)
      const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 30_000 })
      const page = await until(() => browser.contexts().flatMap((c) => c.pages()).find((p) => p.url().includes(TWIN_APP.split('/').pop().replace(/ /g, '%20')) || p.url().includes('app.asar')), 30_000)
      if (!page) throw new Error('no app window over CDP')
      if (!decodeURIComponent(page.url()).includes(TWIN_APP)) throw new Error(`CDP page is not the twin's: ${page.url()}`)
      page.setDefaultTimeout(30_000)
      const pageErrors = []
      page.on('pageerror', (e) => pageErrors.push(e.message))
      return { browser, page, pageErrors }
    },
  })
  twin = { rec, child: rec.child, pid: rec.pid, port, started, output: () => output, ...value }
  return twin
}
async function shot(name) {
  const p = join(OUT, `${name}.png`)
  await twin.page.screenshot({ path: p }).catch((e) => log(`screenshot ${name} failed: ${e.message}`))
  return basename(p)
}
async function quitTwin(step) {
  const { child, pid, rec } = twin
  // A process table that cannot be read is "unknown", never "nothing left".
  const living = () => { try { return { list: owner.alive(rec, owner.observe(rec)) } } catch (e) { return { list: [], unknown: e.message } } }
  // Only processes alive now, matched by pid AND start time (a finished child's pid may be someone else's by now).
  const tree = [{ pid, cmd: 'Hormesis Workspace (twin root)' }, ...living().list]
  report.steps[`${step}-process-tree`] = tree.map((p) => `${p.pid} ${p.cmd.slice(0, 140)}`)
  // Attribution: what the twin's whole tree holds open under the real home (the founder's files).
  const open = run('lsof', ['-w', '-n', '-P', '-Fn', '-p', tree.map((p) => p.pid).join(',')]).out.split('\n')
    .filter((l) => l.startsWith('n/')).map((l) => l.slice(1))
    .filter((p) => (p.startsWith(REAL_HOME + '/') || p === REAL_HOME) && !p.startsWith(ROOT))
    // Fonts the user installed are read (never written) by every app through the system font registry.
    .filter((p) => !p.startsWith(join(REAL_HOME, 'Library/Fonts') + '/'))
  const openSet = [...new Set(open)]
  check(step, 'the app holds no file open in the real home (its whole process tree)', openSet.length === 0, openSet.slice(0, 20))
  await twin.browser.close().catch(() => {})
  const quitAt = Date.now()
  // Electron turns SIGTERM into a normal quit (the same teardown as ⌘Q).
  process.kill(pid, 'SIGTERM')
  const exited = await until(() => child.exitCode !== null || child.signalCode !== null, 30_000, 100)
  check(step, 'app quits within 30 s', exited, { ms: Date.now() - quitAt })
  await sleep(3000)
  const lingering = living().list
  if (lingering.length) finding(`${step}: still running 3 s after quit: ${lingering.map((p) => p.cmd.slice(0, 80)).join(' | ')}`)
  await until(() => { const now = living(); return !now.unknown && now.list.length === 0 }, 7_000, 250)
  const left = living()
  check(step, 'no leftover processes 10 s after quit (every process the app ever started, by pid and start time)', !left.unknown && left.list.length === 0, left.unknown ?? left.list.map((p) => `${p.pid} ${p.cmd.slice(0, 120)}`))
  // Whatever is left (the root if it ignored the quit, any straggler) is stopped; only a verified end counts.
  const stopped = await owner.stop(rec)
  check(step, 'the app and all its children are verified gone', stopped.verified, stopProblem(stopped) || undefined)
  const boxes = rigEvents().filter((e) => e.event.startsWith('messageBox') && e.at >= quitAt - 1000)
  if (boxes.length) finding(`Quitting asked a question: ${boxes.map((b) => b.message).join(' / ')}`)
  twin = null
}

let TWIN_APP = ''
let mountedDevice = null
let before = null, filesBefore = null, libraryBefore = null
// Cleanup runs once, on every way out (normal end, failure, Ctrl-C, hang-up).
let cleanupDone = null
const cleanupRun = () => (cleanupDone ??= (async () => {
  const out = {}
  owner.stopSampling()
  out.stopped = await owner.stopAll()
  // With a stop that is not verified, the watchdogs stay (they finish the job once this process
  // is gone) and the run folder stays (the copy and its records are the evidence).
  out.watchdogs = retireWatchdogs({ stopped: out.stopped, watchdogs })
  out.detach = await detachVerified({ dir: ROOT, device: mountedDevice })
  for (const app of [TWIN_APP, join(APPS, 'Hormesis Workspace.app')]) if (app && existsSync(app)) run(LSREGISTER, ['-u', app])
  // Only entries named after THIS run's bundle id that were not there before it started.
  // A ~/Library that cannot be listed leaves the answer unknown (and the run failed), never "nothing there".
  try { out.library = libraryBefore ? cleanOwnedLibrary({ before: libraryBefore, after: libraryEntries(REAL_HOME, TWIN_ID), id: TWIN_ID }) : { created: [], foreign: [], unknown: 'the run failed before ~/Library was listed' } } catch (e) { out.library = { created: [], foreign: [], unknown: e.message } }
  out.launchdJobs = run('launchctl', ['list']).out.split('\n').filter((l) => l.includes(TWIN_ID))
  out.root = KEEP ? { removed: false, why: '--keep' } : removeRunRoot({ root: ROOT, detach: out.detach, stopped: out.stopped })
  return out
})())
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(sig, () => { log(`${sig}: stopping everything this run started`); cleanupRun().finally(() => process.exit(130)) })
try {
  // First, because it can refuse the whole run: every ~/Library folder must be listable (else what
  // the copy leaves there could not be verified), and nothing may carry this run's id yet.
  const libraryNow = libraryEntries(REAL_HOME, TWIN_ID)
  if (libraryNow.length) throw new Error(`~/Library already has entries named ${TWIN_ID}; they are not this run's: ${libraryNow.join(', ')}`)
  libraryBefore = libraryNow
  before = founderSnapshot()
  report.founderBefore = before
  filesBefore = snapshotFounder(REAL_HOME, founderTargets(REAL_HOME, { app: FOUNDER_APP }))
  await new Promise((r, j) => { server.once('error', j); server.listen(0, '127.0.0.1', r) })
  FEED_URL = `http://127.0.0.1:${server.address().port}/`

  // ── 1. Install ──
  const INSTALLED = await phase('install', async () => {
    const dl = join(ROOT, 'Downloads')
    mkdirSync(dl)
    const dmg = join(dl, basename(DMG))
    must('cp', ['-c', DMG, dmg])
    // What Safari/Chrome write on a download: flags;hex time;agent;UUID.
    const q = `0083;${Math.floor(Date.now() / 1000).toString(16)};Safari;${randomUUID().toUpperCase()}`
    must('xattr', ['-w', 'com.apple.quarantine', q, dmg])
    check('install', 'DMG carries a quarantine flag', run('xattr', ['-p', 'com.apple.quarantine', dmg]).out === q)
    const dmgGk = run('spctl', ['-a', '-vvv', '-t', 'open', '--context', 'context:primary-signature', dmg])
    check('install', 'Gatekeeper accepts the DMG (notarized)', dmgGk.code === 0 && /source=Notarized Developer ID/.test(dmgGk.out), dmgGk.out)
    check('install', 'DMG has a stapled ticket', run('xcrun', ['stapler', 'validate', dmg]).code === 0)
    const attach = must('hdiutil', ['attach', '-readonly', '-nobrowse', '-noautoopen', '-noverify', '-mountroot', MNT, dmg])
    const line = attach.split('\n').reverse().find((l) => l.includes(MNT))
    mountedDevice = line.split(/\s+/)[0]
    const vol = line.slice(line.indexOf(MNT))
    const src = readdirSync(vol).find((n) => n.endsWith('.app'))
    check('install', 'the DMG holds one .app and an Applications link', !!src && existsSync(join(vol, 'Applications')), readdirSync(vol))
    report.steps.volumeQuarantine = run('xattr', ['-p', 'com.apple.quarantine', join(vol, src)]).out || 'none'
    const app = join(APPS, src)
    must('ditto', [join(vol, src), app])
    const detached = await detachVerified({ dir: ROOT, device: mountedDevice })
    if (detached.ok) mountedDevice = null
    check('install', 'image detached (nothing mounted under the run folder)', detached.ok, detached)
    if (!detached.ok) throw new Error('the disk image could not be detached')
    // Finder copies the image's quarantine onto the dragged app; ditto from the CLI may not.
    const appQ = run('xattr', ['-p', 'com.apple.quarantine', app])
    report.steps.appQuarantineAfterCopy = appQ.code === 0 ? appQ.out : 'none (set by the test, as Finder would)'
    if (appQ.code !== 0) must('xattr', ['-w', 'com.apple.quarantine', q, app])
    const gk = run('spctl', ['-a', '-vvv', '-t', 'exec', app])
    check('install', 'Gatekeeper accepts the quarantined app (spctl exec)', gk.code === 0 && /source=Notarized Developer ID/.test(gk.out), gk.out)
    check('install', 'app has a stapled ticket (works offline)', run('xcrun', ['stapler', 'validate', app]).code === 0)
    const cs = run('codesign', ['--verify', '--deep', '--strict', '-vv', app])
    check('install', 'codesign --verify --deep --strict', cs.code === 0, cs.out.split('\n').slice(-2).join(' '))
    const pc = run('/usr/bin/syspolicy_check', ['distribution', app])
    report.steps.syspolicyCheck = pc.code === null ? 'not available' : pc.out.split('\n').slice(-3).join(' ')
    if (pc.code !== null) check('install', 'syspolicy_check distribution', pc.code === 0, pc.out.split('\n').slice(-3).join(' '))
    const arch = run('file', [join(app, 'Contents/MacOS/Hormesis Workspace')]).out
    report.steps.executableArch = arch.split(':').slice(1).join(':').trim()
    // This build, not a past one: with cookie encryption on, Chromium itself would use the
    // "<app name> Safe Storage" keychain item (the founder's: the twin keeps the app name).
    const wires = readFuses(readFileSync(join(app, 'Contents/Frameworks/Electron Framework.framework/Versions/A/Electron Framework')))
    report.steps.fuses = wires.map((w) => w.fuses)
    const fuseIssues = fuseProblems(wires)
    check('install', 'fuses allow a guarded launch (cookie encryption off; the guard wrapper can be loaded)', fuseIssues.length === 0, fuseIssues)
    if (fuseIssues.length) throw new Error(`this build cannot be launched safely: ${fuseIssues.join('; ')}`)
    return app
  })

  // ── Twin: same app archive, own bundle id, the guard barrier as entry point, ad-hoc seal, local feed ──
  await phase('twin', async () => {
    TWIN_APP = join(APPS, `${TWIN_NAME}.app`)
    must('cp', ['-c', '-R', INSTALLED, TWIN_APP])
    must('xattr', ['-dr', 'com.apple.quarantine', TWIN_APP])
    const plist = join(TWIN_APP, 'Contents/Info.plist')
    // Only the id: Electron finds its helper apps by CFBundleName ("Unable to find helper app" otherwise).
    must('/usr/libexec/PlistBuddy', ['-c', `Set :CFBundleIdentifier ${TWIN_ID}`, plist])
    writeFileSync(join(TWIN_APP, 'Contents/Resources/app-update.yml'), `provider: generic\nurl: ${FEED_URL}\nupdaterCacheDirName: hw-first-run-test-updater\n`)
    // The barrier becomes the copy's entry point; the app's archive (same bytes) moves to
    // Resources/payload/, where Electron cannot load it on its own.
    const asarMod = await import('@electron/asar')
    const asar = asarMod.default ?? asarMod
    const barrier = installBarrier({ app: TWIN_APP, control: CONTROL, readPackageJson: (archive) => JSON.parse(asar.extractFile(archive, 'package.json').toString()) })
    check('twin', 'the app archive is no longer loadable without the barrier', !existsSync(join(TWIN_APP, 'Contents/Resources/app.asar')) && existsSync(barrier.barrier), barrier)
    must('codesign', ['--force', '--deep', '--sign', '-', TWIN_APP])
    writeFileSync(join(feedDir, 'latest-mac.yml'), feedYml('1.0.0', 'none.zip'))
    const cc = run('xcrun', ['cc', '-O2', '-x', 'c', '-', '-o', join(ROOT, 'claude-stub')], { input: STUB_C })
    if (cc.code !== 0) throw new Error(`could not compile the claude stand-in: ${cc.out}`)
  })

  // ── 2. First launch ──
  await phase('first-launch', async () => {
    if (RED === 'claude-path') { mkdirSync(join(HOME, '.local', 'bin'), { recursive: true }); cpSync(join(ROOT, 'claude-stub'), join(HOME, '.local', 'bin', 'claude')); chmodSync(join(HOME, '.local', 'bin', 'claude'), 0o755) }
    const t = await launchTwin('first launch')
    const samples = []
    const firstContent = await until(async () => {
      const s = await t.page.evaluate(() => ({ text: document.body?.innerText?.trim().length ?? 0, nodes: document.getElementById('root')?.childElementCount ?? 0 }))
      samples.push({ ms: Date.now() - t.started, ...s })
      return s.text > 0 && s.nodes > 0 ? Date.now() - t.started : null
    }, 30_000, 100)
    const ev = rigEvents()
    const ready = ev.find((e) => e.event === 'ready')
    const created = ev.find((e) => e.event === 'window-created')
    report.steps.launchTimings = { windowCreatedMs: created && created.at - t.started, firstContentMs: firstContent, blankSamplesAfterLoad: samples.filter((s) => !(s.text > 0)).length }
    check('first-launch', 'window created within 10 s', created && created.at - t.started < 10_000, report.steps.launchTimings)
    check('first-launch', 'content within 15 s of launch (not a blank window)', firstContent && firstContent < 15_000, report.steps.launchTimings)
    check('first-launch', 'every path is inside the temp home', ready && Object.values(ready.paths).filter((p) => p !== 'n/a' && !p.startsWith('/var/folders')).every((p) => p.startsWith(ROOT) || p.startsWith(ROOT.replace('/private', ''))), ready?.paths)
    check('first-launch', 'os.homedir() is the temp home', ready?.homedir === HOME, ready?.homedir)
    report.steps.app = { name: ready?.name, version: ready?.version, packaged: ready?.packaged }

    const wizard = t.page.locator('[data-test="onboarding-wizard"]')
    check('onboarding', 'onboarding opens on first launch', await wizard.waitFor({ timeout: 20_000 }).then(() => true, () => false))
    check('onboarding', 'step 1 is the welcome', await t.page.getByRole('heading', { name: 'Welcome to Hormesis Workspace' }).isVisible())
    report.screenshots.push(await shot('01-welcome'))
    await wizard.getByRole('button', { name: 'Next', exact: true }).click()

    // Step 2 with no claude anywhere.
    const claudeRow = t.page.locator('[data-cli="claude"]')
    await until(async () => (await claudeRow.getAttribute('data-found')) !== 'checking', 20_000)
    check('claude-missing', 'Claude Code is reported missing', (await claudeRow.getAttribute('data-found')) === 'no', await claudeRow.innerText())
    check('claude-missing', 'it says "Not found on this computer"', /Not found on this computer/.test(await claudeRow.innerText()))
    check('claude-missing', 'Codex is reported missing too', (await t.page.locator('[data-cli="codex"]').getAttribute('data-found')) === 'no')
    check('claude-missing', 'primary button reads "Continue without an agent"', await wizard.getByRole('button', { name: 'Continue without an agent' }).isVisible())
    report.screenshots.push(await shot('02-claude-missing'))
    const installBtn = claudeRow.getByRole('button', { name: 'Install Claude Code' })
    if (await installBtn.count()) await installBtn.click()
    const link = await until(() => rigEvents().find((e) => e.event === 'openExternal'), 5_000)
    check('claude-missing', 'Install opens the Claude Code setup page', link?.url === 'https://code.claude.com/docs/en/setup', link?.url)

    // The user installs Claude Code with the official installer: ~/.local/bin/claude, PATH line in ~/.zshrc.
    mkdirSync(join(HOME, '.local', 'bin'), { recursive: true })
    cpSync(join(ROOT, 'claude-stub'), join(HOME, '.local', 'bin', 'claude'))
    chmodSync(join(HOME, '.local', 'bin', 'claude'), 0o755)
    appendFileSync(join(HOME, '.zshrc'), '\nexport PATH="$HOME/.local/bin:$PATH"\n')
    await wizard.getByRole('button', { name: 'Check again' }).click()
    const found = await until(async () => (await claudeRow.getAttribute('data-found')) === 'yes', 20_000)
    check('claude-installed', '"Check again" finds the newly installed claude', found, await claudeRow.innerText())
    check('claude-installed', 'it shows where: ~/.local/bin/claude', /\.local\/bin\/claude/.test(await claudeRow.innerText()), await claudeRow.innerText())
    report.screenshots.push(await shot('03-claude-found'))
    await wizard.getByRole('button', { name: 'Next', exact: true }).click()

    // Step 3: consent. Everything it lists must be under the temp home.
    await t.page.locator('[data-test="global-config-consent"]').waitFor({ timeout: 20_000 })
    const listed = await t.page.locator('[data-test="global-config-changes"] .gcc-path').allInnerTexts()
    report.steps.consentLists = listed
    check('consent', 'consent lists the files it would change', listed.length > 0, listed)
    report.screenshots.push(await shot('04-consent'))
    await t.page.locator('[data-test="global-config-allow"]').click()
    await t.page.getByRole('heading', { name: 'Add your first project' }).waitFor({ timeout: 20_000 })
    const written = ['.claude/settings.json', '.claude.json', '.codex'].filter((p) => existsSync(join(HOME, p)))
    check('consent', 'Allow wrote into the temp home', written.length > 0, written)
    report.steps.consentWrote = written

    // Step 4: Choose a folder… (the folder picker answered with a path that has a space).
    writeFileSync(join(CONTROL, 'dialog-path.txt'), PROJECT)
    await t.page.locator('[data-test="onboarding-pick-folder"]').click()
    await t.page.getByRole('heading', { name: 'Start your first agent' }).waitFor({ timeout: 20_000 })
    check('project', 'project with a space in its name is added', /My First Project/.test(await wizard.innerText()))
    report.screenshots.push(await shot('05-project-added'))

    // Step 5: Start Claude → the not-signed-in claude's first screens.
    await t.page.locator('[data-test="onboarding-start-claude"]').click()
    const stubLog = join(HOME, '.first-run-stub-claude.log')
    const started = await until(() => existsSync(stubLog) && /start pid=/.test(readFileSync(stubLog, 'utf8')), 45_000, 250)
    check('sign-in', 'Start Claude runs the installed claude', started, existsSync(stubLog) ? readFileSync(stubLog, 'utf8') : 'claude never ran')
    // Workspace starts claude with --settings {"theme":…}, so Claude Code skips its theme picker
    // and a not-signed-in install opens on the login-method screen.
    const login = await until(() => existsSync(stubLog) && /login-method screen shown/.test(readFileSync(stubLog, 'utf8')), 20_000, 250)
    check('sign-in', 'the sign-in (login method) screen is reached in the pane', login)
    const curtainFrom = Date.now()
    const lifted = await until(async () => (await t.page.locator('[data-testid="terminal-view-loading"]').count()) === 0, 25_000, 250)
    report.steps.signInCurtainMs = Date.now() - curtainFrom
    check('sign-in', 'the sign-in screen is shown (the "Opening terminal view…" cover lifts)', lifted, { ms: report.steps.signInCurtainMs })
    await sleep(1000)
    // xterm paints on a canvas: the screenshot is the evidence of what the user sees.
    report.screenshots.push(await shot('06-sign-in-pane'))
    // Needs you: does Workspace say, outside the terminal, that this agent waits for a sign-in?
    const statusBar = () => t.page.evaluate(() => (document.body.innerText.match(/\d+ blocked[^\n]*/) ?? [''])[0])
    report.steps.statusAtSignIn = [await statusBar()]
    const labels = await until(() => t.page.evaluate(() => {
      const out = new Set()
      for (const el of document.querySelectorAll('body *')) {
        if (el.closest('.xterm')) continue
        for (const a of ['title', 'aria-label']) { const v = el.getAttribute(a); if (v && /sign.?in|log.?in/i.test(v)) out.add(v) }
        if (el.childElementCount === 0 && /sign.?in|log.?in/i.test(el.textContent ?? '')) out.add(el.textContent.trim())
      }
      return out.size ? [...out].slice(0, 10) : null
    }), 15_000, 500) ?? []
    report.steps.statusAtSignIn.push(await statusBar())
    report.steps.signInLabels = labels
    const mainLog = join(USERDATA, 'logs', 'main.log')
    const escalated = await until(() => existsSync(mainLog) && readFileSync(mainLog, 'utf8').split('\n').find((l) => /\[escalate\] dialog:.*:login received/.test(l)), 10_000, 500)
    check('sign-in', 'Workspace detects the sign-in screen ("Claude asks you to sign in")', !!escalated, escalated || 'no [escalate] dialog …:login line in main.log')
    if (!labels.length) finding(`Waiting at Claude's sign-in screen, nothing outside the pane says "sign in"; the status bar reads "${report.steps.statusAtSignIn.at(-1)}"`)
    const typed = readFileSync(stubLog, 'utf8').split('\n').filter((l) => l.includes('input byte'))
    check('sign-in', 'Workspace types nothing into the sign-in screen', typed.length === 0, typed)
    report.screenshots.push(await shot('07-sign-in-needs-you'))
    check('sign-in', 'no renderer errors and the window is alive', t.pageErrors.length === 0 && !rigEvents().some((e) => e.event === 'render-process-gone'), t.pageErrors)

    // A plain shell pane in the project.
    const pty = await t.page.evaluate(async (cwd) => {
      const domains = await window.workspace.listDomains()
      const d = domains.find((x) => x.name === 'My First Project')
      const id = await window.workspace.createTerminal({ cwd, domainId: d?.id, kind: 'shell' })
      await window.workspace.setTerminalVisible(id, true)
      let out = ''
      const off = window.workspace.onTerminalOutputForSession(id, (s) => { out += s })
      const end = Date.now() + 30_000
      let sent = false
      while (Date.now() < end && !out.includes('HW_FIRST_RUN_42')) {
        if (!sent && out.length > 0) { window.workspace.writeTerminal(id, 'echo HW_FIRST_RUN_$((6*7)) "$PWD"\r'); sent = true }
        await new Promise((r) => setTimeout(r, 200))
      }
      off()
      window.workspace.killTerminal(id)
      const line = out.split(/\r?\n/).find((l) => l.startsWith('HW_FIRST_RUN_42')) ?? ''
      return { ok: out.includes('HW_FIRST_RUN_42'), line, projects: domains.map((x) => ({ name: x.name, path: x.projectPath })) }
    }, PROJECT)
    check('shell', 'a shell pane runs a command (PTY works)', pty.ok, pty.line)
    check('shell', 'the shell starts in the project folder (space in path)', pty.line.includes(PROJECT), pty.line)
    report.steps.projectsAfterOnboarding = pty.projects
    await quitTwin('quit-1')
  })

  await phase('relaunch', async () => {
    if (RED === 'relaunch') rmSync(USERDATA, { recursive: true, force: true })
    const t = await launchTwin('relaunch')
    await t.page.waitForFunction(() => !!window.workspace?.listDomains, null, { timeout: 30_000 })
    await sleep(3000)
    const domains = await t.page.evaluate(() => window.workspace.listDomains())
    check('relaunch', 'the project is still there', domains.some((d) => d.name === 'My First Project' && d.projectPath === PROJECT), domains.map((d) => d.name))
    check('relaunch', 'onboarding does not show again', (await t.page.locator('[data-test="onboarding-wizard"]').count()) === 0)
    report.screenshots.push(await shot('08-relaunch'))
    check('relaunch', 'no renderer errors', t.pageErrors.length === 0, t.pageErrors)
    await quitTwin('quit-2')
  })

  // ── 3. Update: v1.0.0 sees v1.0.1 on a localhost feed ──
  if (DO_UPDATE) await phase('update', async () => {
    const next = join(ROOT, 'next', `${TWIN_NAME}.app`)
    mkdirSync(dirname(next), { recursive: true })
    must('cp', ['-c', '-R', TWIN_APP, next])
    for (const k of ['CFBundleShortVersionString', 'CFBundleVersion']) must('/usr/libexec/PlistBuddy', ['-c', `Set :${k} 1.0.1`, join(next, 'Contents/Info.plist')])
    must('codesign', ['--force', '--deep', '--sign', '-', next])
    const zipName = `Hormesis-Workspace-1.0.1-${process.arch}-mac.zip`
    must('ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', next, join(feedDir, zipName)])
    rmSync(join(ROOT, 'next'), { recursive: true, force: true })
    writeFileSync(join(feedDir, 'latest-mac.yml'), feedYml('1.0.1', zipName, readFileSync(join(feedDir, zipName))))
    const since = feedRequests.length
    const t = await launchTwin('update')
    const toasts = []
    const seen = async () => {
      const text = await t.page.locator('body').innerText().catch(() => '')
      for (const m of text.matchAll(/Update (available|ready|could not be verified)[^\n]*/g)) if (!toasts.includes(m[0])) toasts.push(m[0])
      return toasts.some((x) => /ready|could not be verified/.test(x))
    }
    await until(seen, 120_000, 300)
    const got = feedRequests.slice(since)
    report.steps.updateRequests = got
    report.steps.updateToasts = toasts
    check('update', 'the app asks the local feed (and nothing else) for updates', got.some((r) => r.path.includes('latest-mac.yml')))
    check('update', 'it downloads the 1.0.1 zip from the local feed', got.some((r) => r.path.includes(zipName)))
    const ulog = existsSync(join(USERDATA, 'logs', 'main.log')) ? readFileSync(join(USERDATA, 'logs', 'main.log'), 'utf8') : ''
    check('update', 'the updater finds 1.0.1', /Found version 1\.0\.1/.test(ulog))
    // The attention policy files the "Update available" toast in the digest instead of a banner (by design).
    report.steps.updateAvailableToast = (ulog.match(/.*Update available — v1\.0\.1.*/) ?? ['not raised'])[0].replace(/^.*\(toast\)\s*/, '')
    // An ad-hoc twin must be refused: the app only installs updates into a Developer ID signed app.
    check('update', 'an unsigned running app is refused, not installed', toasts.some((x) => /could not be verified/.test(x)) && !toasts.some((x) => /ready/.test(x)), toasts)
    report.screenshots.push(await shot('09-update'))
    await quitTwin('quit-3')
  })
} catch (e) {
  errors.push(`ABORTED: ${e.stack ?? e}`)
  log(`ABORTED: ${e.stack ?? e}`)
  if (e.stopped) report.stoppedOnFailure = e.stopped
  if (twin && owner.rootAlive(twin.rec)) {
    await shot('failure').catch(() => {})
    report.failureUi = (await twin.page.locator('body').innerText({ timeout: 5_000 }).catch(() => '')).slice(0, 3000)
    report.twinOutputTail = twin.output().slice(-4000)
  }
  // Descendants are captured before the root is stopped; the result names any survivor.
  report.stoppedAfterAbort = await owner.stopAll()
} finally {
  server.closeAllConnections?.()
  if (server.listening) server.close()
  report.rigEvents = rigEvents().filter((e) => e.event !== 'rig-armed')
  report.rigAcks = rigAcks
  report.feedRequests = feedRequests
  const sNotif = report.rigEvents.filter((e) => e.event === 'notification')
  const sStore = report.rigEvents.filter((e) => e.event === 'safeStorage')
  report.safeStorageCalls = sStore.map((e) => e.name)
  report.notificationsSuppressed = sNotif.map((e) => e.title)
  for (const f of ['logs/main.log']) {
    const p = join(USERDATA, f)
    if (existsSync(p)) writeFileSync(join(OUT, 'twin-main.log'), redact(readFileSync(p, 'utf8')))
  }
  if (existsSync(join(HOME, '.first-run-stub-claude.log'))) writeFileSync(join(OUT, 'stub-claude.log'), redact(readFileSync(join(HOME, '.first-run-stub-claude.log'), 'utf8')))
  const violations = rigEvents().filter((e) => e.event === 'rig-violation')
  check('rig', 'no window guard had to end the app', violations.length === 0, violations.map((v) => v.why))
  const cleaned = await phase('cleanup', cleanupRun)
  report.cleanup = cleaned
  // Only what could be positively verified counts: an unreadable process table, mount table or
  // ~/Library is a failure here, and the run folder stays.
  check('cleanup', 'every process this run started is verified gone', cleaned.stopped.every((s) => s.verified), cleaned.stopped.map(stopProblem).filter(Boolean))
  check('cleanup', 'no disk image left mounted (mount table read)', cleaned.detach.ok === true, cleaned.detach)
  // "Temp HOME and userData only": anything macOS wrote into the real ~/Library for the twin's
  // bundle id breaks that rule, even though it is named after this run and was removed again.
  check('cleanup', 'the run created nothing in the real ~/Library (every folder listed)', !cleaned.library.unknown && cleaned.library.created.length === 0, cleaned.library.unknown ?? cleaned.library.created)
  check('cleanup', 'no launchd job of the test copy', cleaned.launchdJobs.length === 0, cleaned.launchdJobs)
  check('cleanup', 'temp install deleted', KEEP || (cleaned.root.removed && !existsSync(ROOT)), cleaned.root)

  // The founder's files: the bytes of every file, before against after (sha256, symlink targets
  // included). Default: any difference fails; whoever wrote it, byte identity cannot be certified.
  if (!before || !filesBefore) check('founder', 'the before/after comparison could be made', false, 'the run failed before the first snapshot')
  else {
    const after = founderSnapshot()
    report.founderAfter = after
    const files = compareFounder(filesBefore, snapshotFounder(REAL_HOME, founderTargets(REAL_HOME, { app: FOUNDER_APP })), { home: REAL_HOME, markers: [basename(ROOT), TWIN_ID], live: FOUNDER_LIVE })
    report.founderFiles = { compared: filesBefore.size, ...files, strict: files.strict.slice(0, 200), volatile: files.volatile.slice(0, 200) }
    report.founderByteIdentity = files.certified ? 'certified: every byte identical' : 'NOT certified'
    if (!FOUNDER_LIVE) {
      check('founder', 'every byte of ~/.claude/settings.json, ~/.claude.json, ~/.codex, the app userData, prefs and the installed app is identical', files.certified,
        files.certified ? undefined : { differences: files.strict.length + files.volatile.length, first: [...files.strict, ...files.volatile].slice(0, 40), note: 'if the founder\'s own app or Codex sessions were running, quit them or use a test account; --founder-live only relaxes this check and certifies nothing' })
    } else {
      check('founder', 'founder files outside his live-state list are byte-identical (--founder-live)', files.strict.length === 0, files.strict.slice(0, 40))
      check('founder', 'no changed live-state file carries this run\'s markers (--founder-live)', files.traces.length === 0, files.traces)
      log(files.certified ? '  founder files: every byte identical' : `  founder files: byte identity NOT certified. ${files.volatile.length} live-state file(s) changed during the run (--founder-live); listed in report.founderFiles.volatile`)
    }
    for (const k of Object.keys(before)) check('founder', `unchanged: ${k}`, before[k] === after[k], before[k] === after[k] ? undefined : { before: before[k], after: after[k] })
  }
  check('founder', 'safeStorage never called (keychain never asked)', report.safeStorageCalls.length === 0, report.safeStorageCalls)
  report.totalMs = Date.now() - t0
  report.errors = errors
  report.ok = errors.length === 0
  writeFileSync(join(OUT, 'report.json'), redact(JSON.stringify(report, null, 2)).replaceAll(REAL_HOME, '~'))
  log(`${report.ok ? 'PASS' : 'FAIL'} in ${(report.totalMs / 1000).toFixed(0)} s → ${join(OUT, 'report.json')}`)
  for (const e of errors) log(`  ✗ ${e.split('\n')[0]}`)
  process.exitCode = report.ok ? 0 : 1
}
