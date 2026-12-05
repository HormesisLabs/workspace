import { expect, it } from 'vitest'
import { workRows, type WorkPrompt } from '../home-work-model'
import { humanActions } from './human-actions'
import { LIMIT_STOP_ACTION } from '../../../shared/limit-stop'
import { presentAgentNotice } from '../../../shared/agent-notice-presentation'
it('presents a provider stop as a limit, without turning it into an agent question', () => {
  const result = presentAgentNotice({ notice: { kind: 'question', paneId: 'p', sourceEvent: 'limit-stop', limitStop: { kind: 'model', model: 'Fable', at: 1000 } }, title: 'Will: Fable limit reached', detail: 'Stopped since yesterday', agent: { name: 'Will', provider: 'claude' } })!
  expect(result.title).toContain('Fable limit reached')
  expect(result.title).not.toContain('needs your answer')
  expect(result.detail).toBe('Stopped since yesterday')
})
it('shows a limit as a decision with all recovery actions, its original age, and no Answer in pane label', () => {
  const prompt: WorkPrompt = { id: 'notice', attentionKey: JSON.stringify(['pane:p', 'limit-stop:p:1000']), title: 'ToneHill lead: Fable limit reached', createdAt: 5000, pending: true,
    intendedResponder: { kind: 'human', basis: 'explicit-escalation', reason: 'Choose recovery' },
    source: { paneId: 'p', tabId: 't', domainId: 'hw' }, agentNotice: { kind: 'question', paneId: 'p', sourceEvent: 'limit-stop', limitStop: { kind: 'model', model: 'Fable', at: 1000 } },
    actions: ['Switch to Opus', 'Use Other account', 'Reopen as Codex'].map((label, n) => ({ label, action: LIMIT_STOP_ACTION + n })) }
  const rows = workRows({ runs: [], agents: [], receipts: [], prompts: [prompt], now: 10000 }).rows
  expect(rows).toHaveLength(1)
  expect(rows[0]).toMatchObject({ group: 'Needs you', at: 1000 })
  const [item] = humanActions({ rows, agents: [] })
  expect(item).toMatchObject({ text: prompt.title, kind: 'escalation', at: 1000 })
  expect(item.clears?.map(a => a.label)).toEqual([...prompt.actions!.map(a => a.label), 'Dismiss'])
  expect(rows[0].dismiss?.action).toContain('limit-stop')
})
