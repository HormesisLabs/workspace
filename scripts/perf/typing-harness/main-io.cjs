/**
 * Main-process I/O loads for the typing-latency harness — the real modules,
 * bundled from a chosen source tree, driven on the cadence the renderer polls:
 *
 *   --work-rail N   Home's Work rail: every --rail-every ms (5 s), read the last
 *                   message of N handoff targets at once (agent-last-message).
 *                   Fixture transcripts are ~5 MB; half end behind a 1.5 MB tool
 *                   result (the 8 MB fallback window) and half keep growing.
 *   --pill N        The agents pill: every --pill-every ms (15 s), list running
 *                   agent processes (agent-adapters). ps is a fixture table of N
 *                   claude processes; every lsof is a REAL process spawn
 *                   (/bin/sh printing a fixture after 100 ms, like lsof's
 *                   latency), so spawn cost on main is real.
 *
 * Nothing here reads the live app's data or touches a real agent process.
 */
'use strict'
const { build } = require('esbuild')
const { join } = require('path')
const { mkdirSync, writeFileSync, appendFileSync } = require('fs')

const stubs = (bundleDir, { fakeProcs }) => ({
  name: 'harness-stubs',
  setup(b) {
    b.onResolve({ filter: /^(\.\.?\/)+logger$/ }, () => ({ path: join(bundleDir, 'logger-stub.js') }))
    b.onResolve({ filter: /^\.\/settings$/ }, () => ({ path: join(bundleDir, 'settings-stub.js') }))
    if (fakeProcs) b.onResolve({ filter: /^child_process$/ }, () => ({ path: join(bundleDir, 'child-process-stub.cjs') }))
  },
})

async function bundle({ root, modulesRoot, bundleDir, entry, out, fakeProcs = false }) {
  writeFileSync(join(bundleDir, 'logger-stub.js'), 'const noop = () => {}\nexport const getLogger = () => ({ info: noop, warn: noop, error: noop, debug: noop })\n')
  writeFileSync(join(bundleDir, 'settings-stub.js'), 'export const getPerformancePrefsSync = () => ({ liveAgentBudget: 60, idleSuspendMinutes: 30, scrollbackMB: 16 })\n')
  await build({
    entryPoints: [join(modulesRoot, entry)],
    outfile: join(bundleDir, out),
    bundle: true, platform: 'node', format: 'cjs', logLevel: 'error',
    external: ['electron', 'node:child_process'],
    nodePaths: [join(root, 'node_modules')],
    plugins: [stubs(bundleDir, { fakeProcs })],
  })
  return require(join(bundleDir, out))
}

const iso = (ms) => new Date(ms).toISOString()
const record = (o) => JSON.stringify(o)

function writeTranscript(path, { bulkyTail, seed }) {
  const rows = []
  const now = Date.now() - 3600_000
  let t = 0
  const filler = 'the agent read the file and ran the tests; output follows. '.repeat(60)
  while (rows.reduce((n, r) => n + r.length, 0) < 3.5 * 1024 * 1024) {
    t += 1000
    rows.push(record({ type: 'user', timestamp: iso(now + t), message: { role: 'user', content: `step ${t} ${seed}` } }))
    rows.push(record({ type: 'assistant', timestamp: iso(now + t + 1), message: { id: `m${t}`, role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'text', text: filler.slice(0, 900) }, { type: 'tool_use', id: `t${t}`, name: 'Bash', input: { command: 'npm test' } }] } }))
    rows.push(record({ type: 'user', timestamp: iso(now + t + 2), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `t${t}`, content: filler }] } }))
  }
  rows.push(record({ type: 'assistant', timestamp: iso(now + t + 3), message: { id: 'final', role: 'assistant', stop_reason: bulkyTail ? 'tool_use' : 'end_turn', content: [{ type: 'text', text: `DELIVERED: lane-${seed} report.patch` }] } }))
  if (bulkyTail) rows.push(record({ type: 'user', timestamp: iso(now + t + 4), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'big', content: 'x'.repeat(1.5 * 1024 * 1024) }] } }))
  writeFileSync(path, rows.join('\n') + '\n')
}

async function startWorkRail({ root, modulesRoot, bundleDir, targets, everyMs }) {
  const mod = await bundle({ root, modulesRoot, bundleDir, entry: 'src/main/services/agent-last-message.ts', out: 'agent-last-message.cjs' })
  const dir = join(bundleDir, 'rail')
  mkdirSync(dir, { recursive: true })
  const paths = []
  for (let i = 0; i < targets; i++) {
    const p = join(dir, `t${i}.jsonl`)
    writeTranscript(p, { bulkyTail: i % 2 === 0, seed: i })
    paths.push(p)
  }
  const durations = []
  let polling = false
  const poll = async () => {
    if (polling) return // like the rail: the next poll is scheduled after the last one resolves
    polling = true
    const t0 = Date.now()
    await Promise.all(paths.map((p, i) => mod.readAgentLastMessage({ paneKind: 'claude', claudeSessionId: `rail-${i}` }, 4000, { resolvePath: async () => p })))
    durations.push(Date.now() - t0)
    polling = false
  }
  // Half the targets are still working: their transcripts grow every second.
  const grow = setInterval(() => {
    for (let i = 1; i < paths.length; i += 2) {
      appendFileSync(paths[i], record({ type: 'assistant', timestamp: iso(Date.now()), message: { id: `g${Date.now()}`, role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'g', name: 'Read', input: { file_path: '/tmp/x' } }] } }) + '\n')
    }
  }, 1000)
  const timer = setInterval(() => void poll(), everyMs)
  void poll()
  return () => {
    clearInterval(timer)
    clearInterval(grow)
    return { targets, polls: durations.length, pollMs: durations }
  }
}

async function startPill({ root, modulesRoot, bundleDir, processes, everyMs }) {
  const dir = join(bundleDir, 'pill')
  const projects = join(dir, 'home', '.claude', 'projects', '-work-project')
  mkdirSync(projects, { recursive: true })
  const pids = Array.from({ length: processes }, (_, i) => 40000 + i)
  const ps = ['  PID  PPID COMMAND', ...pids.map((pid) => `${pid} 1 claude --resume 00000000-0000-4000-8000-${String(pid).padStart(12, '0')} --permission-mode auto`), '1 0 /sbin/launchd'].join('\n')
  for (const pid of pids) {
    const session = `00000000-0000-4000-8000-${String(pid).padStart(12, '0')}`
    const transcript = join(projects, `${session}.jsonl`)
    // A long first record ahead of the cwd, as real sessions have.
    writeFileSync(transcript, record({ type: 'summary', summary: 's'.repeat(30_000) }) + '\n' + record({ type: 'user', cwd: '/work/project', sessionId: session }) + '\n')
    writeFileSync(join(dir, `cwd-${pid}.txt`), `p${pid}\nfcwd\nn/work/project\n`)
    const fds = Array.from({ length: 60 }, (_, k) => `claude ${pid} me ${k}u REG 1,4 100 ${k} /work/project/src/file${k}.ts`)
    fds.push(`claude ${pid} me 61w REG 1,4 100 99 ${transcript}`)
    writeFileSync(join(dir, `fds-${pid}.txt`), ['COMMAND PID USER FD TYPE DEVICE SIZE/OFF NODE NAME', ...fds].join('\n') + '\n')
  }
  const stats = { spawns: 0 }
  writeFileSync(join(dir, 'ps.txt'), ps)
  writeFileSync(join(bundleDir, 'child-process-stub.cjs'), `
const real = require('node:child_process')
const util = require('util')
const stats = globalThis.__hwPillStats
function fake(cmd, args) {
  if (cmd === 'ps') return new Promise((resolve) => setImmediate(() => resolve({ stdout: require('fs').readFileSync(${JSON.stringify(join(dir, 'ps.txt'))}, 'utf8'), stderr: '' })))
  if (cmd === 'lsof') {
    const pid = args[args.indexOf('-p') + 1]
    const file = args.includes('cwd') ? 'cwd-' + pid + '.txt' : 'fds-' + pid + '.txt'
    stats.spawns++
    return new Promise((resolve, reject) => real.execFile('/bin/sh', ['-c', 'sleep 0.1; cat "$1"', 'sh', ${JSON.stringify(dir)} + '/' + file], { timeout: 5000 }, (err, stdout, stderr) => err ? reject(err) : resolve({ stdout, stderr })))
  }
  return Promise.reject(new Error('harness: unexpected ' + cmd))
}
function execFile(cmd, args, opts, cb) {
  if (typeof opts === 'function') { cb = opts; opts = {} }
  fake(cmd, args).then((r) => cb && cb(null, r.stdout, r.stderr), (e) => cb && cb(e))
}
execFile[util.promisify.custom] = (cmd, args) => fake(cmd, args)
module.exports = { ...real, execFile }
`)
  globalThis.__hwPillStats = stats
  const mod = await bundle({ root, modulesRoot, bundleDir, entry: 'src/main/services/agent-adapters/index.ts', out: 'agent-adapters.cjs', fakeProcs: true })
  const durations = []
  const poll = async () => {
    const t0 = Date.now()
    const list = await mod.listActiveAgentProcesses()
    durations.push({ ms: Date.now() - t0, n: list.length, sessions: list.filter((p) => p.sessionId).length })
  }
  const timer = setInterval(() => void poll(), everyMs)
  void poll()
  return () => {
    clearInterval(timer)
    return { processes, polls: durations.length, calls: durations, lsofSpawns: stats.spawns }
  }
}

module.exports = { startWorkRail, startPill }
