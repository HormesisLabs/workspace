import { describe, expect, it, vi } from 'vitest'

vi.mock('./tab-store', () => ({ tabStore: { listActiveAgentPanes: () => [] } }))
vi.mock('./brief-cover', () => ({ paneSender: () => ({}) }))
import { isLeadPane } from './lead-ownership'

/** 439 s2: who may share a key (workspace.secrets.share) is a lead by Workspace's own record, the same one lead routing
 *  uses: the Lead sidebar group, a user-sourced Lead role, or a fleet's chief. A Codex pair or an inspector is never one. */
const rows = [
  { paneId: 'p-group', group: 'Lead', agentIdentity: { name: 'Uma D.', role: 'Lead', source: 'manual' } },
  { paneId: 'p-role', group: 'Frontend', agentIdentity: { name: 'Lena T.', role: 'Lead', source: 'user' } },
  { paneId: 'p-chief', group: 'Backend', fleetRole: 'chief' },
  { paneId: 'p-worker', group: 'Backend', spawnedByPaneId: 'p-group' },
  { paneId: 'p-pair', group: 'Lead', agentIdentity: { name: 'Hana Z. — Codex pair', role: 'Codex pair', source: 'user' } },
  { paneId: 'p-self', group: 'Backend', agentIdentity: { name: 'Wes', role: 'Lead', source: 'agent' } },
] as never

describe('439 s2: isLeadPane', () => {
  it('a Lead-group pane, a user-made Lead and a fleet chief are leads', () => {
    expect(isLeadPane('p-group', rows)).toBe(true)
    expect(isLeadPane('p-role', rows)).toBe(true)
    expect(isLeadPane('p-chief', rows)).toBe(true)
  })
  it('a worker, a Codex pair in the Lead group, a self-declared role and an unknown pane are not', () => {
    expect(isLeadPane('p-worker', rows)).toBe(false)
    expect(isLeadPane('p-pair', rows)).toBe(false)
    expect(isLeadPane('p-self', rows)).toBe(false)
    expect(isLeadPane('p-gone', rows)).toBe(false)
  })
})
