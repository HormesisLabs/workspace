import { describe, it, expect, vi } from 'vitest'
import { openAsker, type AskerHost } from './needs-you-asker'
import type { ClosedAgentRecord } from './agent-gc'

/**
 * 375: what Open does when a Needs-you item's asker is not live in a tab — the founder's the agent (a scheduled graph
 * node whose pane the run's cleanup closed three minutes after it escalated). Every outcome opens something or says
 * why not, names who acts on the answer, and is journalled.
 */

const FELIX_RECORD: ClosedAgentRecord = {
  paneId: 'felix-pane', tabId: 'felix-tab', kind: 'claude', title: 'Felix D. — Agent', projectId: 'birdbite', group: 'Ops', cwd: '/w/BirdBite',
  conversationId: '0f8fad5b-d9cb-469f-a165-70867728950e', resumeCommand: 'claude --resume 0f8fad5b-d9cb-469f-a165-70867728950e',
  transcriptPath: '/h/.claude/projects/x/0f8fad5b.jsonl', closedAt: 1, planId: 'p', reasons: ['scheduled run completed'],
} as ClosedAgentRecord

function host(over: Partial<AskerHost> = {}) {
  const journal: string[] = []
  const rebinds: Array<[string, string]> = []
  const transfers: Array<{ key: string; lead: string; from: string }> = []
  const unanswerable: string[] = []
  const h: AskerHost = {
    findPane: () => null,
    unarchive: () => ({ ok: true, sessionId: 'woken-s' }),
    closedRecord: async () => null,
    reopen: async () => ({ ok: true, tabId: 'new-tab', paneId: 'felix-pane', sessionId: 'resumed-s' }),
    projectLead: () => ({ tabId: 'lead-tab', paneId: 'lead-pane', sessionId: 'lead-s', name: 'Big Lead' }),
    transfer: (key, lead, from) => { transfers.push({ key, lead: lead.sessionId, from: from.name }); return true },
    unanswerable: (key) => { unanswerable.push(key) },
    openTranscript: () => ({ tabId: 'dock-tab', paneId: 'preview-pane' }),
    rebind: (a, b) => { rebinds.push([a, b]) },
    journal: (l) => { journal.push(l) },
    ...over,
  }
  return { h, journal, rebinds, transfers, unanswerable }
}
const target = { paneId: 'felix-pane', sessionId: 'felix-s', projectId: 'birdbite', name: 'Felix D.', attentionKey: 'key-vanja' }

describe('375 · openAsker', () => {
  it('a live pane: focus it (nothing woken, nothing journalled)', async () => {
    const { h, journal } = host({ findPane: () => ({ tabId: 't', archived: false, sessionId: 'felix-s' }) })
    expect(await openAsker(target, h)).toMatchObject({ ok: true, how: 'live', tabId: 't', paneId: 'felix-pane', actor: 'Felix D.' })
    expect(journal).toEqual([])
  })

  it('an archived asker: woken (its conversation resumes), its escalation follows the new PTY, journalled', async () => {
    const unarchive = vi.fn(() => ({ ok: true, sessionId: 'woken-s' }))
    const { h, journal, rebinds } = host({ findPane: () => ({ tabId: 't', archived: true }), unarchive })
    const r = await openAsker(target, h)
    expect(r).toMatchObject({ ok: true, how: 'woken', tabId: 't', paneId: 'felix-pane', actor: 'Felix D.' })
    expect(unarchive).toHaveBeenCalledWith('felix-pane')
    expect(rebinds).toEqual([['felix-s', 'woken-s']])
    expect(journal).toEqual([expect.stringMatching(/Felix D\..*asleep: woken/)])
  })

  it('a finished graph node closed by the scheduled cleanup: its conversation resumes under the same paneId', async () => {
    const reopen = vi.fn(async () => ({ ok: true as const, tabId: 'new-tab', paneId: 'felix-pane', sessionId: 'resumed-s' }))
    const { h, journal, rebinds } = host({ closedRecord: async (id) => id === 'felix-pane' ? FELIX_RECORD : null, reopen })
    const r = await openAsker(target, h)
    expect(reopen).toHaveBeenCalledWith(FELIX_RECORD)
    expect(r).toMatchObject({ ok: true, how: 'reopened', tabId: 'new-tab', paneId: 'felix-pane', actor: 'Felix D.' })
    expect(r.note).toMatch(/had finished and its pane was closed\. Its conversation is resuming: answer it there\./)
    expect(rebinds).toEqual([['felix-s', 'resumed-s']])
    expect(journal).toEqual([expect.stringMatching(/was closed: its conversation resumed/)])
  })

  it('resuming fails: the selected ask is TRANSFERRED to the lead (r2), the transcript opens read-only, and the note says why', async () => {
    const { h, journal, transfers, unanswerable } = host({ closedRecord: async () => FELIX_RECORD, reopen: async () => ({ ok: false, error: 'its conversation is open in another process' }) })
    const r = await openAsker(target, h)
    expect(r).toMatchObject({ ok: true, how: 'lead', transferred: true, tabId: 'lead-tab', paneId: 'lead-pane', actor: 'Big Lead', transcript: { tabId: 'dock-tab', paneId: 'preview-pane' } })
    expect(transfers).toEqual([{ key: 'key-vanja', lead: 'lead-s', from: 'Felix D.' }])
    expect(unanswerable).toEqual([])
    expect(r.note).toBe('Felix D. has finished and cannot be resumed (resuming its conversation failed: its conversation is open in another process). Its transcript is open, read-only. This ask now belongs to Big Lead, who has its text: answer in their pane, then press Mark answered on the item (or Big Lead closes it once it has acted).')
    expect(journal).toEqual([expect.stringMatching(/cannot be resumed .*its ask was transferred to Big Lead; transcript opened/)])
  })

  it('the item is not an open escalation (nothing to transfer): the lead opens, and the note does NOT promise the answer goes there', async () => {
    const { h, journal } = host({ closedRecord: async () => FELIX_RECORD, reopen: async () => ({ ok: false, error: 'x' }), transfer: () => false })
    const r = await openAsker(target, h)
    expect(r).toMatchObject({ how: 'lead', transferred: false, actor: 'Big Lead' })
    expect(r.note).toContain('this item could not be handed over: tell them your answer, then clear the item yourself.')
    expect(journal).toEqual([expect.stringMatching(/the ask was NOT transferred/)])
  })

  it('Open pressed on a row that names no item: no transfer is attempted', async () => {
    const { h, transfers } = host()
    const r = await openAsker({ paneId: 'felix-pane', name: 'Felix D.', projectId: 'birdbite' }, h)
    expect(r).toMatchObject({ how: 'lead', transferred: false })
    expect(transfers).toEqual([])
  })

  it('a pruned pane that never started a conversation: the lead takes it (no transcript to open)', async () => {
    const openTranscript = vi.fn(() => ({ tabId: 'x', paneId: 'y' }))
    const { h } = host({ closedRecord: async () => ({ ...FELIX_RECORD, conversationId: null, transcriptPath: null }), openTranscript })
    const r = await openAsker(target, h)
    expect(r).toMatchObject({ ok: true, how: 'lead', actor: 'Big Lead' })
    expect(r.note).toContain('(it left no conversation to resume)')
    expect(openTranscript).not.toHaveBeenCalled()
  })

  it('no record, no lead, no transcript: ok:false with a note (the renderer shows it), journalled', async () => {
    const { h, journal, unanswerable } = host({ projectLead: () => null })
    const r = await openAsker(target, h)
    expect(unanswerable).toEqual(['key-vanja']) // r2: the card says nobody can take the answer
    expect(r).toEqual({ ok: false, how: 'gone', actor: null, note: "Felix D.'s pane is gone and cannot be resumed (no record of its pane was kept). Nobody can take an answer: decide it yourself, then press Mark answered on the item." })
    expect(journal).toHaveLength(1)
  })

  it('no lead but a transcript: the transcript opens and the note says nobody can take an answer', async () => {
    const { h } = host({ closedRecord: async () => ({ ...FELIX_RECORD, conversationId: null }), projectLead: () => null })
    expect(await openAsker(target, h)).toMatchObject({ ok: true, how: 'transcript', tabId: 'dock-tab', paneId: 'preview-pane', actor: null })
  })

  it('waking an archived asker fails: falls through to the lead, the reason travels', async () => {
    const { h } = host({ findPane: () => ({ tabId: 't', archived: true }), unarchive: () => ({ ok: false, error: 'live-agent budget full' }) })
    const r = await openAsker(target, h)
    expect(r).toMatchObject({ how: 'lead', actor: 'Big Lead' })
    expect(r.note).toContain('(waking it failed: live-agent budget full)')
  })

  it('names the asker from its record when the card had none ("Felix D. — Agent" → "Felix D.")', async () => {
    const { h } = host({ closedRecord: async () => FELIX_RECORD })
    expect((await openAsker({ paneId: 'felix-pane' }, h)).actor).toBe('Felix D.')
  })
})
