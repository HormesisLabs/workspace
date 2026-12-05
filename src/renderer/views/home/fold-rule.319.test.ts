/** 319 (founder pick 4 Oct, option B): who is on the map. Sleepers are off it by default (a global setting) and a group's
 *  own toggle overrides it either way; the Archived tier is never a card; a suspended pane's restore repaint is not
 *  activity (measured 3 Oct 19:59: all 27 suspended BirdBite panes' last output within 10 ms, at the restore). */
import { describe, expect, it } from 'vitest'
import type { HomeAgent } from '../home-map-model'
import { asleepShownFor, asleepStaysVisible, foldAsleep, readAsleepGroups, readAsleepOnMap, toggleAsleepGroup, type FoldFacts } from './fold-rule'

const NOW = 1_800_000_000_000, H = 3_600_000, M = 60_000
const facts: FoldFacts = { now: NOW, windowMs: 2 * H, open: new Set() }
const asleep = (id: string, group = 'Ops', o: Partial<HomeAgent> = {}): HomeAgent => ({ paneId: id, tabId: `t-${id}`, sessionId: id, title: id, projectId: 'bb', group, state: 'asleep', asleep: true, archivedAt: NOW - 30 * H, ...o } as HomeAgent)
const live = (id: string, o: Partial<HomeAgent> = {}): HomeAgent => ({ paneId: id, tabId: `t-${id}`, sessionId: id, title: id, projectId: 'bb', group: 'Ops', state: 'idle', ...o } as HomeAgent)

describe('319 · a suspended pane\'s output is not activity', () => {
  // The founder's case: suspended until revealed, its only "activity" the restore repaint a minute ago.
  const repainted = live('bb1', { state: 'unknown', availability: 'suspended', lastOutputAt: NOW - M, activity: { latest: { observedAt: NOW - M } } as HomeAgent['activity'] })
  it('a suspended pane that only repainted at restore folds', () => expect(asleepStaysVisible(repainted, facts)).toBe(false))
  it('the human touching it keeps it', () => expect(asleepStaysVisible(repainted, { ...facts, recent: { 't-bb1': NOW - 10 * M } })).toBe(true))
  it('a LIVE idle pane that printed within the window still stays (output is activity while it runs)', () => expect(asleepStaysVisible(live('x', { lastOutputAt: NOW - M }), facts)).toBe(true))
  it('a stuck or exited pane is never hidden, whatever it printed', () => {
    expect(asleepStaysVisible({ ...repainted, availability: 'stuck' }, facts)).toBe(true)
    expect(asleepStaysVisible({ ...repainted, availability: 'exited' }, facts)).toBe(true)
  })
  it('the founder\'s scale: 27 suspended BirdBite panes repainted at 19:40:11 all fold; 8 stuck stay', () => {
    const at = NOW - 20 * M
    const fleet = [...Array.from({ length: 27 }, (_, i) => live(`s${i}`, { state: 'unknown', availability: 'suspended', lastOutputAt: at + (i % 10) })),
      ...Array.from({ length: 8 }, (_, i) => live(`k${i}`, { state: 'unknown', availability: 'stuck', lastOutputAt: at }))]
    const r = foldAsleep(fleet, facts)
    expect(r.shown.map(a => a.paneId)).toEqual(Array.from({ length: 8 }, (_, i) => `k${i}`))
    expect(r.folded).toEqual({ 'bb::Ops': 27 })
  })
})

describe('319 · off the map by default, a group can override', () => {
  const fleet = [asleep('a1'), asleep('a2'), asleep('b1', 'Backend'), asleep('lead', 'Lead', { asleepLead: true })]
  it('the global setting reads off unless it is exactly "1"', () => {
    expect(readAsleepOnMap(null)).toBe(false)
    expect(readAsleepOnMap('true')).toBe(false)
    expect(readAsleepOnMap('1')).toBe(true)
  })
  it('default: every sleeper folds into the drawer; a lead stays', () => {
    const r = foldAsleep(fleet, { ...facts, showGroup: asleepShownFor(false, {}) })
    expect(r.shown.map(a => a.paneId)).toEqual(['lead'])
    expect(r.foldedAgents.map(a => a.paneId)).toEqual(['a1', 'a2', 'b1'])
  })
  it('a group set to show draws its sleepers as cards; the others stay in the drawer (still counted)', () => {
    const r = foldAsleep(fleet, { ...facts, showGroup: asleepShownFor(false, { 'bb::Ops': 'show' }) })
    expect(r.shown.map(a => a.paneId).sort()).toEqual(['a1', 'a2', 'lead'])
    expect(r.foldedAgents.map(a => a.paneId)).toEqual(['b1'])
    expect(r.folded).toEqual({ 'bb::Ops': 2, 'bb::Backend': 1 })
  })
  it('global on: every sleeper is a card unless its group hides them', () => {
    const r = foldAsleep(fleet, { ...facts, showGroup: asleepShownFor(true, { 'bb::Backend': 'hide' }) })
    expect(r.foldedAgents.map(a => a.paneId)).toEqual(['b1'])
  })
  it('a group toggle flips that group, and an override equal to the global setting is dropped', () => {
    expect(toggleAsleepGroup(false, {}, ['bb::Ops'])).toEqual({ 'bb::Ops': 'show' })
    expect(toggleAsleepGroup(false, { 'bb::Ops': 'show' }, ['bb::Ops'])).toEqual({})
    expect(toggleAsleepGroup(true, {}, ['bb::Ops'])).toEqual({ 'bb::Ops': 'hide' })
    expect(toggleAsleepGroup(true, { 'bb::Ops': 'hide' }, ['bb::Ops'])).toEqual({})
  })
  it('stored overrides survive bad storage: only show/hide values are read', () => {
    expect(readAsleepGroups(null)).toEqual({})
    expect(readAsleepGroups('not json')).toEqual({})
    expect(readAsleepGroups('[1]')).toEqual({})
    expect(readAsleepGroups('{"a::b":"show","c::d":"maybe","e::f":"hide"}')).toEqual({ 'a::b': 'show', 'e::f': 'hide' })
  })
})

describe('319 · the Archived tier', () => {
  const tier = asleep('old', 'Ops', { archivedTier: true })
  it('is never a card, even in a group shown on the map, and is listed apart (not counted as asleep)', () => {
    const r = foldAsleep([tier, asleep('a1')], { ...facts, showGroup: () => true })
    expect(r.shown.map(a => a.paneId)).toEqual(['a1'])
    expect(r.archivedTier.map(a => a.paneId)).toEqual(['old'])
    expect(r.folded).toEqual({ 'bb::Ops': 1 })
  })
  it('the human touching it does not draw it; open work or a pending ask does', () => {
    expect(asleepStaysVisible(tier, { ...facts, recent: { 't-old': NOW - M } })).toBe(false)
    expect(asleepStaysVisible(tier, { ...facts, open: new Set(['old']) })).toBe(true)
  })
})
