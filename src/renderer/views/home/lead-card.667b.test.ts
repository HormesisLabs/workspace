/** 667b (founder's pick on card 84b83e9e, "Same height as the lead"): the Secretary's card takes the lead's box. The one
 *  size rule says so, so the paint, the slot cells, the saved anchors and Arrange agree; no other side role changes. */
import { describe, expect, it } from 'vitest'
import type { HomeMapNode } from '../home-map-model'
import { contentBox } from '../home-traffic'
import { CARD_BASE_H, CARD_BASE_W } from './card-width'
import { cardHeightOf } from './group-slots'
import { isLeadCard } from './lead-card'

const node = (name: string, role: string, extra: Partial<HomeMapNode> = {}) => ({ id: name, kind: 'agent', title: name, x: 0, y: 0, leadership: true, agent: { paneId: name, sessionId: name, title: name, agentIdentity: { name, role, source: 'automatic' } }, ...extra }) as unknown as HomeMapNode
const paired = { pairedWith: { paneId: 'lead', name: 'Lena T.' } }

describe('667b · the Secretary takes the lead\'s box', () => {
  it('a Secretary paired with its lead is lead-sized', () => {
    const s = node('Secretary', 'Secretary', paired)
    expect(isLeadCard(s)).toBe(true)
    expect(cardHeightOf(s)).toBe(CARD_BASE_H.lead)
    const b = contentBox(s)
    expect(b.bottom - b.top).toBe(CARD_BASE_H.lead)
    expect(b.right - b.left).toBe(CARD_BASE_W.lead)
  })
  it('so is one with no lead in its project, and one that was renamed', () => {
    expect(isLeadCard(node('Secretary', 'Secretary', { leadership: false } as Partial<HomeMapNode>))).toBe(true)
    expect(isLeadCard(node('Ava W.', 'Secretary', paired))).toBe(true)
  })
  it('every other pair beside a lead keeps the worker\'s box (335 r6)', () => {
    for (const role of ['Codex pair', 'Codex reviewer', 'Inspector', 'Approvals helper']) {
      const p = node(`Hana Z. — ${role}`, role, paired)
      expect(isLeadCard(p), role).toBe(false)
      expect(cardHeightOf(p), role).toBe(CARD_BASE_H.worker)
    }
  })
  it('a lead is lead-sized and a worker is not, as before', () => {
    expect(isLeadCard(node('Lena T. — Lead', 'Lead'))).toBe(true)
    expect(isLeadCard(node('Nils Y. — Worker', 'Worker', { leadership: false } as Partial<HomeMapNode>))).toBe(false)
  })
})
