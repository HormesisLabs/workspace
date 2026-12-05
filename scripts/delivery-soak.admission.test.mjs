// 660: after L's simulated critical memory, the rig app's memory admission (642) queues agent-requested starts until its
// pressure read has been normal for 5 min. On release341 (19 Nov) N's pane, spawned 1 ms after L, was "queued for a slot"
// and the run ended in a rig error. The rig now answers normal after L's park and waits for the app's own gate to reopen
// before the next scenario. Proved here: the shim's two flags, and the wait.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { memoryShim } from './delivery-soak-lib.mjs'
import { awaitAgentAdmission } from './delivery-soak.mjs'

const tmp = (t, name) => { const d = realpathSync(mkdtempSync(join(tmpdir(), name))); t.after(() => rmSync(d, { recursive: true, force: true })); return d }
const ctxOf = (dir, replies) => {
  const calls = [], events = []
  const flag = join(dir, 'memory-normal')
  return { calls, events, flag, ctx: { rig: { limit: { memoryNormal: flag } }, ev: (what, data) => events.push({ what, ...data }),
    app: { api: async (m, path) => { calls.push(`${m} ${path}`); return { status: 200, json: replies.length > 1 ? replies.shift() : replies[0] } } } } }
}
const held = { admission: { agents: { open: false, holding: [{ signal: 'recovery-window', detail: 'recovering from critical memory pressure' }] } } }
const open = { admission: { agents: { open: true, holding: [] } } }

test('660: the app\'s sysctl answers normal while the normal flag is set, and critical wins while both are', async (t) => {
  const dir = tmp(t, 'soak-adm-')
  // The host itself reads warn (2), as this machine did all night on 19 Nov.
  writeFileSync(join(dir, 'real'), '#!/bin/sh\nif [ "$*" = "-n vm.swapusage" ]; then echo "total = 2048.00M  used = 10.00M  free = 2038.00M  (encrypted)"; exit 0; fi\necho "real $*"\nif [ "$3" = "kern.memorystatus_vm_pressure_level" ]; then echo 2; fi\n', { mode: 0o755 })
  const flag = join(dir, 'memory-red'), normalFlag = join(dir, 'memory-normal')
  writeFileSync(join(dir, 'sysctl'), memoryShim({ flag, normalFlag, real: join(dir, 'real') }), { mode: 0o755 })
  const run = (...a) => spawnSync(join(dir, 'sysctl'), a, { encoding: 'utf8', env: { PATH: '/usr/bin:/bin' } }).stdout
  const level = (text) => /^\s*([124])\s*$/m.exec(text)?.[1]
  const read = ['-n', 'vm.swapusage', 'kern.memorystatus_vm_pressure_level']
  assert.equal(level(run(...read)), '2', 'no flag: the host\'s own reading')
  writeFileSync(normalFlag, '')
  assert.equal(level(run(...read)), '1', 'after L: normal, so the recovery window can close on a host at warn')
  assert.match(run(...read), /total = 2048\.00M/, 'swap is still the real read')
  assert.equal(run('-n', 'kern.memorystatus_level').trim(), 'real -n kern.memorystatus_level', 'every other read is the real one')
  writeFileSync(flag, '')
  assert.equal(level(run(...read)), '4', 'the park step\'s critical wins')
  rmSync(flag); rmSync(normalFlag)
  assert.equal(level(run(...read)), '2')
})

test('660: no L before it (no normal flag): the next scenario asks nothing and waits for nothing', async (t) => {
  const w = ctxOf(tmp(t, 'soak-adm-'), [held])
  assert.equal(await awaitAgentAdmission(w.ctx, 'N', { ms: 50, pollMs: 5 }), null)
  assert.deepEqual(w.calls, [])
  assert.equal(await awaitAgentAdmission({ rig: { limit: null }, ev: () => {}, app: {} }, 'A'), null, 'a run without L or N has no limit rig')
})

test('660: after L the next scenario waits until the app says agent starts are open, then hands the read back to the host', async (t) => {
  const w = ctxOf(tmp(t, 'soak-adm-'), [held, held, open])
  writeFileSync(w.flag, '')
  const r = await awaitAgentAdmission(w.ctx, 'N', { ms: 2_000, pollMs: 5 })
  assert.ok(r && r.waitedSec >= 0)
  assert.equal(w.calls.length, 3, 'asked until open')
  assert.equal(w.calls[0], 'GET /api/heavy')
  assert.equal(existsSync(w.flag), false, 'the normal flag is gone: the host\'s own readings count again')
  assert.deepEqual(w.events.map((e) => e.what), ['agent-admission-open'])
})

test('660: starts still held at the deadline is a rig error that names the hold, and the flag stays', async (t) => {
  const w = ctxOf(tmp(t, 'soak-adm-'), [held])
  writeFileSync(w.flag, '')
  await assert.rejects(awaitAgentAdmission(w.ctx, 'N', { ms: 40, pollMs: 5 }), /scenario N: agent starts were still held .* after L's simulated critical memory \(recovery-window\)/)
  assert.equal(existsSync(w.flag), true)
})

test('660: a build without the admission gate (before 642) has nothing to wait for', async (t) => {
  const w = ctxOf(tmp(t, 'soak-adm-'), [{ agentSlots: {} }])
  writeFileSync(w.flag, '')
  assert.ok(await awaitAgentAdmission(w.ctx, 'N', { ms: 200, pollMs: 5 }))
  assert.equal(w.calls.length, 1)
  assert.equal(existsSync(w.flag), false)
})
