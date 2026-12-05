import { expect, it, vi } from 'vitest'
const source = vi.hoisted(() => ({ get: null as any, refresh: null as any }))
vi.mock('./pty-manager', () => ({ ptyManager: { setBudgetPrioritySource: (get: any, refresh: any) => Object.assign(source, { get, refresh }) } }))
const state = vi.hoisted(() => ({ roles: new Map<string, string>(), reviews: [] as any[], asks: [] as any[] }))
const anyId = (id: string) => ({ id: `pane-${id.replace('former-', '')}` })
vi.mock('./tab-store', () => ({ tabStore: {
  findPaneByAnyId: (id: string) => ({ leaf: anyId(id) }),
  // 624: the refresh resolves every target at once; the same answer per id as findPaneByAnyId above.
  resolvePanesByAnyId: (ids: Iterable<string>) => new Map([...ids].map(id => [id.trim(), anyId(id.trim())])),
  findPaneBySessionId: (id: string) => ({ leaf: { id: `pane-${id}`, agentIdentity: { role: state.roles.get(id) } } }),
} }))
vi.mock('./agent-interactions', () => ({ interactions: () => ({ openReviewTargets: async () => state.reviews }) }))
vi.mock('./toast', () => ({ founderAsks: () => state.asks }))
import { installBudgetPriorities } from './budget-priority-host'
it('538: derives priority from roles, open reviews and founder asks; closing a review removes its priority', async () => {
  installBudgetPriorities()
  state.roles.set('role', 'Release reviewer')
  state.reviews = [{ sessionId: 'old-session', paneId: 'pane-review' }]
  state.asks = [{ sessionId: 'former-ask' }]
  await source.refresh()
  expect(source.get('role')).toBe('reviewer')
  expect(source.get('review')).toBe('reviewer')
  expect(source.get('ask')).toBe('founder-ask')
  expect(source.get('ordinary')).toBe('fifo')
  state.reviews = []
  await source.refresh()
  expect(source.get('review')).toBe('fifo')
})
