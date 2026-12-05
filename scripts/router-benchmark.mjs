// Run in the isolated candidate: node scripts/throughput-benchmark.mjs <baseline-root>
import { build } from 'esbuild'
import { createHash } from 'node:crypto'
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { tmpdir } from 'node:os'
import { performance } from 'node:perf_hooks'
const baseline = resolve(process.argv[2] ?? '../..')
const manifest = JSON.parse(await readFile('baseline.json', 'utf8'))
for (const name of ['src/main/services/agent-activity/parser.ts', 'src/main/services/agent-activity/phase.ts']) {
  const hash = createHash('sha256').update(await readFile(join(baseline, name))).digest('hex')
  if (hash !== manifest[name]) throw new Error('Baseline changed: ' + name)
}
const dir = await mkdtemp(join(tmpdir(), 'throughput-bench-'))
try {
  const modules = {}
  for (const [label, root] of [['baseline', baseline], ['candidate', process.cwd()]]) {
    const outfile = join(dir, label + '.mjs')
    await build({ entryPoints: [join(root, 'src/main/services/agent-activity/parser.ts')], bundle: true, platform: 'node', format: 'esm', outfile })
    modules[label] = (await import(outfile)).ActivityParser
  }
  const at = Date.now() - 120_000, now = Date.now()
  const lines = Array.from({ length: 20_000 }, (_, i) => JSON.stringify({ type: 'assistant', sessionId: 's', timestamp: new Date(at + i).toISOString(), message: { id: 'm' + i, usage: { input_tokens: 100, cache_read_input_tokens: 900, cache_creation_input_tokens: 20, output_tokens: i % 400 }, content: [{ type: 'text', text: 'synthetic benchmark only' }] } }))
  const timings = { baseline: [], candidate: [] }
  for (let round = 0; round < 9; round++) {
    for (const label of round % 2 ? ['candidate', 'baseline'] : ['baseline', 'candidate']) {
      const parser = new modules[label]('claude', 's'), start = performance.now()
      for (const line of lines) parser.ingest(line, now)
      const ms = performance.now() - start
      if (round > 1) timings[label].push(ms)
    }
  }
  const stats = values => { const a = [...values].sort((x, y) => x - y); return { medianMs: a[Math.floor(a.length / 2)], p95Ms: a[Math.ceil(a.length * .95) - 1], rounds: a } }
  const b = stats(timings.baseline), c = stats(timings.candidate)
  const out = { node: process.version, platform: process.platform, recordsPerRound: lines.length, baseline: b, candidate: c, medianAddedMicrosecondsPerRecord: (c.medianMs - b.medianMs) * 1000 / lines.length,
    scope: 'synthetic Claude JSON parse + existing activity/compaction + throughput; 2 warmup and 7 measured rounds; no provider process or request' }
  const historyFile = join(dir, 'history.mjs')
  await build({ entryPoints: [resolve('src/main/services/agent-activity/throughput-history.ts')], bundle: true, platform: 'node', format: 'esm', outfile: historyFile })
  const { ThroughputHistory } = await import(historyFile)
  const history = new ThroughputHistory(join(dir, 'aggregate.json'))
  const state = { watermark: now, total: null, lastEvidenceAt: now, buckets: Array.from({ length: 60 }, (_, i) => ({ minute: Math.floor(now / 60000) * 60000 - i * 60000, inputTokens: 1020, inputSamples: 5, inputAt: now, outputAt: now, outputTokens: 1000, usageSamples: 5, completedTurns: 1, durationSamples: 1, turnDurationMs: 2000, pairedSamples: 1, pairedOutputTokens: 1000, pairedElapsedMs: 2000 })) }
  state.claudeUsage = Array.from({ length: 64 }, (_, i) => [i.toString(16).padStart(64, '0'), 1000])
  state.inputUsage = state.claudeUsage
  const batchStart = performance.now()
  for (let i = 0; i < 128; i++) history.update(i % 2 ? 'claude' : 'codex', 'synthetic-' + i, state, now)
  history.instrument('claude', now, 64); history.instrument('codex', now, 64)
  const batchMs = performance.now() - batchStart
  const flushStart = performance.now(); await history.flush(now)
  out.persistence = { sessions: 128, minutesPerSession: 60, durableDedupeEntriesPerSession: 64, aggregateAndSnapshotMs: batchMs, flushMs: performance.now() - flushStart, bytes: (await readFile(join(dir, 'aggregate.json'))).byteLength }
  const unchangedStart = performance.now()
  for (let i = 0; i < 128; i++) history.update(i % 2 ? 'claude' : 'codex', 'synthetic-' + i, state, now)
  history.instrument('claude', now, 64); history.instrument('codex', now, 64); await history.flush(now + 1000)
  out.persistence.unchangedBatchMs = performance.now() - unchangedStart
  await writeFile('throughput-benchmark.json', JSON.stringify(out, null, 2) + '\n')
  console.log(JSON.stringify(out, null, 2))
} finally { await rm(dir, { recursive: true, force: true }) }
