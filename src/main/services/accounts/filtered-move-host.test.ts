import { beforeEach, expect, it, vi } from 'vitest'
const h = vi.hoisted(() => ({ queue: vi.fn(), card: vi.fn(), headroom: { weekLeftPercent: 50, fiveHourLeftPercent: 50, stale: false }, pane: { paneId: 'p', sessionId: 's', kind: 'claude', claudeSessionId: 'c', displayName: 'Opus worker', domainId: 'hw', group: 'Backend', accountProfileId: 'a', cwd: '/project', lastActivityMs: 1 } }))
vi.mock('../tab-store', () => ({ tabStore: { listActiveAgentPanes: () => [h.pane], findPaneById: () => ({ leaf: { model: 'sonnet' } }) } }))
vi.mock('../pty-manager', () => ({ ptyManager: { getAgentStates: () => ({ s: 'idle' }), getMoveSnapshot: () => ({ state: 'idle' }) } }))
vi.mock('../database', () => ({ domains: {}, getDb: () => ({ select: () => ({ from: () => ({ all: () => [{ id: 'hw', name: 'Workspace' }] }) }) }) }))
vi.mock('../conversation-tail', () => ({ resolveConversationPath: async () => '/transcript', readConversationTail: async () => ({ lines: [JSON.stringify({ type: 'assistant', message: { model: 'claude-opus-4-6' } })] }) }))
vi.mock('./profiles', () => ({ accountStore: () => ({ get: (id: string) => ({ id, label: id }), resolve: (id: string) => ({ id, label: id }), snapshot: () => ({ profiles: [{ id: 'a', label: 'a' }, { id: 'b', label: 'b' }] }), claudeSpawnTarget: () => ({ ok: true }) }) }))
vi.mock('./account-facts', () => ({ headroomFor: () => h.headroom }))
vi.mock('./account-groups-host', () => ({ liveAccountGroups: () => ({ canonical: new Map(), members: new Map() }), sameAccountLive: (a: string, b: string) => a === b }))
vi.mock('./identity-host', () => ({ signInProblem: () => null }))
vi.mock('./move-when-idle-host', () => ({ moveWhenIdle: () => ({ get: () => null }), queueMoveWhenIdle: h.queue, openMoveBatch: () => ({ release: () => {} }) }))
vi.mock('../toast', () => ({ pushToast: vi.fn() }))
vi.mock('../toast-actions', () => ({ registerToastActionPrefix: vi.fn() }))
vi.mock('../judge-service', () => ({ postJudgeCard: h.card, awaitJudge: () => new Promise(() => {}) }))
import { requestFilteredMove } from './filtered-move-host'
beforeEach(() => { h.queue.mockReset(); h.card.mockReset(); h.headroom.weekLeftPercent = 50; h.headroom.fiveHourLeftPercent = 50 })
it('dry run uses the observed model, not a stale launch model, and has no effects', async () => {
  expect(await requestFilteredMove({ filter: { model: 'opus' }, dryRun: true }, { paneId: null })).toMatchObject({ ok: true, count: 1, panes: [{ model: 'claude-opus-4-6' }] })
  expect(h.queue).not.toHaveBeenCalled(); expect(h.card).not.toHaveBeenCalled()
})
it('rejects malformed input and 0% capacity before any relaunch or card', async () => {
  expect(await requestFilteredMove({ filter: { typo: 'opus' }, account: 'b' }, null)).toMatchObject({ ok: false })
  h.headroom.fiveHourLeftPercent = 0
  expect(await requestFilteredMove({ filter: {}, account: 'b' }, null)).toMatchObject({ ok: false, error: expect.stringContaining('0 %') })
  expect(h.queue).not.toHaveBeenCalled(); expect(h.card).not.toHaveBeenCalled()
})
it('API execution requests one confirmation for the frozen batch', async () => {
  h.card.mockResolvedValue({ ok: true, card: { id: 'card' } })
  expect(await requestFilteredMove({ filter: { model: 'opus' }, account: 'b' }, { paneId: null })).toMatchObject({ ok: true, status: 'awaiting-confirm', count: 1, batchId: 'card' })
  expect(h.card).toHaveBeenCalledTimes(1); expect(h.queue).not.toHaveBeenCalled()
})
