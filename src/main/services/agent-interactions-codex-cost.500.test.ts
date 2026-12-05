import { expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import { performance } from 'node:perf_hooks'
import * as state from './agent-auto-reply-state'
import { AgentAutoReply } from './agent-auto-reply'

// Load-proof budget (release330, 5 Nov 2026). The fixed 5 ms wall-clock ceiling failed the full release gate twice under
// load (7.5 and 8.7 ms at swap 95 %, load ~14) while the same code measured 3.3–5.1 ms alone. The poll is now compared
// with a reference taken at the same moment on the same machine: one linear read + JSON.parse of the 5,000 stored rows.
// Both are the best of REPEATS fresh runs, so a load spike cannot pick the number and sustained load slows both sides.
// Measured 5 Nov at load ~72: poll/reference 0.99, 1.75, 2.88 (poll 4.9, 4.0, 6.8 ms). A per-start rescan of the table
// (the cost this test guards against) is ~50 reference passes, so RATIO 10 fails it by 5x and still leaves the healthy
// ratio 3.5x headroom. The old 5 ms stays as the floor: on a quiet machine the check is never stricter than before.
const ROWS = 5000, STARTS = 50, REPEATS = 5, RATIO = 10, FLOOR_MS = 5

function seeded() {
  const db = new Database(':memory:'); state.ensureAutoReplySchema(db)
  const insert = db.prepare(`INSERT INTO auto_reply_state(request_id,original,source_session,target_session,handed_at,done,confirmed)
    VALUES (?,?,'sender','worker',?,?,1)`)
  db.transaction(() => { for (let i = 0; i < ROWS; i++) insert.run(String(i), JSON.stringify({ id: String(i), text: 'brief' }), (i % STARTS) * 100 + 99, i < ROWS - STARTS ? 1 : 0) })()
  const apply = vi.fn(async (input: any) => { (state as any).captureCodexReplyTurns(db, input) })
  const capture = vi.fn(async (input: any) => state.captureReplyTurn(db, input))
  const router = new AgentAutoReply({ send: async () => false, log: error => { throw error }, state: {
    noteReplyHandover: async () => {}, noteExplicitReply: async () => {}, captureReplyTurn: capture,
    captureCodexReplyTurns: apply,
    noteMissedReplyTurn: async input => { state.closeReplyWindow(db, input) }, pendingAutoReplies: async () => [],
  } as any })
  return { db, apply, capture, router }
}
const starts = Array.from({ length: STARTS }, (_, i) => i * 100 + 100)
const message = (): any => ({ found: true, conversationId: 'c', codexHistoryComplete: true, codexRevision: 'first', codexTurnStarts: starts,
  codexCompletedTurns: starts.map(startedAt => ({ startedAt, at: startedAt + 50, turnId: String(startedAt), text: 'answer' })) })
// The reference: one pass over every stored row, the least any whole-table approach would pay.
function linearPass(db: Database.Database): number {
  const start = performance.now()
  for (const row of db.prepare('SELECT original FROM auto_reply_state').all() as { original: string }[]) JSON.parse(row.original)
  return performance.now() - start
}

it('one changed Codex poll over 5000 stored rows and 50 starts costs no more than a few linear passes; unchanged reads do no planning', async () => {
  const polls: number[] = [], passes: number[] = []
  for (let run = 0; run < REPEATS; run++) {
    const { db, apply, capture, router } = seeded()
    try {
      passes.push(linearPass(db))
      const start = performance.now(); await router.codexObserved(Promise.resolve(message()), { sessionId: 'worker' }, 0)
      polls.push(performance.now() - start)
      expect(db.prepare('SELECT COUNT(*) n FROM auto_reply_state WHERE done=0 AND captured_at IS NOT NULL').get()).toEqual({ n: STARTS })
      const planned = apply.mock.calls.length + capture.mock.calls.length
      await router.codexObserved(Promise.resolve(message()), { sessionId: 'worker' }, 0)
      expect(apply.mock.calls.length + capture.mock.calls.length).toBe(planned)
    } finally { db.close() }
  }
  const poll = Math.min(...polls), pass = Math.min(...passes)
  process.stdout.write(`5000 rows / 50 starts poll ms: ${poll.toFixed(3)} (best of ${REPEATS}); linear pass ms: ${pass.toFixed(3)}; ratio ${(poll / pass).toFixed(2)}\n`)
  expect(poll, `poll ${poll.toFixed(3)} ms vs reference ${pass.toFixed(3)} ms`).toBeLessThanOrEqual(Math.max(FLOOR_MS, RATIO * pass))
})
