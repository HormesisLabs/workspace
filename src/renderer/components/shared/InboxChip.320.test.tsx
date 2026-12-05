import { describe, expect, it } from 'vitest'
import { clickNotice } from './InboxChip'

// 320: a click that TYPED (no wake hook was listening in the Claude pane) says so, and where the other messages go.

describe('chip: the answer to a click that typed (320)', () => {
  it('says it was typed and sent because no wake hook was listening, and where the rest go', () => {
    expect(clickNotice([{ outcome: 'delivered', count: 6, typedNoHook: { rest: 5 } }])).toMatchObject({
      text: 'Typed into the agent\'s empty composer and sent, because no wake hook was listening in this pane; the other 5 go to the agent through its hooks during the turn this starts',
      short: 'typed and sent', status: 'delivered', warn: false,
    })
    expect(clickNotice([{ outcome: 'delivered', count: 1, typedNoHook: { rest: 0 } }]).text).toBe('Typed into the agent\'s empty composer and sent, because no wake hook was listening in this pane')
    expect(clickNotice([{ outcome: 'delivered', count: 1 }]).text).toBe('Delivered')
  })
})
