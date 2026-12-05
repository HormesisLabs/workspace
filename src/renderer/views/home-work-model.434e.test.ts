import { describe, expect, it } from 'vitest'
import { finalLine } from './home-work-model'

/** 434e: the Work list reads a hand-off's close from the worker's last line with the same rule as the ledger
 *  (`shared/answer-line.ts` `closesTask`): an in-flight NOT DELIVERED keeps the row open; a final one still closes it. */
describe('434e · the Work list keeps an in-flight NOT DELIVERED open', () => {
  it("Nils's \"waiting on Wade Z.'s round-6 verdict\" is not a close", () => {
    expect(finalLine("Report.\nNOT DELIVERED T-6XPR8E: rev 7 is waiting on Wade Z.'s round-6 verdict.")).toBeUndefined()
  })
  it('a final NOT DELIVERED and a DELIVERED still close, as before', () => {
    expect(finalLine('NOT DELIVERED T-F38QQR: cancelled by the PM before I ran anything.')).toMatchObject({ kind: 'not-delivered' })
    expect(finalLine('DELIVERED T-6XPR8E: Wade Z. passed rev 7')).toMatchObject({ kind: 'delivered' })
  })
})
