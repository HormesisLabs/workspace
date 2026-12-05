import { describe, expect, it } from 'vitest'
import { readsAsApproval } from './judge-approve-words'

/**
 * 563 (founder via Roboshop, 3 Nov): a typed answer that CLEARLY approves offers "Count as approve?". Narrow on purpose:
 * a condition, a question, a negation, a change request or a long message is never read as an approval.
 */
describe('563: readsAsApproval', () => {
  it.each([
    'perfect', 'Perfect!', 'looks good', 'Looks good to me.', 'ok ship', 'OK, ship it', 'da', 'Da, perfect', 'lgtm', 'LGTM 👍',
    '👍', '✅', 'great job', 'love it', 'yes', 'yep, good to go', 'go ahead', 'super, merge', 'e bună', 'foarte bine', 'arată perfect',
    'approved', 'nailed it', 'this one is perfect', 'perfect — thanks',
  ])('approves: %s', (text) => {
    expect(readsAsApproval(text)).toBe(true)
  })

  it.each([
    '', '   ', 'perfect?', 'looks good?', 'not good', 'no', "don't ship", 'perfect but change the title', 'good, except the outro',
    'ok but wait', 'love the first one', 'nu', 'bine dar schimbă titlul', 'make it shorter', 'done', 'thanks', '👎', 'good 👎',
    'ok ❌', 'looks good, but the music is too loud', 'yes yes yes yes yes yes yes yes yes', 'perfect if the logo is bigger',
  ])('does not approve: %s', (text) => {
    expect(readsAsApproval(text)).toBe(false)
  })
})
