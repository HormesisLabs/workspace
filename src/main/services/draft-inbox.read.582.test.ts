import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DraftInbox, HOOK_REASON, INBOX, type DeliveryGuard, type InboxDeliveryResult, type InboxPort, type QuickHold } from './draft-inbox'

// 582 (founder, 6 Nov): "Messages: yes, I read all 14. Tool reads don't clear Workspace's waiting badge." The badge (the
// inbox snapshot) counts what is still in the pane's queue; a read by the pane's own agent must take what it returned out
// of that queue, as delivered. And a hook-only message to a Codex pane (no hook hand-over exists there) must not sit at
// the head forever, blocking every message behind it: the haven planner (Codex) had 20, the inbox cap.

class FakePort implements InboxPort {
  hold: QuickHold = { hold: false }
  route: 'wake' | 'boundary' | null = null
  hooks = true
  typed: Array<{ text: string; guard: DeliveryGuard }> = []
  exists = () => true
  quickHold = () => this.hold
  quiet = () => ({ lastKeyAt: 0, lastOutputAt: 0, lastHoverAt: 0 })
  idleRedeliverMs = () => 0
  hookRoute = () => this.route
  typesHookOnly = () => !this.hooks
  wake = () => {}
  forceWake = () => false
  deliver = async (_id: string, text: string, guard: DeliveryGuard): Promise<InboxDeliveryResult> => {
    this.typed.push({ text, guard })
    return { typed: true, submitted: true, method: 'bracketed-paste' }
  }
}

let port: FakePort
let inbox: DraftInbox
beforeEach(() => { vi.useFakeTimers(); port = new FakePort(); inbox = new DraftInbox(port) })
afterEach(() => { inbox.dispose(); vi.useRealTimers() })

const badge = (id: string) => inbox.snapshot()[id]?.count ?? 0

describe('582 · a read by the pane\'s own agent', () => {
  it('takes exactly what it returned (whole text, sender, in order) and the badge clears once the read reached it', async () => {
    port.hold = { hold: true, reason: 'the human is typing here', draft: true }
    const long = `${'x'.repeat(600)} END`
    const a = inbox.submit('p', long, { source: 'claude agent in pane s-lead (agent-chosen title: "Lead")' })
    const b = inbox.submit('p', 'second', { source: 'lanes' })
    await a.decided
    expect(badge('p')).toBe(2)
    const read = inbox.takeForRead('p', 'r1')
    expect(read.map(r => r.text)).toEqual([long, 'second'])
    expect(read[0].source).toBe('claude agent in pane s-lead (agent-chosen title: "Lead")')
    expect(badge('p')).toBe(0)
    await inbox.settleRead('p', 'r1', true)
    await expect(a.delivery).resolves.toMatchObject({ typed: false, submitted: false, method: 'hook' })
    await expect(b.delivery).resolves.toMatchObject({ typed: false, method: 'hook' })
    expect(port.typed).toEqual([])
  })

  it('a message that arrives after the read stays waiting', async () => {
    port.hold = { hold: true, reason: 'the human is typing here', draft: true }
    inbox.submit('p', 'read me')
    const read = inbox.takeForRead('p', 'r1')
    const later = inbox.submit('p', 'arrived after the read')
    await later.decided
    await inbox.settleRead('p', 'r1', true)
    expect(read.map(r => r.text)).toEqual(['read me'])
    expect(inbox.waiting('p').map(w => w.text)).toEqual(['arrived after the read'])
    expect(badge('p')).toBe(1)
  })

  it('a read whose answer never reached the agent puts the messages back first in line, unchanged', async () => {
    port.hold = { hold: true, reason: 'the human is typing here', draft: true }
    const a = inbox.submit('p', 'one')
    inbox.submit('p', 'two')
    inbox.takeForRead('p', 'r1')
    inbox.submit('p', 'three')
    await inbox.settleRead('p', 'r1', false)
    expect(inbox.waiting('p').map(w => w.text)).toEqual(['one', 'two', 'three'])
    expect(inbox.waiting('p')[0].reason).toBe('the human is typing here')
    let settled = false
    void a.delivery.then(() => { settled = true })
    await vi.advanceTimersByTimeAsync(0)
    expect(settled).toBe(false)
  })

  it.each([['first read fails first', ['r1', 'r2']], ['second read fails first', ['r2', 'r1']]] as const)(
    'overlapping reads that both fail leave the original order whatever order they settle in (%s; Ben F., 582 r1)', async (_label, order) => {
      port.hold = { hold: true, reason: 'the human is typing here', draft: true }
      inbox.submit('p', 'first')
      expect(inbox.takeForRead('p', 'r1').map(r => r.text)).toEqual(['first'])
      inbox.submit('p', 'second')
      expect(inbox.takeForRead('p', 'r2').map(r => r.text)).toEqual(['second'])
      inbox.submit('p', 'third, arrived while both reads were out')
      for (const id of order) await inbox.settleRead('p', id, false)
      expect(inbox.waiting('p').map(w => w.text)).toEqual(['first', 'second', 'third, arrived while both reads were out'])
    })

  it('a read that fails puts a restored (older) brief back ahead of a newer message, by its place, not its arrival', async () => {
    port.hold = { hold: true, reason: 'the human is typing here', draft: true }
    inbox.submit('p', 'new')
    inbox.restoreSerial('p', { id: 'old', createdAt: 0, text: 'restored older brief' })
    expect(inbox.waiting('p').map(w => w.text)).toEqual(['restored older brief', 'new'])
    inbox.takeForRead('p', 'r1')
    inbox.submit('p', 'later')
    await inbox.settleRead('p', 'r1', false)
    expect(inbox.waiting('p').map(w => w.text)).toEqual(['restored older brief', 'new', 'later'])
  })

  it('never takes the head a delivery is typing right now, nor a slash command (only ever typed)', async () => {
    let release!: (r: InboxDeliveryResult) => void
    port.deliver = (_id, text, guard) => { port.typed.push({ text, guard }); return new Promise(r => { release = r }) }
    inbox.submit('p', 'typing now')
    await vi.advanceTimersByTimeAsync(0)
    inbox.submit('p', 'behind it')
    expect(inbox.takeForRead('p', 'r1').map(r => r.text)).toEqual(['behind it'])
    release({ typed: true, submitted: true, method: 'bracketed-paste' })
    await inbox.settleRead('p', 'r1', true)
  })

  it('a message its sender no longer wants is withdrawn, not handed to the reader', async () => {
    port.hold = { hold: true, reason: 'held', draft: true }
    const h = inbox.submit('p', 'stale', { stillWanted: () => false })
    expect(inbox.takeForRead('p', 'r1')).toEqual([])
    await expect(h.delivery).resolves.toMatchObject({ withdrawn: true })
  })

  it('a hook-only message waiting for a Claude agent\'s hook is read too (the read is the hand-over)', async () => {
    const h = inbox.submit('lead', '[needs-you] …', { source: 'needs-you', hookOnly: true })
    await expect(h.decided).resolves.toMatchObject({ reason: HOOK_REASON.hookOnly })
    expect(inbox.takeForRead('lead', 'r1').map(r => r.text)).toEqual(['[needs-you] …'])
    await inbox.settleRead('lead', 'r1', true)
    await expect(h.delivery).resolves.toMatchObject({ method: 'hook' })
    expect(badge('lead')).toBe(0)
  })
})

describe('582 · a Codex pane has no hook hand-over', () => {
  it('a hook-only message is typed draft-safe like any other, and never blocks the queue behind it', async () => {
    port.hooks = false
    port.hold = { hold: true, reason: 'the human is typing here', draft: true }
    const head = inbox.submit('codex', '[needs-you] Hana J. has finished with an open escalation', { source: 'needs-you', hookOnly: true })
    inbox.submit('codex', 'Lane X PASSED')
    await head.decided
    // Held only by the human's draft (the typed path's own gate), never by "it goes only through the agent's own hooks".
    expect(inbox.waiting('codex').map(w => w.reason)).not.toContain(HOOK_REASON.hookOnly)
    port.hold = { hold: false }
    await vi.advanceTimersByTimeAsync(INBOX.sweepMs * 3)
    expect(port.typed.map(t => t.text)).toEqual(['[needs-you] Hana J. has finished with an open escalation', 'Lane X PASSED'])
    await expect(head.delivery).resolves.toMatchObject({ typed: true })
  })

  it('only a Codex pane types it: pty-manager says so by kind, so a shell pane (where typing RUNS the text) never does', async () => {
    const { readFileSync } = await import('node:fs')
    expect(readFileSync('src/main/services/pty-manager.ts', 'utf8')).toMatch(/typesHookOnly: \(id\) => this\.sessions\.get\(id\)\?\.kind === 'codex',/)
    port.hooks = true // not Codex: no hook route either (a shell pane)
    inbox.submit('shell', '[needs-you] …', { hookOnly: true })
    inbox.deliverNow('shell')
    await vi.advanceTimersByTimeAsync(INBOX.sweepMs * 3)
    expect(port.typed).toEqual([])
    expect(inbox.waiting('shell')[0].reason).toBe(HOOK_REASON.hookOnly)
  })

  it('a Claude pane keeps 296: hook-only is never typed, not even on Deliver now', async () => {
    port.hooks = true
    inbox.submit('lead', '[approval] …', { hookOnly: true })
    inbox.deliverNow('lead')
    await vi.advanceTimersByTimeAsync(INBOX.sweepMs * 3)
    expect(port.typed).toEqual([])
  })

  it('a hook-only brief restored from the Codex journal after a restart is typed too, and a read removes journal rows', async () => {
    const saved = new Map<string, { id: string; text: string; hookOnly?: boolean }>()
    const typed: string[] = []
    let hold: QuickHold = { hold: false }
    const codex = new DraftInbox({ exists: () => true, quickHold: () => hold, typesHookOnly: () => true,
      deliver: async (_id, text) => { typed.push(text); return { typed: true, submitted: true, method: 'raw' } },
      serial: { enabled: () => true, save: async (_id, item) => { saved.set(item.id, { ...item }) }, remove: async (id) => { saved.delete(id) } },
    }, () => 1_000)
    try {
      const restored = codex.restoreSerial('codex', { id: 'old', createdAt: 100, text: '[needs-you] restored', hookOnly: true })!
      await restored.delivery
      expect(typed).toEqual(['[needs-you] restored'])
      await codex.completeSerialTurn('codex', 1_000, 1_000)
      hold = { hold: true, reason: 'the human is typing here', draft: true }
      const waiting = codex.submit('codex', 'read by tool')
      await waiting.decided
      expect(saved.has(waiting.itemId)).toBe(true)
      expect(codex.takeForRead('codex', 'r1').map(r => r.text)).toEqual(['read by tool'])
      await codex.settleRead('codex', 'r1', true)
      await expect(waiting.delivery).resolves.toMatchObject({ method: 'hook' })
      expect(saved.has(waiting.itemId)).toBe(false) // a restart never delivers it a second time
    } finally { codex.dispose() }
  })
})
