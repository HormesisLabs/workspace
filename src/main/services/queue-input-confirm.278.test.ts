import { describe, it, expect } from 'vitest'
import { queueInputOutcome } from './queue-input-confirm'

// 278: a withheld Enter on a pane that is still open said "the pane went away".
// The result now carries why, and only a pane that really closed says it went away.
describe('278 · queueInputOutcome names why the Enter was withheld', () => {
  const typedOnly = { typed: true, submitted: false, method: 'bracketed-paste' as const }
  const warningFor = (extra: object) => (queueInputOutcome('i1', { ...typedOnly, ...extra }, null).body as { warning: string }).warning

  it.each([
    ['dialog', /a dialog opened before the Enter/],
    ['prompt', /showing a prompt .* the Enter would have answered it/],
    ['no-composer', /could not confirm .* message box holds the brief, so the Enter was NOT sent/],
    ['not-agent', /the agent no longer held the terminal/],
    ['input-not-settled', /input did not settle before the Enter/],
  ] as const)('%s → its own warning, never "the pane went away"', (enterWithheld, wording) => {
    const outcome = queueInputOutcome('i1', { ...typedOnly, enterWithheld }, null)
    expect(outcome).toMatchObject({ httpStatus: 202, interaction: 'pending' })
    expect(warningFor({ enterWithheld })).toMatch(wording)
    expect(warningFor({ enterWithheld })).not.toMatch(/went away/)
  })

  it('a pane that closed between the body and the Enter still says so', () => {
    expect(warningFor({})).toMatch(/the pane went away/)
  })

  it('a human typing first still wins over any withheld reason', () => {
    expect(warningFor({ interruptedByHuman: true, enterWithheld: 'not-agent' })).toMatch(/a human started typing/)
  })
})
