import { describe, expect, it } from 'vitest'
import { resumeAccountPlan, type ResumeAccountFacts } from './resume-account'

/** 652 item 1 (BirdBite, 18 Nov): a resume runs on the account asked for, or on one with room when its own is at its limit. */
const base: ResumeAccountFacts = { pane: { accountId: 'ndv5' }, holderId: null, named: null, currentBlocked: null, best: { id: 'max2', label: 'MAX2', weekLeft: 62 }, sameAccount: () => false }

describe('652: resumeAccountPlan', () => {
  it('a named account other than the pane\'s: move the pane there, then resume', () => {
    expect(resumeAccountPlan({ ...base, named: { id: 'w4n8', label: 'MAX' } })).toEqual({ kind: 'move', to: 'w4n8', chosen: 'named' })
  })
  it('the pane\'s own account (or the same login on another folder) named: resume as it is', () => {
    expect(resumeAccountPlan({ ...base, named: { id: 'ndv5', label: 'prev' } })).toEqual({ kind: 'as-is' })
    expect(resumeAccountPlan({ ...base, named: { id: 'twin', label: 'twin' }, sameAccount: (a, b) => [a, b].sort().join() === 'ndv5,twin' })).toEqual({ kind: 'as-is' })
  })
  it('an unknown account is refused', () => {
    expect(resumeAccountPlan({ ...base, named: 'unknown' })).toMatchObject({ kind: 'refuse' })
  })
  it('no account named, pinned account at its limit, another with room: move to the one with room, saying why', () => {
    expect(resumeAccountPlan({ ...base, currentBlocked: 'hit its usage limit' })).toEqual({ kind: 'move', to: 'max2', chosen: 'headroom', why: 'its account hit its usage limit; MAX2 has 62 % of its week left' })
  })
  it('no account named and the pinned account has room, or nowhere has room: resume as it is', () => {
    expect(resumeAccountPlan(base)).toEqual({ kind: 'as-is' })
    expect(resumeAccountPlan({ ...base, currentBlocked: 'hit its usage limit', best: null })).toEqual({ kind: 'as-is' })
  })
  it('no pane holds the conversation: open the new pane on the named account (or the one with room), copied from its holder', () => {
    expect(resumeAccountPlan({ ...base, pane: null, holderId: 'ndv5', named: { id: 'w4n8', label: 'MAX' } })).toEqual({ kind: 'open-on', to: 'w4n8', from: 'ndv5', chosen: 'named' })
    expect(resumeAccountPlan({ ...base, pane: null, holderId: 'ndv5', currentBlocked: 'hit its usage limit' })).toMatchObject({ kind: 'open-on', to: 'max2', from: 'ndv5', chosen: 'headroom' })
    expect(resumeAccountPlan({ ...base, pane: null, holderId: null, named: { id: 'w4n8', label: 'MAX' } })).toEqual({ kind: 'open-on', to: 'w4n8', from: null, chosen: 'named' })
  })
})
