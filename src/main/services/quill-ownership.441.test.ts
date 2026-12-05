import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PermissionApprovals, OPEN_APPROVAL_CAPACITY, TRANSCRIPT_POLL_MS, type ApprovalDeps, type ApprovalPane } from './permission-approvals'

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
    a, calls,
    use: (id: string, input: unknown, name = 'Bash') => { transcript = [...transcript, JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } })] },
    result: (id: string, isError = false) => { transcript = [...transcript, JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'x', is_error: isError }] } })] },
    close: () => { alive = false },
    setRel: (r: string | null) => { rel = r },
    setEnabled: (e: boolean) => { enabled = e },
  }
}
type H = ReturnType<typeof harness>
const hook = (h: H, input: unknown, tool = 'Bash') => h.a.request({ paneId: PANE.sessionId, tool, input, cwd: '/w', transcriptPath: '/t/me.jsonl' })
const tick = () => vi.advanceTimersByTimeAsync(TRANSCRIPT_POLL_MS)

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

describe('Quill independent prompt ownership',()=>{
 it('same-clock identical hooks: the second row is never retired by the first result',async()=>{
  const h=harness();h.use('one',NPM);await hook(h,NPM);h.a.notePlain(PANE.sessionId,ROW)
  h.use('two',NPM);await hook(h,NPM);h.a.notePlain(PANE.sessionId,ROW)
  h.result('one');await tick();expect(h.calls.retired,'prompt two remains unanswered').toEqual([])
  h.result('two');await tick();expect(h.calls.retired).toHaveLength(1)
 })
 it('second notice before its hook must not borrow the previous prompt owner',async()=>{
  const h=harness();h.use('one',NPM);await hook(h,NPM);h.a.notePlain(PANE.sessionId,ROW)
  await vi.advanceTimersByTimeAsync(1000);h.use('two',NPM);h.a.notePlain(PANE.sessionId,ROW)
  h.result('one');await tick();expect(h.calls.retired,'new notice is not the old call').toEqual([])
  await hook(h,NPM);h.result('two');await tick();expect(h.calls.retired).toHaveLength(1)
 })
 it('two initially unreadable identical prompts cannot later both claim one result',async()=>{
  const h=harness();await hook(h,NPM);await vi.advanceTimersByTimeAsync(1);await hook(h,NPM);h.a.notePlain(PANE.sessionId,ROW)
  h.use('one',NPM);h.result('one');await tick()
  expect(h.calls.retired,'unproven second call must remain').toEqual([])
 })
 it('distinct-time fully pinned identical calls retire only the current one',async()=>{
  const h=harness();h.use('one',NPM);await hook(h,NPM);h.a.notePlain(PANE.sessionId,ROW)
  await vi.advanceTimersByTimeAsync(1);h.use('two',NPM);await hook(h,NPM);h.a.notePlain(PANE.sessionId,ROW)
  h.result('one');await tick();expect(h.calls.retired).toEqual([])
  h.result('two',true);await tick();expect(h.calls.retired).toEqual([{key:ROW,reason:'dismissed in the pane'}])
 })
})

it('at capacity a recent unrelated episode must not adopt the new watch-only prompt row',async()=>{
 const h=harness({rel:null})
 for(let i=0;i<OPEN_APPROVAL_CAPACITY;i++)await hook(h,{command:`echo ${i}`})
 h.use('capacity-new',NPM);expect(await hook(h,NPM)).toEqual({ok:false,skip:'capacity'})
 h.a.notePlain(PANE.sessionId,ROW)
 expect(h.calls.retired,'no result and no episode for the capacity-skipped call').toEqual([])
 h.result('capacity-new');await tick();expect(h.calls.retired).toHaveLength(1)
})
