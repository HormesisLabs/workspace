import { describe, expect, it } from 'vitest'
import { workRows, type WorkPrompt } from '../home-work-model'
import { humanActions } from './human-actions'
import { PERMISSION_DENIED_EVENT, refusalIncident, refusalText, refusalWait, type PermissionRefusal } from '../../../shared/permission-refusal'

/**
 * 441 r3 (c) · the founder, 18 Oct (founder-refusal-ask.png): "the agent — Marketing Lead asks: The permission check
 * refuse…". A refusal's Needs-you item names what was refused in plain words: "the agent's command was blocked: secrets
 * rotate". The prompt is built exactly as the refusal host builds its toast (refusalText + refusalWait, the shared half
 * of `refusalToast`); permission-refusal-ask.441r3.test.ts checks the real route carries the same `refused`.
 */
const uma = { paneId: 'uma-pane', sessionId: 'uma-live', state: 'awaiting', displayName: 'Uma D.', projectId: 'marketing' } as never
const prompt = (r: PermissionRefusal, extra: Partial<WorkPrompt> = {}): WorkPrompt => {
  const { title, detail } = refusalText(r)
  return {
    id: 't1', attentionKey: JSON.stringify(['pane:uma-pane', refusalIncident(r.key)]), title: `Uma D. (Marketing Lead) needs your answer: ${title}`, detail,
    createdAt: 1000, pending: true, intendedResponder: { kind: 'human', basis: 'agent-question', reason: 'x' } as never,
    agentNotice: { kind: 'question', sourceEvent: PERMISSION_DENIED_EVENT, paneId: 'uma-pane', sessionId: 'uma-live', incidentId: refusalIncident(r.key), turnWait: refusalWait(r) },
    ...extra,
  } as WorkPrompt
}
const item = (p: WorkPrompt, agents = [uma]) => {
  const rows = workRows({ runs: [], agents, receipts: [], prompts: [p], now: 5000 }).rows.filter((r) => r.group === 'Needs you')
  expect(rows).toHaveLength(1)
  return humanActions({ rows, agents })[0]
}
const ROTATE: PermissionRefusal = { tool: 'mcp__hormesis-workspace__workspace_secrets_rotate', key: 'ab12cd34ef56ab12cd34ef56', label: 'Secret-Store Writes', count: 1 }

describe('441 r3 (c): a refusal\'s Needs-you title says what was blocked', () => {
  it('Uma\'s case: "Uma D.\'s command was blocked: secrets rotate", never the cut detail', () => {
    const it = item(prompt(ROTATE))
    expect(it.text).toBe('Uma D.\'s command was blocked: secrets rotate')
    expect(it.text).not.toContain('The permission check')
  })

  it('a Bash action by its fixed phrase; two actions named together', () => {
    expect(item(prompt({ tool: 'Bash', key: 'aaaaaaaaaaaaaaaaaaaaaaaa', action: 'git-push', count: 1 })).text).toBe('Uma D.\'s command was blocked: git push')
    const both = item(prompt({ ...ROTATE, also: [{ tool: 'Bash', key: 'bbbbbbbbbbbbbbbbbbbbbbbb', action: 'delete' }] }))
    expect(both.text).toBe('Uma D.\'s command was blocked: secrets rotate and delete')
  })

  it('an agent with no name on the map still gets a plain title, never "asks: The permission check…"', () => {
    const p = prompt(ROTATE, { agentNotice: { ...prompt(ROTATE).agentNotice!, paneId: undefined, sessionId: undefined } })
    expect(item(p, []).text).toBe('A command was blocked: secrets rotate')
  })

  it('an ordinary question of the same pane keeps "asks:"', () => {
    const p = prompt(ROTATE, { title: 'Uma D. needs your answer', detail: 'Which headline do you want?', agentNotice: { kind: 'question', sourceEvent: 'claude-hook:stop', paneId: 'uma-pane', sessionId: 'uma-live' } })
    expect(item(p).text).toBe('Uma D. asks: Which headline do you want?')
  })
})
