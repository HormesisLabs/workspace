// 324: the delivery soak's pure parts (receipt rule, plan, rig isolation, report) and its wiring into the founder
// build. The soak itself drives a real app and a real Claude: scripts/delivery-soak.mjs (evidence in docs/perf and
// the lane folder), not this file.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, writeFileSync, mkdirSync, readFileSync, rmSync, realpathSync } from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createServer } from 'node:http'
import {
  classifyEntry, findReceipt, promptSubmitted, toolUseSeen, pickScenarios, planPhases, estimateMs, SHORT, FULL, SCENARIOS, rendererPageOf,
  appEnv, isLaunchingPaneVar, claudeWrapper, MERGE_SETTINGS_JS, withoutPollTimeouts, pollEntries, verdict, reportMarkdown, projectSlug, transcriptsFor,
} from './delivery-soak-lib.mjs'
import { parseArgs, _makeRig, BUSY_STEPS, SoakApp } from './delivery-soak.mjs'
import { RIG_LIFT_JS, RIG_WINDOW_JS, rigWindowProblems, RIG_TITLE_PREFIX, MOVE_TARGET_ACCOUNT_ID, MOVE_TARGET_FOREIGN_RULE, deliveriesWith, queuedVerdict } from './delivery-soak-lib.mjs'
import { effectiveModel, isSonnetModel } from './delivery-soak-lib.mjs'
import { hookLoadProblems, hookScripts } from './delivery-soak-install.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const T = 'SOAK-B-1a2b3c4d'
const ENV = 'BEGIN HW-MESSAGES-0123456789abcdef'

test('receipt rule: only model-facing entries count, and the channel says whether it was typed', () => {
  assert.equal(classifyEntry({ type: 'user', message: { content: `<task-notification>\n${ENV}\n{"body":"${T}"}` } }, T), 'wake')
  assert.equal(classifyEntry({ type: 'attachment', attachment: { type: 'queued_command', prompt: `<task-notification>${ENV} ${T}` } }, T), 'queued')
  assert.equal(classifyEntry({ type: 'attachment', attachment: { type: 'hook_additional_context', content: [`[Hormesis Workspace] … ${ENV}\n${T}`] } }, T), 'hook-context')
  // Typed into the composer: a plain prompt, or a queued command without the hook envelope — a 277 violation.
  assert.equal(classifyEntry({ type: 'user', message: { content: `Message ${T} for you` } }, T), 'typed')
  assert.equal(classifyEntry({ type: 'attachment', attachment: { type: 'queued_command', prompt: `Message ${T}` } }, T), 'typed')
  // Claude's bookkeeping holds the text but is never a receipt.
  assert.equal(classifyEntry({ type: 'queue-operation', operation: 'enqueue', content: T }, T), null)
  assert.equal(classifyEntry({ type: 'attachment', attachment: { type: 'hook_success', content: T } }, T), null)
  assert.equal(classifyEntry({ type: 'system', content: T }, T), null)
  // The model's own tool output quoting the token is not a delivery.
  assert.equal(classifyEntry({ type: 'user', toolUseResult: {}, message: { content: [{ type: 'tool_result', content: T }] } }, T), null)
  assert.equal(classifyEntry({ type: 'user', message: { content: '<task-notification> other' } }, T), null)
})

test('findReceipt picks the earliest model-facing entry across transcripts; promptSubmitted and toolUseSeen read the same files', () => {
  const dir = mkdtempSync(join(tmpdir(), 'soak-t-'))
  const a = join(dir, 'a.jsonl')
  const b = join(dir, 'b.jsonl')
  writeFileSync(a, [
    JSON.stringify({ type: 'queue-operation', content: T, timestamp: '2026-10-04T10:00:00.000Z' }),
    '{"partial": ',
    JSON.stringify({ type: 'user', message: { content: `<task-notification>${ENV} ${T}` }, timestamp: '2026-10-04T10:00:09.000Z' }),
  ].join('\n'))
  writeFileSync(b, JSON.stringify({ type: 'attachment', attachment: { type: 'hook_additional_context', content: [T] }, timestamp: '2026-10-04T10:00:05.000Z' }) + '\n'
    + JSON.stringify({ type: 'assistant', timestamp: '2026-10-04T10:00:01.000Z', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'sleep 30' } }] } }) + '\n'
    + JSON.stringify({ type: 'user', message: { content: 'soak human draft ab12' }, timestamp: '2026-10-04T10:00:02.000Z' }) + '\n')
  const r = findReceipt([a, b], T)
  assert.equal(r.channel, 'hook-context')
  assert.equal(r.at, Date.parse('2026-10-04T10:00:05.000Z'))
  assert.equal(findReceipt([a, b], 'SOAK-X-none'), null)
  assert.equal(promptSubmitted([a, b], 'soak human draft ab12'), true)
  assert.equal(promptSubmitted([a], 'soak human draft ab12'), false)
  assert.equal(toolUseSeen([b], 'sleep 30', Date.parse('2026-10-04T10:00:00.000Z')), Date.parse('2026-10-04T10:00:01.000Z'))
  assert.equal(toolUseSeen([b], 'sleep 30', Date.parse('2026-10-04T10:00:03.000Z')), null)
})

test('transcripts are found under the account config dir by Claude\'s project slug', () => {
  const cfg = mkdtempSync(join(tmpdir(), 'soak-cfg-'))
  const cwd = '/private/tmp/hw-x/rig/cwd/r1'
  assert.equal(projectSlug(cwd), '-private-tmp-hw-x-rig-cwd-r1')
  mkdirSync(join(cfg, 'projects', projectSlug(cwd)), { recursive: true })
  writeFileSync(join(cfg, 'projects', projectSlug(cwd), 's1.jsonl'), '')
  writeFileSync(join(cfg, 'projects', projectSlug(cwd), 'notes.txt'), '')
  assert.deepEqual(transcriptsFor(cfg, [cwd, '/nowhere']).map((f) => f.split('/').pop()), ['s1.jsonl'])
})

test('plan: --short is the release gate (A, D, G, H) and fits 10 minutes; --full adds B, C, E, F in phases', () => {
  assert.deepEqual(SHORT, ['A', 'G', 'D', 'H'])
  assert.deepEqual(pickScenarios({ short: true }), SHORT)
  assert.deepEqual(pickScenarios({ full: true }), FULL)
  assert.deepEqual(pickScenarios({ list: 'c,b' }), ['B', 'C'])
  assert.throws(() => pickScenarios({ list: 'Z' }), /unknown scenario/)
  assert.ok(estimateMs(SHORT) < 10 * 60_000, `short plan estimate ${estimateMs(SHORT)} ms`)
  // A idles on its own receiver beside G → D → H; B and C side by side; the restarts after them, one at a time.
  assert.deepEqual(planPhases(SHORT), [[['G', 'D', 'H'], ['A']]])
  // 318: I (old sessionId after sleep → wake) idles on A's receiver after A, beside G → D → H; not in the release gate.
  // release331: 571's K, then 578's M alone (M is last of the scenarios on r1/r2). 643: L, on its own pane, after all.
  assert.deepEqual(planPhases(FULL), [[['G', 'D', 'H'], ['A', 'I']], [['C'], ['B']], [['E']], [['F']], [['J']], [['K']], [['M']], [['L']], [['N']]])
  // K closes its receiver for good: no scenario planned after it may need that pane, so M still has r2 when it starts.
  const afterK = planPhases(FULL).slice(planPhases(FULL).findIndex((p) => p.flat().includes('K')) + 1).flat(2)
  assert.ok(afterK.includes('M'))
  for (const id of afterK) assert.notEqual(SCENARIOS[id].receiver, SCENARIOS.K.receiver, `${id} would start without its receiver`)
  assert.equal(SCENARIOS.M.receiver, 'r2')
  // 505: J (approvals helper) runs alone, after everything, on its own panes; never in the release gate.
  assert.deepEqual(planPhases(pickScenarios({ list: 'A,D,G,H,J' })), [[['G', 'D', 'H'], ['A']], [['J']]])
  assert.ok(SCENARIOS.J.approvals && !SCENARIOS.J.short)
  assert.deepEqual(planPhases(pickScenarios({ list: 'I' })), [[['I']]])
  assert.ok(SCENARIOS.I.sleepWake && SCENARIOS.I.oldId && !SCENARIOS.I.short)
  // B and C must idle past Claude's 600 s async-hook limit, F past it after the update.
  assert.ok(estimateMs(['B']) > 10 * 60_000)
})

test('isolation: the app and its Claude never inherit the launching pane\'s route or child-session markers', () => {
  const base = { PATH: '/usr/bin', HOME: '/h', CLAUDE_CONFIG_DIR: '/h/.claude-accounts/x', HORMESIS_API_PORT: '7020', HORMESIS_PANE_ID: 'p', HORMESIS_API_KEY_PATH: '/k',
    CLAUDECODE: '1', CLAUDE_PID: '9', CLAUDE_CODE_CHILD_SESSION: '1', CLAUDE_CODE_ENTRYPOINT: 'cli', ZDOTDIR: '/h', CODEX_HOME: '/c' }
  const env = appEnv(base, { userData: '/r/ud', port: 7333, zdot: '/r/zdot' })
  assert.equal(env.HORMESIS_API_PORT, '7333')
  assert.equal(env.HORMESIS_SECONDARY_INSTANCE, '1')
  assert.equal(env.HORMESIS_USERDATA_OVERRIDE, '/r/ud')
  assert.equal(env.ZDOTDIR, '/r/zdot')
  assert.equal(env.HORMESIS_RIG_QUIT_CONSENT, '1', '654: the rig stops its app without a quit question')
  assert.equal(env.CLAUDE_CONFIG_DIR, '/h/.claude-accounts/x', 'the account is inherited (its credentials are never read)')
  for (const k of ['HORMESIS_PANE_ID', 'HORMESIS_API_KEY_PATH', 'CLAUDECODE', 'CLAUDE_PID', 'CLAUDE_CODE_CHILD_SESSION', 'CLAUDE_CODE_ENTRYPOINT', 'CODEX_HOME']) assert.equal(env[k], undefined, k)
  assert.equal(isLaunchingPaneVar('PATH'), false)
  const w = claudeWrapper({ realClaude: '/bin/claude', settings: "/r/claude/settings.json", port: 7333, configDir: '/h/.claude-accounts/x' })
  assert.match(w, /export CLAUDE_CONFIG_DIR='\/h\/\.claude-accounts\/x'/)
  assert.match(w, /SETTINGS='\/r\/claude\/settings\.json'/)
  assert.match(w, /--settings "\$SETTINGS" --setting-sources project,local --strict-mcp-config/)
  assert.match(w, /--model 'haiku'/)
  assert.match(w, /\[ "\$HORMESIS_API_PORT" != '7333' \]/)
})

test('the rig\'s claude wrapper refuses a pane routed anywhere but the soak app', async () => {
  const { spawnSync } = await import('node:child_process')
  const dir = mkdtempSync(join(tmpdir(), 'soak-w-'))
  writeFileSync(join(dir, 'fake'), '#!/bin/sh\necho "ran $*"\n', { mode: 0o755 })
  writeFileSync(join(dir, 'claude'), claudeWrapper({ realClaude: join(dir, 'fake'), settings: '/s.json', port: 7333 }), { mode: 0o755 })
  const live = spawnSync(join(dir, 'claude'), ['--resume', 'x'], { encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HORMESIS_API_PORT: '7020', CLAUDE_CODE_CHILD_SESSION: '1' } })
  assert.equal(live.status, 97)
  assert.match(live.stderr, /refusing/)
  const ok = spawnSync(join(dir, 'claude'), ['--resume', 'x'], { encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HORMESIS_API_PORT: '7333', CLAUDE_CODE_CHILD_SESSION: '1' } })
  assert.equal(ok.status, 0)
  // Exec'd by name (argv[0] = fake here, `claude` in the rig): Workspace recognises the agent by its comm.
  assert.match(ok.stdout, /ran --model haiku --settings \/s\.json --setting-sources project,local --strict-mcp-config --allowedTools Bash\(echo:\*\) --resume x/)
})

test('the wrapper merges the app\'s own --settings (a resume adds {"theme":…}) into the rig\'s, keeping the rig hooks', async () => {
  const { spawnSync } = await import('node:child_process')
  const dir = mkdtempSync(join(tmpdir(), 'soak-m-'))
  const rig = join(dir, 'settings.json')
  writeFileSync(rig, JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'x poll' }] }] } }))
  writeFileSync(join(dir, 'merge.cjs'), MERGE_SETTINGS_JS)
  writeFileSync(join(dir, 'fake'), '#!/bin/sh\nfor a in "$@"; do printf "[%s]" "$a"; done\n', { mode: 0o755 })
  writeFileSync(join(dir, 'claude'), claudeWrapper({ realClaude: join(dir, 'fake'), settings: rig, port: 7333, merge: join(dir, 'merge.cjs') }), { mode: 0o755 })
  const env = { PATH: '/usr/bin:/bin', HORMESIS_API_PORT: '7333' }
  const r = spawnSync(join(dir, 'claude'), ['--resume', 'abc', '--permission-mode', 'auto', '--settings', '{"theme":"dark"}', '--append-system-prompt', 'two words'], { encoding: 'utf8', env })
  assert.equal(r.status, 0, r.stderr)
  const args = [...r.stdout.matchAll(/\[([^\]]*)\]/g)].map((m) => m[1])
  const i = args.indexOf('--settings')
  assert.equal(args.filter((a) => a === '--settings').length, 1, args.join(' '))
  const merged = JSON.parse(readFileSync(args[i + 1], 'utf8'))
  assert.equal(merged.theme, 'dark')
  assert.equal(merged.hooks.Stop[0].hooks[0].command, 'x poll')
  assert.deepEqual(args.slice(args.indexOf('--allowedTools') + 2), ['--resume', 'abc', '--permission-mode', 'auto', '--append-system-prompt', 'two words'])
  // No app --settings: the rig's own file, args untouched.
  const plain = spawnSync(join(dir, 'claude'), ['--session-id', 's1'], { encoding: 'utf8', env })
  const pa = [...plain.stdout.matchAll(/\[([^\]]*)\]/g)].map((m) => m[1])
  assert.equal(pa[pa.indexOf('--settings') + 1], rig)
  assert.deepEqual(pa.slice(-2), ['--session-id', 's1'])
})

test('simulated update: the previous version\'s settings are the same hooks with the poll timeouts removed', () => {
  const poll = (t) => ({ type: 'command', command: '"/n" "/u/hook-toast.js" poll # hormesis-workspace-toast', async: true, asyncRewake: true, ...(t ? { timeout: t } : {}) })
  const cur = { other: 1, hooks: { Stop: [{ hooks: [{ type: 'command', command: '"/n" "/u/hook-toast.js" stop # hormesis-workspace-toast' }, poll(604800)] }], SessionStart: [{ hooks: [poll(604800)] }],
    PermissionRequest: [{ hooks: [{ type: 'command', command: '"/n" "/u/hook-toast.js" permission # hormesis-workspace-toast', timeout: 3600 }] }] } }
  const old = withoutPollTimeouts(cur)
  assert.deepEqual(pollEntries(cur.hooks), ['Stop:* timeout=604800', 'SessionStart:* timeout=604800'])
  assert.deepEqual(pollEntries(old.hooks), ['Stop:* timeout=none', 'SessionStart:* timeout=none'])
  assert.equal(old.hooks.PermissionRequest[0].hooks[0].timeout, 3600, 'only the polls change')
  assert.equal(cur.hooks.Stop[0].hooks[1].timeout, 604800, 'input untouched')
})

test('verdict: late, missing or typed deliveries fail; the report says RESULT: FAIL with the reason', () => {
  const sentAt = 1_000_000
  assert.equal(verdict({ id: 'A', receipt: { channel: 'wake', at: sentAt + 8_000 }, sentAt }).pass, true)
  assert.match(verdict({ id: 'B', receipt: null, sentAt }).why, /no receipt within 60 s/)
  assert.equal(verdict({ id: 'B', receipt: { channel: 'wake', at: sentAt + 61_000 }, sentAt }).pass, false)
  assert.match(verdict({ id: 'H', receipt: { channel: 'typed', at: sentAt + 1_000 }, sentAt }).why, /TYPING/)
  // r4 (PM ruling 4 Oct): typed is a FAIL everywhere, including E's wake of a receiver restored asleep, with the reason.
  const e = verdict({ id: 'E', receipt: { channel: 'typed', at: sentAt + 2_000 }, sentAt, extra: { typedWhy: 'woke a receiver restored asleep' } })
  assert.equal(e.pass, false)
  assert.match(e.why, /delivered by TYPING into the pane \(277: never typed\): woke a receiver restored asleep/)
  const results = [verdict({ id: 'A', receipt: { channel: 'wake', at: sentAt + 3_000 }, sentAt }), verdict({ id: 'B', receipt: null, sentAt, extra: { pollsAtSend: 'none' } })]
  const md = reportMarkdown({ results, meta: { date: '2026-10-04', startedAt: 'x', tree: '/t', model: 'haiku', scenarios: ['A', 'B'], pollHooks: ['Stop:* timeout=none'] } })
  assert.match(md, /## RESULT: FAIL/)
  assert.match(md, /\| B \| .* \| \*\*FAIL\*\* \| no receipt within 60 s · wake polls listening at send: none \|/)
  assert.match(reportMarkdown({ results: [results[0]], meta: { date: 'd', startedAt: 'x', tree: '/t', model: 'haiku', scenarios: ['A'] } }), /## RESULT: PASS/)
  assert.match(reportMarkdown({ results: [], meta: { date: 'd', startedAt: 'x', tree: '/t', model: 'haiku', scenarios: [] } }), /## RESULT: FAIL/, 'nothing run is never a pass')
})

test('CLI: arguments parse; unknown ones are refused', () => {
  const a = parseArgs(['--short', '--tree', '/x', '--report', 'docs/perf/r.md', '--update-from', '/old'])
  assert.equal(a.short, true)
  assert.equal(a.tree, '/x')
  assert.equal(a.updateFrom, '/old')
  assert.equal(a.model, 'haiku')
  assert.throws(() => parseArgs(['--nope']), /unknown argument/)
})

test('founder-build runs the short delivery soak on the built tree, before packaging, and fails the build on red', () => {
  const src = readFileSync(resolve(HERE, 'founder-build.mjs'), 'utf8')
  const build = src.indexOf("run('npx electron-vite build')")
  const soak = src.indexOf('\n  runDeliverySoak()\n')
  const pack = src.indexOf('npx electron-builder')
  assert.ok(build > 0 && soak > build && soak < pack, 'soak after the build, before electron-builder')
  // Behaviour (args, red stops packaging, the loud skip): founder-build.soak.test.mjs.
})

// The public source snapshot leaves the project's own graphs out (.hormesis/graphs).
const NIGHTLY_GRAPH = resolve(HERE, '../.hormesis/graphs/nightly-delivery-soak.json')
test('the nightly graph runs the full soak and its verifier checks today\'s report', { skip: !existsSync(NIGHTLY_GRAPH) && 'no project graphs here (public snapshot)' }, () => {
  const g = JSON.parse(readFileSync(NIGHTLY_GRAPH, 'utf8'))
  assert.match(g.schedule, /^\d+ \d+ \* \* \*$/)
  assert.ok(g.maxRunMinutes >= 120)
  assert.match(g.nodes.soak.brief, /scripts\/delivery-soak\.mjs --full/)
  assert.match(g.nodes.soak.brief, /grep -E '\/hw-\[0-9\]\+-release\$' \| sort -t- -k2 -n \| tail -1/, 'highest founder number, never a pm/lane candidate (VERDICT-r2 F3)')
  assert.match(g.nodes.soak.brief, /docs\/perf\/delivery-soak-/)
  assert.match(g.nodes.review.gate, /delivery-soak-\$\(date \+%F\)\.md/)
})

// 324 r2 (327 verifier): with --out inside a `"type": "module"` package the rig's hook-toast.js loaded as ESM and every
// hook died ("SyntaxError: Illegal return statement"), so the soak tested nothing. The rig now declares CommonJS, and a
// hook that would not load stops the run (exit 2) before anything is measured.
const HOOK_LIKE = "'use strict';\nvar kind = process.argv[2];\nif (!kind) return;\nprocess.exit(0);\n"
const hookCfg = (node, script) => ({ Stop: [{ hooks: [{ type: 'command', command: `${JSON.stringify(node)} ${JSON.stringify(script)} poll # hormesis-workspace-toast` }] }] })

test('hookLoadProblems: a CommonJS hook script under a "type": "module" package does not load; declared CommonJS it does', () => {
  const pkg = mkdtempSync(join(tmpdir(), 'soak-esm-'))
  writeFileSync(join(pkg, 'package.json'), JSON.stringify({ type: 'module' }))
  mkdirSync(join(pkg, 'out', 'rig', 'userData'), { recursive: true })
  const script = join(pkg, 'out', 'rig', 'userData', 'hook-toast.js')
  writeFileSync(script, HOOK_LIKE)
  const bad = hookLoadProblems(hookCfg(process.execPath, script))
  assert.equal(bad.length, 1)
  assert.match(bad[0], /does not load/)
  assert.match(bad[0], /Illegal return|SyntaxError/)
  writeFileSync(join(pkg, 'out', 'rig', 'package.json'), JSON.stringify({ type: 'commonjs' }))
  assert.deepEqual(hookLoadProblems(hookCfg(process.execPath, script)), [])
  assert.deepEqual(hookLoadProblems({}), ['no Workspace hook command in the rig settings'])
  assert.deepEqual(hookScripts(hookCfg('/n', '/u/hook-toast.js')), [{ node: '/n', script: '/u/hook-toast.js' }])
})

test('the rig declares CommonJS, so its hook script loads even with --out inside a "type": "module" repo', () => {
  const repo = mkdtempSync(join(tmpdir(), 'soak-repo-'))
  writeFileSync(join(repo, 'package.json'), JSON.stringify({ type: 'module' }))
  const rig = _makeRig(join(repo, 'tmp', 'run'), { claude: '/bin/echo', model: 'haiku', cwdRoot: join(repo, 'cwd') })
  assert.equal(JSON.parse(readFileSync(join(rig.base, 'package.json'), 'utf8')).type, 'commonjs')
  const script = join(rig.userData, 'hook-toast.js')
  writeFileSync(script, HOOK_LIKE)
  assert.deepEqual(hookLoadProblems(hookCfg(process.execPath, script)), [])
})

test('G is busy with quick foreground echo calls, never a sleep the model may background', async () => {
  const src = readFileSync(resolve(HERE, 'delivery-soak.mjs'), 'utf8')
  const g = src.slice(src.indexOf('async function runBusy'), src.indexOf('async function runDraft'))
  assert.doesNotMatch(g, /sleep \d/)
  assert.match(g, /echo soak-step-/)
  assert.ok(BUSY_STEPS >= 8)
  assert.match(g, /\['hook-context', 'queued'\]\.includes\(r\.channel\)/, 'a wake (turn already over) is not a busy delivery')
})

// 324 r3 (VERDICT-r2 F1; LANE-RULES 4 Oct): the rig app never shows a window on the founder's screen.
test('the rig app is launched invisible: its main process preloads the window guard, which strips NODE_OPTIONS for every child', () => {
  const repo = mkdtempSync(join(tmpdir(), 'soak-win-'))
  const rig = _makeRig(join(repo, 'run'), { claude: '/bin/echo', model: 'haiku', cwdRoot: join(repo, 'cwd') })
  assert.match(rig.env.NODE_OPTIONS, /^--require ".*\/rig\/rig-window\.cjs"$/)
  assert.equal(readFileSync(join(rig.base, 'rig-window.cjs'), 'utf8'), RIG_WINDOW_JS)
  assert.equal(rig.env.HW_SOAK_WINDOW_STATUS, rig.windowStatus)
  assert.equal(rig.installEnv.NODE_OPTIONS, undefined, 'the boot-install child never preloads it')
  for (const needle of ['delete process.env.NODE_OPTIONS', 'setOpacity(0)', 'setIgnoreMouseEvents(true)', 'showInactive()', 'win.focus = () => {}', 'app.focus = () => {}', 'app.dock.hide()', 'page-title-updated']) assert.ok(RIG_WINDOW_JS.includes(needle), needle)
  assert.doesNotMatch(RIG_WINDOW_JS, /\.hide\(\)\s*;?\s*\}?\s*\)?;?\s*$/m, 'never win.hide(): a hidden window throttles the renderer the soak drives')
  assert.doesNotMatch(RIG_WINDOW_JS, /win\.hide\(/)
})

test('rigWindowProblems: a visible, focused or untitled window, or no report at all, fails the run', () => {
  const now = 1_000_000
  const ok = { at: now - 500, windows: [{ id: 1, title: `${RIG_TITLE_PREFIX}Hormesis Workspace`, opacity: 0, shown: true, focused: false }] }
  assert.deepEqual(rigWindowProblems(ok, now), [])
  assert.match(rigWindowProblems(null, now)[0], /never reported/)
  assert.match(rigWindowProblems({ ...ok, at: now - 60_000 }, now)[0], /60 s old/)
  assert.match(rigWindowProblems({ at: now, windows: [{ ...ok.windows[0], opacity: 1 }] }, now)[0], /is visible \(opacity 1\)/)
  assert.match(rigWindowProblems({ at: now, windows: [{ ...ok.windows[0], focused: true }] }, now)[0], /has focus/)
  assert.match(rigWindowProblems({ at: now, windows: [{ ...ok.windows[0], title: 'Hormesis Workspace' }] }, now)[0], /no RIG · title/)
})

// 654: "random prompts to quit Hormesis Workspace" were rig sheets: a window's opacity does not reach its sheet.
test('654: the window guard answers every dialog off screen (the quit question with Quit, anything else with Cancel) and lists it', () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'soak-dialog-')))
  try {
    const preload = join(dir, 'rig-window.cjs')
    const status = join(dir, 'status.json')
    writeFileSync(preload, RIG_WINDOW_JS)
    // A stand-in for Electron's main-process module, resolved from the preload's folder.
    mkdirSync(join(dir, 'node_modules', 'electron'), { recursive: true })
    writeFileSync(join(dir, 'node_modules', 'electron', 'index.js'), `
      const shown = []
      module.exports = {
        app: { on() {}, whenReady: () => new Promise(() => {}), dock: { hide() {} } },
        BrowserWindow: { getAllWindows: () => [] },
        dialog: { showMessageBox: async () => { shown.push('box'); return { response: 1 } }, showMessageBoxSync: () => { shown.push('sync'); return 1 }, showErrorBox: () => { shown.push('error') } },
        shown,
      }`)
    const probe = `
      setTimeout(async () => {
        const e = require(${JSON.stringify(join(dir, 'node_modules', 'electron'))})
        const quit = await e.dialog.showMessageBox({}, { type: 'warning', message: 'Quit Hormesis Workspace?', buttons: ['Quit', 'Quit when replies finish', 'Cancel'], defaultId: 0, cancelId: 2 })
        const restart = e.dialog.showMessageBoxSync({ message: 'Restart Hormesis Workspace?', buttons: ['Restart', 'Cancel'], defaultId: 0, cancelId: 1 })
        const other = await e.dialog.showMessageBox({ message: 'Delete everything?', buttons: ['Delete', 'Keep'], cancelId: 1 })
        const noCancelId = await e.dialog.showMessageBox({ message: 'Report a bug?', buttons: ['Send', 'Cancel'] })
        e.dialog.showErrorBox('HormesisWorkspace — database error', 'Could not open the workspace database')
        setTimeout(() => { console.log(JSON.stringify({ quit: quit.response, restart, other: other.response, noCancelId: noCancelId.response, shown: e.shown })); process.exit(0) }, 50)
      }, 50)`
    const out = JSON.parse(execFileSync(process.execPath, ['--require', preload, '-e', probe], { cwd: dir, encoding: 'utf8', env: { PATH: process.env.PATH, HW_SOAK_WINDOW_STATUS: status } }))
    assert.deepEqual(out, { quit: 0, restart: 0, other: 1, noCancelId: 1, shown: [] }, 'nothing reaches the real dialog module')
    const st = JSON.parse(readFileSync(status, 'utf8'))
    assert.equal(st.dialogGuard, 'installed')
    assert.deepEqual(st.dialogs.map((d) => [d.kind, d.message, d.button ?? null]), [
      ['quit-question', 'Quit Hormesis Workspace?', 'Quit'],
      ['quit-question', 'Restart Hormesis Workspace?', 'Restart'],
      ['message-box', 'Delete everything?', 'Keep'],
      ['message-box', 'Report a bug?', 'Cancel'],
      ['error-box', 'HormesisWorkspace — database error', null],
    ])
    assert.deepEqual(rigWindowProblems({ ...st, at: Date.now() }), [])
    assert.match(rigWindowProblems({ ...st, at: Date.now(), dialogGuard: 'did not take' })[0], /dialog guard is did not take/)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('654: every stop lists what the dialog guard answered, and whether the app quit without a SIGKILL', () => {
  const src = readFileSync(resolve(HERE, 'delivery-soak.mjs'), 'utf8')
  assert.match(src, /this\.ev\('rig-dialogs', \{ why, exitedWithoutKill: gone !== null, dialogGuard: st\.dialogGuard \?\? null, dialogs: st\.dialogs \?\? \[\] \}\)/)
})

test('the soak checks the window at start, before every scenario and before every stop', () => {
  const src = readFileSync(resolve(HERE, 'delivery-soak.mjs'), 'utf8')
  assert.match(src, /await this\.assertInvisible\('after start'\)/)
  assert.match(src, /await app\.assertInvisible\(`scenario \$\{id\}`\)/)
  assert.match(src, /await this\.assertInvisible\(`before stop: \$\{why\}`\)/)
  assert.match(src, /maxBuffer: 64 \* 1024 \* 1024/, 'ps over a fleet of long argv lines overflows the 1 MB default')
})

// 506: worker trees live under "Application Support"; the CDP url of the rig's page is a URL (%20, %23, %25), the
// tree a path. A fake /json/list stands in for the rig app.
test('506: cdpPage finds its own renderer from a tree path with a space, # and % (also reached through a link), never another page', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'hw 506 cdp '))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const tree = join(root, 'Application Support #100%')
  mkdirSync(join(tree, 'dist/renderer'), { recursive: true })
  writeFileSync(join(tree, 'dist/renderer/index.html'), '<!doctype html>\n')
  const page = (dir, id, rest = 'dist/renderer/index.html') => ({ type: 'page', id, url: pathToFileURL(join(dir, rest)).href })
  let pages = []
  const server = createServer((_q, res) => res.end(JSON.stringify(pages)))
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  t.after(() => new Promise((r) => server.close(r)))
  const app = new SoakApp({ tree, rig: { cdpPort: server.address().port }, ev: () => {} })
  const ours = page(realpathSync(tree), 'ours')
  ours.url += '?mode=rig#home'
  pages = [page(`${tree} copy`, 'other tree'), { type: 'page', id: 'devtools', url: 'devtools://devtools/bundled/inspector.html' }, ours]
  assert.equal((await app.cdpPage()).id, 'ours', 'the app loads its real path; the tree is given as tmpdir() spells it')
  pages = [page(tree, 'old', 'dist/renderer-old/index.html'), page(tree, 'nested', 'dist/renderer/sub/index.html')]
  await assert.rejects(() => app.cdpPage(), /no page of/)
})

test('505: the rig finds its renderer page in a tree whose path has a space (worker trees live in Application Support)', () => {
  const tree = '/Users/x/Library/Application Support/hw/worker-trees/p/505'
  const pages = [{ url: 'file:///Users/x/Library/Application%20Support/hw/worker-trees/p/505/dist/renderer/index.html' }, { url: 'devtools://x' }]
  assert.equal(rendererPageOf(pages, tree), pages[0])
  assert.equal(rendererPageOf(pages, '/elsewhere'), undefined)
  // release325 merge (505 + 506): one matcher, 506's exact index.html; a sibling build folder is not the rig's page.
  assert.equal(rendererPageOf([{ url: 'file:///Users/x/Library/Application%20Support/hw/worker-trees/p/505/dist/renderer-old/index.html' }], tree), undefined)
})

test('505: the rig refuses pane folders whose Claude project name would be cut (it could not find their transcripts)', async () => {
  const { _makeRig } = await import('./delivery-soak.mjs')
  const out = mkdtempSync(join(tmpdir(), 'soak-505-'))
  assert.throws(() => _makeRig(out, { cwdRoot: join(out, 'x'.repeat(200)), claude: '/bin/echo', model: 'haiku' }), /too deep for Claude's project names/)
})

test('325.1 J: the helper runs its LAST --model (the rig wrapper puts haiku first); Sonnet by alias or id passes', () => {
  const cmd = "claude --model haiku --settings /x/settings.json --setting-sources project,local --strict-mcp-config --allowedTools Bash(echo:*) --session-id 4db1 --model claude-sonnet-5-5"
  assert.equal(effectiveModel(cmd), 'claude-sonnet-5-5')
  assert.equal(isSonnetModel(effectiveModel(cmd)), true)
  assert.equal(isSonnetModel(effectiveModel(cmd.replace('claude-sonnet-5-5', 'claude-opus-5-5'))), false) // the Opus fallback fails J
  assert.equal(isSonnetModel(effectiveModel('claude --model haiku')), false)
  assert.equal(isSonnetModel('sonnet'), true)
  assert.equal(effectiveModel('claude --resume abc'), null)
})

test('578 M: last in a full run, outside the release gate, and picked by name', () => {
  assert.ok(SCENARIOS.M.accountMove && !SCENARIOS.M.short)
  // 643: L follows it on its own pane (it names no receiver), 644's N after L; M stays the last scenario on r1/r2.
  assert.deepEqual(FULL.slice(-3), ['M', 'L', 'N'])
  assert.equal(SCENARIOS.N.receiver, undefined)
  assert.equal(SCENARIOS.L.receiver, undefined)
  assert.deepEqual(pickScenarios({ list: 'A,M' }), ['A', 'M'])
})

test('578 M: the rig makes its own target folder, with no credentials and a hook set to repair', () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'soak-m-')))
  try {
    const launch = join(dir, 'launch')
    mkdirSync(launch)
    const rig = _makeRig(join(dir, 'run'), { claude: '/bin/echo', model: 'haiku', cwdRoot: join(dir, 'cwd'), accountConfigDir: launch, moves: true })
    assert.equal(rig.moveTarget.id, MOVE_TARGET_ACCOUNT_ID)
    assert.ok(rig.moveTarget.dir.startsWith(rig.base), 'the target lives inside the rig')
    const profiles = JSON.parse(readFileSync(join(rig.userData, 'account-profiles.json'), 'utf8')).profiles
    assert.equal(profiles.find((p) => p.id === MOVE_TARGET_ACCOUNT_ID).configDir, rig.moveTarget.dir)
    const settings = JSON.parse(readFileSync(join(rig.moveTarget.dir, 'settings.json'), 'utf8'))
    assert.deepEqual(settings.hooks, {})
    assert.deepEqual(settings.permissions.allow, [MOVE_TARGET_FOREIGN_RULE])
    assert.match(readFileSync(join(rig.bin, 'claude'), 'utf8'), new RegExp(`export CLAUDE_CONFIG_DIR='${launch}'`), 'the wrapper keeps Claude on the launching folder')
    assert.equal(rig.env.HW_SOAK_LIFT_PATH, rig.liftPath)
    assert.equal(rig.installEnv.HW_SOAK_LIFT_PATH, undefined, 'the install never sees the marker')
    assert.equal(JSON.parse(readFileSync(join(rig.userData, 'global-config-consent.json'), 'utf8')).granted, true)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('578 M: without the scenario the rig has no target, no marker and no consent record', () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'soak-nom-')))
  try {
    const launch = join(dir, 'launch')
    mkdirSync(launch)
    const rig = _makeRig(join(dir, 'run'), { claude: '/bin/echo', model: 'haiku', cwdRoot: join(dir, 'cwd'), accountConfigDir: launch })
    assert.equal(rig.moveTarget, undefined)
    assert.equal(rig.env.HW_SOAK_LIFT_PATH, undefined)
    assert.throws(() => readFileSync(join(rig.userData, 'global-config-consent.json')))
    assert.equal(JSON.parse(readFileSync(join(rig.userData, 'account-profiles.json'), 'utf8')).profiles.some((p) => p.id === MOVE_TARGET_ACCOUNT_ID), false)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('578 M: a move needs a folder for the wrapper to keep Claude on', () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'soak-mdef-')))
  try {
    assert.throws(() => _makeRig(join(dir, 'run'), { claude: '/bin/echo', model: 'haiku', cwdRoot: join(dir, 'cwd'), accountConfigDir: null, moves: true }), /needs an account folder/)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('578 M: the lift answers inside the refusal only, and only while the marker exists', () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'soak-lift-')))
  try {
    const preload = join(dir, 'lift.cjs')
    const marker = join(dir, 'marker')
    writeFileSync(preload, RIG_LIFT_JS)
    const probe = `
      const isSecondaryInstance = (env = process.env) => env.HORMESIS_SECONDARY_INSTANCE === '1'
      const assertPrimaryForGlobalWrite = (env = process.env) => isSecondaryInstance(env)
      const apiPort = (env = process.env) => isSecondaryInstance(env)
      console.log(JSON.stringify({ check: assertPrimaryForGlobalWrite(), port: apiPort(), plain: isSecondaryInstance(), child: { ...process.env }.HORMESIS_SECONDARY_INSTANCE, marker: process.env.HW_SOAK_LIFT_PATH ?? null }))`
    const run = () => JSON.parse(execFileSync(process.execPath, ['--require', preload, '-e', probe], { encoding: 'utf8', env: { PATH: process.env.PATH, HORMESIS_SECONDARY_INSTANCE: '1', HW_SOAK_LIFT_PATH: marker } }))
    assert.deepEqual(run(), { check: true, port: true, plain: true, child: '1', marker: null })
    writeFileSync(marker, '')
    assert.deepEqual(run(), { check: false, port: true, plain: true, child: '1', marker: null })
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('578 M: the window guard carries the lift', () => {
  assert.ok(RIG_WINDOW_JS.includes(RIG_LIFT_JS))
})

test('571: K, a queued spawn, is never in the release gate and fails on each thing it checks', () => {
  assert.ok(SCENARIOS.K.queued && !SCENARIOS.K.short)
  const good = { spawn: { queued: true, briefParked: true }, held: { status: 202, reason: 'queued for a slot' }, briefTurns: 1, messageTurns: 1, keeps: [] }
  assert.equal(queuedVerdict(good), null)
  assert.match(queuedVerdict({ ...good, spawn: { queued: false } }), /not queued/)
  assert.match(queuedVerdict({ ...good, spawn: { queued: true, briefParked: false } }), /briefParked/)
  assert.match(queuedVerdict({ ...good, held: { status: 503, reason: null } }), /answered 503/)
  assert.equal(queuedVerdict({ ...good, held: { status: 202, reason: 'waiting behind earlier messages' } }), null)
  assert.match(queuedVerdict({ ...good, briefTurns: 0 }), /brief reached the transcript 0 times/)
  assert.match(queuedVerdict({ ...good, messageTurns: 2 }), /message reached the transcript 2 times/)
  assert.match(queuedVerdict({ ...good, keeps: ['unstaged-work'] }), /dirt it never wrote/)
})

test('571: deliveriesWith counts deliveries only (not the ACK), and skips a half-written line', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hw-571-soak-'))
  const file = join(dir, 't.jsonl')
  writeFileSync(file, [JSON.stringify({ type: 'user', message: { role: 'user', content: 'Message TOK for you' } }), JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'ACK TOK' }] } }), '{"type":"user","message":{"content":"TOK'].join('\n'))
  assert.equal(deliveriesWith([file], 'TOK'), 1)
  assert.equal(deliveriesWith([join(dir, 'gone.jsonl')], 'TOK'), 0)
  rmSync(dir, { recursive: true, force: true })
})

test('L1 W: idle sleep is a by-name scenario (needs an idleClockV2 tree), never in the release gate or the nightly', async () => {
  const { SCENARIOS: S, SHORT: sh, FULL: full, pickScenarios: pick } = await import('./delivery-soak-lib.mjs')
  assert.equal(S.W.idleSleep, true)
  assert.equal(S.W.receiver, 'r2')
  assert.ok(!sh.includes('W') && !full.includes('W'))
  assert.deepEqual(pick({ list: 'W' }), ['W'])
})

test('L1 W r2 (review item 4): W runs only on a temporary profile with the flag on; personal profiles and the default are refused', async () => {
  const { idleSleepPreflight, tempProfileRoots } = await import('./delivery-soak-lib.mjs')
  const home = '/Users/someone'
  const ON = 'export const FEATURES = {\n  idleClockV2: true,\n}'
  const roots = tempProfileRoots({ tmp: '/var/folders/xy/T' })
  const base = { home, tmpRoots: roots, flags: ON }
  assert.match(idleSleepPreflight({ ...base, launchDir: undefined }), /temporary Claude profile.*~\/\.claude/)
  assert.match(idleSleepPreflight({ ...base, launchDir: `${home}/.claude` }), /personal profile/)
  assert.match(idleSleepPreflight({ ...base, launchDir: `${home}/.claude-accounts/acct_x` }), /personal profile/)
  assert.match(idleSleepPreflight({ ...base, launchDir: `${home}/.codex` }), /personal profile/)
  assert.match(idleSleepPreflight({ ...base, launchDir: `${home}/Work/profile` }), /not under/)
  // A temp folder that is a link INTO a personal profile is refused by its real path.
  assert.match(idleSleepPreflight({ ...base, launchDir: '/tmp/sneaky', realpath: (p) => (p === '/tmp/sneaky' ? `${home}/.claude-accounts/acct_x` : p) }), /personal profile/)
  assert.equal(idleSleepPreflight({ ...base, launchDir: '/var/folders/xy/T/hw-w-profile' }), null)
  assert.equal(idleSleepPreflight({ ...base, launchDir: '/private/tmp/hw-w-profile' }), null)
  assert.match(idleSleepPreflight({ ...base, flags: 'idleClockV2: false,', launchDir: '/tmp/p' }), /idleClockV2 on/)
})

test('L1 W r2 (review item 4): the default invocation is refused before the rig provisions anything or opens a pane', async () => {
  const { runSoak } = await import('./delivery-soak.mjs')
  const tree = mkdtempSync(join(tmpdir(), 'hw-w-tree-'))
  mkdirSync(join(tree, 'src', 'shared'), { recursive: true })
  writeFileSync(join(tree, 'src', 'shared', 'feature-flags.ts'), 'export const FEATURES = {\n  idleClockV2: true,\n}\n')
  const out = mkdtempSync(join(tmpdir(), 'hw-w-out-'))
  const saved = process.env.CLAUDE_CONFIG_DIR
  delete process.env.CLAUDE_CONFIG_DIR
  try {
    await assert.rejects(runSoak({ ...parseArgs(['--scenarios', 'W', '--tree', tree, '--out', out]) }), /temporary Claude profile/)
    const timeline = readFileSync(join(out, 'timeline.jsonl'), 'utf8')
    assert.ok(timeline.includes('"what":"plan"'))
    assert.ok(!/"what":"(rig|boot-install|panes-ready)"/.test(timeline), 'no rig, install or pane before the refusal')
    // A personal profile in the launching pane's env is refused the same way.
    process.env.CLAUDE_CONFIG_DIR = join(realpathSync(tmpdir()), '..', 'nope-not-temp-but-missing')
    await assert.rejects(runSoak({ ...parseArgs(['--scenarios', 'W', '--tree', tree, '--out', out]) }), /scenario W/)
  } finally {
    if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = saved
    rmSync(tree, { recursive: true, force: true })
    rmSync(out, { recursive: true, force: true })
  }
})

test('L1 W r2 (review item 3): every claimed transition needs positive evidence; the reviewer\'s false PASS is refused', async () => {
  const { idleSleepVerdict } = await import('./delivery-soak-lib.mjs')
  const good = {
    archiveEvent: { source: 'idle-timer' }, registrationsDuringIdle: 3, renewalsCompleted: 2, registrationEvents: ['SessionStart/resume', 'SessionStart/resume', 'SessionStart/resume'],
    newTurns: 0, pollPidsBefore: [42], ptyProcesses: [41], slotHeldBefore: true, slotHeldAfter: false, pollsAfter: 0,
    claudeExited: true, pollsExited: true, ptyExited: true, oldPtyLive: false,
  }
  assert.deepEqual(idleSleepVerdict(good), { pass: true })
  // The review's negative control: zero renewals, a pressure archive, no sleep log, no PTY or slot evidence, a poll left.
  const control = { archiveEvent: { source: 'pressure' }, registrationsDuringIdle: 0, registrationEvents: [], newTurns: 0, pollPidsBefore: [42], ptyProcesses: [], slotHeldBefore: null, slotHeldAfter: null, pollsAfter: 1, claudeExited: true, pollsExited: true, ptyExited: true, oldPtyLive: false }
  assert.equal(idleSleepVerdict(control).pass, false)
  assert.equal(idleSleepVerdict({ ...control, archiveEvent: null }).inconclusive, true)
  // Each piece of evidence, removed or contradicted alone.
  const cases = [
    [{ archiveEvent: null }, /INCONCLUSIVE.*sleep source/],
    [{ archiveEvent: { source: 'budget' } }, /archived by budget/],
    [{ registrationsDuringIdle: null }, /INCONCLUSIVE.*no poll registrations/],
    [{ registrationsDuringIdle: 1 }, /two 230 s renewals were not observed/],
    // r3 (review r2 item 3): two arrivals from reconnects, no expired hold: not renewals.
    [{ registrationsDuringIdle: 2, renewalsCompleted: 0 }, /reconnects, not renewals/],
    [{ renewalsCompleted: 1 }, /1 completed 230 s hold-and-repost/],
    [{ renewalsCompleted: undefined }, /0 completed 230 s hold-and-repost/],
    [{ registrationEvents: ['SessionStart/resume', 'Stop'] }, /a turn ran/],
    [{ newTurns: 1 }, /new user turn/],
    [{ pollPidsBefore: [] }, /INCONCLUSIVE.*poll helper/],
    [{ ptyProcesses: [] }, /INCONCLUSIVE.*PTY process/],
    [{ slotHeldBefore: null }, /INCONCLUSIVE.*slot was unreadable/],
    [{ slotHeldBefore: false }, /INCONCLUSIVE.*slot was not listed/],
    [{ slotHeldAfter: null }, /INCONCLUSIVE.*slot list/],
    [{ pollsAfter: null }, /INCONCLUSIVE.*process scan/],
    [{ pollsAfter: 1 }, /1 poll helper\(s\) of r2 still running/],
    [{ claudeExited: false }, /Claude is still running/],
    [{ ptyExited: false }, /PTY process of r2 is still running/],
    [{ oldPtyLive: true }, /old PTY is still a live session/],
    [{ slotHeldAfter: true }, /still holds a live slot/],
  ]
  for (const [over, why] of cases) assert.match(idleSleepVerdict({ ...good, ...over }).why ?? 'PASS', why, JSON.stringify(over))
})

test('L1 W r2 (review item 3): exactly once is counted in the resumed conversation\'s own file', async () => {
  const { idleDeliveryVerdict } = await import('./delivery-soak-lib.mjs')
  assert.deepEqual(idleDeliveryVerdict({ conversationFile: '/x/conv.jsonl', copiesInConversation: 1, copiesElsewhere: 0, channel: 'wake' }), { pass: true })
  assert.match(idleDeliveryVerdict({ conversationFile: '/x/conv.jsonl', copiesInConversation: 0, copiesElsewhere: 1, channel: 'wake' }).why, /0 time\(s\) in the resumed conversation/)
  assert.match(idleDeliveryVerdict({ conversationFile: '/x/conv.jsonl', copiesInConversation: 1, copiesElsewhere: 1, channel: 'wake' }).why, /another conversation/)
  assert.equal(idleDeliveryVerdict({ conversationFile: null, copiesInConversation: 0, copiesElsewhere: 1, channel: 'wake' }).inconclusive, true)
  assert.match(idleDeliveryVerdict({ conversationFile: '/x/conv.jsonl', copiesInConversation: 1, copiesElsewhere: 0, channel: 'typed' }).why, /typed/)
})

test('L1 W r3 (review r2 item 3): a renewal is an expired hold followed by the re-post; reconnect arrivals are not', async () => {
  const { renewalCycles } = await import('./delivery-soak-lib.mjs')
  const reg = '[wake] pty-1: poll registered (SessionStart/resume)'
  const held = '[wake] pty-1: poll held 230 s, answered again (SessionStart)'
  assert.equal(renewalCycles([held, reg, held, reg]), 2)
  assert.equal(renewalCycles([reg, reg, reg]), 0) // reconnects after request errors: the same body, no hold ran out
  assert.equal(renewalCycles([held, reg, reg, held]), 1) // the last hold has not re-posted yet
  assert.equal(renewalCycles([held, held, reg]), 1)
})

test('L1 W r3 (review r2 item 4): with R beside W, R\'s second account must be a temporary profile too', async () => {
  const { idleSleepProfilesRefusal } = await import('./delivery-soak.mjs')
  const tree = mkdtempSync(join(tmpdir(), 'hw-w3-tree-'))
  mkdirSync(join(tree, 'src', 'shared'), { recursive: true })
  writeFileSync(join(tree, 'src', 'shared', 'feature-flags.ts'), 'export const FEATURES = {\n  idleClockV2: true,\n}\n')
  const tmpProfile = mkdtempSync(join(tmpdir(), 'hw-w3-profile-'))
  const tmpProfile2 = mkdtempSync(join(tmpdir(), 'hw-w3-profile2-'))
  const home = '/Users/someone'
  const realpath = (p) => (p.startsWith(home) ? p : realpathSync(p))
  const o = { env: {}, home, realpath }
  try {
    assert.equal(idleSleepProfilesRefusal({ tree, accountConfigDir: tmpProfile }, ['W'], o), null)
    assert.match(idleSleepProfilesRefusal({ tree, accountConfigDir: tmpProfile, account2Dir: `${home}/.claude-accounts/acct_b` }, ['R', 'W'], o), /R's second account.*personal profile/)
    assert.match(idleSleepProfilesRefusal({ tree, accountConfigDir: tmpProfile }, ['R', 'W'], o), /second account folder resolved/)
    assert.equal(idleSleepProfilesRefusal({ tree, accountConfigDir: tmpProfile, account2Dir: tmpProfile2 }, ['R', 'W'], o), null)
    assert.match(idleSleepProfilesRefusal({ tree, accountConfigDir: `${home}/.claude-accounts/acct_a`, account2Dir: tmpProfile2 }, ['R', 'W'], o), /personal profile/)
  } finally {
    for (const d of [tree, tmpProfile, tmpProfile2]) rmSync(d, { recursive: true, force: true })
  }
})
