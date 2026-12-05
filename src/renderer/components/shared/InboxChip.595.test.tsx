import { expect, it } from 'vitest'
import { clickNotice } from './InboxChip'
import { inboxGuidance } from '../../../shared/inbox-guidance'

// 595 (founder, 7 Nov: "… draft in composer — Deliver now · send or clear draft … I keep having this problem"): a click on
// a pane with a likely draft is never answered with a dead end.
it('a likely draft: the answer points at the two ways on, not "send or clear draft"', () => {
  const n = clickNotice([{ outcome: 'held', reason: 'someone is writing in this pane (a draft is in its composer)', draftChoice: true }])
  expect(n).toMatchObject({ short: 'your draft: choose on the pane', status: 'held', warn: false, focus: true })
  expect(n.short).not.toMatch(/send or clear/)
})

it('kept for after the draft: nothing more to do', () => {
  expect(clickNotice([{ outcome: 'held', reason: 'kept for after your draft', afterDraft: true }])).toMatchObject({ short: 'goes after your draft', warn: false })
})

it('Codex holds name the right action', () => {
  expect(inboxGuidance('the agent is working: Workspace types it into Codex the moment this turn ends (nothing for you to do)')?.short).toBe('wait for this turn')
  expect(clickNotice([{ outcome: 'held', reason: 'Codex is showing a prompt in this pane', dialog: 'answer a prompt' }]).short).toBe('answer the prompt first')
})
