import { describe, expect, it } from 'vitest'
import { workRows, type WorkPrompt } from './home-work-model'
import { askerGoneDetail, askerGoneLine, needsYouMeta } from '../components/workpanel/work-panel-model'
import { notificationCenter } from '../stores/notificationCenter'

/**
 * 375 r2: the card identifies the recipient. Main refreshes the item in place when Open found its asker cannot be
 * resumed (`agentNotice.askerRecovery`); the store keeps it, the row carries it, and the line never promises a resume
 * that will not happen.
 */
const NOW = 1_791_433_000_000
const prompt = (over: Partial<WorkPrompt> = {}): WorkPrompt => ({
  id: 'toast-1', attentionKey: 'key-vanja', title: 'Felix D. asks', detail: 'Vanja (922) exported 22 months unsorted: write to them?', createdAt: NOW - 60_000, pending: true,
  intendedResponder: { kind: 'human', basis: 'explicit-escalation', reason: 'x' } as WorkPrompt['intendedResponder'],
  agentNotice: { kind: 'question', paneId: 'felix-pane', sessionId: 'felix-s', incidentId: 'prod-daily-report-2026-10-08-0700', humanRequest: { basis: 'explicit-escalation', reason: 'Vanja' } } as WorkPrompt['agentNotice'],
  presentation: { agent: { name: 'Felix D.' } }, source: { domainId: 'birdbite' }, ...over,
})
const LIVE = [{ paneId: 'lead-pane', sessionId: 'lead-s', title: 'Big Lead', projectId: 'birdbite' }]
const rowOf = (p: WorkPrompt, agents = LIVE) => workRows({ runs: [], agents: agents as never, receipts: [], prompts: [p], now: NOW }).rows.find(r => r.source === 'prompt')!

describe('375 r2 · the row carries who takes the answer', () => {
  it('asker not among the live panes, Open not tried yet: gone, with its attention key; the line promises only what Open does', () => {
    const row = rowOf(prompt())
    expect(row).toMatchObject({ askerGone: true, attentionKey: 'key-vanja' })
    expect(row).not.toHaveProperty('answerTo'); expect(row).not.toHaveProperty('markAnswered')
    expect(askerGoneLine(row)).toBe('Agent gone')
    expect(askerGoneDetail(row)).toBe('Felix D. is not running. Open resumes it to answer; if it cannot be resumed, Open shows who takes the answer.')
    // First on the meta line: the narrow rail cuts the tail, never this.
    expect(needsYouMeta(row, 'BirdBite')).toBe('Agent gone · BirdBite')
  })

  it('transferred to a lead: the line names the lead', () => {
    const row = rowOf(prompt({ agentNotice: { ...prompt().agentNotice!, askerRecovery: { state: 'lead', paneId: 'lead-pane', name: 'Big Lead' } } }))
    expect(row.answerTo).toEqual({ paneId: 'lead-pane', name: 'Big Lead' })
    expect(askerGoneLine(row)).toBe('Answer goes to Big Lead')
    expect(askerGoneDetail(row)).toContain('Nothing typed there closes it: press Mark answered when you have answered.')
    // r5: the row carries the one-click close for exactly this item.
    expect(row.markAnswered).toEqual({ toastId: 'toast-1', action: 'needs-you-mark-answered:' + encodeURIComponent('key-vanja') })
    expect(needsYouMeta(row, 'BirdBite')).toBe('Answer goes to Big Lead · BirdBite')
  })

  it('nobody can take it: the line says so', () => {
    const row = rowOf(prompt({ agentNotice: { ...prompt().agentNotice!, askerRecovery: { state: 'none' } } }))
    expect(row.answerTo).toBeNull()
    expect(askerGoneLine(row)).toBe('No one can take the answer')
    expect(askerGoneDetail(row)).toContain('Decide it yourself, then press Mark answered.')
    expect(row.markAnswered).toBeTruthy()
  })

  it('a live asker has no line', () => {
    const row = rowOf(prompt(), [...LIVE, { paneId: 'felix-pane', sessionId: 'felix-s', title: 'Felix D.', projectId: 'birdbite' }])
    expect(askerGoneLine(row)).toBeUndefined(); expect(askerGoneDetail(row)).toBeUndefined()
    expect(needsYouMeta(row, 'BirdBite')).toBe('BirdBite')
  })
})

describe('375 r2 · the notification store keeps main\'s in-place update', () => {
  it('updateAttention merges askerRecovery into the pending item (and nothing else of the notice)', () => {
    notificationCenter.record({ id: 'toast-1', attentionKey: 'key-store', title: 'Felix D. asks', severity: 'warn', createdAt: NOW, pending: true,
      agentNotice: { kind: 'question', paneId: 'felix-pane', sessionId: 'felix-s', incidentId: 'i-1' } } as never)
    notificationCenter.updateAttention('key-store', { agentNotice: { kind: 'question', paneId: 'other', askerRecovery: { state: 'lead', paneId: 'lead-pane', name: 'Big Lead' } } } as never)
    const item = notificationCenter.getState().pending.find(n => n.attentionKey === 'key-store')!
    expect(item.agentNotice).toMatchObject({ paneId: 'felix-pane', incidentId: 'i-1', askerRecovery: { state: 'lead', paneId: 'lead-pane', name: 'Big Lead' } })
  })
})
