import { describe, expect, it } from 'vitest'
import { FOUNDER_ALERT_WINDOW_MS, FounderAlertWindow, askFingerprint } from './founder-alert-window'
import { turnWait } from './agent-question'

const T0 = Date.parse('2026-10-02T07:50:15')
const goAhead = (ask: string) => askFingerprint({ kind: 'question', turnWait: { kind: 'go-ahead', ask } }, {})

describe('297 FounderAlertWindow: only an exact repeat of the card on screen is held', () => {
  it('the same ask 4 min 49 s later folds into the visible card (BigLead, 2 Oct)', () => {
    const w = new FounderAlertWindow()
    expect(w.decide('lead', goAhead('Reply go and I will send it.'), 'k1', T0).flash).toBe(true)
    expect(w.decide('lead', goAhead('Reply go and I will send it.'), 'k2', T0 + 289_000)).toEqual({ flash: false, visibleKey: 'k1', held: 1 })
  })

  it('F1: a different ask of the same kind alerts', () => {
    const w = new FounderAlertWindow()
    w.decide('lead', goAhead('Reply go and I will deploy the docs site.'), 'k1', T0)
    expect(w.decide('lead', goAhead('Reply go and I will drop the production users table.'), 'k2', T0 + 1000).flash).toBe(true)
  })

  it('the window runs from the flash: held repeats do not extend it', () => {
    const w = new FounderAlertWindow()
    const fp = goAhead('Reply go.')
    w.decide('lead', fp, 'k1', T0)
    expect(w.decide('lead', fp, 'k2', T0 + FOUNDER_ALERT_WINDOW_MS - 1).flash).toBe(false)
    expect(w.decide('lead', fp, 'k3', T0 + FOUNDER_ALERT_WINDOW_MS).flash).toBe(true)
  })

  it('F2/F4: once the visible card leaves his screen the repeat alerts; releasing any other key changes nothing', () => {
    const w = new FounderAlertWindow()
    const fp = goAhead('Reply go.')
    w.decide('lead', fp, 'k1', T0)
    w.release('k2')
    expect(w.decide('lead', fp, 'k3', T0 + 1000).flash).toBe(false)
    w.release('k1')
    expect(w.decide('lead', fp, 'k4', T0 + 2000).flash).toBe(true)
  })

  it('a card with no attention key can never have anything folded into it', () => {
    const w = new FounderAlertWindow()
    w.decide('lead', goAhead('Reply go.'), undefined, T0)
    expect(w.decide('lead', goAhead('Reply go.'), 'k2', T0 + 1).flash).toBe(true)
  })

  it('panes are independent, and a clock that went backwards never holds', () => {
    const w = new FounderAlertWindow()
    w.decide('a', goAhead('Reply go.'), 'ka', T0)
    expect(w.decide('b', goAhead('Reply go.'), 'kb', T0 + 1).flash).toBe(true)
    expect(w.decide('a', goAhead('Reply go.'), 'ka2', T0 - 1).flash).toBe(true)
  })
})

describe('297 askFingerprint', () => {
  it('a judge card and an escalation are their own id: a new one is a new ask even with the same words', () => {
    expect(askFingerprint({ incidentId: 'judge:c1' }, { title: 'Ship?' })).not.toBe(askFingerprint({ incidentId: 'judge:c2' }, { title: 'Ship?' }))
    const esc = (id: string) => askFingerprint({ kind: 'question', incidentId: id, humanRequest: { basis: 'explicit-escalation' } }, { title: 'Need the key' })
    expect(esc('escalation:e1')).not.toBe(esc('escalation:e2'))
  })
  it('wording noise is not a different ask; the kind of wait is', () => {
    expect(goAhead('Reply **"go"** and I will   deploy.')).toBe(goAhead('reply go and i will deploy'))
    expect(askFingerprint({ kind: 'question', turnWait: { kind: 'refusal', ask: 'Run it yourself' } }, {}))
      .not.toBe(askFingerprint({ kind: 'question', turnWait: { kind: 'go-ahead', ask: 'Run it yourself' } }, {}))
  })
  it('r3 N1: a turn-end is its whole message: the same closer under a different ask is a different ask', () => {
    const fp = (m: string) => askFingerprint({ kind: 'question', turnWait: turnWait(m)! }, {})
    expect(fp('Plan: deploy the docs site to prod.\n\nShould I proceed?')).not.toBe(fp('Plan: drop the production users table.\n\nShould I proceed?'))
    expect(fp('Plan: deploy the docs site.\n\n**Should I  proceed?**')).toBe(fp('plan: deploy the docs site.\n\nShould I proceed?'))
  })
  it('anything else is its title and detail', () => {
    expect(askFingerprint({ kind: 'question' }, { title: 'A', detail: 'x' })).not.toBe(askFingerprint({ kind: 'question' }, { title: 'A', detail: 'y' }))
  })
})
