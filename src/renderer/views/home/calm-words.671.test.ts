import { describe, expect, it } from 'vitest'
import { askSourceWords, calmWords, humanActions } from './human-actions'
import { needsYouMeta } from './needs-you-data'
import { needsYouMeta as workPanelMeta } from '../../components/workpanel/work-panel-model'
import { needsYouPrompts, workRows, type WorkPrompt } from '../home-work-model'

/**
 * 671 (PM ruling D1, "not lost"): a calm item (read from an agent's words while its own status said it was not blocked)
 * is in Needs you, and both of its rows (Home's and the Work panel's) end with the same plain words for why it came
 * without an alert. No protocol name on screen (GUIDELINES, Language 5).
 */
const prompt = (calm?: string): WorkPrompt => ({
  id: 't-1', attentionKey: 'pane:cos-pane', title: 'Chief of Staff · Needs your answer', detail: 'Nothing gets deleted until you say go.',
  createdAt: 1, pending: true, intendedResponder: { kind: 'human', basis: 'founder-route', reason: 'a lead question' } as WorkPrompt['intendedResponder'],
  attention: { admission: 'human:founder-directed-question' },
  agentNotice: { kind: 'question', sourceEvent: 'claude-hook:stop', paneId: 'cos-pane', sessionId: 'cos-session', humanRequest: { basis: 'founder-route', reason: 'r' } },
  source: { domainId: 'hormesis' }, ...(calm ? { calm } : {}),
})
const rowsOf = (p: WorkPrompt) => workRows({ prompts: [p], agents: [], runs: [], receipts: [], now: 2 }).rows.filter((r) => r.group === 'Needs you')

describe('671 r1 (D3): every agent ask names where it came from', () => {
  it('a prompt, the last message, a declaration; a calm one adds why it did not alert', () => {
    expect(askSourceWords({ askSource: 'prompt' })).toBe('A prompt in its pane')
    expect(askSourceWords({ askSource: 'last-message' })).toBe('Read from its last message')
    expect(askSourceWords({ askSource: 'declared' })).toBe('Sent to you directly')
    expect(askSourceWords({ askSource: 'last-message', calm: 'osc7501:done' })).toBe('Read from its last message; it said it was done')
    expect(askSourceWords({})).toBeUndefined()
  })
  it('both rows carry it from the notice', () => {
    const [row] = rowsOf({ ...prompt('osc7501:done'), askSource: 'last-message' })
    expect(row.askSource).toBe('last-message')
    expect(workPanelMeta(row, 'Hormesis')).toBe('No alert · Hormesis · Read from its last message; it said it was done')
    const [item] = humanActions({ rows: [row], agents: [] })
    expect(needsYouMeta(item, () => 'Hormesis')).toBe('No alert · Hormesis · Read from its last message; it said it was done')
    const [loud] = rowsOf({ ...prompt(), askSource: 'last-message' })
    expect(workPanelMeta(loud, 'Hormesis')).toBe('Hormesis · Read from its last message')
  })
})

describe('671: a calm item says why it came without an alert', () => {
  it('the words, for each state a report can calm on', () => {
    expect(calmWords('osc7501:done')).toBe('No alert: it said it was done')
    expect(calmWords('osc7501:working')).toBe('No alert: it said it was still working')
    expect(calmWords('osc7501:blocked')).toBe('No alert: it said it was blocked, not on a question')
    expect(calmWords(undefined)).toBeUndefined()
  })
  it('it is in Needs you, and both rows end with the words; a loud item has none', () => {
    expect(needsYouPrompts([prompt('osc7501:done')])).toHaveLength(1)
    const [row] = rowsOf(prompt('osc7501:done'))
    expect(row?.calm).toBe('osc7501:done')
    expect(workPanelMeta(row, 'Hormesis')).toBe('No alert · Hormesis · It said it was done')
    const [item] = humanActions({ rows: [row], agents: [] })
    expect(item.calm).toBe('osc7501:done')
    expect(needsYouMeta(item, () => 'Hormesis')).toBe('No alert · Hormesis · It said it was done')
    const [loud] = rowsOf(prompt())
    expect(workPanelMeta(loud, 'Hormesis')).toBe('Hormesis')
    expect(loud.calm).toBeUndefined()
  })
})
