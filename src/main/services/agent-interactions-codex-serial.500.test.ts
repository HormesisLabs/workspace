import { expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import { DraftInbox } from './draft-inbox'
import { AgentAutoReply } from './agent-auto-reply'
import * as state from './agent-auto-reply-state'
import { InteractionStore } from './agent-interactions'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AgentInteraction } from '../../shared/agent-interactions'

it.each(['X9', 'X10 missing', 'X10 repeated', 'X10b old short brief'])('%s: inbox serializes actual handovers so each brief receives its own turn', async mode => {
  const db = new Database(':memory:'); state.ensureAutoReplySchema(db)
  const from = { sessionId: 'worker', title: 'Worker' }, sent = vi.fn(async (_item: AgentInteraction, _text: string) => true)
  let now = 150
  const router = new AgentAutoReply({ send: sent, log: error => { throw error }, state: {
    noteReplyHandover: async (id, at) => state.noteReplyHandover(db, id, at), noteExplicitReply: async () => {},
    captureReplyTurn: async input => state.captureReplyTurn(db, input),
    captureCodexReplyTurns: async input => state.captureCodexReplyTurns(db, input),
    pendingAutoReplies: async () => state.pendingAutoReplies(db),
  } })
  const typed = vi.fn(async (_session: string, _text: string) => ({ typed: true, submitted: true, method: 'raw' as const }))
  const inbox = new DraftInbox({ exists: () => true, quickHold: () => ({ hold: false }), deliver: typed,
    serial: { enabled: () => true, save: async () => {}, remove: async () => {} } }, () => now)
  const submit = (id: string, text: string) => {
    const item: AgentInteraction = { id, at: now, updatedAt: now, source: { sessionId: id, title: id }, target: from, text, kind: 'message', status: 'delivered', confirmation: 'transcript', truncated: false }
    state.recordReplyBegin(db, item)
    return inbox.submit('worker', text, { beforeDeliver: async () => { await router.handed(item, now); state.recordReplyFinish(db, item) } })
  }
  const poll = async (last: number) => {
    const starts = Array.from({ length: last }, (_, i) => 101 + i * 100)
    await router.codexObserved(Promise.resolve({ found: true, conversationId: 'c', truncated: false, totalChars: 1, codexHistoryComplete: true,
      text: null, timestamp: starts[last - 1] + 49, turnStartedAt: starts[last - 1], turnEnded: true, fromCurrentTurn: true,
      codexRevision: String(last), codexTurnStarts: starts, codexCompletedTurns: starts.map((startedAt, i) => ({ startedAt, at: startedAt + 49, turnId: String(i), text: i ? `Answer ${['Q1', 'Q2', 'R'][i - 1]}` : 'Old work' })) }), from, 0)
  }
  try {
    if (mode.includes('short')) {
      const old: AgentInteraction = { id: 'old', at: 1, updatedAt: 1, source: { sessionId: 'old', title: 'old' }, target: from, text: 'go', kind: 'message', status: 'delivered', truncated: false }
      state.recordReplyBegin(db, old); db.prepare("UPDATE auto_reply_state SET done=1 WHERE request_id='old'").run()
    }
    await submit('Q1', mode.includes('repeated') ? 'Status?' : 'Q1').delivery
    now = 160; const q2 = submit('Q2', mode.includes('repeated') ? 'Status?' : 'Q2: go through the build')
    await q2.decided; expect(typed).toHaveBeenCalledTimes(1)
    now = 210; const r = submit('R', 'Different later brief'); await r.decided
    expect(typed).toHaveBeenCalledTimes(1)
    await poll(2); now = 260; await inbox.completeSerialTurn('worker', 201, 250); await q2.delivery
    expect(typed).toHaveBeenCalledTimes(2)
    await poll(3); now = 360; await inbox.completeSerialTurn('worker', 301, 350); await r.delivery
    await poll(4)
    expect(sent.mock.calls.map(([item, text]) => [item.id, text])).toEqual([['Q1', 'Answer Q1'], ['Q2', 'Answer Q2'], ['R', 'Answer R']])
  } finally { inbox.dispose(); db.close() }
})

it('a held brief survives a real SQLite restart and startup expiry with its receipt still pending', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hw500-codex-queue-')), path = join(dir, 'ledger.json')
  let store = new InteractionStore(path, () => 100)
  let inbox: DraftInbox | undefined
  const deliver = vi.fn(async (_session: string, _text: string) => ({ typed: true, submitted: true, method: 'raw' as const }))
  const port = () => ({ exists: () => true, quickHold: () => ({ hold: false as const }), deliver,
    serial: { enabled: () => true, save: async (id: string, item: any) => store.saveCodexBrief('pane', id, item), remove: async (id: string) => store.removeCodexBrief(id) } })
  try {
    inbox = new DraftInbox(port(), () => 150)
    const original = await store.begin({ source: { sessionId: 'sender', title: 'Sender' }, target: { paneId: 'pane', sessionId: 'old-session', title: 'Worker' }, kind: 'message', text: 'Held question' })
    await inbox.submit('old-session', 'First').delivery
    await inbox.submit('old-session', original.text, { interactionId: original.id }).decided
    await inbox.failAll('quit'); await store.dispose()
    store = new InteractionStore(path, () => 300); await store.expireOrphans(250)
    expect(await store.get(original.id)).toMatchObject({ status: 'pending' }); expect(await store.notices()).toHaveLength(0)
    inbox = new DraftInbox(port(), () => 310)
    const rows = await store.pendingCodexBriefs()
    expect(rows).toHaveLength(2)
    const handles = rows.map(row => inbox!.restoreSerial('new-session', row.item))
    expect(deliver).toHaveBeenCalledTimes(1)
    await inbox.completeSerialTurn('new-session', 201, 250)
    await handles[1]!.delivery
    expect(deliver.mock.calls.map(c => c[1])).toEqual(['First', 'Held question'])
    expect(await store.pendingCodexBriefs()).toHaveLength(1) // second remains an outstanding fence
  } finally { inbox?.dispose(); await store.dispose(); rmSync(dir, { recursive: true, force: true }) }
})

it('a bounded waiting notice and full brief survive SQLite restart without duplicate notices', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hw500-bounded-')), path = join(dir, 'ledger.json')
  let now = 100
  let store = new InteractionStore(path, () => now)
  let inbox: DraftInbox | undefined
  const deliver = vi.fn(async () => ({ typed: true, submitted: true, method: 'raw' as const }))
  const port = () => ({ exists: () => true, quickHold: () => ({ hold: false as const }), deliver,
    serial: { enabled: () => true, save: (id: string, item: any) => store.saveCodexBrief('pane', id, item), remove: (id: string) => store.removeCodexBrief(id),
      notice: (id: string, item: any, reason: string, close?: boolean) => store.noticeCodexBrief('pane', id, item, reason, close) } })
  try {
    inbox = new DraftInbox(port(), () => now)
    const original = await store.begin({ source: { sessionId: 'sender', title: 'Sender' }, target: { paneId: 'pane', sessionId: 'worker', title: 'Worker' }, kind: 'message', text: 'full waiting brief '.repeat(1000) })
    await inbox.submit('worker', 'First').delivery
    await inbox.submit('worker', original.text, { interactionId: original.id }).decided
    now += 16 * 60_000
    await (inbox as any).pump('worker')
    const notices = await store.notices()
    expect(notices).toEqual([expect.objectContaining({ interactionId: original.id, item: expect.objectContaining({ error: expect.stringContaining('15 minutes') }) })])
    await inbox.failAll('quit'); await store.dispose()
    store = new InteractionStore(path, () => now)
    inbox = new DraftInbox(port(), () => now)
    const rows = await store.pendingCodexBriefs()
    expect(rows[1].item).toMatchObject({ text: original.text, noticeAt: now })
    for (const row of rows) inbox.restoreSerial('worker', row.item)
    await (inbox as any).pump('worker')
    expect(await store.notices()).toEqual(notices)
    expect(deliver).toHaveBeenCalledTimes(1)
  } finally { inbox?.dispose(); await store.dispose(); rmSync(dir, { recursive: true, force: true }) }
})
