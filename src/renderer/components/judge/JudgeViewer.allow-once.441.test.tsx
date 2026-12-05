import { act, fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { approveLabel, judgeNoticeChoices, ONE_TIME_ALLOW_LABEL, type JudgeCard } from '../../../shared/judge'
import { notificationCenter } from '../../stores/notificationCenter'
import { JudgeViewer } from './JudgeViewer'
import { judgeReplayNotification } from './judge-model'
import { judgeItemData } from '../../views/home/needs-you-data'
import { NeedsYouItem } from '../../views/home/NeedsYouItem'

/**
 * 441 · Workspace's Allow is one-time (the hook decision carries no rule), so the same command asks again. Until
 * "always allow" is decided (F2), a permission card's Approve says "Allow (this time)": on the card, its tooltip and
 * confirmation, its Needs-you notice and row. Every other card keeps "Approve".
 */
const permission = (over: Partial<JudgeCard> = {}): JudgeCard => ({
  id: 'a1', key: 'approval:441', version: 1, supersedes: null, supersededBy: null,
  title: 'Allow Mila E. to run npm test?', question: 'Allow Mila E. to run npm test?',
  artifacts: [
    { kind: 'command', command: 'npm test', tool: 'Bash', cwd: '/w/hw', intent: 'Run the tests' } as never,
    { kind: 'markdown', label: 'The prompt', source: 'inline', snapshot: '/ud/judge/a1/01-inline.md' },
  ],
  choices: { approve: true, reject: true, pick: [] }, commentRequired: false, blocking: true, expiresAt: null, createdAt: new Date(Date.now() - 32_000).toISOString(),
  provenance: { paneId: 'p-mila', sessionId: 's', tabId: 't', agentName: 'Mila E.', provider: 'claude', group: 'Testing', projectId: 'hw', projectName: 'HormesisWorkspace', runId: null, nodeId: null, cwd: '/w/hw', git: null },
  state: 'pending', decision: null, delivery: { state: 'none' }, viewedAt: null, audit: [], answerChannel: 'permission-hook', ...over,
} as JudgeCard)
const design = (): JudgeCard => permission({ answerChannel: undefined, artifacts: [{ kind: 'image', source: '/r/a.png', snapshot: '/ud/a.png', label: 'a.png' }] as never })

let decide: ReturnType<typeof vi.fn>
beforeEach(() => {
  notificationCenter.reset()
  decide = vi.fn(async () => ({ ok: true as const, card: permission({ state: 'approved' }) }))
  ;(window as unknown as { workspace: Record<string, unknown> }).workspace = {
    readTextFile: vi.fn(async () => ({ ok: true, text: '# The prompt', size: 10 })),
    judge: { decide, viewed: vi.fn(async () => ({ card: null })), get: vi.fn(async () => ({ card: null })), list: vi.fn(async () => ({ cards: [] })), onUpdated: vi.fn(() => () => {}), onOpen: vi.fn(() => () => {}) },
  }
})

describe('441: a permission card allows this time only, and says so', () => {
  it('the card: "Allow (this time)", its tooltip says the next identical call asks again; ↵ still approves', async () => {
    render(<JudgeViewer card={permission()} now={Date.now()} onClose={() => {}} onOpenCard={() => {}} />)
    const allow = screen.getByRole('button', { name: ONE_TIME_ALLOW_LABEL })
    expect(allow).toHaveTextContent('Allow (this time)')
    expect(allow.getAttribute('title')).toMatch(/once.*asks again/)
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull()
    await act(async () => { fireEvent.click(allow) })
    expect(decide.mock.calls[0][0]).toMatchObject({ id: 'a1', choice: 'approve' })
    expect(screen.getByRole('status')).toHaveTextContent('Allowed this time')
  })

  it('every other card keeps "Approve"', () => {
    render(<JudgeViewer card={design()} now={Date.now()} onClose={() => {}} onOpenCard={() => {}} />)
    expect(screen.getByRole('button', { name: 'Approve' })).toHaveTextContent('Approve')
    expect(screen.queryByRole('button', { name: ONE_TIME_ALLOW_LABEL })).toBeNull()
  })

  it('its Needs-you notice and row offer the same words, and the row still approves', async () => {
    expect(approveLabel(permission())).toBe(ONE_TIME_ALLOW_LABEL)
    expect(approveLabel(design())).toBe('Approve')
    expect(judgeNoticeChoices(permission())).toEqual([ONE_TIME_ALLOW_LABEL, 'Reject'])
    expect(judgeNoticeChoices(design())).toEqual(['Approve', 'Reject'])
    // An unnamed command still offers no Allow at all (226).
    expect(judgeNoticeChoices(permission({ artifacts: [{ kind: 'command', command: null, tool: 'Bash', cwd: null, intent: null } as never] }))).toEqual(['Reject'])
    const sent = vi.fn(async () => ({ ok: true as const }))
    const judge = judgeItemData({ judgeCardId: 'a1' }, [judgeReplayNotification(permission(), Date.now()) as never], sent)!
    expect(judge.canApprove).toBe(true)
    expect(judge.approveLabel).toBe(ONE_TIME_ALLOW_LABEL)
    render(<NeedsYouItem item={{ id: 'i', kind: 'decision', paneId: 'p-mila', owner: 'Mila E.', text: 'Allow Mila E. to run npm test?', verb: 'Decide…', projectKey: 'hw', groupKey: 'hw::Testing', judgeCardId: 'a1' }} judge={judge} onOpen={() => {}} />)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: ONE_TIME_ALLOW_LABEL })) })
    expect(sent).toHaveBeenCalledWith(expect.objectContaining({ id: 'a1', choice: 'approve' }))
  })
})
