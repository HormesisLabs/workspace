/** 667b (founder on card 2ac89e38: "It should be very noticeable somehow"): on the real map the Secretary's card wears its
 *  own mark and accent beside the lead, and is still not a lead. 683: the project header no longer offers "Ask the
 *  Secretary"; the card is always there instead. */
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Domain } from '../../shared/types'
import { useDomainStore } from '../stores/domainStore'
import { HomeActivityMap } from './HomeActivityMap'
import type { HomeAgent } from './home-map-model'
import { CARD_BASE_W } from './home/card-width'

const NOW = 1_800_000_000_000
const domain = (id: string, name: string) => ({ id, name, createdAt: '2026-05-01', parentId: null, icon: null, iconDataUrl: null, colorId: null, isActive: true, trashedAt: null, pinOrder: 0 }) as unknown as Domain
const agent = (paneId: string, group: string, extra: Partial<HomeAgent> = {}): HomeAgent => ({ paneId, sessionId: paneId, tabId: `t-${paneId}`, title: paneId, state: 'idle', projectId: 'project', projectName: 'HormesisWorkspace', group, ...extra })
const lead = agent('lead', 'Lead', { title: 'Lena T. — Lead', state: 'working', agentIdentity: { name: 'Lena T. — Lead', role: 'Lead', source: 'user' } })
const secretary = (extra: Partial<HomeAgent> = {}) => agent('sec', 'Lead', { title: 'Secretary', agentIdentity: { name: 'Secretary', role: 'Secretary', source: 'automatic' }, ...extra })
const worker = agent('w1', 'Backend', { title: 'Nils Y. — Backend worker', state: 'working' })
const card = (title: string) => [...document.querySelectorAll<SVGGElement>('[data-home-agent]')].find(g => g.getAttribute('aria-label')?.startsWith(title))!

beforeEach(() => {
  vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  localStorage.clear(); vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
  useDomainStore.setState({ domains: [domain('project', 'HormesisWorkspace')] })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); useDomainStore.setState({ domains: [] }) })

describe('667b · the Secretary is obvious on Home', () => {
  const props = () => ({ runs: [], receipts: [], query: '', now: NOW, onAgent: vi.fn(), onRun: vi.fn(), onInspect: vi.fn() })

  it('its card wears the Secretary mark and accent, beside the lead, and is not a lead', () => {
    render(<HomeActivityMap {...props()} agents={[lead, worker, secretary()]} />)
    const s = card('Secretary'), l = card('Lena T.')
    expect(s.hasAttribute('data-secretary')).toBe(true)
    expect(s.querySelector('[data-icon="secretary"]')).not.toBeNull()
    // Not a second lead: a worker's role, no LEAD tag, and the lead keeps both.
    expect(s.getAttribute('data-role')).toBe('worker')
    expect(s.querySelector('.home-lead-tag')).toBeNull()
    expect(l.hasAttribute('data-secretary')).toBe(false)
    expect(l.querySelector('.home-lead-tag')).not.toBeNull()
    // Beside its lead: the same Leads group, to the lead's right, on its row.
    expect(s.getAttribute('data-group-key')).toBe(l.getAttribute('data-group-key'))
    expect(Number(s.getAttribute('data-world-x'))).toBeGreaterThan(Number(l.getAttribute('data-world-x')))
    expect(Math.abs(Number(s.getAttribute('data-world-y')) - Number(l.getAttribute('data-world-y')))).toBeLessThan(Number(l.getAttribute('data-world-h')))
    // No other card is marked.
    expect(document.querySelectorAll('[data-home-agent][data-secretary]')).toHaveLength(1)
  })

  // Founder's pick on card 84b83e9e ("Same height as the lead"; his question on 47a00f07: "why different size ?").
  it.each([['idle', {}], ['working', { state: 'working' }], ['asleep', { asleep: true }]] as const)('its card is the lead\'s size when it is %s: same height, same top edge', (_state, extra) => {
    render(<HomeActivityMap {...props()} agents={[lead, worker, secretary(extra)]} />)
    const s = card('Secretary'), l = card('Lena T.'), num = (g: Element, k: string) => Number(g.getAttribute(`data-world-${k}`))
    expect(num(s, 'h')).toBe(num(l, 'h'))
    expect(num(s, 'y')).toBe(num(l, 'y'))
    expect(num(s, 'w')).toBeGreaterThanOrEqual(CARD_BASE_W.lead)
    // Still not a lead, and a worker beside them keeps the worker's box.
    expect(s.getAttribute('data-role')).toBe('worker')
    expect(num(card('Nils Y.'), 'w')).toBe(CARD_BASE_W.worker)
  })

  it('a renamed Secretary still says what it is: the tag "Secretary"', () => {
    render(<HomeActivityMap {...props()} agents={[lead, worker, secretary({ title: 'Ava W.', agentIdentity: { name: 'Ava W.', role: 'Secretary', source: 'automatic' } })]} />)
    expect(card('Ava W.').querySelector('.home-secretary-tag')?.textContent).toBe('Secretary')
    cleanup()
    render(<HomeActivityMap {...props()} agents={[lead, worker, secretary()]} />)
    expect(card('Secretary').querySelector('.home-secretary-tag')).toBeNull() // its name already says it
  })

  // 683 (founder, 22 Nov: "this is a bit cut for all", "there's no point to have it"): the header's "Ask the Secretary" is
  // gone for every project; the Secretary is always a card instead (home/fold-rule.ts), opened like any card.
  it.each([['on the map', { onMap: true, asleep: false }], ['asleep on the map', { onMap: true, asleep: true }], ['handed over folded', { onMap: false, asleep: true }]] as const)('683: a project with a Secretary %s has no "Ask the Secretary" in its header', (_case, { onMap, asleep }) => {
    render(<HomeActivityMap {...props()} agents={onMap ? [lead, worker, secretary({ asleep })] : [lead, worker]} foldedAgents={onMap ? undefined : [secretary({ asleep })]} />)
    expect(screen.queryByRole('button', { name: /Ask the Secretary/ })).toBeNull()
    expect(document.querySelector('.home-ask-secretary')).toBeNull()
    expect(document.querySelector('[data-container-header] [data-icon="secretary"]')).toBeNull()
  })

  it('a project without a Secretary shows no Secretary mark', () => {
    render(<HomeActivityMap {...props()} agents={[lead, worker]} />)
    expect(document.querySelector('[data-icon="secretary"]')).toBeNull()
  })
})
