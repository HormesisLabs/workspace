import { describe, expect, it } from 'vitest'
import { FRESH_START_ACTION, FRESH_START_KEY } from '../../shared/context-caps'
import { itemClears } from './home/human-actions'
import { needsYouButtons } from '../components/workpanel/work-panel-model'
import { workRows, type WorkPrompt } from './home-work-model'

const actions = [{ label: 'Fresh start: PM', action: `${FRESH_START_ACTION}pm` }, { label: 'Fresh start: BigLead', action: `${FRESH_START_ACTION}big` }]
const payload = { severity: 'info' as const, title: 'Fresh start suggested for 2 agents', detail: 'PM: re-reads 964k', attentionKey: FRESH_START_KEY, attentionClass: 'capacity' as const, freshStart: true as const, actions, intendedResponder: { kind: 'human' as const, basis: 'explicit-escalation' as const, reason: 'yours' } }

describe('725 the fresh-start item reaches Needs you', () => {
  it('is ONE row with a button per agent, then Dismiss', () => {
    const prompt = { ...payload, id: 't1', createdAt: 5, pending: true, attention: { admission: 'human:fresh-start' } } as unknown as WorkPrompt
    const rows = workRows({ runs: [], receipts: [], obligations: [], prompts: [prompt], agents: [], now: 10 } as unknown as Parameters<typeof workRows>[0]).rows
    expect(rows).toHaveLength(1)
    expect(needsYouButtons(rows[0]!).map((b) => b.label)).toEqual(['Fresh start: PM', 'Fresh start: BigLead', 'Dismiss'])
    expect(itemClears(rows[0]!).map((c) => c.action).slice(0, 2)).toEqual(actions.map((a) => a.action))
  })
})
