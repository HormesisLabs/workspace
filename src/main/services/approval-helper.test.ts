import { describe, it, expect, vi } from 'vitest'
import { HELPER_ROLE, PROJECT_HELPER, isExpensive, routineCoordinator, type HelperPane } from './approval-helper'
import { isSideRole } from '../../shared/lead-membership'
const lead: HelperPane = { paneId: 'lead', sessionId: 's-lead', name: 'Lead', projectId: 'p', kind: 'claude', model: 'claude-fable-5-1', lead: true }
const helper: HelperPane = { paneId: 'helper', sessionId: 's-helper', name: 'Helper', projectId: 'p', kind: 'claude', model: 'opus', helperFor: 'lead', available: true }
const projectHelper: HelperPane = { ...helper, paneId: 'project-helper', sessionId: 's-ph', helperFor: PROJECT_HELPER }

describe('505 routing table by owner model (founder, 26 Oct 19:55)', () => {
  it.each([
    ['Fable lead', { model: 'claude-fable-5-1' }, 'helper'],
    ['bare fable', { model: 'fable' }, 'helper'],
    ['Codex lead', { kind: 'codex', model: undefined }, 'helper'],
    ['Codex reviewer (not a lead)', { kind: 'codex', model: 'gpt-5.5-codex', lead: false }, 'helper'],
    ['Fable integrator (not a lead)', { model: 'claude-fable-5-1', lead: false }, 'helper'],
    ['Opus lead', { model: 'opus' }, 'lead'],
    ['Sonnet lead', { model: 'claude-sonnet-5-5' }, 'lead'],
    ['Claude with no recorded model', { model: undefined }, 'lead'],
    ['a name that only contains fable', { model: 'not-fable' }, 'lead'],
  ] as const)('%s', (_what, over, to) => {
    expect(routineCoordinator({ ...lead, ...over } as HelperPane, [helper], vi.fn()).paneId).toBe(to)
  })
  it('the lead\'s own helper first, then the project helper, then any other helper in the project', () => {
    const other = { ...helper, paneId: 'other-helper', helperFor: 'other-lead' }
    expect(routineCoordinator(lead, [other, projectHelper, helper], vi.fn()).paneId).toBe('helper')
    expect(routineCoordinator(lead, [other, projectHelper], vi.fn()).paneId).toBe('project-helper')
    expect(routineCoordinator(lead, [other], vi.fn()).paneId).toBe('other-helper')
    expect(routineCoordinator(lead, [{ ...helper, available: false }, projectHelper], vi.fn()).paneId).toBe('project-helper')
  })
  it('a codex reviewer with no lead link uses the project helper', () => {
    const reviewer: HelperPane = { paneId: 'rev', sessionId: 's-rev', name: 'Rev', projectId: 'p', kind: 'codex' }
    expect(routineCoordinator(reviewer, [projectHelper], vi.fn()).paneId).toBe('project-helper')
  })
  it('no loop: a helper is never re-routed, whatever it runs; a Fable/Codex helper is no helper', () => {
    const missing = vi.fn()
    expect(routineCoordinator({ ...projectHelper, model: 'claude-fable-5-1' }, [helper], missing).paneId).toBe('project-helper')
    expect(routineCoordinator(lead, [{ ...helper, model: 'claude-fable-5-1', helperFor: PROJECT_HELPER }], missing).paneId).toBe('lead')
    expect(missing).toHaveBeenCalledWith(lead, 'none')
  })
  it('the owner itself is never its own helper', () => {
    expect(routineCoordinator({ ...lead, paneId: 'helper' }, [helper], vi.fn()).paneId).toBe('helper')
  })
  it.each([
    ['no helper', [], 'none'],
    ['another project only', [{ ...helper, projectId: 'other' }], 'none'],
    ['a helper not on Opus', [{ ...helper, model: 'fable' }], 'ambiguous'],
    ['two own helpers', [helper, { ...helper, paneId: 'duplicate' }], 'ambiguous'],
    ['own helper not up, nothing else', [{ ...helper, available: false }], 'unavailable'],
    ['own helper with no session', [{ ...helper, sessionId: '' }], 'unavailable'],
  ] as const)('%s → owner kept, reported', (_what, panes, why) => {
    const missing = vi.fn()
    expect(routineCoordinator(lead, [...panes] as HelperPane[], missing)).toBe(lead)
    expect(missing).toHaveBeenCalledExactlyOnceWith(lead, why)
  })
  it('leadsOnly keeps a non-lead\'s own notices with it', () => {
    expect(routineCoordinator({ ...lead, lead: false }, [helper, projectHelper], vi.fn(), { leadsOnly: true }).paneId).toBe('lead')
    expect(routineCoordinator(lead, [helper], vi.fn(), { leadsOnly: true }).paneId).toBe('helper')
  })
  it('expensive = Codex, or Fable on Claude', () => {
    expect([isExpensive({ kind: 'codex' }), isExpensive({ kind: 'claude', model: 'fable' }), isExpensive({ kind: 'claude', model: 'opus' }), isExpensive({ kind: 'shell', model: 'fable' })]).toEqual([true, true, false, false])
  })
  it('the helper role is a 335 side role (never a lead, drawn beside it)', () => {
    expect(isSideRole({ role: HELPER_ROLE })).toBe(true)
  })
})

describe('T-65DHC7 a helper runs on Sonnet (the default) or Opus, never another model', () => {
  it.each([
    ['Sonnet helper', 'claude-sonnet-5-5', 'helper', null],
    ['bare sonnet', 'sonnet', 'helper', null],
    ['Opus helper', 'claude-opus-5-5', 'helper', null],
    ['Fable "helper"', 'claude-fable-5-1', 'lead', 'ambiguous'],
    ['Haiku "helper"', 'claude-haiku-5-5', 'lead', 'ambiguous'],
    ['no recorded model', undefined, 'lead', 'ambiguous'],
  ] as const)('%s', (_what, model, to, why) => {
    const missing = vi.fn()
    expect(routineCoordinator(lead, [{ ...helper, model }], missing).paneId).toBe(to)
    if (why) expect(missing).toHaveBeenCalledWith(lead, why)
    else expect(missing).not.toHaveBeenCalled()
  })
})
