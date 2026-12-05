import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PermissionApprovals, TRANSCRIPT_POLL_MS, type ApprovalDeps, type ApprovalPane } from './permission-approvals'

// 441 · a Claude prompt that gets no episode (the founder's own pane, Follow, approvals off, at capacity, a hook later
// than the absorb grace) is a plain, pane-wide row. Its own call's tool_result retires that row, never a sibling's, and
// only while the row still stands for it. Over fake deps; the route end to end is approval-plain-row.441.test.ts.

const PANE: ApprovalPane = { sessionId: 'pty-me', leafId: 'leaf-me', tabId: 'tab-1', name: 'Alexis', paneTitle: 'Main', projectId: 'p1', projectName: 'HW', kind: 'claude' }
const NPM = { command: 'npm test', description: 'Run the tests' }
const ROW = '["pane:leaf-me"]'

function harness(opts: { rel?: string | null; enabled?: boolean } = {}) {
  let transcript: string[] = []
  let alive = true
  let rel = opts.rel === undefined ? 'user' : opts.rel
  let enabled = opts.enabled ?? true
  const calls = { cards: 0, fallback: [] as string[], retired: [] as { key: string; reason: string }[] }
  const deps: ApprovalDeps = {
    now: () => Date.now(), prefs: () => ({ enabled, leadMayAllow: true, leadWindowMin: 3, cardDeadlineMin: 10 }),
    pane: (s) => (alive && s === PANE.sessionId ? PANE : null), relationship: () => rel, owner: async () => null, blocked: () => false,
    wakeLead: () => true, postCard: async () => { calls.cards++; return `card-${calls.cards}` },
    withdrawCard: () => {}, record: () => {}, clearRecord: () => {},
    fallbackNotice: (_ep, why) => { calls.fallback.push(why) },
    retirePlain: (key, _ep, reason) => { calls.retired.push({ key, reason }) },
    readTranscript: () => transcript, log: () => {}, leadPolicy: () => ({ rules: [], roots: [], cwd: '/w' }),
  }
  const a = new PermissionApprovals(deps)
  return {
    a, calls, setTranscript: (lines: string[]) => { transcript = lines },
    use: (id: string, input: unknown, name = 'Bash') => { transcript = [...transcript, JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } })] },
    result: (id: string, isError = false) => { transcript = [...transcript, JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'x', is_error: isError }] } })] },
    close: () => { alive = false },
    setRel: (r: string | null) => { rel = r },
    setEnabled: (e: boolean) => { enabled = e },
  }
}
const tick = () => vi.advanceTimersByTimeAsync(TRANSCRIPT_POLL_MS)

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })


describe('Reviewer r2 absence is not a result',()=>{
 it('a notice-before-hook row stays when its pending call falls outside the transcript tail',async()=>{
  const h=harness();h.use('one',NPM);h.a.notePlain(PANE.sessionId,ROW,'/t/me.jsonl')
  h.setTranscript([]);await tick()
  expect(h.calls.retired,'missing call is not its tool_result').toEqual([])
 })
 it('the same row retires on its actual tool_result',async()=>{
  const h=harness();h.use('one',NPM);h.a.notePlain(PANE.sessionId,ROW,'/t/me.jsonl')
  h.result('one');await tick();expect(h.calls.retired).toHaveLength(1)
 })
})
