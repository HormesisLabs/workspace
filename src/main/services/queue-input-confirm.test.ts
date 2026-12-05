import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, writeFileSync, appendFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const resolved: { path: string | null; projectDirs: string[] } = { path: null, projectDirs: [] }
vi.mock('./conversation-tail', () => ({
  resolveConversationPath: vi.fn(async () => resolved.path),
  claudeProjectDirsForCwd: vi.fn(() => resolved.projectDirs),
}))

import {
  matchSubmittedPrompt,
  parkedResponse,
  normalizePromptText,
  watchForLateReceipt,
  promptTextsFromTranscriptLine,
  queueInputOutcome,
  watchClaudeTranscript,
} from './queue-input-confirm'

// The incident brief's shape (WS-023): the transcript recorded only its tail.
const INCIDENT_TAIL = ', ending with VERDICT: PASS or VERDICT: FAIL plus the required fixes.'
const INCIDENT = `Re-review request from Orchestrator. I repaired every "Required before founder.134" item (FAIL) — see \`docs/reviews/0914/x.md\`; falseHoldsOnFinished went 8→0. Write your verdict to docs/reviews/0914/orchestrator-graph-fixes-rereview.md${INCIDENT_TAIL}`

const userLine = (content: unknown, extra: Record<string, unknown> = {}): string =>
  JSON.stringify({ type: 'user', message: { role: 'user', content }, ...extra })
const enqueueLine = (content: string): string =>
  JSON.stringify({ type: 'queue-operation', operation: 'enqueue', content })
const queuedCommandLine = (prompt: string): string =>
  JSON.stringify({ type: 'attachment', attachment: { type: 'queued_command', prompt } })

describe('promptTextsFromTranscriptLine', () => {
  it('reads an idle submit, a mid-turn enqueue and its queued_command attachment', () => {
    expect(promptTextsFromTranscriptLine(userLine('hello'))).toEqual(['hello'])
    expect(promptTextsFromTranscriptLine(userLine([{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }]))).toEqual(['ab'])
    expect(promptTextsFromTranscriptLine(enqueueLine('queued'))).toEqual(['queued'])
    expect(promptTextsFromTranscriptLine(queuedCommandLine('queued'))).toEqual(['queued'])
  })

  it('ignores tool results, meta entries, dequeues, assistant turns and junk', () => {
    expect(promptTextsFromTranscriptLine(userLine([{ type: 'tool_result', content: 'x' }]))).toEqual([])
    expect(promptTextsFromTranscriptLine(userLine('caveat', { isMeta: true }))).toEqual([])
    expect(promptTextsFromTranscriptLine(JSON.stringify({ type: 'queue-operation', operation: 'remove', content: 'x' }))).toEqual([])
    expect(promptTextsFromTranscriptLine(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'x' }] } }))).toEqual([])
    expect(promptTextsFromTranscriptLine('{"type":"user","mess')).toEqual([])
    expect(promptTextsFromTranscriptLine('')).toEqual([])
  })
})

describe('matchSubmittedPrompt', () => {
  it('confirms an exact receipt, including Claude\'s CRLF and tab rewrites', () => {
    expect(matchSubmittedPrompt([INCIDENT], INCIDENT)).toEqual({ status: 'confirmed', receivedChars: INCIDENT.length })
    expect(matchSubmittedPrompt(['a\n    b'], 'a\r\n\tb\n')).toMatchObject({ status: 'confirmed' })
    expect(normalizePromptText(' x\r\ny\t ')).toBe('x\ny')
  })

  it('flags the incident: only the final clause arrived', () => {
    expect(matchSubmittedPrompt([INCIDENT_TAIL], INCIDENT)).toEqual({
      status: 'mismatch',
      receivedChars: INCIDENT_TAIL.length,
      sentChars: INCIDENT.length,
    })
  })

  it('flags a receipt that still carries an unexpanded paste placeholder', () => {
    expect(matchSubmittedPrompt(['[Pasted text #1 +14 lines], ending'], INCIDENT)).toMatchObject({ status: 'mismatch' })
  })

  it('does not blame a short unrelated reply that happens to occur inside the brief', () => {
    expect(matchSubmittedPrompt(['FAIL'], INCIDENT)).toBeNull()
    expect(matchSubmittedPrompt(['something else entirely, typed by the human'], INCIDENT)).toBeNull()
  })

  it('an exact receipt wins over an earlier fragment', () => {
    expect(matchSubmittedPrompt([INCIDENT_TAIL, INCIDENT], INCIDENT)).toMatchObject({ status: 'confirmed' })
  })

  it('accepts the mode character Claude strips from a leading "!" or "#"', () => {
    expect(matchSubmittedPrompt(['ls -la'], '!ls -la')).toMatchObject({ status: 'confirmed' })
  })
})

describe('watchClaudeTranscript', () => {
  let dir: string
  let file: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'hw-queue-confirm-'))
    file = join(dir, 'session.jsonl')
    resolved.path = null
    resolved.projectDirs = []
  })
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('confirms a 16k brief with quotes and backticks written after the watch opened', async () => {
    const big = Array.from({ length: 200 }, (_, i) => `line ${i}: "quoted" 'single' \`tick\` $(cmd) ünï → ${'x'.repeat(40)}`).join('\n').slice(0, 16_000)
    writeFileSync(file, `${userLine('earlier prompt')}\n`)
    resolved.path = file
    const watch = await watchClaudeTranscript({ claudeSessionId: 'session' })
    setTimeout(() => appendFileSync(file, `${userLine(big)}\n`), 50)
    await expect(watch.confirm(big, { timeoutMs: 2_000, pollMs: 20 })).resolves.toEqual({
      status: 'confirmed',
      receivedChars: big.length,
    })
  })

  it('confirms a brief a BUSY agent queued rather than submitted', async () => {
    writeFileSync(file, '')
    resolved.path = file
    const watch = await watchClaudeTranscript({ claudeSessionId: 'session' })
    appendFileSync(file, `${enqueueLine(INCIDENT)}\n${queuedCommandLine(INCIDENT)}\n`)
    await expect(watch.confirm(INCIDENT, { timeoutMs: 1_000, pollMs: 20 })).resolves.toMatchObject({ status: 'confirmed' })
  })

  it('reports the truncation when only the tail was recorded', async () => {
    writeFileSync(file, '')
    resolved.path = file
    const watch = await watchClaudeTranscript({ claudeSessionId: 'session' })
    appendFileSync(file, `${userLine(INCIDENT_TAIL)}\n`)
    await expect(watch.confirm(INCIDENT, { timeoutMs: 300, pollMs: 20 })).resolves.toMatchObject({
      status: 'mismatch',
      receivedChars: INCIDENT_TAIL.length,
    })
  })

  it('does not count a receipt that was already in the transcript before the watch', async () => {
    writeFileSync(file, `${userLine(INCIDENT)}\n`)
    resolved.path = file
    const watch = await watchClaudeTranscript({ claudeSessionId: 'session' })
    await expect(watch.confirm(INCIDENT, { timeoutMs: 200, pollMs: 20 })).resolves.toMatchObject({ status: 'unconfirmed' })
  })

  it('waits for a record that is still being written', async () => {
    writeFileSync(file, '')
    resolved.path = file
    const watch = await watchClaudeTranscript({ claudeSessionId: 'session' })
    const line = userLine(INCIDENT)
    appendFileSync(file, line.slice(0, 40))
    setTimeout(() => appendFileSync(file, `${line.slice(40)}\n`), 80)
    await expect(watch.confirm(INCIDENT, { timeoutMs: 1_000, pollMs: 20 })).resolves.toMatchObject({ status: 'confirmed' })
  })

  it('picks up a fresh pane\'s transcript that only appears on its first prompt', async () => {
    const watch = await watchClaudeTranscript({ claudeSessionId: 'session' })
    setTimeout(() => {
      writeFileSync(file, `${userLine(INCIDENT)}\n`)
      resolved.path = file
    }, 50)
    await expect(watch.confirm(INCIDENT, { timeoutMs: 1_000, pollMs: 20 })).resolves.toMatchObject({ status: 'confirmed' })
  })

  it('is unconfirmed, never confirmed, when no transcript can be found', async () => {
    const watch = await watchClaudeTranscript({ claudeSessionId: 'missing' })
    await expect(watch.confirm(INCIDENT, { timeoutMs: 100, pollMs: 20 })).resolves.toEqual({
      status: 'unconfirmed',
      reason: 'the agent transcript was not found',
    })
  })
})

describe('queueInputOutcome (the queue-input API answer)', () => {
  const submitted = { typed: true, submitted: true, method: 'bracketed-paste' as const }

  it('an intact transcript receipt is a confirmed delivery', () => {
    expect(queueInputOutcome('i1', submitted, { status: 'confirmed', receivedChars: 10 })).toEqual({
      httpStatus: 200,
      interaction: 'delivered',
      body: { ok: true, interactionId: 'i1', typed: true, submitted: true, method: 'bracketed-paste', confirmed: true, confirmation: 'transcript' },
    })
  })

  it('a truncated receipt fails loudly so the caller resends (the WS-023 incident)', () => {
    const out = queueInputOutcome('i2', submitted, { status: 'mismatch', receivedChars: 69, sentChars: 1089 })
    expect(out.httpStatus).toBe(502)
    expect(out.interaction).toBe('failed')
    expect(out.error).toBe('brief arrived truncated: the agent received 69 of 1089 chars')
    expect(out.body).toMatchObject({ confirmed: false, confirmation: 'mismatch', receivedChars: 69, sentChars: 1089 })
  })

  it('submitted but not seen in the transcript is NOT success (230 QA-1): 202, ok:false, a warning; the ledger keeps it upgradable', () => {
    const out = queueInputOutcome('i3', submitted, { status: 'unconfirmed', reason: 'the agent transcript was not found' })
    expect(out).toMatchObject({ httpStatus: 202, interaction: 'delivered' })
    expect(out.body).toMatchObject({ ok: false, confirmed: false, confirmation: 'unconfirmed', confirmationDetail: 'the agent transcript was not found' })
    expect(out.body.warning).toMatch(/may not have been received/)
  })

  it('a pane kind without a transcript check (codex, shell) reports unsupported', () => {
    const out = queueInputOutcome('i4', { typed: true, submitted: true, method: 'raw' }, null)
    expect(out.body).toMatchObject({ ok: true, confirmed: false, confirmation: 'unsupported', method: 'raw' })
  })

  it('typed but not submitted leaves the ledger pending (a resend would duplicate)', () => {
    const typedOnly = queueInputOutcome('i5', { typed: true, submitted: false, method: 'bracketed-paste' }, null)
    expect(typedOnly).toMatchObject({ httpStatus: 202, interaction: 'pending' })
    expect(typedOnly.body).toMatchObject({ ok: false, typed: true, submitted: false, confirmed: false })
    const untyped = queueInputOutcome('i6', { typed: false, submitted: false, method: 'bracketed-paste' }, null)
    expect(untyped.body).toMatchObject({ ok: false, typed: false, submitted: false })
    expect(String(untyped.body.warning)).toMatch(/not reading input/)
  })
})

describe('queueInputOutcome — WS-027 r7 hook delivery', () => {
  it('a message handed over at a hook boundary is delivered, with the hook as its receipt', () => {
    const o = queueInputOutcome('ix', { typed: false, submitted: false, method: 'hook' }, null)
    expect(o).toMatchObject({ httpStatus: 200, interaction: 'delivered', body: { ok: true, confirmed: true, confirmation: 'hook', channel: 'hook', typed: false } })
  })
})

describe('parkedResponse — WS-027 r8 sender side', () => {
  it('tells the sender where the message stands: position, since when, and when the idle countdown types it', () => {
    const r = parkedResponse('int-1', 'item-1', { reason: 'someone has used this pane', waiting: 2 }, { queuePosition: 2, parkedSince: 1000, redeliverAt: 301_000 })
    expect(r).toMatchObject({ ok: false, parked: true, interactionId: 'int-1', inboxItemId: 'item-1', waiting: 2, queuePosition: 2, parkedSince: 1000, redeliverAt: 301_000, confirmation: 'parked' })
    expect(String(r.warning)).toMatch(/typed at 1970-01-01T00:05:01\.000Z \(redeliverAt\)/)
    expect(String(r.warning)).toMatch(/workspace\.agents\.inbox/)
  })
  it('a draft in the composer means no countdown, and the warning says so', () => {
    const r = parkedResponse('int-1', 'item-1', { reason: 'a draft is in its composer', waiting: 1 }, { queuePosition: 1, parkedSince: 1000, draft: true })
    expect(r).toMatchObject({ queuePosition: 1, draft: true })
    expect(r.redeliverAt).toBeUndefined()
    // 366: no countdown, but still delivered — once the draft is sent or cleared, or on the chip.
    expect(String(r.warning)).toMatch(/WILL be delivered: it is typed once the human sends or clears the draft in that composer/)
  })
  it('without item facts (an older caller) it still answers the r7 shape', () => {
    expect(parkedResponse('i', 'x', { waiting: 1 })).toMatchObject({ parked: true, queuePosition: 1, typed: false, submitted: false })
  })
})

// Lane 201. Record forms measured on Claude Code 2.1.282 transcripts: 115 of
// 150 "unconfirmed" receipts were the brief, intact, in one of these shapes.
const BRIEF = 'You are Martin E., the design reviewer for BirdBite (lead: BIG LEAD). READ-ONLY review: do not edit app code, do not commit.\n\nThen call workspace.layout.openPreview on the side-by-side PNG and toast "design review ready".'
const wrappedRecord = (text: string, id = 'b249') => `\n\n<pasted_content id="${id}">\n${text}\n</pasted_content id="${id}">\n`

describe('lane 201: receipts Claude records inside <pasted_content>', () => {
  it('confirms a brief recorded inside a pasted_content envelope', () => {
    expect(matchSubmittedPrompt([wrappedRecord(BRIEF)], BRIEF)).toEqual({ status: 'confirmed', receivedChars: BRIEF.length })
  })

  it('confirms a paste the pty delivered in two chunks, closed and reopened mid-word', () => {
    const cut = 40
    const reopened = `\n\n<pasted_content id="1d3c">\n${BRIEF.slice(0, cut)}\n</pasted_content id="1d3c">\n\n\n<pasted_content id="1d3c">\n${BRIEF.slice(cut)}\n</pasted_content id="1d3c">\n`
    const tailAfterClose = `<pasted_content id="8e89">\n${BRIEF.slice(0, cut)}\n</pasted_content id="8e89">\n\n${BRIEF.slice(cut)}`
    expect(matchSubmittedPrompt([reopened], BRIEF)).toMatchObject({ status: 'confirmed' })
    expect(matchSubmittedPrompt([tailAfterClose], BRIEF)).toMatchObject({ status: 'confirmed' })
  })

  it('confirms a split that fell on the brief\'s own paragraph break (the markers swallow its newlines)', () => {
    const at = BRIEF.indexOf('\n\n')
    const split = `<pasted_content id="77aa">\n${BRIEF.slice(0, at)}\n</pasted_content id="77aa">\n\n<pasted_content id="77aa">\n${BRIEF.slice(at + 2)}\n</pasted_content id="77aa">`
    expect(matchSubmittedPrompt([split], BRIEF)).toMatchObject({ status: 'confirmed' })
  })

  it('confirms a brief a busy agent merged with other queued prompts into one turn', () => {
    expect(matchSubmittedPrompt([`Lena T. (PM): an earlier queued note.\n${BRIEF}`], BRIEF)).toEqual({ status: 'confirmed', receivedChars: BRIEF.length })
    expect(matchSubmittedPrompt(['yes, ok'], 'ok')).toBeNull() // a short brief is never confirmed by containment
  })

  it('still reports a truncated brief as a mismatch when it is wrapped', () => {
    expect(matchSubmittedPrompt([wrappedRecord(INCIDENT_TAIL)], INCIDENT)).toMatchObject({ status: 'mismatch', receivedChars: INCIDENT_TAIL.length })
  })
})

describe('lane 201: the watch', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'hw-201-'))
    resolved.path = null
    resolved.projectDirs = [dir]
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  const dated = (line: string, at = Date.now()) => JSON.stringify({ ...JSON.parse(line), timestamp: new Date(at).toISOString() })

  it('confirms the pasted_content record end to end', async () => {
    const file = join(dir, 'recorded.jsonl')
    writeFileSync(file, '')
    resolved.path = file
    const watch = await watchClaudeTranscript({ claudeSessionId: 'recorded', cwd: '/w' })
    appendFileSync(file, `${userLine(wrappedRecord(BRIEF))}\n`)
    await expect(watch.confirm(BRIEF, { timeoutMs: 500, pollMs: 20 })).resolves.toMatchObject({ status: 'confirmed' })
  })

  it('a rotated / resumed conversation id: the brief lands in a sibling conversation and still confirms', async () => {
    const stale = join(dir, 'recorded.jsonl')
    writeFileSync(stale, `${dated(userLine('old prompt'), Date.now() - 60_000)}\n`)
    resolved.path = stale
    const watch = await watchClaudeTranscript({ claudeSessionId: 'recorded', cwd: '/w' })
    writeFileSync(join(dir, 'after-clear.jsonl'), `${dated(userLine(wrappedRecord(BRIEF)))}\n`)
    await expect(watch.confirm(BRIEF, { timeoutMs: 200, pollMs: 20 })).resolves.toMatchObject({ status: 'confirmed' })
  })

  it("never takes a sibling another pane owns, nor a sibling's record from before the send", async () => {
    const stale = join(dir, 'recorded.jsonl')
    writeFileSync(stale, '')
    resolved.path = stale
    const owned = await watchClaudeTranscript({ claudeSessionId: 'recorded', cwd: '/w', claimedElsewhere: (id) => id === 'other-pane' })
    writeFileSync(join(dir, 'other-pane.jsonl'), `${dated(userLine(BRIEF))}\n`)
    writeFileSync(join(dir, 'replayed.jsonl'), `${dated(userLine(BRIEF), Date.now() - 10 * 60_000)}\n`)
    await expect(owned.confirm(BRIEF, { timeoutMs: 100, pollMs: 20 })).resolves.toMatchObject({ status: 'unconfirmed' })
  })

  it("never takes a sibling's record dated before the watch opened (a replay, not a receipt)", async () => {
    const stale = join(dir, 'recorded.jsonl')
    writeFileSync(stale, '')
    resolved.path = stale
    const watch = await watchClaudeTranscript({ claudeSessionId: 'recorded', cwd: '/w' })
    writeFileSync(join(dir, 'replayed.jsonl'), `${dated(userLine(BRIEF), Date.now() - 10 * 60_000)}\n`)
    await expect(watch.confirm(BRIEF, { timeoutMs: 100, pollMs: 20 })).resolves.toMatchObject({ status: 'unconfirmed' })
  })

  it('a receipt that lands after the confirm window is still caught by the late watch', async () => {
    const file = join(dir, 'recorded.jsonl')
    writeFileSync(file, '')
    resolved.path = file
    const watch = await watchClaudeTranscript({ claudeSessionId: 'recorded', cwd: '/w' })
    await expect(watch.confirm(BRIEF, { timeoutMs: 60, pollMs: 20 })).resolves.toMatchObject({ status: 'unconfirmed' })
    setTimeout(() => appendFileSync(file, `${enqueueLine(BRIEF)}\n`), 150)
    await expect(watchForLateReceipt(watch, BRIEF, 3_000)).resolves.toBe(true)
  })
})
