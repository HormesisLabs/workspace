/**
 * Journal cost at the cap, in plain Node: what one trim + compaction rewrite
 * costs the main thread, for any scrollback-journal.ts.
 *
 *   node scripts/perf/typing-harness/journal-bench.cjs <scrollback-journal.ts> [--panes 10] [--rounds 20]
 *
 * Seeds `panes` journals at the 16 MB cap with TUI-like text containing
 * non-Latin1 glyphs (so a string journal is two-byte, like production), warms
 * them, then per round pushes each pane just past cap + slack (one trim) and
 * flushes (one compaction rewrite per pane). Reports:
 *   - appendMs: synchronous time of the append that triggers the trim
 *   - flushBlockMaxMs: the longest the event loop was blocked during flushAll
 *     (monitorEventLoopDelay), i.e. the synchronous share of the rewrite
 *   - heapUsedMB / externalMB after the run
 */
'use strict'
const { buildSync } = require('esbuild')
const { mkdtempSync, writeFileSync, readFileSync, mkdirSync, rmSync } = require('fs')
const { tmpdir } = require('os')
const { join, resolve } = require('path')
const { monitorEventLoopDelay, performance } = require('perf_hooks')
const Module = require('module')

const argv = process.argv.slice(2)
const src = resolve(argv[0])
const opt = (n, d) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? Number(argv[i + 1]) : d }
const PANES = opt('panes', 10)
const ROUNDS = opt('rounds', 20)

const dir = mkdtempSync(join(tmpdir(), 'hw-journal-bench-'))
writeFileSync(join(dir, 'settings-stub.js'), 'export const getPerformancePrefsSync = () => ({ liveAgentBudget: 60, idleSuspendMinutes: 30, scrollbackMB: 16 })\n')
writeFileSync(join(dir, 'electron-stub.js'), `module.exports = { app: { getPath: () => ${JSON.stringify(join(dir, 'userData'))} } }\n`)
writeFileSync(join(dir, 'journal.ts'), readFileSync(src, 'utf8').replace("from './settings'", "from './settings-stub.js'"))
buildSync({ entryPoints: [join(dir, 'journal.ts')], outfile: join(dir, 'journal.cjs'), bundle: true, platform: 'node', format: 'cjs', logLevel: 'error', external: ['electron'] })
const origResolve = Module._resolveFilename
Module._resolveFilename = function (req, ...rest) {
  return req === 'electron' ? join(dir, 'electron-stub.js') : origResolve.call(this, req, ...rest)
}
const j = require(join(dir, 'journal.cjs'))

const CAP = 16 * 1024 * 1024
const SLACK = j.JOURNAL_SLACK
const line = '⏺ Read(src/main/services/scrollback-journal.ts) ╭─ 42 lines ─╮ the agent keeps working\r\n'
const text = (bytes) => line.repeat(Math.ceil(bytes / Buffer.byteLength(line)))

;(async () => {
  mkdirSync(join(dir, 'userData', 'scrollback'), { recursive: true })
  const seed = text(CAP)
  for (let p = 0; p < PANES; p++) writeFileSync(join(dir, 'userData', 'scrollback', `pane-${p}.log`), seed)
  for (let p = 0; p < PANES; p++) { j.appendScrollback(`pane-${p}`, 'warm\r\n'); await j.readScrollback(`pane-${p}`, 1) }
  await j.flushAll()

  const push = text(SLACK + 64 * 1024) // past cap + slack in one go: exactly one trim
  const appendMs = []
  const blockMax = []
  for (let r = 0; r < ROUNDS; r++) {
    for (let p = 0; p < PANES; p++) {
      const t0 = performance.now()
      j.appendScrollback(`pane-${p}`, push)
      appendMs.push(performance.now() - t0)
    }
    const h = monitorEventLoopDelay({ resolution: 1 })
    h.enable()
    await j.flushAll()
    await new Promise((r) => setTimeout(r, 5))
    h.disable()
    blockMax.push(h.max / 1e6)
  }
  const pct = (xs, q) => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(q * s.length))] }
  if (global.gc) global.gc()
  const m = process.memoryUsage()
  console.log(JSON.stringify({
    module: src, panes: PANES, rounds: ROUNDS,
    appendMs: { p50: +pct(appendMs, 0.5).toFixed(2), p95: +pct(appendMs, 0.95).toFixed(2), max: +Math.max(...appendMs).toFixed(2) },
    flushBlockMaxMs: { p50: +pct(blockMax, 0.5).toFixed(1), p95: +pct(blockMax, 0.95).toFixed(1), max: +Math.max(...blockMax).toFixed(1) },
    heapUsedMB: Math.round(m.heapUsed / 1048576), externalMB: Math.round(m.external / 1048576),
    replayOk: (await j.readScrollback('pane-0')).endsWith(line),
  }))
  rmSync(dir, { recursive: true, force: true })
  process.exit(0)
})()
