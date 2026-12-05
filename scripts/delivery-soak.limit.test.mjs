// 509 item 3 (FOLLOWUPS 26 Oct 10:20 + the agent (2)): the real-Claude delivery soak "failed" twice on 26 Oct (release323,
// 499 r3) because the launching account was at its weekly limit: every receiver's first output was Claude's synthetic
// "You've hit your weekly limit" stop, so A and G could not be exercised. Now (1) such a scenario reads "not exercised:
// account limit" (exit 3), never FAIL; (2) --account <id> points the rig's claude at a named account's folder (read from
// the profiles list; no credential is read or copied); (3) a --claude whose name is not `claude` runs through an alias
// named `claude`, because Workspace recognises the agent by that name.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readlinkSync, lstatSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import * as lib from './delivery-soak-lib.mjs'
import * as soak from './delivery-soak.mjs'

// the agent's evidence (release323-integrate/r2/soak-comparison/D-receiver-limit.json), trimmed to what is read.
const LIMIT = { type: 'assistant', timestamp: '2026-10-26T06:41:34.682Z', error: 'rate_limit', isApiErrorMessage: true,
  message: { model: '<synthetic>', role: 'assistant', content: [{ type: 'text', text: "You've hit your weekly limit · resets Oct 31 at 5am (Europe/Bucharest)" }] } }
const TALK = { type: 'assistant', timestamp: '2026-10-26T06:40:00.000Z', message: { role: 'assistant', content: [{ type: 'text', text: 'If we hit your usage limit or a rate limit, I will stop.' }] } }
const ACK = { type: 'assistant', timestamp: '2026-10-26T06:40:10.000Z', message: { role: 'assistant', content: [{ type: 'text', text: 'READY' }] } }

test('a usage/rate-limit stop is Claude\'s own synthetic entry; an assistant merely talking about limits is not', () => {
  assert.equal(typeof lib.limitStopOf, 'function')
  assert.match(lib.limitStopOf(LIMIT)?.text ?? '', /hit your weekly limit/)
  assert.equal(lib.limitStopOf(TALK), null)
  assert.equal(lib.limitStopOf({ ...ACK, isApiErrorMessage: true, error: 'invalid_request' }), null)
})

test('the receiver\'s first output since the scenario (or, with none, its last before) decides', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hw509-soak-'))
  try {
    const f = join(dir, 'r.jsonl')
    writeFileSync(f, [ACK, LIMIT].map((e) => JSON.stringify(e)).join('\n') + '\n')
    assert.ok(lib.accountLimitIn([f], Date.parse('2026-10-26T06:43:52Z')), 'limit before the scenario, nothing after')
    assert.ok(lib.accountLimitIn([f], Date.parse('2026-10-26T06:41:00Z')), 'limit is its first output since')
    writeFileSync(f, [LIMIT, ACK].map((e) => JSON.stringify({ ...e, timestamp: e === LIMIT ? '2026-10-26T06:00:00Z' : '2026-10-26T06:50:00Z' })).join('\n') + '\n')
    assert.equal(lib.accountLimitIn([f], Date.parse('2026-10-26T06:45:00Z')), null, 'it answered after: the limit has passed')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('a failed scenario on a limited receiver is "not exercised: account limit", the run exits 3 and the report says so', async () => {
  const fail = lib.verdict({ id: 'A', receipt: null, sentAt: 1000 })
  const r = await soak.runScenarioWithRetry({ ev: () => {} }, 'A', { run: async () => fail, wait: async () => {}, load: () => [1], limited: () => lib.limitStopOf(LIMIT) })
  assert.equal(r.pass, false)
  assert.equal(r.notExercised, 'account limit')
  assert.match(r.why, /^not exercised: account limit/)
  const pass = lib.verdict({ id: 'D', sentAt: 1000, receipt: { at: 1100, channel: 'hook-context' } })
  assert.equal(lib.exitCodeOf([r, pass]), 3)
  assert.equal(lib.exitCodeOf([r, fail]), 1, 'a real failure stays a failure')
  assert.equal(lib.exitCodeOf([pass]), 0)
  assert.equal(lib.exitCodeOf([]), 1)
  const md = lib.reportMarkdown({ results: [r, pass], meta: { date: 'd', startedAt: 'x', tree: '/t', model: 'haiku', scenarios: ['A', 'D'] } })
  assert.match(md, /## RESULT: NOT EXERCISED/)
  assert.match(md, /\| A \|.*\| NOT EXERCISED \|/)
  // A passing scenario is never rewritten, limit or not.
  const kept = await soak.runScenarioWithRetry({ ev: () => {} }, 'D', { run: async () => pass, wait: async () => {}, load: () => [1], limited: () => lib.limitStopOf(LIMIT) })
  assert.equal(kept.pass, true)
})

test('--account <id or label> resolves the account folder from the profiles list (no auth is read); unknown is refused', () => {
  assert.equal(soak.parseArgs(['--short', '--account', 'acct_unjb9hnr']).account, 'acct_unjb9hnr')
  const profiles = { version: 1, profiles: [
    { id: 'acct_default_claude', label: 'Default Claude', provider: 'claude', configDir: null },
    { id: 'acct_unjb9hnr', label: 'alexmo', provider: 'claude', configDir: '/Users/x/.claude-accounts/acct_unjb9hnr' },
    { id: 'acct_codexxxx', label: 'codex', provider: 'codex', configDir: '/Users/x/.codex-y' },
  ] }
  assert.deepEqual(lib.accountConfigDir(profiles, 'acct_unjb9hnr'), { id: 'acct_unjb9hnr', label: 'alexmo', configDir: '/Users/x/.claude-accounts/acct_unjb9hnr' })
  assert.deepEqual(lib.accountConfigDir(profiles, 'ALEXMO'), { id: 'acct_unjb9hnr', label: 'alexmo', configDir: '/Users/x/.claude-accounts/acct_unjb9hnr' })
  assert.deepEqual(lib.accountConfigDir(profiles, 'acct_default_claude'), { id: 'acct_default_claude', label: 'Default Claude', configDir: null })
  assert.throws(() => lib.accountConfigDir(profiles, 'acct_nope0000'), /no Claude account "acct_nope0000".*alexmo/)
  assert.throws(() => lib.accountConfigDir(profiles, 'acct_codexxxx'), /no Claude account/)
})

test('the rig runs the named account\'s claude, and a --claude not named `claude` through a `claude` alias', () => {
  const repo = mkdtempSync(join(tmpdir(), 'hw509-rig-'))
  try {
    const acct = join(repo, 'acct'); mkdirSync(acct)
    const rig = soak._makeRig(join(repo, 'run'), { claude: '/bin/echo', model: 'haiku', cwdRoot: join(repo, 'cwd'), accountConfigDir: acct })
    assert.equal(rig.configDir, acct)
    assert.ok(rig.realClaude.endsWith('/claude'), rig.realClaude)
    assert.ok(lstatSync(rig.realClaude).isSymbolicLink())
    assert.equal(readlinkSync(rig.realClaude), '/bin/echo')
    assert.equal(rig.account, 'acct_soakrigq')
    const wrapper = lib.claudeWrapper({ realClaude: rig.realClaude, settings: '/s.json', port: 1, configDir: acct })
    assert.match(wrapper, /exec 'claude' /)
    assert.match(wrapper, new RegExp(`export CLAUDE_CONFIG_DIR='${acct}'`))
  } finally { rmSync(repo, { recursive: true, force: true }) }
})
