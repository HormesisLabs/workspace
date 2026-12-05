import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AllowedForAgent } from './AllowedForAgent'
import { JudgeViewer } from '../judge/JudgeViewer'
import { TerminalContextMenu } from '../terminal/TerminalContextMenu'
import { ALLOW_FOR_AGENT_LABEL, type AgentAllowRule } from '../../../shared/agent-allow-rules'
import type { JudgeCard } from '../../../shared/judge'

/**
 * 441 r2 · the founder sees and removes his "Allow for this agent" rules: the list in the pane's menu and in the agent's
 * details, with Remove; and the permission card's second button, in his exact words.
 */
const rule = (over: Partial<AgentAllowRule> = {}): AgentAllowRule => ({ id: 'r1', paneId: 'leaf-mila', tool: 'Bash', match: 'prefix', pattern: 'npm test', claudeRule: { toolName: 'Bash', ruleContent: 'npm test *' }, label: 'Bash: npm test …', createdAt: 1, uses: 3, lastUsedAt: Date.UTC(2026, 9, 17, 16, 5), ...over })

function api(rules: AgentAllowRule[]) {
  let listener: ((p: { paneId: string }) => void) | undefined
  const remove = vi.fn(async (id: string) => { rules = rules.filter((r) => r.id !== id); listener?.({ paneId: 'leaf-mila' }); return { ok: true } })
  Object.assign(window, { workspace: { ...(window as unknown as { workspace?: object }).workspace, agentAllow: {
    list: vi.fn(async () => ({ rules, receipts: [] })), remove, onUpdated: (cb: (p: { paneId: string }) => void) => { listener = cb; return () => { listener = undefined } },
  } } })
  return { remove }
}
afterEach(cleanup)

describe('441 r2: Allowed for this agent', () => {
  it('lists the pane\'s rules with their use, and Remove takes one away (the next such call asks again)', async () => {
    const { remove } = api([rule(), rule({ id: 'r2', match: 'exact', pattern: 'npm run lint', label: 'Bash: npm run lint', uses: 0, lastUsedAt: null })])
    render(<AllowedForAgent paneId="leaf-mila" />)
    await act(async () => {})
    expect(screen.getByRole('region', { name: 'Allowed for this agent' })).toBeInTheDocument()
    expect(screen.getByText('Bash: npm test …')).toBeInTheDocument()
    expect(screen.getByText(/used 3×/)).toBeInTheDocument()
    expect(screen.getByText('not used yet')).toBeInTheDocument()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Remove Bash: npm test …' })) })
    expect(remove).toHaveBeenCalledWith('r1')
    expect(screen.queryByText('Bash: npm test …')).toBeNull()
    expect(screen.getByText('Bash: npm run lint')).toBeInTheDocument()
  })

  it('in the pane\'s menu only when the pane has rules; the agent\'s details say so when it has none', async () => {
    api([])
    const { container } = render(<TerminalContextMenu x={0} y={0} selection="" allowPaneId="leaf-mila" onAction={() => {}} onClose={() => {}} />)
    await act(async () => {})
    expect(container.querySelector('.allowed-for-agent')).toBeNull()
    cleanup()
    render(<AllowedForAgent paneId="leaf-mila" showEmpty />)
    await act(async () => {})
    expect(screen.getByText(/Nothing yet/)).toBeInTheDocument()
    cleanup()
    api([rule()])
    render(<TerminalContextMenu x={0} y={0} selection="" allowPaneId="leaf-mila" onAction={() => {}} onClose={() => {}} />)
    await act(async () => {})
    expect(screen.getByRole('button', { name: 'Remove Bash: npm test …' })).toBeInTheDocument()
  })

  it('the permission card has the second button, "Allow for this agent", beside "Allow (this time)"; it picks', async () => {
    const decide = vi.fn(async () => ({ ok: false as const, error: 'test' }))
    Object.assign(window, { workspace: { readTextFile: async () => ({ ok: true, text: '# p', size: 3 }), judge: { decide, viewed: async () => ({ card: null }), get: async () => ({ card: null }), list: async () => ({ cards: [] }), onUpdated: () => () => {}, onOpen: () => () => {} } } })
    const card = { id: 'a1', key: 'approval:1', version: 1, title: 'Allow Mila E. to run npm test?', question: 'Allow Mila E. to run npm test?',
      artifacts: [{ kind: 'command', command: 'npm test', tool: 'Bash', cwd: '/w', intent: 'Run the tests' }],
      choices: { approve: true, reject: true, pick: [ALLOW_FOR_AGENT_LABEL] }, state: 'pending', createdAt: new Date().toISOString(), provenance: {}, delivery: { state: 'none' }, audit: [], answerChannel: 'permission-hook' } as unknown as JudgeCard
    render(<JudgeViewer card={card} now={Date.now()} onClose={() => {}} onOpenCard={() => {}} />)
    expect(screen.getByRole('button', { name: 'Allow (this time)' })).toBeInTheDocument()
    const forAgent = screen.getByRole('button', { name: ALLOW_FOR_AGENT_LABEL })
    expect(forAgent).toHaveTextContent('Allow for this agent')
    await act(async () => { fireEvent.click(forAgent) })
    expect(decide).toHaveBeenCalledWith(expect.objectContaining({ id: 'a1', choice: 'pick', pick: ALLOW_FOR_AGENT_LABEL }))
  })
})
