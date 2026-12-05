import { describe, it, expect } from 'vitest'
import { presentAgentNotice } from './agent-notice-presentation'

/**
 * The founder's own words: "for some reason messages like this end up needing
 * me although they need you". Half of that is routing; the other half is the
 * CARD, which said "Needs your answer" about a question its owner was holding.
 *
 * Against unpatched source both assertions below fail: an owned question is
 * presented identically to one that is genuinely his.
 */

const base = {
  notice: { kind: 'question' as const, paneId: 'p-priya', sessionId: 's-p-priya' },
  title: 'Claude asked you something',
  detail: 'ship p1 with a known-red test, or the carve-out?',
  agent: { name: 'Priya I.', role: 'Design', provider: 'claude' },
  project: 'HormesisWorkspace',
}

describe('a question card while its OWNER holds it', () => {
  it('does not tell the founder he must answer: it names the owner and drops to an attention row', () => {
    const owned = presentAgentNotice({ ...base, waitingOn: 'waiting on Lena T.' })!
    expect(owned.presentation.label).toBe('Needs attention')
    expect(owned.presentation.kind).toBe('attention')
    expect(owned.title).toMatch(/^Priya I\. \(Design\) asked its owner: /)
    expect(owned.title).not.toMatch(/needs your answer/i)
    expect(owned.presentation.explanation).toBe('waiting on Lena T.')
    expect(owned.detail).toMatch(/waiting on Lena T\.$/)
  })

  it('a question with NO owner is untouched — still his, still "Needs your answer"', () => {
    const his = presentAgentNotice(base)!
    expect(his.presentation.label).toBe('Needs your answer')
    expect(his.presentation.kind).toBe('answer')
    expect(his.title).toMatch(/needs your answer: ship p1/)
    expect(his.presentation.explanation).toBeUndefined()
  })

  /**
   * The route log prints `<agent> · <label>` for every agent notice, and a
   * producer can author that line straight back as a title (`workspace.toast` /
   * the MCP notify tool take `notificationKind: 'question'` with free text). Quoted
   * into the owned headline it named the agent twice and re-printed the one phrase
   * the card promises not to say.
   */
  it('an AUTHORED label-ish title is not quoted back: no second name, and never "Needs your answer"', () => {
    const owned = presentAgentNotice({ ...base, title: 'Priya I. — Agent · Needs your answer', waitingOn: 'waiting on Lena T.' })!
    expect(owned.title).toBe('Priya I. (Design) asked its owner: ship p1 with a known-red test, or the carve-out?')
    expect(owned.title).not.toMatch(/needs your answer/i)
    expect(owned.presentation.label).toBe('Needs attention')
    // The name appears once, in the headline's own "who".
    expect(owned.title.match(/Priya I\./g)).toHaveLength(1)
  })

  it('an authored title that DOES ask something keeps its words — only the status label is dropped', () => {
    const owned = presentAgentNotice({ ...base, title: 'Ship p1 with the known-red test? · Needs your answer', waitingOn: 'waiting on Lena T.' })!
    expect(owned.title).toBe('Priya I. (Design) asked its owner: Ship p1 with the known-red test?')
    expect(owned.title).not.toMatch(/needs your answer/i)
  })

  it('a request that merely ENDS in those words is not a label: nothing is stripped', () => {
    const owned = presentAgentNotice({ ...base, title: 'The staging deploy needs attention', waitingOn: 'waiting on Lena T.' })!
    expect(owned.title).toBe('Priya I. (Design) asked its owner: The staging deploy needs attention')
  })

  it('the same authored title on an UNOWNED question is byte-for-byte 180: still his, still quoted', () => {
    const his = presentAgentNotice({ ...base, title: 'Priya I. — Agent · Needs your answer' })!
    expect(his.title).toBe('Priya I. (Design) needs your answer: Priya I. — Agent · Needs your answer')
    expect(his.presentation.label).toBe('Needs your answer')
  })

  it('an approval is not affected by the question path at all', () => {
    const approval = presentAgentNotice({ ...base, notice: { ...base.notice, kind: 'permission' }, detail: 'Claude needs your permission to use Bash', waitingOn: 'waiting on Lena T.' })!
    expect(approval.presentation.label).toBe('Needs approval')
    expect(approval.presentation.kind).toBe('approval')
  })
})
