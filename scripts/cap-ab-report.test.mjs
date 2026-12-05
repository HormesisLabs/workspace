import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { analyzeEvent, CORRECTION_RE, humanText, main, productive, readEvents, renderMarkdown, summarize, verdictAfter } from './cap-ab-report.mjs'

// 236: the A/B report. Synthetic transcripts in Claude Code's JSONL shape (compact_boundary + usage + tool_use).
const T = Date.parse('2026-09-27T10:00:00Z')
const iso = (ms) => new Date(ms).toISOString()
const read = (at, path) => ({ type: 'assistant', timestamp: iso(at), message: { content: [{ type: 'tool_use', name: 'Read', input: { file_path: path } }], usage: { input_tokens: 10, cache_creation_input_tokens: 1000, cache_read_input_tokens: 5000, output_tokens: 50 } } })
const say = (at, text) => ({ type: 'assistant', timestamp: iso(at), message: { content: [{ type: 'text', text }], usage: { input_tokens: 5, cache_creation_input_tokens: 100, cache_read_input_tokens: 5000, output_tokens: 20 } } })
const edit = (at) => ({ type: 'assistant', timestamp: iso(at), message: { content: [{ type: 'tool_use', name: 'Edit', input: { file_path: '/w/a.ts' } }], usage: { input_tokens: 1, cache_creation_input_tokens: 10, cache_read_input_tokens: 5000, output_tokens: 30 } } })
const human = (at, text) => ({ type: 'user', timestamp: iso(at), message: { role: 'user', content: text } })
const boundary = (at, pre, post) => ({ type: 'system', subtype: 'compact_boundary', timestamp: iso(at), compactMetadata: { trigger: 'manual', preTokens: pre, postTokens: post } })

function transcript(t0, { rereads = 0, questions = 0, corrections = 0 } = {}) {
  const e = [read(t0 - 3600_000, '/w/a.ts'), read(t0 - 3000_000, '/w/b.ts'), boundary(t0 + 20_000, 700_000, 40_000)]
  let t = t0 + 60_000
  for (let i = 0; i < rereads; i++) e.push(read(t += 10_000, i % 2 ? '/w/b.ts' : '/w/a.ts'))
  for (let i = 0; i < questions; i++) e.push(say(t += 10_000, 'Where is the brief for this lane? I lost track after the compaction.'))
  for (let i = 0; i < corrections; i++) e.push(human(t += 10_000, "No, that's not the file — use the one in tmp/next191."))
  e.push(read(t += 10_000, '/w/new.ts'), edit(t += 10_000))
  e.push(read(t0 + 2 * 3600_000, '/w/a.ts')) // outside the 60 min window
  return e
}

test('analyzeEvent: pre/post from the compact boundary, re-reads, questions, corrections, tokens to the first productive call', () => {
  const ev = { event: 'cap-event', eventId: 'p1-1', name: 'Norah Z. — Accounts', arm: 'compact', typedAt: T, contextBefore: 690_000, askedAt: null, noteAt: null, fallback: null }
  const r = analyzeEvent(ev, transcript(T, { rereads: 3, questions: 2, corrections: 1 }))
  assert.equal(r.compacted, true); assert.equal(r.trigger, 'manual')
  assert.equal(r.preTokens, 700_000); assert.equal(r.postTokens, 40_000)
  assert.equal(r.reReads, 3); assert.equal(r.reReadFiles, 2)
  assert.equal(r.questions, 2)
  assert.equal(r.corrections, 1)
  // 3 re-reads (1060 each) + 2 texts (125 each) + the new read (1060) + the edit (41), uncached input + output.
  assert.equal(r.tokensToProductive, 3 * 1060 + 2 * 125 + 1060 + 41)
  assert.equal(r.firstProductiveTool, 'Edit')
})

test('r2: one assistant message split over several rows (same message.id, same usage) is counted once', () => {
  // Claude Code writes one API message as one row per content block, each repeating the message's usage (Verifier F: 2–3× inflation).
  const u = { input_tokens: 10, cache_creation_input_tokens: 1000, cache_read_input_tokens: 5000, output_tokens: 50 }
  const row = (at, id, block) => ({ type: 'assistant', timestamp: iso(at), message: { id, content: [block], usage: u } })
  const e = [boundary(T + 1_000, 700_000, 40_000),
    row(T + 10_000, 'msg_1', { type: 'text', text: 'Reading the brief.' }),
    row(T + 10_001, 'msg_1', { type: 'tool_use', name: 'Read', input: { file_path: '/w/x.ts' } }),
    row(T + 20_000, 'msg_2', { type: 'text', text: 'Fixing it.' }),
    row(T + 20_001, 'msg_2', { type: 'tool_use', name: 'Edit', input: { file_path: '/w/x.ts' } })]
  const r = analyzeEvent({ typedAt: T, arm: 'compact' }, e)
  assert.equal(r.tokensToProductive, 2 * 1060) // two messages, not four rows
  assert.equal(r.tokensToProductiveTotal, 2 * 6060)
  assert.equal(r.firstProductiveTool, 'Edit')
})

test('r2: corrections are the human correcting the agent; a "don\'t" in a question, a pasted table or a relayed agent message is not one', () => {
  const notCorrections = [
    // Verifier F's five false positives on the smoke (verify/f236/SPOT.txt), in their shape.
    "So we don't have a problem right now, or do we?",
    'We need a list of invoices from suppliers that don\'t send them by email.',
    'What receivable are in the wrong lane?',
    '| Customer | Amount | Status |\n|---|---|---|\n| Acme | 1,200 | wrong lane |\n| Beta | 900 | open |',
    'It re-fetches upgrade_url instead of just using it — is this a problem?',
    // Relayed through queueInput: agents, not the human.
    "From Lena T.: don't ship r1, the CLAUDE.md hunk conflicts.",
    '[Lena T.] No, stop — wait for the verdict.',
    'Lena T. → Alex D.: no, use r2.',
  ]
  for (const t of notCorrections) {
    const h = humanText(human(T, t))
    assert.ok(h === null || !CORRECTION_RE.test(h), `counted as a correction: ${t}`)
  }
  // A relayed message whose body IS correction-shaped: only the relay rule keeps it out (it is an agent, not the human).
  for (const t of ["From Lena T.:\nDon't ship r1 until the verifier passes it.", '[Hana F.]\nStop. Revert that change to live.ts.']) {
    assert.ok(CORRECTION_RE.test(t.split('\n')[1]), `fixture must look like a correction: ${t}`)
    assert.equal(humanText(human(T, t)), null, `a relay counted as the human: ${t}`)
  }
  const corrections = [
    "No, that's not the file — use the one in tmp/next191.",
    'Stop. Revert that change to host.ts.',
    "Don't edit the release tree.",
    "That's wrong: the base is 233, not 232.",
    'You forgot the panel test.',
    'I said r2, not r1.',
  ]
  for (const t of corrections) assert.ok(CORRECTION_RE.test(humanText(human(T, t)) ?? ''), `missed: ${t}`)
})

test('no boundary: the typed time is the compaction point and pre falls back to the recorded context', () => {
  const r = analyzeEvent({ typedAt: T, contextBefore: 650_000, arm: 'handoff-compact', noteAt: T - 60_000, askedAt: T - 180_000, noteBytes: 700 }, [read(T - 10_000, '/w/a.ts'), read(T + 60_000, '/w/a.ts')])
  assert.equal(r.compacted, false); assert.equal(r.preTokens, 650_000); assert.equal(r.reReads, 1); assert.equal(r.handoffMs, 120_000); assert.equal(r.noteBytes, 700)
  assert.equal(r.tokensToProductive, null)
})

test('human text: tool results, harness lines and agent relays are not the human', () => {
  assert.equal(humanText(human(T, 'stop, wrong file')), 'stop, wrong file')
  assert.equal(humanText(human(T, '<system-reminder>x</system-reminder>')), null)
  assert.equal(humanText(human(T, 'Lena T. → Norah Z.: no, use r2')), null)
  assert.equal(humanText({ type: 'user', timestamp: iso(T), message: { content: [{ type: 'tool_result', content: 'no' }] } }), null)
  assert.equal(humanText({ type: 'user', isMeta: true, timestamp: iso(T), message: { content: 'no' } }), null)
})

test('productive: edits and writing Bash count; reads and questions do not', () => {
  assert.equal(productive({ type: 'tool_use', name: 'Write', input: {} }), true)
  assert.equal(productive({ type: 'tool_use', name: 'Bash', input: { command: 'npx vitest run x' } }), true)
  assert.equal(productive({ type: 'tool_use', name: 'Bash', input: { command: 'git status' } }), false)
  assert.equal(productive({ type: 'tool_use', name: 'Read', input: {} }), false)
})

test('verifier: the first VERDICT written after the compaction that names the agent or its lane', () => {
  const files = [
    { path: 'old', mtimeMs: T - 1, text: '| 236 | **FAIL** |' },
    { path: 'other', mtimeMs: T + 1, text: '| 235 | **PASS** |' },
    { path: 'mine', mtimeMs: T + 2, text: '| 236 hand-off | **FAIL** — x |' },
    { path: 'later', mtimeMs: T + 3, text: '| 236 | **PASS** |' },
  ]
  assert.deepEqual(verdictAfter(T, ['Norah Z.', '236'], files), { verdict: 'FAIL', file: 'mine' })
  assert.equal(verdictAfter(T, ['Nobody'], files), null)
})

test('readEvents keeps cap-event rows only and survives torn lines', () => {
  const txt = [JSON.stringify({ event: 'tick' }), '{"event":"cap-event", torn', JSON.stringify({ event: 'cap-event', eventId: 'a' }), JSON.stringify({ event: 'cap-event-post', eventId: 'a' })].join('\n')
  assert.deepEqual(readEvents(txt).map((e) => e.eventId), ['a'])
})

test('end to end on 20 events: per-arm table and one row per event', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cap-ab-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const verdicts = join(dir, 'tmp', 'next191', 'verify'); mkdirSync(verdicts, { recursive: true })
  const lines = []
  for (let i = 0; i < 20; i++) {
    const arm = i % 2 ? 'handoff-compact' : 'compact'
    const t0 = T + i * 3 * 3600_000
    const tp = join(dir, `conv${i}.jsonl`)
    writeFileSync(tp, transcript(t0, arm === 'compact' ? { rereads: 4, questions: 1, corrections: i % 4 === 0 ? 1 : 0 } : { rereads: 1 }).map((e) => JSON.stringify(e)).join('\n'))
    lines.push(JSON.stringify({ at: iso(t0), event: 'cap-event', eventId: `p${i}-${t0}`, paneId: `p${i}`, name: `Agent ${i}. — Worker`, arm, typedAt: t0, contextBefore: 700_000, transcriptPath: tp, projectPath: dir, lanes: [`236-${i}`], notePath: arm === 'compact' ? null : '/n.md', noteBytes: arm === 'compact' ? null : 800, askedAt: arm === 'compact' ? null : t0 - 120_000, noteAt: arm === 'compact' ? null : t0 - 30_000, fallback: i === 19 ? 'the note was not written or refreshed' : null }))
    if (i < 4) { const v = join(verdicts, `VERDICT-${i}.md`); writeFileSync(v, `| 236-${i} | **${i % 2 ? 'PASS' : 'FAIL'}** |`); utimesSync(v, (t0 + 600_000) / 1000, (t0 + 600_000) / 1000) }
    lines.push(JSON.stringify({ event: 'tick' }))
  }
  const tel = join(dir, 'context-caps.jsonl'); writeFileSync(tel, lines.join('\n'))
  const out = join(dir, 'report.md')
  const started = Date.now()
  assert.equal(await main(['--telemetry', tel, '--out', out]), 0)
  assert.ok(Date.now() - started < 5_000)
  const md = readFileSync(out, 'utf8')
  assert.match(md, /^# Context-cap A\/B/)
  assert.match(md, /\| compact \| 10 \| 10 \| 700k \| 40k \| 4\.0 \| 1\.0 \| 2\/2 \| 0\.5 \|/)
  assert.match(md, /\| handoff-compact \| 10 \| 10 \| 700k \| 40k \| 1\.0 \| 0\.0 \| 0\/2 \| 0\.0 \|.*\| 1 \|$/m)
  assert.equal(md.split('\n').filter((l) => /^\| 2026-/.test(l)).length, 20)
  assert.match(md, /the note was not written or refreshed/)
})

test('summarize/renderMarkdown: arms are intention-to-treat; a fallback stays in its arm and is counted', () => {
  const rows = [{ arm: 'handoff-compact', at: iso(T), name: 'A. — W', compacted: true, preTokens: 1, postTokens: 1, reReads: 0, reReadFiles: 0, questions: 0, corrections: 0, tokensToProductive: 5, firstProductiveTool: 'Edit', verifier: null, noteBytes: null, handoffMs: null, fallback: 'timeout' }]
  assert.equal(summarize(rows)[0].fallbacks, 1)
  assert.match(renderMarkdown(rows), /intention-to-treat/)
})
