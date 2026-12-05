// 578 M: what the soak's account move checks, against a fake app. The move itself drives a real app and a real Claude
// (scripts/delivery-soak.mjs); a rig run takes a HEAVY ticket, so its checks are proved here first.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _moveAccount } from './delivery-soak.mjs'
import { MOVE_TARGET_ACCOUNT_ID, MOVE_TARGET_FOREIGN_RULE } from './delivery-soak-lib.mjs'

const REPAIRED = { permissions: { allow: [MOVE_TARGET_FOREIGN_RULE] }, hooks: { SessionStart: [{ hooks: [{ command: 'node "/rig/hook-toast.js" poll # hormesis-workspace-toast' }] }] } }

function world(t, { reply = { ok: true, toId: MOVE_TARGET_ACCOUNT_ID, copied: 2 }, settings = REPAIRED, status = 200, onMove, pidAfter = 200, refusal, asleep = false } = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'soak-move-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const target = join(dir, 'target')
  const account = join(dir, 'account')
  mkdirSync(target)
  mkdirSync(account)
  writeFileSync(join(account, 'settings.json'), '{}')
  const rig = { configDir: account, moveTarget: { id: MOVE_TARGET_ACCOUNT_ID, dir: target } }
  const log = []
  const events = []
  let idles = 0
  // 324: what the fake app was asked, in order (a move on a pane still asleep would be a rig bug).
  const calls = []
  let sleeping = asleep
  const app = {
    row: async (pane) => ({ paneId: pane.paneId, archived: sleeping, state: sleeping ? 'asleep' : 'idle' }),
    wakePane: async (pane) => { calls.push('wake'); sleeping = false; return { ...pane, sessionId: 'woken', claudePid: undefined } },
    waitIdle: async (pane, why, ms, { notPid } = {}) => {
      if (sleeping) throw new Error(`the ${pane.name} pane never went idle ${why} (state asleep)`)
      calls.push(`idle:${why}:${notPid === undefined ? '-' : notPid}`)
      pane.claudePid = ++idles === 1 ? 100 : pidAfter
    },
    logTail: () => [...log],
    reattach: async (pane) => ({ ...pane, sessionId: 'after', claudePid: undefined }),
    moveAccount: async (pane, id) => {
      calls.push(`move:${pane.sessionId}`)
      assert.equal(id, MOVE_TARGET_ACCOUNT_ID)
      writeFileSync(join(target, 'settings.json'), JSON.stringify(settings))
      onMove?.(rig)
      if (refusal) log.push(refusal)
      return { status, json: reply }
    },
  }
  return { ctx: { app, rig, ev: (what, data) => events.push({ what, ...data }), meta: { notes: [] } }, events, calls }
}

const pane = () => ({ name: 'r2', paneId: 'p', sessionId: 'before' })
const listening = () => '00:03'
const opts = { pollsOf: listening, pollWaitMs: 200 }

test('578 M: a clean move hands back the resumed pane, and the report says the login did not change', async (t) => {
  const { ctx } = world(t)
  const r = await _moveAccount(ctx, 'M', pane(), opts)
  assert.equal(r.why, undefined)
  assert.equal(r.pane.sessionId, 'after')
  assert.deepEqual(r.facts, { pidBefore: 100, wokeBeforeMove: false, copied: 2, realSettingsChanged: [], targetRepaired: true, foreignRuleKept: true, pidAfter: 200, pollsAfterMove: '00:03', censusRefusals: 0 })
  assert.match(ctx.meta.notes[0], /login does not change/)
})

// 324 (8 Nov): the first full run with M last found r2 asleep (restored archived by F's relaunch, then unused through
// J and K): M waited 120 s for an idle that could not come and ended as a rig error. M wakes it first, as F does.
test('324 M: a receiver left asleep by an earlier relaunch is woken, then idle as a NEW Claude, before the move', async (t) => {
  const { ctx, events, calls } = world(t, { asleep: true })
  const r = await _moveAccount(ctx, 'M', pane(), opts)
  assert.equal(r.why, undefined)
  assert.deepEqual(calls, ['wake', 'idle:after the wake, before the move:null', 'move:woken', 'idle:after the move (resumed):100'])
  assert.equal(r.facts.wokeBeforeMove, true)
  assert.equal(r.facts.pidBefore, 100)
  assert.ok(events.some((e) => e.what === 'woke-before-move' && e.receiver === 'r2'))
})

test('324 M: an awake receiver is never woken; it waits for idle as before', async (t) => {
  const { ctx, calls } = world(t)
  await _moveAccount(ctx, 'M', pane(), opts)
  assert.deepEqual(calls.slice(0, 2), ['idle:before the move:-', 'move:before'])
})

test('578 M: the census refusal fails it, with the line that names the clause', async (t) => {
  const line = '[wake] p: Claude pid 200 is not what the process census showed (live read: pid 200 started 5000 ms from the earlier read): not this pane\'s'
  const { ctx } = world(t, { refusal: line })
  const r = await _moveAccount(ctx, 'M', pane(), opts)
  assert.match(r.why, /refused the moved Claude's hook.*started 5000 ms/)
  assert.equal(r.facts.censusRefusals, 1)
})

test('578 M: a resumed Claude with no poll is deaf, and fails it', async (t) => {
  const { ctx } = world(t)
  const r = await _moveAccount(ctx, 'M', pane(), { pollsOf: () => 'none', pollWaitMs: 200 })
  assert.match(r.why, /no wake poll listening/)
})

test('578 M: a real settings file that changes during the move fails it first', async (t) => {
  const { ctx } = world(t, { onMove: (rig) => writeFileSync(join(rig.configDir, 'settings.json'), '{"hooks":{"rig":true}}') })
  const r = await _moveAccount(ctx, 'M', pane(), opts)
  assert.match(r.why, /real settings file changed/)
  assert.deepEqual(r.facts.realSettingsChanged, [join(ctx.rig.configDir, 'settings.json')])
})

test('578 M: a refused move fails it, and says why', async (t) => {
  const { ctx } = world(t, { reply: { ok: false, error: 'not moved: the agent is working' } })
  const r = await _moveAccount(ctx, 'M', pane(), opts)
  assert.match(r.why, /the move failed: 200 .*not moved: the agent is working/)
})

test('578 M: a move that copied nothing fails it', async (t) => {
  const { ctx } = world(t, { reply: { ok: true, copied: 0 } })
  assert.match((await _moveAccount(ctx, 'M', pane(), opts)).why, /copied no conversation/)
})

test('578 M: a target left without the wake poll fails it', async (t) => {
  const { ctx } = world(t, { settings: { permissions: { allow: [MOVE_TARGET_FOREIGN_RULE] }, hooks: {} } })
  assert.match((await _moveAccount(ctx, 'M', pane(), opts)).why, /without the wake poll/)
})

test('578 M: a repair that loses the folder\'s own rule fails it', async (t) => {
  const { ctx } = world(t, { settings: { ...REPAIRED, permissions: { allow: [] } } })
  assert.match((await _moveAccount(ctx, 'M', pane(), opts)).why, /lost the folder's own permission rule/)
})

test('578 M: the same Claude process after the move fails it: nothing was restarted', async (t) => {
  const { ctx } = world(t, { pidAfter: 100 })
  assert.match((await _moveAccount(ctx, 'M', pane(), opts)).why, /no new Claude process/)
})
