// 516 item 6: a judge-card answer to an archived pane was parked "agent pane is gone; the decision waits on the card"
// (judge-service's port looked only at live panes), so the agent that asked never woke to read it. Every other path hands
// the archived session to ptyManager.queueInput, which wakes it; the judge answer now does the same, for Claude and Codex.
import { describe, expect, it, vi } from 'vitest'
import type { JudgeCard } from '../../shared/judge'
import { deliverJudgeReply, replyPaneOf, type ReplyPort } from './judge-reply'

const store = {
  listActiveAgentPanes: () => [{ paneId: 'live', sessionId: 'pty-live', kind: 'claude' as const }],
  listArchivedAgentPanes: () => [
    { paneId: 'sleeping-claude', sessionId: 'pty-old-claude', kind: 'claude' as const },
    { paneId: 'sleeping-codex', sessionId: 'pty-old-codex', kind: 'codex' as const },
  ],
}

function card(paneId: string): JudgeCard {
  return {
    id: `card-${paneId}`, state: 'approved', answerChannel: 'inbox', delivery: { state: 'pending' },
    provenance: { paneId }, decision: { choice: 'approve', source: 'human' }, title: 'A card',
  } as unknown as JudgeCard
}

function port(): ReplyPort & { queued: Array<[string, string]> } {
  const queued: Array<[string, string]> = []
  return {
    queued,
    paneFor: (paneId) => replyPaneOf(paneId, store),
    queue: vi.fn((sessionId: string, text: string) => {
      queued.push([sessionId, text])
      return { itemId: 'item-1', decided: Promise.resolve({ parked: false, waiting: 0 }), delivery: Promise.resolve({ typed: true, submitted: true, method: 'bracketed-paste' as const }) }
    }),
    mark: vi.fn(),
    inflight: new Set<string>(),
  }
}

describe('516: a judge answer reaches an archived pane, which the inbox wakes', () => {
  it.each([['sleeping-claude', 'pty-old-claude'], ['sleeping-codex', 'pty-old-codex']])('%s: queued once to its archived session', async (paneId, sessionId) => {
    const p = port()
    const out = await deliverJudgeReply(card(paneId), p)
    expect(out.state).not.toBe('parked')
    expect(p.queued.map(([sid]) => sid)).toEqual([sessionId])
  })

  it('control: the old lookup (live panes only) parked it as gone', async () => {
    const p = { ...port(), paneFor: (paneId: string) => replyPaneOf(paneId, { listActiveAgentPanes: store.listActiveAgentPanes }) }
    expect(await deliverJudgeReply(card('sleeping-codex'), p)).toEqual({ state: 'parked', reason: 'pane-gone' })
  })

  it('a live pane is unchanged; an unknown one is still gone', () => {
    expect(replyPaneOf('live', store)).toEqual({ sessionId: 'pty-live', kind: 'claude' })
    expect(replyPaneOf('nobody', store)).toBeNull()
  })
})
