#!/usr/bin/env node
/**
 * 236 · the A/B of the context-cap action: plain `/compact` vs hand-off-then-compact.
 *
 * Reads the context-caps telemetry (`cap-event` rows the host writes when it types a compaction) and, for each
 * event, the agent's transcript for the window after the compaction. Reports per arm, then one row per event:
 *   - re-reads: files read again after the compaction that were already read before it;
 *   - questions: the agent asking its lead or the human where it was ("what was I", "where is", a path/brief again);
 *   - verifier: PASS / FAIL of the first VERDICT* written after the compaction that names the agent or its lane;
 *   - corrections: human messages in the window that correct the agent;
 *   - tokens to the first productive tool call (an edit/write, or a Bash command that is not read-only);
 *   - fallbacks: the hand-off step timed out and plain compaction ran instead.
 * Every number is a heuristic over transcript text; the rules are the regexes below, named so a reader can check them.
 *
 * Usage: node scripts/cap-ab-report.mjs [--telemetry <context-caps.jsonl>] [--verdicts <dir>]… [--window-min 60] [--out <file.md>]
 */
import { createReadStream, existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

export const QUESTION_RE = /\b(what was I|where was I|where (?:is|are|was|were|did|do) (?:the|my|I|we|it)|which (?:file|brief|lane|path|patch|report|branch)|remind me|(?:can|could) you (?:re-?)?send|what(?:'s| is) the (?:path|brief|lane|patch|report)|lost (?:track|context))\b/i
/**
 * A correction addresses the agent's last action (r2: a word list matched "don't"/"wrong"/"instead" anywhere, 5 of 5 false positives
 * on the smoke): the message opens with no/stop/wait/wrong; or a sentence opens with a prohibition on an action ("Don't edit …");
 * or it says the agent is wrong, forgot, or did not do what was said; or it asks to revert/undo that.
 */
export const CORRECTION_RE = /^\s*(?:no|nope|stop|wait|wrong)\b[\s,.!:;—-]|(?:^|[.!?\n]\s*)(?:don'?t|do not|never|stop)\s+(?:\w+ing\b|do|touch|change|edit|use|run|delete|remove|ship|push|commit|write|create|add|merge|rotate|compact)\b|\b(?:that'?s|this is|it'?s|you'?re)\s+(?:wrong|not (?:right|correct|what I (?:asked|meant|wanted)))|\byou (?:forgot|missed|broke|ignored|skipped)\b|\bI (?:said|told you|asked (?:you )?(?:to|for))\b|\b(?:revert|undo|roll back) (?:that|this|it|the)\b/i
/** Bash commands that only read: they do not count as the first productive call. */
export const READONLY_BASH_RE = /^\s*(?:cat|less|head|tail|sed -n|grep|rg|ls|find|wc|stat|file|du|df|pwd|echo|printf|which|type|git (?:status|diff|log|show|branch|rev-parse)|shasum|sha256sum|jq|python3 -c ['"]import json)/
const WRITE_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])
const READ_TOOLS = new Set(['Read', 'NotebookRead'])
const ASK_TOOLS = /queueInput|AskUserQuestion|tasks_escalate|SendMessage/

const ms = (v) => typeof v === 'number' ? v : typeof v === 'string' ? Date.parse(v) : NaN
export const personOf = (name) => String(name ?? '').split(' — ')[0].trim()

/** File paths a tool call reads, or [] (Read tools, and `cat|head|tail|sed -n <abs path>` in Bash). */
export function readsOf(block) {
  if (block?.type !== 'tool_use') return []
  const input = block.input ?? {}
  if (READ_TOOLS.has(block.name)) return [input.file_path ?? input.notebook_path].filter(Boolean)
  if (block.name === 'Bash' && typeof input.command === 'string' && /^\s*(?:cat|head|tail|sed -n)\b/.test(input.command)) {
    return [...input.command.matchAll(/(?:^|\s)(\/[^\s'";|&<>]+)/g)].map((m) => m[1])
  }
  return []
}

/** Is this tool call productive work (not a read, not a question)? */
export function productive(block) {
  if (block?.type !== 'tool_use') return false
  if (WRITE_TOOLS.has(block.name)) return true
  if (block.name === 'Bash') return typeof block.input?.command === 'string' && !READONLY_BASH_RE.test(block.input.command)
  return false
}

const blocksOf = (e) => Array.isArray(e?.message?.content) ? e.message.content : []
const textOf = (e) => typeof e?.message?.content === 'string' ? e.message.content : blocksOf(e).filter((b) => b.type === 'text').map((b) => b.text).join('\n')

/** Text typed into the pane by an agent or the harness through queueInput, not by the human: "A → B: …", "From A: …", "[A] …". */
export const RELAY_RE = /^(?:\S[^\n]{0,80}?(?:→|->)\s*\S[^\n]{0,60}?:|From\s+[^:\n]{1,80}:|\[[^\]\n]{1,60}\])/

/** A message a human typed: a user entry with text, not a tool result, not harness-injected, not relayed by an agent. */
export function humanText(e) {
  if (e?.type !== 'user' || e.isMeta || e.isCompactSummary) return null
  if (blocksOf(e).some((b) => b.type === 'tool_result')) return null
  const t = textOf(e).trim()
  if (!t || t.startsWith('<') || RELAY_RE.test(t)) return null
  return t
}

/**
 * One event against its transcript entries (parsed JSONL objects, in order).
 * The compaction point is the first `compact_boundary` at or after the moment the command was typed (−5 s for clock skew);
 * without one, the typed time.
 */
export function analyzeEvent(event, entries, { windowMin = 60 } = {}) {
  const typedAt = ms(event.typedAt ?? event.at)
  const boundary = entries.find((e) => e.type === 'system' && e.subtype === 'compact_boundary' && ms(e.timestamp) >= typedAt - 5_000)
  const t0 = boundary ? ms(boundary.timestamp) : typedAt
  const t1 = t0 + windowMin * 60_000
  const before = new Set()
  const row = {
    eventId: event.eventId ?? `${event.paneId}-${typedAt}`, name: event.name ?? '', arm: event.arm ?? 'compact',
    at: new Date(t0).toISOString(), compacted: !!boundary, trigger: boundary?.compactMetadata?.trigger ?? null,
    preTokens: boundary?.compactMetadata?.preTokens ?? event.contextBefore ?? null, postTokens: boundary?.compactMetadata?.postTokens ?? null,
    noteBytes: event.noteBytes ?? null, handoffMs: Number.isFinite(ms(event.noteAt)) && Number.isFinite(ms(event.askedAt)) ? ms(event.noteAt) - ms(event.askedAt) : null,
    fallback: event.fallback ?? null,
    reReads: 0, reReadFiles: 0, questions: 0, corrections: 0, tokensToProductive: null, tokensToProductiveTotal: null, firstProductiveTool: null,
    verifier: null, verdictFile: null,
  }
  const reRead = new Set()
  let uncached = 0, total = 0, found = false
  // One API message is written as one row per content block, each repeating its usage: count usage once per message.id (r2).
  const counted = new Set()
  for (const e of entries) {
    const t = ms(e.timestamp)
    if (!Number.isFinite(t)) continue
    if (t < t0) { for (const b of blocksOf(e)) for (const p of readsOf(b)) before.add(p); continue }
    if (t > t1) break
    if (e === boundary) continue
    if (e.type === 'assistant') {
      const id = e.message?.id
      const u = id && counted.has(id) ? null : e.message?.usage
      if (id) counted.add(id)
      if (u && !found) {
        uncached += (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.output_tokens ?? 0)
        total += (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.output_tokens ?? 0)
      }
      if (row.postTokens === null && u) row.postTokens = (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0)
      for (const b of blocksOf(e)) {
        for (const p of readsOf(b)) if (before.has(p)) { row.reReads++; reRead.add(p) }
        if (b.type === 'text' && QUESTION_RE.test(b.text) && b.text.includes('?')) row.questions++
        if (b.type === 'tool_use' && ASK_TOOLS.test(b.name)) {
          const q = JSON.stringify(b.input ?? {})
          if (QUESTION_RE.test(q)) row.questions++
        }
        if (!found && productive(b)) { found = true; row.tokensToProductive = uncached; row.tokensToProductiveTotal = total; row.firstProductiveTool = b.name }
      }
    } else {
      const h = humanText(e)
      if (h && CORRECTION_RE.test(h)) row.corrections++
    }
  }
  row.reReadFiles = reRead.size
  return row
}

/** The first VERDICT* file written after `t0` that names the agent (person) or one of its lanes: FAIL / PASS / unknown. */
export function verdictAfter(t0, needles, files) {
  const hits = files.filter((f) => f.mtimeMs >= t0).sort((a, b) => a.mtimeMs - b.mtimeMs)
  const ns = needles.filter(Boolean)
  for (const f of hits) {
    const lines = f.text.split('\n').filter((l) => ns.some((n) => l.includes(n)))
    if (!lines.length) continue
    const fail = lines.some((l) => /\bFAIL\b/.test(l)), pass = lines.some((l) => /\bPASS\b/.test(l))
    return { verdict: fail ? 'FAIL' : pass ? 'PASS' : 'unknown', file: f.path }
  }
  return null
}

const median = (xs) => { const v = xs.filter((x) => x !== null && Number.isFinite(x)).sort((a, b) => a - b); if (!v.length) return null; const m = Math.floor(v.length / 2); return v.length % 2 ? v[m] : Math.round((v[m - 1] + v[m]) / 2) }
const mean = (xs) => { const v = xs.filter((x) => x !== null && Number.isFinite(x)); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null }
const k = (n) => n === null || n === undefined ? '—' : n >= 999_500 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(Math.round(n))
const f1 = (n) => n === null ? '—' : n.toFixed(1)

export function summarize(rows) {
  const arms = [...new Set(rows.map((r) => r.arm))].sort()
  return arms.map((arm) => {
    const rs = rows.filter((r) => r.arm === arm)
    const judged = rs.filter((r) => r.verifier === 'PASS' || r.verifier === 'FAIL')
    return {
      arm, events: rs.length, compacted: rs.filter((r) => r.compacted).length,
      preMedian: median(rs.map((r) => r.preTokens)), postMedian: median(rs.map((r) => r.postTokens)),
      reReadsMean: mean(rs.map((r) => r.reReads)), questionsMean: mean(rs.map((r) => r.questions)), correctionsMean: mean(rs.map((r) => r.corrections)),
      verifierFail: judged.filter((r) => r.verifier === 'FAIL').length, verifierJudged: judged.length,
      tokensToProductiveMedian: median(rs.map((r) => r.tokensToProductive)), noProductive: rs.filter((r) => r.tokensToProductive === null).length,
      fallbacks: rs.filter((r) => r.fallback).length,
    }
  })
}

export function renderMarkdown(rows, { windowMin = 60, sources = [] } = {}) {
  const s = summarize(rows)
  const out = [
    `# Context-cap A/B — plain compact vs hand-off-then-compact`, '',
    `${rows.length} event${rows.length === 1 ? '' : 's'}; window ${windowMin} min after each compaction. Heuristics: see the regexes in scripts/cap-ab-report.mjs. Arms are intention-to-treat: a hand-off that timed out and fell back to plain compaction stays in its arm and is counted under fallbacks.`, '',
    '| Arm | Events | Compacted | Pre (median) | Post (median) | Re-reads (mean) | Questions (mean) | Verifier FAIL | Corrections (mean) | Tokens to 1st productive call (median, uncached+out) | No productive call | Fallbacks |',
    '|---|---|---|---|---|---|---|---|---|---|---|---|',
    ...s.map((a) => `| ${a.arm} | ${a.events} | ${a.compacted} | ${k(a.preMedian)} | ${k(a.postMedian)} | ${f1(a.reReadsMean)} | ${f1(a.questionsMean)} | ${a.verifierFail}/${a.verifierJudged} | ${f1(a.correctionsMean)} | ${k(a.tokensToProductiveMedian)} | ${a.noProductive} | ${a.fallbacks} |`),
    '', '## Events', '',
    '| At | Agent | Arm | Pre → post | Note | Hand-off took | Re-reads (files) | Questions | Verifier | Corrections | Tokens to productive (first tool) | Fallback |',
    '|---|---|---|---|---|---|---|---|---|---|---|---|',
    ...rows.map((r) => `| ${r.at.slice(0, 16).replace('T', ' ')} | ${personOf(r.name)} | ${r.arm} | ${k(r.preTokens)} → ${k(r.postTokens)}${r.compacted ? '' : ' (no boundary)'} | ${r.noteBytes === null ? '—' : `${r.noteBytes} B`} | ${r.handoffMs === null ? '—' : `${Math.round(r.handoffMs / 1000)} s`} | ${r.reReads} (${r.reReadFiles}) | ${r.questions} | ${r.verifier ?? '—'} | ${r.corrections} | ${k(r.tokensToProductive)}${r.firstProductiveTool ? ` (${r.firstProductiveTool})` : ''} | ${r.fallback ?? ''} |`),
  ]
  if (sources.length) out.push('', `Sources: ${sources.join('; ')}`)
  return `${out.join('\n')}\n`
}

// ── I/O ─────────────────────────────────────────────────────────────────────

/** `cap-event` rows from the telemetry file (one per compaction typed by the workspace). */
export function readEvents(text) {
  const out = []
  for (const l of text.split('\n')) {
    if (!l.includes('"cap-event"')) continue
    try { const e = JSON.parse(l); if (e.event === 'cap-event') out.push(e) } catch { /* torn line */ }
  }
  return out
}

async function readJsonl(path) {
  const out = []
  const rl = createInterface({ input: createReadStream(path), crlfDelay: Infinity })
  for await (const l of rl) { if (!l) continue; try { out.push(JSON.parse(l)) } catch { /* torn line */ } }
  return out
}

function claudeProjectRoots() {
  const roots = [join(homedir(), '.claude', 'projects')]
  const accts = join(homedir(), '.claude-accounts')
  if (existsSync(accts)) for (const a of readdirSync(accts)) roots.push(join(accts, a, 'projects'))
  return roots.filter((r) => existsSync(r))
}

export function findTranscript(event, roots = claudeProjectRoots()) {
  if (event.transcriptPath && existsSync(event.transcriptPath)) return event.transcriptPath
  if (!event.conversationId) return null
  for (const r of roots) for (const d of readdirSync(r)) { const p = join(r, d, `${event.conversationId}.jsonl`); if (existsSync(p)) return p }
  return null
}

function verdictFiles(dirs) {
  const out = []
  const walk = (d, depth) => {
    if (depth > 5) return
    let names = []
    try { names = readdirSync(d) } catch { return }
    for (const n of names) {
      const p = join(d, n)
      let st
      try { st = statSync(p) } catch { continue }
      if (st.isDirectory()) { if (n !== 'node_modules' && !n.startsWith('.')) walk(p, depth + 1) }
      else if (/^VERDICT/i.test(n)) { try { out.push({ path: p, mtimeMs: st.mtimeMs, text: readFileSync(p, 'utf8') }) } catch { /* unreadable */ } }
    }
  }
  for (const d of dirs) walk(d, 0)
  return out
}

function args(argv) {
  const a = { telemetry: join(homedir(), 'Library', 'Application Support', 'hormesis-workspace', 'telemetry', 'context-caps.jsonl'), verdicts: [], windowMin: 60, out: null }
  for (let i = 0; i < argv.length; i++) {
    const v = argv[i + 1]
    if (argv[i] === '--telemetry') { a.telemetry = v; i++ }
    else if (argv[i] === '--verdicts') { a.verdicts.push(v); i++ }
    else if (argv[i] === '--window-min') { a.windowMin = Number(v); i++ }
    else if (argv[i] === '--out') { a.out = v; i++ }
  }
  return a
}

export async function main(argv = process.argv.slice(2)) {
  const a = args(argv)
  if (!existsSync(a.telemetry)) { console.error(`no telemetry at ${a.telemetry}`); return 2 }
  const events = readEvents(readFileSync(a.telemetry, 'utf8'))
  const cache = new Map()
  const rows = []
  const verdictDirs = a.verdicts.length ? a.verdicts : [...new Set(events.map((e) => e.projectPath && join(e.projectPath, 'tmp')).filter(Boolean))]
  const vfiles = verdictFiles(verdictDirs)
  for (const e of events) {
    const path = findTranscript(e)
    if (!path) { rows.push({ ...analyzeEvent(e, [], { windowMin: a.windowMin }), verifier: 'no transcript' }); continue }
    if (!cache.has(path)) cache.set(path, await readJsonl(path))
    const row = analyzeEvent(e, cache.get(path), { windowMin: a.windowMin })
    const v = verdictAfter(Date.parse(row.at), [personOf(e.name), ...(e.lanes ?? [])], vfiles)
    rows.push({ ...row, verifier: v?.verdict ?? null, verdictFile: v?.file ?? null })
  }
  const md = renderMarkdown(rows, { windowMin: a.windowMin, sources: [a.telemetry, `${cache.size} transcript(s)`, `${vfiles.length} VERDICT file(s) under ${verdictDirs.join(', ') || '—'}`] })
  if (a.out) writeFileSync(a.out, md); else process.stdout.write(md)
  return 0
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main().then((c) => { process.exitCode = c })
