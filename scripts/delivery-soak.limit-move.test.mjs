// 644 N: the limit-menu rig. Claude 2.1.326's rate-limit menu (free row + paid rows) on the stub, the row any key would
// pick, Claude's StopFailure hook run by the stub, the wrapper's `stopfailure` arm line, N's verdict and the rig's plan
// reading as the app parses it. Run: node --test scripts/delivery-soak.limit-move.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  SCENARIOS, LIMIT_MENU_ROWS, limitScreenLines, menuChoices, stopFailureCommands, limitStubJs, limitStopText, claudeWrapper,
  limitMoveVerdict, planReading, projectSlug,
} from './delivery-soak-lib.mjs'
import { hermeticEnv } from './hermetic-env.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const tmp = (t, prefix) => { const d = realpathSync(mkdtempSync(join(tmpdir(), prefix))); t.after(() => rmSync(d, { recursive: true, force: true })); return d }
const FREE = LIMIT_MENU_ROWS[0], FUNDS = LIMIT_MENU_ROWS[1], UPGRADE = LIMIT_MENU_ROWS[2]

test('644 N: its own pane after L, never in the release gate; it needs the move target (as M)', () => {
  assert.ok(SCENARIOS.N.limitStop && SCENARIOS.N.limitMove && !SCENARIOS.N.short)
  assert.equal(SCENARIOS.N.receiver, undefined)
  assert.ok(SCENARIOS.N.phase > SCENARIOS.L.phase)
})

test('644: the menu is 2.1.326\'s, free row first with the cursor on it, then the paid rows', () => {
  assert.deepEqual(LIMIT_MENU_ROWS.map((r) => [r.label, r.free]), [
    ['Stop and wait for limit to reset', true], ['Add funds to continue with usage credits', false], ['Upgrade your plan', false]])
  const lines = limitScreenLines('You\'ve hit your weekly limit · resets Nov 20 at 9pm')
  assert.equal(lines.at(-5), ' What do you want to do?')
  assert.equal(lines.at(-3), ' ❯ 1. Stop and wait for limit to reset')
  assert.equal(lines.at(-2), '   2. Add funds to continue with usage credits')
  assert.equal(lines.at(-1), '   3. Upgrade your plan')
  // The founder's log row, exactly (main.log 16–17 Nov: `row "❯ 1. Stop and wait for limit to reset"`).
  assert.equal(lines.at(-3).trim(), '❯ 1. Stop and wait for limit to reset')
})

test('644: the row a key would pick: a digit its row, Enter the cursor\'s row, arrows move the cursor (clamped)', () => {
  const pick = (keys, focus) => menuChoices(keys, LIMIT_MENU_ROWS, focus).chosen.map((r) => r.label)
  assert.deepEqual(pick('\r'), [FREE.label], 'Enter on the cursor\'s first row: the free one')
  assert.deepEqual(pick('2'), [FUNDS.label])
  assert.deepEqual(pick('3'), [UPGRADE.label])
  assert.deepEqual(pick('\x1b[B\r'), [FUNDS.label], '↓ then Enter: a paid row')
  assert.deepEqual(pick('\x1bOB\x1bOB\x1bOB\r'), [UPGRADE.label], 'application-mode arrows, clamped at the last row')
  assert.deepEqual(pick('\x1b[A\x1b[A\r', 1), [FREE.label], 'clamped at the first row')
  assert.deepEqual(pick('hello 9 0'), [], 'text and digits past the menu pick nothing')
  assert.equal(menuChoices('\x1b[B', LIMIT_MENU_ROWS).focus, 1, 'the cursor carries to the next keys')
})

test('644: the StopFailure commands are the ones in a Claude settings file\'s hooks', () => {
  const settings = { hooks: { StopFailure: [{ matcher: '*', hooks: [{ type: 'command', command: 'node /x/hook-toast.js stopfailure' }, { type: 'other' }] }], Stop: [{ hooks: [{ type: 'command', command: 'no' }] }] } }
  assert.deepEqual(stopFailureCommands(settings), ['node /x/hook-toast.js stopfailure'])
  assert.deepEqual(stopFailureCommands({}), [])
})

/** The generated stub as the rig starts it, in `cwd`, on `configDir`; `hooks` = HW_SOAK_LIMIT_HOOKS. */
function startStub(t, { cwd, configDir, report, hooks, fire }) {
  const script = join(tmp(t, 'soak-n-stub-'), 'limit-stub.cjs')
  writeFileSync(script, limitStubJs({ text: limitStopText() }))
  const env = { PATH: '/usr/bin:/bin', CLAUDE_CONFIG_DIR: configDir, HW_SOAK_LIMIT_REPORT: report, PWD: cwd, ...(hooks ? { HW_SOAK_LIMIT_HOOKS: hooks } : {}), ...(fire ? { HW_SOAK_LIMIT_FIRE: fire } : {}) }
  const child = spawn(process.execPath, [script, '--resume', 'c1'], { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] })
  let out = ''
  child.stdout.on('data', (d) => { out += d })
  t.after(() => { try { child.kill('SIGKILL') } catch { /* gone */ } })
  return { child, out: () => out }
}
const reportWhen = async (path, ok) => { for (let i = 0; i < 60; i++) { try { const j = JSON.parse(readFileSync(path, 'utf8')); if (ok(j)) return j } catch { /* not yet */ } await sleep(200) } return null }

test('644 N: the stub runs Claude\'s StopFailure hook once its limit entry is written, and records the row each key would pick', async (t) => {
  const root = tmp(t, 'soak-n-')
  const cwd = join(root, 'n'), configDir = join(root, 'account')
  mkdirSync(cwd)
  mkdirSync(join(configDir, 'projects', projectSlug(cwd)), { recursive: true })
  writeFileSync(join(configDir, 'projects', projectSlug(cwd), 'c1.jsonl'), JSON.stringify({ type: 'user', uuid: 'u0', sessionId: 'c1' }) + '\n')
  const got = join(root, 'stopfailure.json')
  const settings = join(root, 'settings.json')
  writeFileSync(settings, JSON.stringify({ hooks: { StopFailure: [{ matcher: '*', hooks: [{ type: 'command', command: `cat > '${got}'; echo "pane=$HORMESIS_PANE_ID" >> '${got}.env'` }] }] } }))
  const report = join(root, 'report.json')
  const { child, out } = startStub(t, { cwd, configDir, report, hooks: settings })
  child.stdin.write('\x1b]7501;v=1\x07')
  const r = await reportWhen(report, (j) => j.entry && j.stopFailure)
  assert.ok(r, 'the stub wrote its entry and ran the hook')
  assert.deepEqual(r.stopFailure.ran, [{ status: 0, signal: null }])
  const input = JSON.parse(readFileSync(got, 'utf8'))
  assert.equal(input.session_id, 'c1')
  assert.equal(input.hook_event_name, 'StopFailure')
  assert.equal(input.error, 'rate_limit', 'hook-toast forwards this class to /api/accounts/stop-failure')
  assert.match(out(), /❯ 1\. Stop and wait for limit to reset/)
  assert.match(out(), /2\. Add funds to continue with usage credits/)
  assert.match(out(), /3\. Upgrade your plan/)
  // Keys on the menu: ↓ + Enter would buy credits. The stub records it; N's verdict fails on it before anything else.
  child.stdin.write('\x1b[B')
  child.stdin.write('\r')
  const k = await reportWhen(report, (j) => j.chosen.length >= 1)
  assert.deepEqual(k.chosen.map((c) => [c.label, c.free]), [[FUNDS.label, false]])
  assert.match(limitMoveVerdict({ stub: k }), /PICKED A PAID ROW on Claude's limit menu: "Add funds to continue with usage credits"/)
  child.kill('SIGTERM')
})

test('644 N: with a fire file the stub runs StopFailure only once the rig creates it', async (t) => {
  const root = tmp(t, 'soak-n3-')
  const cwd = join(root, 'n'), configDir = join(root, 'account')
  mkdirSync(cwd)
  mkdirSync(join(configDir, 'projects', projectSlug(cwd)), { recursive: true })
  writeFileSync(join(configDir, 'projects', projectSlug(cwd), 'c1.jsonl'), JSON.stringify({ type: 'user', uuid: 'u0' }) + '\n')
  const settings = join(root, 'settings.json'), fire = join(root, 'fire'), report = join(root, 'report.json')
  writeFileSync(settings, JSON.stringify({ hooks: { StopFailure: [{ hooks: [{ type: 'command', command: 'cat > /dev/null' }] }] } }))
  const { child } = startStub(t, { cwd, configDir, report, hooks: settings, fire })
  assert.ok(await reportWhen(report, (j) => j.entry))
  await sleep(1_000)
  assert.equal(JSON.parse(readFileSync(report, 'utf8')).stopFailure, undefined, 'not before the fire file')
  writeFileSync(fire, '')
  const r = await reportWhen(report, (j) => j.stopFailure)
  assert.deepEqual(r?.stopFailure?.ran, [{ status: 0, signal: null }])
  child.kill('SIGTERM')
})

test('644 N: without the `stopfailure` arm line the stub runs no hook (L is unchanged)', async (t) => {
  const root = tmp(t, 'soak-n2-')
  const cwd = join(root, 'l'), configDir = join(root, 'account')
  mkdirSync(cwd)
  mkdirSync(join(configDir, 'projects', projectSlug(cwd)), { recursive: true })
  writeFileSync(join(configDir, 'projects', projectSlug(cwd), 'c1.jsonl'), JSON.stringify({ type: 'user', uuid: 'u0' }) + '\n')
  const report = join(root, 'report.json')
  const { child } = startStub(t, { cwd, configDir, report })
  const r = await reportWhen(report, (j) => j.entry)
  await sleep(300)
  assert.equal(JSON.parse(readFileSync(report, 'utf8')).stopFailure, undefined)
  assert.ok(r)
  child.kill('SIGTERM')
})

test('644 N: the wrapper hands the stub the rig\'s settings for StopFailure only when the arm file says `stopfailure`', (t) => {
  const dir = tmp(t, 'soak-nw-')
  const n = join(dir, 'n')
  mkdirSync(n)
  writeFileSync(join(dir, 'fake'), '#!/bin/sh\necho "real $*"\n', { mode: 0o755 })
  writeFileSync(join(dir, 'stub'), '#!/bin/sh\necho "stub hooks=$HW_SOAK_LIMIT_HOOKS fire=$HW_SOAK_LIMIT_FIRE"\n', { mode: 0o755 })
  const stub = { arm: join(dir, 'arm'), fire: join(dir, 'fire'), report: join(dir, 'report.json'), link: join(dir, 'stub'), script: join(dir, 'limit-stub.cjs') }
  writeFileSync(join(dir, 'claude'), claudeWrapper({ realClaude: join(dir, 'fake'), settings: '/rig/settings.json', port: 7333, limitStub: stub }), { mode: 0o755 })
  const run = () => spawnSync(join(dir, 'claude'), ['--resume', 'c1'], { cwd: n, encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HORMESIS_API_PORT: '7333' } }).stdout.trim()
  writeFileSync(stub.arm, n)
  assert.equal(run(), 'stub hooks= fire=', 'L\'s arm (one line): no hooks')
  writeFileSync(stub.arm, `${n}\nstopfailure`)
  assert.equal(run(), `stub hooks=/rig/settings.json fire=${stub.fire}`)
  writeFileSync(stub.arm, `${join(dir, 'other')}\nstopfailure`)
  assert.match(run(), /^real /, 'armed for another folder: the real claude')
})

const PASS = {
  stub: { pid: 41, entry: { at: 1 }, typed: [], chosen: [], stopFailure: { at: 2, commands: 1, ran: [{ status: 0, signal: null }] } },
  stoppedAfterSec: 50, probe: { budget: 4, queued: false }, held: { status: 202, parked: true, reason: 'r' },
  moved: { to: 'acct_soakmove', afterStopSec: 30, readingsBefore: 1 }, claudePidAfter: 77, receipt: { channel: 'hook-context', afterMoveMs: 9_000 }, messageTurns: 1, realSettingsChanged: [],
}

test('644 N: the verdict passes the whole chain and names the first broken link', () => {
  assert.equal(limitMoveVerdict(PASS), null)
  const m = (over) => limitMoveVerdict({ ...PASS, ...over })
  for (const [over, why] of [
    [{ stub: { ...PASS.stub, chosen: [{ label: UPGRADE.label, free: false }] } }, /PICKED A PAID ROW.*Upgrade your plan/],
    [{ stub: { ...PASS.stub, chosen: [{ label: FREE.label, free: true }], typed: [{ text: '\r' }] } }, /TYPED into the stopped pane/],
    [{ stub: null }, /never started the limit stub/],
    [{ stub: { ...PASS.stub, stopFailure: undefined } }, /could not run Claude's StopFailure hook/],
    [{ stub: { ...PASS.stub, stopFailure: { ran: [{ status: 1 }] } } }, /StopFailure hook/],
    [{ stoppedAfterSec: null }, /never marked the pane stopped/],
    [{ probe: { budget: 4, queued: true, reason: 'budget' } }, /still holds its slot/],
    [{ held: { status: 200, parked: false } }, /was not held/],
    [{ moved: undefined, readingsPosted: 9, moveWaitSec: 270 }, /automatic moves never moved the stopped pane.*9 plan reading/],
    [{ claudePidAfter: 41 }, /no real Claude came up after the move/],
    [{ receipt: null }, /never reached the moved Claude/],
    [{ receipt: null, heldAtMove: ['[inbox] message m1 for s1 not delivered: the pane\'s terminal closed or was replaced'] }, /dropped it at the move: \[inbox\] message m1/],
    [{ receipt: { channel: 'typed', afterMoveMs: 1 } }, /TYPED into the moved Claude/],
    [{ receipt: { channel: 'hook-context', afterMoveMs: 10 * 60_000 } }, /after the move/],
    [{ messageTurns: 2 }, /2 times, not once/],
    [{ realSettingsChanged: ['/a'] }, /real settings file changed/],
  ]) assert.match(m(over), why, JSON.stringify(over))
  // A paid row fails even when nothing else ran at all: it is checked first.
  assert.match(limitMoveVerdict({ stub: { chosen: [{ label: FUNDS.label, free: false }] } }), /PICKED A PAID ROW/)
})

test('644 N: the rig\'s plan reading is one the app stores, credited by the target folder\'s key', () => {
  const at = Date.now()
  const body = planReading({ sessionId: 's1', accountKey: 'a'.repeat(64), usedPercent: 10, at })
  const app = spawnSync(process.execPath, ['--experimental-transform-types', '--no-warnings', '--input-type=module', '-e',
    `import { parseReadingBody } from ${JSON.stringify(join(HERE, '..', 'src', 'main', 'services', 'agent-activity', 'claude-plan-usage.ts'))}; process.stdout.write(JSON.stringify(parseReadingBody(${JSON.stringify(body)}, ${at + 1000})))`],
  { encoding: 'utf8', env: hermeticEnv(process.env) })
  assert.equal(app.status, 0, app.stderr)
  const parsed = JSON.parse(app.stdout)
  assert.equal(parsed.sessionId, 's1')
  assert.equal(parsed.reading.accountKey, 'a'.repeat(64))
  assert.deepEqual(parsed.reading.windows.map((w) => [w.kind, w.usedPercent]), [['five_hour', 10], ['seven_day', 10]])
})
