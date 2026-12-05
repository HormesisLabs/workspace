import { afterEach, expect, it, vi } from 'vitest'
import { DraftInbox, type InboxPort } from './draft-inbox'
let inbox: DraftInbox
afterEach(() => { inbox?.dispose() })
it('withdraws transient commands and superseded keyed messages while recovery holds delivery', async () => {
  inbox = new DraftInbox({ exists: () => true, quickHold: () => ({ hold: true, reason: 'limit' }), deliver: vi.fn() })
  const restore = inbox.holdForReplacement('old')!
  const first = inbox.submit('old', 'old status', { replaceKey: 'status' })
  const latest = inbox.submit('old', 'new status', { replaceKey: 'status' })
  const command = inbox.submit('old', '/clear', { neverPark: true })
  expect(inbox.waiting('old').map(w => w.text)).toEqual(['new status'])
  await expect(first.delivery).resolves.toMatchObject({ withdrawn: true })
  await expect(command.delivery).resolves.toMatchObject({ withdrawn: true })
  restore('new')
  await inbox.failAll('finished')
  await expect(latest.delivery).rejects.toThrow('finished')
})
it('preserves queued receipt promises and new arrivals across replacement, then delivers once in order', async () => {
  let hold = true
  const deliver = vi.fn(async () => ({ typed: true, submitted: true, method: 'raw' as const }))
  const lost = vi.fn()
  const port: InboxPort = { exists: () => true, quickHold: () => hold ? { hold: true, reason: 'stopped' } : { hold: false }, deliver }
  inbox = new DraftInbox(port)
  const first = inbox.submit('old', 'first', { onUndeliverable: lost })
  await first.decided
  const restore = inbox.holdForReplacement('old')!
  expect(restore).toBeTypeOf('function')
  const second = inbox.submit('old', 'second', { onUndeliverable: lost })
  await inbox.dropPane('old', 'replaced')
  expect(lost).not.toHaveBeenCalled()
  hold = false
  restore('new'); restore('new')
  await Promise.all([first.delivery, second.delivery])
  expect(deliver.mock.calls.map(c => c.slice(0, 2))).toEqual([['new', 'first'], ['new', 'second']])
})
it('refuses to transfer a delivery already in flight', () => {
  inbox = new DraftInbox({ exists: () => true, quickHold: () => ({ hold: false }), deliver: () => new Promise(() => {}) })
  inbox.submit('old', 'first')
  expect(inbox.holdForReplacement('old')).toBeNull()
})
it('keeps a failed spawn visible and its receipts intact until a later recovery succeeds', async () => {
  let alive = true
  const lost = vi.fn(), deliver = vi.fn(async () => ({ typed: true, submitted: true, method: 'raw' as const }))
  inbox = new DraftInbox({ exists: () => alive, quickHold: () => ({ hold: true, reason: 'limit' }), deliver })
  const receipt = inbox.submit('old', 'still owed', { onUndeliverable: lost })
  await receipt.decided
  const restore = inbox.holdForReplacement('old')!
  alive = false; restore('old')
  expect(inbox.snapshot().old.count).toBe(1)
  expect(inbox.pending('old')).toBe(1)
  expect(lost).not.toHaveBeenCalled()
  const retry = inbox.holdForReplacement('old')!
  expect(retry).toBeTypeOf('function')
  alive = true; retry('new')
  expect(inbox.waiting('new')[0].text).toBe('still owed')
  await inbox.failAll('test finished')
  await expect(receipt.delivery).rejects.toThrow('test finished')
})

it('settles retained receipts exactly once when a failed recovery pane is permanently closed', async () => {
  let alive = true
  const lost = vi.fn()
  inbox = new DraftInbox({ exists: () => alive, quickHold: () => ({ hold: true, reason: 'limit' }), deliver: vi.fn() })
  const receipt = inbox.submit('old', 'still owed', { onUndeliverable: lost })
  const outcome = receipt.delivery.catch(error => error)
  await receipt.decided
  const restore = inbox.holdForReplacement('old')!
  alive = false
  await inbox.dropPane('old', 'replaced during recovery')
  expect(lost).not.toHaveBeenCalled()
  restore('old') // spawn failed: retain for retry, but the replacement is no longer active
  expect(inbox.pending('old')).toBe(1)
  await inbox.dropPane('old', 'permanently closed')
  expect(lost).toHaveBeenCalledExactlyOnceWith('permanently closed')
  expect(await outcome).toEqual(new Error('permanently closed — not delivered'))
  expect(inbox.pending('old')).toBe(0)
  expect(inbox.waiting('old')).toEqual([])
  expect(inbox.snapshot().old).toBeUndefined()
  expect(inbox.holdsReplacement('old')).toBe(false)
  await inbox.dropPane('old', 'closed again')
  await inbox.failAll('shutdown')
  expect(lost).toHaveBeenCalledTimes(1)
})

it('settles a stale resume on replacement even when the new PTY cannot take its inbox', async () => {
  let moved = false
  inbox = new DraftInbox({ exists: () => !moved, quickHold: () => ({ hold: true, reason: 'draft' }), deliver: vi.fn() })
  const receipt = inbox.submit('old', 'carry on', { source: 'login-resume', stillWanted: () => !moved })
  await receipt.decided
  const restore = inbox.holdForReplacement('old')!
  moved = true
  restore('new')
  expect(inbox.pending('new')).toBe(0)
  await expect(receipt.delivery).resolves.toMatchObject({ withdrawn: true, typed: false, submitted: false })
})
