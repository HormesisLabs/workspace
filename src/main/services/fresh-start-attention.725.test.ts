import { describe, expect, it } from 'vitest'
import { classifyToast } from './attention-policy-host'

describe('725 the fresh-start item is the founder\'s to act on', () => {
  it('is a human action, not a digest line, and not gated on capacity levels', () => {
    const item = classifyToast({ severity: 'info', title: 'Fresh start suggested for 2 agents', attentionKey: 'fresh-start', attentionClass: 'capacity', freshStart: true,
      intendedResponder: { kind: 'human', basis: 'explicit-escalation', reason: 'yours' } })
    expect(item.humanAction).toEqual({ rule: 'human:fresh-start', urgent: false })
  })
})
