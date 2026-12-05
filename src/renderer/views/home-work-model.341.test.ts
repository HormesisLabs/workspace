import { describe, expect, it } from 'vitest'
import { workRows, type WorkPrompt } from './home-work-model'
import { humanActions } from './home/human-actions'
import { notAQuestionAction } from '../../shared/needs-you-class'

/** A missing question must not expose the appended routing reason. */
const question = (extra: Partial<WorkPrompt> = {}): WorkPrompt => ({
  id: 'toast-1', attentionKey: 'key-1', title: 'Example worker — Hotfix Engineer · Needs your answer', createdAt: 1000, pending: true,
  intendedResponder: { kind: 'human', basis: 'native-permission', reason: 'Only you can answer this' },
  agentNotice: { kind: 'question', paneId: 'p-worker', sourceEvent: 'claude-hook:notification', humanRequest: { basis: 'native-permission', reason: 'x' } },
  ...extra,
} as WorkPrompt)
const needsYou = (prompts: WorkPrompt[]) => workRows({ runs: [], agents: [{ paneId: 'p-worker', displayName: 'Example worker' } as never], receipts: [], prompts, now: 5000 }).rows.filter(r => r.group === 'Needs you')

describe('341 · a Needs-you row reads as the ask', () => {
  it('the question text is the row', () => {
    const [row] = needsYou([question({ detail: 'Which of the three branches should I merge first?' })])
    expect(row.task).toBe('Which of the three branches should I merge first?')
  })
  it('a routing reason in an older record is never the row (it falls back to the headline)', () => {
    const [row] = needsYou([question({ detail: 'why: a question from one of your leads (default)' })])
    expect(row.task).not.toMatch(/why:/)
    expect(humanActions({ rows: [row], agents: [] })[0].text).not.toMatch(/why:/)
  })
  it('an ask with a reason after its text keeps only the text', () => {
    const [row] = needsYou([question({ detail: 'Ship tonight? · why: a question from one of your leads (default)' })])
    expect(row.task).toBe('Ship tonight?')
  })
})

describe('341 (5) · Not a question on the row', () => {
  it('carries main\'s action and the toast it belongs to', () => {
    const action = notAQuestionAction('pane:p-worker', 'question:claude-hook:notification', 'key-1')
    const [row] = needsYou([question({ detail: 'Is the report fine?', actions: [{ label: 'Show agent', action: 'show-agent' }, { label: 'Not a question', action }] })])
    expect(row.notAsk).toEqual({ toastId: 'toast-1', action })
  })
  it('an item without one offers none', () => {
    expect(needsYou([question({ detail: 'Is the report fine?' })])[0].notAsk).toBeUndefined()
  })
})

/** Permission requests retain the action the user can take. */
describe('341 (4) · an approval row says what is asked, in plain words', () => {
  const approval = (extra: Partial<WorkPrompt>): WorkPrompt => question({
    id: 'toast-2', attentionKey: 'key-2', title: 'Ravi W. needs approval', intendedResponder: { kind: 'human', basis: 'native-permission', reason: 'Only you can approve this' },
    agentNotice: { kind: 'permission', paneId: 'p-worker', sourceEvent: 'codex-hook:PermissionRequest', humanRequest: { basis: 'native-permission', reason: 'x' } }, ...extra })
  it('a command: "<agent> wants to run: pgrep -fl founder-build", answered in the pane', () => {
    const [row] = needsYou([approval({ presentation: { kind: 'approval', action: 'pgrep -fl founder-build' }, detail: 'Requested: pgrep -fl founder-build' })])
    expect(row).toMatchObject({ task: 'run: pgrep -fl founder-build', approval: true })
    const [action] = humanActions({ rows: [row], agents: [] })
    expect(action).toMatchObject({ kind: 'approval', text: 'Example worker wants to run: pgrep -fl founder-build', verb: 'Approve in pane' })
    expect(action.text).not.toMatch(/asks:|Requested:/)
  })
  it("Workspace's own MCP tool: \"wants to use Workspace: memory\"", () => {
    const [row] = needsYou([approval({ presentation: { kind: 'approval', action: 'mcp__hormesis_workspace__workspace_memory' } })])
    expect(humanActions({ rows: [row], agents: [] })[0].text).toBe('Example worker wants to use Workspace: memory')
  })
  it('an older record with only "Requested: … · why: …" in its detail', () => {
    const [row] = needsYou([approval({ detail: 'Requested: ps -p 36298 · why: a native permission (default)' })])
    expect(row.task).toBe('run: ps -p 36298')
  })
  it('nothing named: "<agent> needs approval"', () => {
    const [row] = needsYou([approval({ detail: undefined })])
    expect(humanActions({ rows: [row], agents: [] })[0].text).toBe('Example worker needs approval')
  })
})
