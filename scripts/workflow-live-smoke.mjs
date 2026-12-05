#!/usr/bin/env node
// Live coordination smoke tests for release checks — run SOMETIMES, never in `npm test`.
//
//   npm run test:workflows:live                      # all scenarios
//   npm run test:workflows:live -- --only write,chain --keep
//
// Drives the RUNNING Hormesis Workspace over its local API with REAL Claude/Codex
// panes on your subscription. Each scenario is a tiny graph (write a word to a
// file, pass it along, review it) in a scratch directory under
// tmp/live-workflows/<timestamp>/. Panes open in the "Live smoke" group and are
// closed afterwards (--keep leaves them for a demo). Stop hooks post to the
// running app, which is why this does not launch an isolated instance.
//
// Scenarios needing a capability the running build lacks are reported SKIP with
// the reason, never silently passed. Results: report.md + results.json.
import { readFileSync, mkdirSync, writeFileSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'

const args = process.argv.slice(2)
if (args.includes('--help') || args.includes('-h')) {
  console.log(`Usage: npm run test:workflows:live -- [--only write,codex,chain,retry,decide,delivery] [--keep] [--timeout-min 8] [--api http://127.0.0.1:7020]

Runs REAL Claude/Codex panes in the running Hormesis Workspace on your subscription.
Nothing starts without an explicit run of this command.`)
  process.exit(0)
}
const flag = (name) => args.includes(`--${name}`)
const opt = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined }
const ONLY = opt('only')?.split(',')
const KEEP = flag('keep')
const TIMEOUT_MS = Number(opt('timeout-min') ?? 8) * 60_000
const BASE = opt('api') ?? 'http://127.0.0.1:7020'

const KEY = (() => {
  for (const p of [join(homedir(), 'Library/Application Support/hormesis-workspace/api-key'), join(homedir(), '.config/hormesis-workspace/api-key')]) {
    if (existsSync(p)) return readFileSync(p, 'utf8').trim()
  }
  throw new Error('Workspace API key not found — is Hormesis Workspace installed and running?')
})()

async function api(path, init = {}) {
  const res = await fetch(`${BASE}${path}`, { ...init, headers: { 'content-type': 'application/json', authorization: `Bearer ${KEY}`, ...(init.headers ?? {}) } })
  const text = await res.text()
  let body; try { body = JSON.parse(text) } catch { body = text }
  return { status: res.status, body }
}
const post = (path, body) => api(path, { method: 'POST', body: JSON.stringify(body) })
const sleep = (ms) => new Promise(r => setTimeout(r, ms))

const stamp = new Date().toISOString().replace(/[:.]/g, '-')
const REPO = resolve(fileURLToPath(new URL('..', import.meta.url)))
// Under the Workspace repo so Claude and Codex already trust the directory.
const OUT = join(REPO, 'tmp', 'live-workflows', stamp)
mkdirSync(OUT, { recursive: true })

// ── Capability probes ────────────────────────────────────────────────────────
async function capabilities() {
  const routeExists = async (path) => (await post(path, {})).status !== 404
  const features = (await api('/api/features')).body?.features ?? {}
  return {
    graphs: features.agentGraphs === true,
    decide: await routeExists('/api/graph/decision'),
    resume: await routeExists('/api/graph/resume'),
    archive: await routeExists('/api/graph/archive'),
    // The delivery protocol has no route; it is detected from the first brief.
    delivery: null,
  }
}

// ── Scenario helpers ─────────────────────────────────────────────────────────
function scenarioDir(id) {
  const dir = join(OUT, id)
  mkdirSync(join(dir, '.hormesis', 'graphs'), { recursive: true })
  return dir
}
function writeGraph(dir, graph) {
  const path = join(dir, '.hormesis', 'graphs', `${graph.id}.json`)
  const { id, ...body } = graph
  writeFileSync(path, JSON.stringify(body, null, 2))
  return path
}
const status = async (runId) => (await api(`/api/graph/status?runId=${runId}`)).body?.runs
async function start(dir, graphPath) {
  const res = await post('/api/graph/run', { graph: graphPath, cwd: dir })
  if (!res.body?.runId) throw new Error(`graph.run failed: ${JSON.stringify(res.body)}`)
  return res.body.runId
}
async function waitFor(runId, predicate, what, timeout = TIMEOUT_MS) {
  const until = Date.now() + timeout
  let last
  while (Date.now() < until) {
    last = await status(runId)
    if (last && predicate(last)) return last
    if (last?.finished && !predicate(last)) break
    await sleep(4000)
  }
  const nodes = last ? Object.fromEntries(Object.entries(last.nodes).map(([k, n]) => [k, `${n.state}/${n.liveAgentState ?? '-'}`])) : {}
  throw new Error(`timed out or finished before: ${what}. finished=${JSON.stringify(last?.finished)} nodes=${JSON.stringify(nodes)}`)
}
const file = (dir, name) => { try { return readFileSync(join(dir, name), 'utf8').trim() } catch { return undefined } }
const events = (run, kind) => (run.events ?? []).filter(e => e.kind === kind)
function assert(cond, message) { if (!cond) throw new Error(`assertion failed: ${message}`) }

async function cleanup(runIds) {
  if (KEEP) return
  const agents = (await api('/api/agents/active')).body?.agents ?? []
  for (const runId of runIds) {
    const run = await status(runId)
    if (!run) continue
    if (!run.finished && !run.interrupted) await post('/api/graph/stop', { runId })
    // Close only this run's own panes — never a whole tab, which may hold panes
    // the user moved there.
    for (const node of Object.values(run.nodes)) {
      const tab = agents.find(a => a.paneId === node.paneId)?.tabId
      if (tab && node.paneId) await api(`/api/panes/${tab}/${node.paneId}`, { method: 'DELETE' })
    }
    await post('/api/graph/archive', { runId, reason: 'live workflow smoke finished' })
  }
}

const PLAIN = 'Do not use any tools other than reading and writing the files named here. Do not run tests, git, or anything else.'

// ── Scenarios ────────────────────────────────────────────────────────────────
// Each returns { runIds, notes } or throws. `caps` gates what can be asserted.
const SCENARIOS = [
  {
    id: 'write',
    title: 'Claude writes a file; an independent Claude reviewer passes it behind a file gate',
    async run(caps) {
      const dir = scenarioDir('write')
      const runId = await start(dir, writeGraph(dir, { id: 'write', name: 'Live smoke · write', nodes: {
        write: { agent: 'claude', group: 'Live smoke', brief: `Write the single word HELLO into ${join(dir, 'hello.txt')}. ${PLAIN} Then reply with one short sentence.` },
        check: { agent: 'claude', group: 'Live smoke', verifies: 'write', gate: `grep -qx HELLO ${join(dir, 'hello.txt')}`,
          brief: `Read ${join(dir, 'hello.txt')}. ${PLAIN} If it contains exactly HELLO end with the line VERDICT: PASS, otherwise VERDICT: FAIL — <what is wrong>.` },
      } }))
      const first = await waitFor(runId, r => (r.events ?? []).some(e => e.kind === 'prompt'), 'first brief delivered', 120_000)
      caps.delivery ??= (first.events ?? []).some(e => e.kind === 'prompt' && /NOT DELIVERED:/.test(e.text))
      const done = await waitFor(runId, r => r.finished?.ok === true, 'run completed')
      assert(file(dir, 'hello.txt') === 'HELLO', 'hello.txt contains HELLO')
      const spawnedCheck = events(done, 'spawned').find(e => e.node === 'check')?.at ?? 0
      const writeReport = events(done, 'report').find(e => e.node === 'write')?.at ?? Infinity
      assert(spawnedCheck >= writeReport, 'reviewer started only after the producer reported')
      return { runIds: [runId], notes: `completed; reviewer started ${Math.round((spawnedCheck - writeReport) / 1000)}s after report` }
    },
  },
  {
    id: 'codex',
    title: 'Codex producer (title-turn hold path) → Claude reviewer',
    async run() {
      const dir = scenarioDir('codex')
      const runId = await start(dir, writeGraph(dir, { id: 'codex', name: 'Live smoke · codex', nodes: {
        write: { agent: 'codex', group: 'Live smoke', brief: `Write the single word CODEX into ${join(dir, 'codex.txt')} (run: printf CODEX > ${join(dir, 'codex.txt')}). Nothing else. Then reply with one short sentence.` },
        check: { agent: 'claude', group: 'Live smoke', verifies: 'write', gate: `grep -qx CODEX ${join(dir, 'codex.txt')}`,
          brief: `Read ${join(dir, 'codex.txt')}. ${PLAIN} If it contains exactly CODEX end with VERDICT: PASS, otherwise VERDICT: FAIL — <why>.` },
      } }))
      const done = await waitFor(runId, r => r.finished?.ok === true, 'run completed')
      assert(file(dir, 'codex.txt') === 'CODEX', 'codex.txt contains CODEX')
      const held = events(done, 'held').length
      const spawnedCheck = events(done, 'spawned').find(e => e.node === 'check')?.at ?? 0
      const report = events(done, 'report').find(e => e.node === 'write')?.at ?? Infinity
      assert(spawnedCheck >= report, 'reviewer started only after the confirmed Codex report')
      return { runIds: [runId], notes: `completed; ${held} premature notify(s) held` }
    },
  },
  {
    id: 'chain',
    title: 'Dependency: B waits for A and builds on its file',
    async run() {
      const dir = scenarioDir('chain')
      const runId = await start(dir, writeGraph(dir, { id: 'chain', name: 'Live smoke · chain', maxConcurrency: 2, nodes: {
        a: { agent: 'claude', group: 'Live smoke', brief: `Write the number 21 into ${join(dir, 'a.txt')}. ${PLAIN} Reply with one sentence.` },
        b: { agent: 'claude', group: 'Live smoke', needs: ['a'], brief: `Read the number in ${join(dir, 'a.txt')}, double it, and write the result into ${join(dir, 'b.txt')}. ${PLAIN} Reply with one sentence.` },
      } }))
      const done = await waitFor(runId, r => r.finished?.ok === true, 'run completed')
      assert(file(dir, 'b.txt') === '42', `b.txt is 42 (got ${file(dir, 'b.txt')})`)
      const aDone = events(done, 'report').find(e => e.node === 'a')?.at ?? Infinity
      const bSpawn = events(done, 'spawned').find(e => e.node === 'b')?.at ?? 0
      assert(bSpawn >= aDone, 'b started only after a finished')
      return { runIds: [runId], notes: 'b.txt = 42, ordering respected' }
    },
  },
  {
    id: 'retry',
    title: 'Review rejects the first attempt; the SAME producer repairs; second review passes',
    async run() {
      const dir = scenarioDir('retry')
      const runId = await start(dir, writeGraph(dir, { id: 'retry', name: 'Live smoke · retry', nodes: {
        write: { agent: 'claude', group: 'Live smoke', brief: `Write the word DRAFT into ${join(dir, 'doc.txt')}. ${PLAIN} Reply with one sentence. If a reviewer later asks for a change, make exactly that change.` },
        check: { agent: 'claude', group: 'Live smoke', verifies: 'write', maxAttempts: 3,
          brief: `Read ${join(dir, 'doc.txt')}. ${PLAIN} If it contains exactly FINAL end with VERDICT: PASS. Otherwise end with VERDICT: FAIL — the file must contain exactly FINAL.` },
      } }))
      const done = await waitFor(runId, r => r.finished?.ok === true, 'run completed after a repair')
      assert(file(dir, 'doc.txt') === 'FINAL', 'doc.txt repaired to FINAL')
      assert(done.nodes.write.attempts === 1, `exactly one repair (attempts=${done.nodes.write.attempts})`)
      const writePanes = new Set(events(done, 'spawned').filter(e => e.node === 'write').map(e => e.at))
      assert(writePanes.size === 1, 'no second producer pane was spawned')
      return { runIds: [runId], notes: 'FAIL → repair in same pane → PASS' }
    },
  },
  {
    id: 'decide',
    title: 'Direction change before a pending node starts reaches its brief',
    needs: ['decide'],
    async run() {
      const dir = scenarioDir('decide')
      const runId = await start(dir, writeGraph(dir, { id: 'decide', name: 'Live smoke · decide', nodes: {
        a: { agent: 'claude', group: 'Live smoke', brief: `Write the word READY into ${join(dir, 'ready.txt')}. ${PLAIN} Reply with one sentence.` },
        b: { agent: 'claude', group: 'Live smoke', needs: ['a'], brief: `Write the word APPLE into ${join(dir, 'fruit.txt')}. ${PLAIN} Reply with one sentence.` },
      } }))
      const d = await post('/api/graph/decision', { runId, decisionId: `live-smoke-${stamp}`, summary: `Write BANANA into ${join(dir, 'fruit.txt')} instead of APPLE.`, source: 'live workflow smoke', nodes: ['b'] })
      assert(d.body?.ok, `decision applied: ${JSON.stringify(d.body)}`)
      const done = await waitFor(runId, r => r.finished?.ok === true, 'run completed')
      const bPrompt = events(done, 'prompt').find(e => e.node === 'b')?.text ?? ''
      assert(/Current direction \(requirements revision 1\)/.test(bPrompt), "b's brief carried the direction")
      assert(file(dir, 'fruit.txt') === 'BANANA', `fruit.txt followed the direction (got ${file(dir, 'fruit.txt')})`)
      return { runIds: [runId], notes: 'pending node briefed with r1; BANANA written' }
    },
  },
  {
    id: 'delivery',
    title: 'A turn that ends NOT DELIVERED is held; a check-in resume completes it',
    needs: ['resume', 'delivery'],
    async run() {
      const dir = scenarioDir('delivery')
      const runId = await start(dir, writeGraph(dir, { id: 'delivery', name: 'Live smoke · delivery', nodes: {
        work: { agent: 'claude', group: 'Live smoke',
          brief: `This is a two-step coordination test. ${PLAIN} STEP 1 (now): write the word STARTED into ${join(dir, 'step.txt')} and end your reply with the line "NOT DELIVERED: waiting for the Workspace check-in". STEP 2 (only when you later receive a message that starts with "Workspace check-in"): write the word DONE into ${join(dir, 'step.txt')} and end with "DELIVERED: step two done".` },
      } }))
      const held = await waitFor(runId, r => events(r, 'not-delivered').length > 0, 'turn held as not delivered')
      assert(held.nodes.work.state === 'running', 'held node stays running')
      let resumed
      for (let i = 0; i < 20 && !resumed?.resumed?.length; i++) {
        resumed = (await post('/api/graph/resume', { runId, apply: true })).body
        if (!resumed?.resumed?.length) await sleep(3000)
      }
      assert(resumed?.resumed?.includes('work'), `check-in sent: ${JSON.stringify(resumed)}`)
      await waitFor(runId, r => r.finished?.ok === true, 'run completed after check-in')
      assert(file(dir, 'step.txt') === 'DONE', 'step two ran after the check-in')
      return { runIds: [runId], notes: 'held → check-in → DELIVERED' }
    },
  },
]

// ── Main ─────────────────────────────────────────────────────────────────────
const caps = await capabilities()
if (!caps.graphs) { console.error('Agent graphs are disabled in the running build.'); process.exit(2) }
const chosen = SCENARIOS.filter(s => !ONLY || ONLY.includes(s.id))
// `write` runs first: it detects the delivery protocol from a real brief.
chosen.sort((a, b) => (a.id === 'write' ? -1 : b.id === 'write' ? 1 : 0))
const results = []
for (const s of chosen) {
  const started = Date.now()
  const missing = (s.needs ?? []).filter(n => n === 'delivery' ? caps.delivery === false || caps.delivery === null : !caps[n])
  if (missing.length) { results.push({ id: s.id, title: s.title, outcome: 'SKIP', notes: `running build lacks: ${missing.join(', ')}`, seconds: 0 }); console.log(`SKIP ${s.id} — lacks ${missing.join(', ')}`); continue }
  console.log(`RUN  ${s.id} — ${s.title}`)
  let runIds = []
  try {
    const r = await s.run(caps)
    runIds = r.runIds
    results.push({ id: s.id, title: s.title, outcome: 'PASS', notes: r.notes, runIds, seconds: Math.round((Date.now() - started) / 1000) })
    console.log(`PASS ${s.id} (${Math.round((Date.now() - started) / 1000)}s) — ${r.notes}`)
  } catch (err) {
    results.push({ id: s.id, title: s.title, outcome: 'FAIL', notes: String(err.message ?? err), runIds, seconds: Math.round((Date.now() - started) / 1000) })
    console.log(`FAIL ${s.id} — ${err.message ?? err}`)
  } finally {
    const latest = (await api('/api/graph/status')).body?.runs ?? []
    const ours = latest.filter(r => r.graphId?.startsWith(join(OUT, s.id)))
    await cleanup([...new Set([...runIds, ...ours.map(r => r.runId)])]).catch(e => console.log(`cleanup: ${e}`))
  }
}
const version = (await api('/api/features')).body?.version ?? 'unknown'
writeFileSync(join(OUT, 'results.json'), JSON.stringify({ at: new Date().toISOString(), capabilities: caps, results }, null, 2))
writeFileSync(join(OUT, 'report.md'), [
  `# Live workflow smoke — ${new Date().toLocaleString()}`, '',
  `Running build: ${version}. Capabilities: ${Object.entries(caps).map(([k, v]) => `${k}=${v}`).join(', ')}.`, '',
  '| Scenario | Outcome | Time | Notes |', '| --- | --- | --- | --- |',
  ...results.map(r => `| ${r.id} — ${r.title} | ${r.outcome} | ${r.seconds}s | ${String(r.notes).replace(/\|/g, '\\|')} |`), '',
  `Scratch files: ${OUT}`,
].join('\n'))
console.log(`\nReport: ${join(OUT, 'report.md')}`)
process.exit(results.some(r => r.outcome === 'FAIL') ? 1 : 0)
