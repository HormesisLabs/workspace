import { describe, expect, it } from 'vitest'
import { leadRoleTitle, shownTabTitle } from './lead-title'
import type { LeafNode, SplitNode } from './splitTree'

/** N3 (359): a lead with a recorded role is named by it; its title is its last task; a human's name always wins. */
const leaf = (over: Partial<LeafNode> = {}): LeafNode => ({ kind: 'leaf', id: 'p', sessionId: 's', paneKind: 'claude', ...over })
const UMA = { name: 'Uma D. — Marketing Lead', role: 'Marketing Lead', source: 'user' as const }
const tab = (title: string, l: LeafNode, userRenamed?: boolean) => ({ title, tree: l, ...(userRenamed ? { userRenamed } : {}) })

describe('leadRoleTitle', () => {
  it("Uma D.'s real shape: named by her identity, the terminal title (✳ stripped) is her last task", () => {
    expect(leadRoleTitle(tab('✳ Hormesis Marketing format study', leaf({ agentIdentity: UMA })))).toEqual({ label: 'Uma D. — Marketing Lead', task: 'Hormesis Marketing format study' })
    expect(shownTabTitle(tab('✳ Hormesis Marketing format study', leaf({ agentIdentity: UMA })))).toBe('Uma D. — Marketing Lead')
  })

  it('a spinner frame, a shell prompt, or the name itself is no task', () => {
    expect(leadRoleTitle(tab('⠋ Launch checklist', leaf({ agentIdentity: UMA })))?.task).toBe('Launch checklist')
    expect(leadRoleTitle(tab('alexmorgan@Morgans-MBP:~/Work/x', leaf({ agentIdentity: UMA })))).toEqual({ label: UMA.name })
    expect(leadRoleTitle(tab('Uma D. — Marketing Lead', leaf({ agentIdentity: UMA })))).toEqual({ label: UMA.name })
    expect(leadRoleTitle(tab('', leaf({ agentIdentity: UMA })))).toEqual({ label: UMA.name })
  })

  it('a name the human set always wins: the tab renamed, or any pane renamed', () => {
    expect(leadRoleTitle(tab('BirdBite marketing', leaf({ agentIdentity: UMA }), true))).toBeNull()
    expect(leadRoleTitle(tab('✳ x', leaf({ agentIdentity: UMA, userTitle: 'PROD Lead: production' })))).toBeNull()
    expect(shownTabTitle(tab('BirdBite marketing', leaf({ agentIdentity: UMA }), true))).toBe('BirdBite marketing')
  })

  it('lead:true ("Lead") and a PM role count; a worker, a side role, an automatic label or no identity do not', () => {
    expect(leadRoleTitle(tab('t', leaf({ agentIdentity: { name: 'Lena T. — Lead', role: 'Lead', source: 'user' } })))?.label).toBe('Lena T. — Lead')
    expect(leadRoleTitle(tab('t', leaf({ agentIdentity: { name: 'Pia K. — Project manager', role: 'Project manager', source: 'user' } })))?.label).toBe('Pia K. — Project manager')
    expect(leadRoleTitle(tab('t', leaf({ agentIdentity: { name: 'Uma A. (4) — BirdBite marketing', role: 'BirdBite marketing', source: 'automatic' } })))).toBeNull()
    expect(leadRoleTitle(tab('t', leaf({ agentIdentity: { name: 'Lead', role: 'Lead', source: 'automatic' } })))).toBeNull()
    expect(leadRoleTitle(tab('t', leaf({ agentIdentity: { name: 'Hana Z. — Codex pair', role: 'Codex pair', source: 'user' } })))).toBeNull()
    expect(leadRoleTitle(tab('t', leaf({ agentIdentity: { name: 'Will O. — Approvals helper', role: 'Approvals helper', source: 'user' } })))).toBeNull()
    expect(leadRoleTitle(tab('Hormesis Workspace PM', leaf()))).toBeNull()
  })

  it("reads the tab's only agent pane, in either split order (as the tab title does)", () => {
    const lead = leaf({ id: 'a', agentIdentity: UMA }), shell = leaf({ id: 'b', paneKind: 'shell' })
    const split = (a: SplitNode, b: SplitNode): SplitNode => ({ kind: 'branch', id: 'sp', direction: 'right', a, b })
    expect(leadRoleTitle({ title: 'Launch copy', tree: split(lead, shell) })).toEqual({ label: UMA.name, task: 'Launch copy' })
    expect(leadRoleTitle({ title: 'Launch copy', tree: split(shell, lead) })).toEqual({ label: UMA.name, task: 'Launch copy' })
    expect(leadRoleTitle(tab('x', leaf({ paneKind: 'shell', agentIdentity: UMA })))).toBeNull()
  })

  it('several agents in one tab keep their composite title: no lead takes it over', () => {
    const worker = leaf({ id: 'c', paneKind: 'codex', agentIdentity: { name: 'Ben G. — Billing tests', role: 'Billing tests', source: 'automatic' } })
    const split = (a: SplitNode, b: SplitNode): SplitNode => ({ kind: 'branch', id: 'sp', direction: 'right', a, b })
    expect(leadRoleTitle({ title: 'Launch copy · Billing tests', tree: split(leaf({ id: 'a', agentIdentity: UMA }), worker) })).toBeNull()
    expect(shownTabTitle({ title: 'Launch copy · Billing tests', tree: split(worker, leaf({ id: 'a', agentIdentity: UMA })) })).toBe('Launch copy · Billing tests')
  })
})
