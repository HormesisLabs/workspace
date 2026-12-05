/** 674 · the human filing a tab under Lead still makes a lead (PM ruling 1: the Lead group alone no longer does). */
import { describe, expect, it, vi } from 'vitest'
import { humanSetTabGroup, type HumanFilingStore } from './human-lead-filing'
import type { LeafNode, SplitNode } from '../../shared/splitTree'

const leaf = (id: string, o: Partial<LeafNode> = {}): LeafNode => ({ kind: 'leaf', id, sessionId: `s-${id}`, paneKind: 'claude', ...o }) as LeafNode
const store = (tree: SplitNode): HumanFilingStore & { calls: string[] } => {
  const calls: string[] = []
  return { calls, get: () => ({ tree, group: 'Research' }), promoteLead: vi.fn((id: string) => { calls.push(`promote ${id}`) }), setTabGroup: vi.fn((_t: string, g: string | null, o?: { byHuman?: boolean }) => { calls.push(`group ${g}${o?.byHuman ? ' (human)' : ''}`) }) }
}

describe('674 · humanSetTabGroup', () => {
  it("an agent's consultant the human drags into Lead is promoted first, then filed", () => {
    const s = store(leaf('c', { spawnedByPaneId: 'big', agentIdentity: { name: 'Quill Y. — Consultant', role: 'Consultant', source: 'automatic' } }))
    expect(humanSetTabGroup(s, 't', 'Lead')).toEqual(['c'])
    expect(s.calls).toEqual(['promote c', 'group Lead (human)'])
  })
  it('no promotion: another group, a lead already, a pane the human made, a side role, a shell', () => {
    const cases: LeafNode[] = [
      leaf('lead', { spawnedByPaneId: 'big', agentIdentity: { name: 'Felix X. — PROD Lead', role: 'PROD Lead', source: 'user' } }),
      leaf('own', { agentIdentity: { name: 'Mila Z. — Agent', role: 'Agent', source: 'automatic' } }),
      leaf('pair', { kind: 'leaf', spawnedByPaneId: 'big', paneKind: 'codex', agentIdentity: { name: 'Hana Z. — Codex pair', role: 'Codex pair', source: 'automatic' } }),
      leaf('sh', { paneKind: 'shell', spawnedByPaneId: 'big' }),
    ]
    for (const l of cases) { const s = store(l); expect(humanSetTabGroup(s, 't', 'Lead'), l.id).toEqual([]); expect(s.calls).toEqual(['group Lead (human)']) }
    const s = store(leaf('c', { spawnedByPaneId: 'big', agentIdentity: { name: 'Q — Consultant', role: 'Consultant', source: 'automatic' } }))
    expect(humanSetTabGroup(s, 't', 'Research')).toEqual([])
    expect(s.calls).toEqual(['group Research (human)'])
  })
})
