import { describe, expect, it } from 'vitest'
import { LEAVE, ROTATE, rotationCard } from './rotation-card'
import type { AccountFacts, RotationCardInput } from './host'

/**
 * 234 · the founder's "Rotate the agent" card (founder.png): the subject read "Default Claude (previous account): rotate 1
 * agent over the context threshold?", the card offered picks AND Approve/Reject, and the options didn't say what happens.
 */
const account = (over: Partial<AccountFacts> = {}): AccountFacts => ({ id: 'acct_q7m2k9xz', label: 'Default Claude (previous account)', tokensLeft: null, tokensPerHour: null, hoursToReset: null, wallAt: null, weekLeftPercent: null, ...over })
const nora = { paneId: 'p-nora', name: 'Nora F. — Agent', contextPerTurn: 412_000, why: 'over its 350k cap', compactions: 2, dies: ['a background build (npm run dev)'] }
const input = (over: Partial<RotationCardInput> = {}): RotationCardInput => ({ account: account(), level: 'watch', agents: [nora], ...over })

describe('234 · the rotation card', () => {
  it('one agent: the subject line says who, how big, what was tried and what rotating does, in one line', () => {
    const c = rotationCard(input(), 'alexmo@mail.test')
    expect(c.question).toBe('Nora F. is over its context cap: ~412k/turn · compacted 2× · rotate with its hand-off note?')
    expect(c.question).not.toMatch(/\n/)
    // The title says the same (the viewer shows no second line for it).
    expect(c.title).toBe(c.question)
  })

  it('never compacted: the line leaves the compaction out', () => {
    expect(rotationCard(input({ agents: [{ ...nora, compactions: 0 }] }), null).question).toBe('Nora F. is over its context cap: ~412k/turn · rotate with its hand-off note?')
  })

  it('several agents: named, and the per-agent numbers are in the explanation', () => {
    const daniel = { ...nora, paneId: 'p-daniel', name: 'Daniel E. — Agent', contextPerTurn: 380_000, compactions: 1 }
    const c = rotationCard(input({ agents: [nora, daniel] }), null)
    expect(c.question).toBe('Nora F. and Daniel E. are over their context caps: rotate them with their hand-off notes?')
    expect(c.text).toMatch(/\*\*Nora F\.\*\* · ~412k\/turn/)
    expect(c.text).toMatch(/\*\*Daniel E\.\*\* · ~380k\/turn/)
  })

  it('a pick card: picks only — no Approve or Reject beside them; Leave is the default', () => {
    expect(rotationCard(input(), null).choices).toEqual({ approve: false, reject: false, pick: [ROTATE, LEAVE], defaultPick: LEAVE })
  })

  it('the options say what happens, briefly', () => {
    expect(ROTATE).toBe('Rotate: hand-off note → fresh session, same name/role')
    expect(LEAVE).toBe('Leave: keep context')
  })

  it('the account is in the footer, by the email signed in there — not a stale "(previous account)" profile name', () => {
    expect(rotationCard(input(), 'alexmo@mail.test').agentName).toBe('Workspace · context caps · alexmo@mail.test')
    // No email known: the profile's name, without the "(previous account)" suffix Workspace gave it when it was created.
    expect(rotationCard(input(), null).agentName).toBe('Workspace · context caps · Default Claude')
    expect(rotationCard(input(), 'alexmo@mail.test').question).not.toMatch(/previous account/)
    expect(rotationCard(input(), 'alexmo@mail.test').text).not.toMatch(/previous account/)
  })

  it('the explanation still carries the why, ctx/turn, compactions and what stops with the pane', () => {
    const { text } = rotationCard(input(), 'alexmo@mail.test')
    expect(text).toMatch(/over its 350k cap/)
    expect(text).toMatch(/2 compactions did not bring it under/)
    expect(text).toMatch(/stops with the pane: a background build \(npm run dev\)/)
    expect(text).toMatch(/alexmo@mail\.test/)
  })
})
