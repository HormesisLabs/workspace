// Review r7 probes (reviewer copy; not author code). Can a serialized Codex brief wait forever in silence?
import { afterEach, expect, it, vi } from 'vitest'
import { DraftInbox } from './draft-inbox'

afterEach(() => { vi.useRealTimers() })
const DAY = 24 * 60 * 60_000
const port = (deliver: any, saved = new Map<string, any>()) => ({ exists: () => true, quickHold: () => ({ hold: false }), deliver,
  serial: { enabled: () => true, save: async (_id: string, item: any) => { saved.set(item.id, { ...item }) }, remove: async (id: string) => { saved.delete(id) } } }) as any

// X11a. The app quits while brief Q1 is dispatched and its Codex turn runs. The PTY dies with the app, so the rollout
// has Q1's task_started but no task_complete/turn_aborted. After restart the pane resumes Codex, idle. Recovery restores
// Q1's claim as a fence (restoreSerial, dispatchedAt set). completeSerialTurn needs a COMPLETED turn started at/after
// dispatchedAt: none will come unless a human prompts the pane. Every later automatic brief waits behind it.
it('X11a a fence restored from a turn killed by quit does not hold later briefs forever in silence', async () => {
  vi.useFakeTimers(); vi.setSystemTime(1_000_000)
  const deliver = vi.fn(async () => ({ typed: true, submitted: true, method: 'raw' as const }))
  const inbox = new DraftInbox(port(deliver), () => Date.now())
  const failed = vi.fn(async () => {})
  try {
    inbox.restoreSerial('codex', { id: 'Q1', text: 'Q1', createdAt: 900_000, dispatchedAt: 950_000 })
    const q2 = inbox.submit('codex', 'Q2 from another lead', { onUndeliverable: failed })
    const decided = await q2.decided
    let settled: unknown = 'still waiting'
    void q2.delivery.then(r => { settled = r }, e => { settled = String(e) })
    await vi.advanceTimersByTimeAsync(DAY)
    console.log('X11a decided', JSON.stringify(decided), 'after 24h: delivered', deliver.mock.calls.length, 'onUndeliverable', failed.mock.calls.length, 'delivery', JSON.stringify(settled), 'chip', JSON.stringify(inbox.waiting('codex')[0]?.reason))
    expect(deliver.mock.calls.length + failed.mock.calls.length).toBeGreaterThan(0)
  } finally { inbox.dispose() }
})

// X11b. Q1 is typed but its Enter does not register (typed:true, submitted:false): the claim is kept (removed only when
// nothing was typed). No turn starts, so no completion releases it; Q2 waits behind text sitting in the composer.
it('X11b a typed-but-unsubmitted brief does not hold the next brief forever in silence', async () => {
  vi.useFakeTimers(); vi.setSystemTime(1_000_000)
  const deliver = vi.fn(async (_s: string, text: string) => text === 'Q1' ? { typed: true, submitted: false, method: 'raw' as const } : { typed: true, submitted: true, method: 'raw' as const })
  const inbox = new DraftInbox(port(deliver), () => Date.now())
  const failed = vi.fn(async () => {})
  try {
    await inbox.submit('codex', 'Q1').delivery
    const q2 = inbox.submit('codex', 'Q2', { onUndeliverable: failed }); await q2.decided
    await vi.advanceTimersByTimeAsync(DAY)
    console.log('X11b after 24h: deliveries', JSON.stringify(deliver.mock.calls.map(c => c[1])), 'onUndeliverable', failed.mock.calls.length, 'chip', JSON.stringify(inbox.waiting('codex')[0]?.reason))
    expect(deliver.mock.calls.length + failed.mock.calls.length).toBeGreaterThan(1)
  } finally { inbox.dispose() }
})

it('holds behind a submitted human prompt until that prompt starts, even on Deliver now', async () => {
  let pending = true
  const deliver = vi.fn(async () => ({ typed: true, submitted: true, method: 'raw' as const }))
  const p = port(deliver); p.serial.humanPending = () => pending
  const inbox = new DraftInbox(p)
  try {
    const brief = inbox.submit('codex', 'agent brief'); await brief.decided
    expect(deliver).not.toHaveBeenCalled()
    await inbox.deliverNowChecked('codex'); expect(deliver).not.toHaveBeenCalled()
    pending = false; await inbox.deliverNowChecked('codex'); await brief.delivery
    expect(deliver).toHaveBeenCalledTimes(1)
  } finally { inbox.dispose() }
})

it('notifies every waiting sender once, preserves text, and requires a fresh timeout override', async () => {
  vi.useFakeTimers(); vi.setSystemTime(1_000_000)
  const saved = new Map<string, any>()
  const deliver = vi.fn(async () => ({ typed: true, submitted: true, method: 'raw' as const }))
  const p = port(deliver, saved)
  const notice = vi.fn(async (_id: string, item: any) => { saved.set(item.id, { ...item }) })
  p.serial.notice = notice
  const inbox = new DraftInbox(p)
  try {
    await inbox.submit('codex', 'Q1').delivery
    await inbox.submit('codex', 'Q2').decided
    await inbox.submit('codex', 'Q3').decided
    await inbox.deliverNowChecked('codex') // not an authorization to override fifteen minutes later
    await vi.advanceTimersByTimeAsync(16 * 60_000)
    expect(deliver).toHaveBeenCalledTimes(1)
    expect(notice.mock.calls.map(c => c[1].text)).toEqual(['Q1', 'Q2', 'Q3'])
    await vi.advanceTimersByTimeAsync(16 * 60_000)
    expect(notice).toHaveBeenCalledTimes(3)
    expect([...saved.values()].map(i => i.text)).toEqual(['Q1', 'Q2', 'Q3'])
    await inbox.deliverNowChecked('codex')
    expect(deliver).toHaveBeenCalledTimes(2)
  } finally { inbox.dispose() }
})

it('a timeout click never pastes over an unsubmitted brief; a proved clear releases it', async () => {
  vi.useFakeTimers(); vi.setSystemTime(1_000_000)
  let cleared = false
  const deliver = vi.fn(async () => ({ typed: true, submitted: false, method: 'raw' as const }))
  const p = port(deliver); p.serial.composerClearedAfter = () => cleared
  const inbox = new DraftInbox(p)
  try {
    await inbox.submit('codex', 'Q1').delivery
    await inbox.submit('codex', 'Q2').decided
    await vi.advanceTimersByTimeAsync(16 * 60_000)
    await inbox.deliverNowChecked('codex')
    expect(deliver).toHaveBeenCalledTimes(1)
    cleared = true; await inbox.deliverNowChecked('codex')
    expect(deliver).toHaveBeenCalledTimes(2)
  } finally { inbox.dispose() }
})

it('notices a lone outstanding claim even when no second sender has queued anything', async () => {
  vi.useFakeTimers(); vi.setSystemTime(1_000_000)
  const p = port(vi.fn(async () => ({ typed: true, submitted: true, method: 'raw' as const })))
  p.serial.notice = vi.fn(async () => {})
  const inbox = new DraftInbox(p)
  try {
    await inbox.submit('codex', 'lone brief').delivery
    expect(inbox.snapshot()).toEqual({})
    await vi.advanceTimersByTimeAsync(16 * 60_000)
    expect(p.serial.notice).toHaveBeenCalledTimes(1)
  } finally { inbox.dispose() }
})
