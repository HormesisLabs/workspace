import { describe, it, expect, afterEach } from 'vitest'
import { appendFileSync, mkdtempSync, writeFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { isModelFacingReceipt, transcriptHasSince, transcriptSize } from './transcript-tail-token'
import fixtures from '../../shared/agent-message-entry.fixtures'

// 277 r2 F3: a wake's receipt is an entry the MODEL saw holding the token — never Claude's queue bookkeeping or a hook's
// raw output. The entries are real (claude 2.1.285 / 2.1.286, verifier/fixtures).
const tokenIn = (e: unknown) => /HW-MESSAGES-([0-9a-f]+)/.exec(JSON.stringify(e))![1]

describe('wake receipt (277 r2 F3)', () => {
  let dir = ''
  afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }) })
  const file = (lines: unknown[]) => {
    dir = mkdtempSync(join(tmpdir(), 'hw-277-receipt-'))
    const p = join(dir, 's.jsonl')
    writeFileSync(p, lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n') + '\n')
    return p
  }

  it('the queued_command attachment handed to the model mid-turn is a receipt; the woken turn\'s <task-notification> entry is one', async () => {
    const q = fixtures.queued_command_wake
    expect(isModelFacingReceipt(q, tokenIn(q))).toBe(true)
    const w = fixtures.wake_task_notification
    expect(isModelFacingReceipt(w, tokenIn(w))).toBe(true)
  })

  it('queue-operation (enqueue), hook_success and hook_system_message are NOT, though they hold the text', async () => {
    const op = fixtures.queue_operation_enqueue
    expect(isModelFacingReceipt(op, tokenIn(op))).toBe(false)
    const hs = fixtures.hook_success
    expect(isModelFacingReceipt(hs, tokenIn(hs))).toBe(false)
    expect(isModelFacingReceipt(fixtures.hook_system_message, 'Nf255affa')).toBe(false)
  })

  it('reads the transcript from the release offset: only bookkeeping → no receipt; the model-facing entry → receipt; a wrong token never', async () => {
    const op = fixtures.queue_operation_enqueue
    const tok = tokenIn(op)
    expect(await transcriptHasSince(file([op]), tok, 0)).toBe(false)
    const q = fixtures.queued_command_wake
    expect(await transcriptHasSince(file([op, 'not json ' + tokenIn(q), q]), tokenIn(q), 0)).toBe(true)
    expect(await transcriptHasSince(file([q]), 'ffffffffffffffffffffffff', 0)).toBe(false)
  })

  // r3 G3 (verifier r2): r2 read only the last 256 KB, so a turn that wrote more than that after the woken entry, before
  // the next 1 s check, made a delivered wake a "miss" — and the message was handed over again.
  it('finds the woken entry however much the turn wrote after it (r3 G3)', async () => {
    const q = fixtures.queued_command_wake
    const p = file([{ type: 'user', message: { content: 'before the release' } }])
    const at = transcriptSize(p)
    appendFileSync(p, JSON.stringify(q) + '\n')
    for (let i = 0; i < 6; i++) appendFileSync(p, JSON.stringify({ type: 'assistant', text: 'x'.repeat(200_000) }) + '\n') // 1.2 MB after it
    expect(await transcriptHasSince(p, tokenIn(q), at)).toBe(true)
  })

  it('an entry written before the release is not this release\'s receipt; an offset mid-line skips that line', async () => {
    const q = fixtures.queued_command_wake
    const p = file([q])
    const at = transcriptSize(p)
    expect(await transcriptHasSince(p, tokenIn(q), at)).toBe(false) // already there at the release
    expect(await transcriptHasSince(p, tokenIn(q), 5)).toBe(false) // starts inside that line
    appendFileSync(p, JSON.stringify(q) + '\n')
    expect(await transcriptHasSince(p, tokenIn(q), at)).toBe(true)
  })

  it('a missing transcript marks 0 (a new session writes its first entry later); a shorter file is read from 0; relative or non-jsonl paths are never read', async () => {
    const q = fixtures.queued_command_wake
    const p = file([q])
    expect(transcriptSize(join(dir, 'later.jsonl'))).toBe(0)
    expect(await transcriptHasSince(p, tokenIn(q), 10 * 1024 * 1024)).toBe(true) // rewritten: shorter than the mark
    expect(await transcriptHasSince('relative/s.jsonl', tokenIn(q), 0)).toBe(false)
    expect(await transcriptHasSince(join(dir, 's.txt'), tokenIn(q), 0)).toBe(false)
    expect(transcriptSize('relative/s.jsonl')).toBe(0)
  })
})
