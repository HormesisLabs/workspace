import { beforeEach, expect, it, vi } from 'vitest'
import { DraftInbox } from './draft-inbox'

// 669: the production ports (startRetainedInbox) with a REAL DraftInbox. The pane restored asleep (its leaf names a PTY id
// that no longer exists); the kept message must wake it through the tab store, as a message to it does, reach the woken
// session exactly once, and survive another quit as ONE kept row, never two.

const env = vi.hoisted(() => ({ confirming: false, block: false, gone: false, refused: false, accepted: [] as string[],
  rows: new Map<string, any>(), box: undefined as any, retain: undefined as any, seq: 0, status: 'pending',
  live: new Set<string>(), leafSession: 'pty-old', wakes: [] as string[], queued: [] as string[],
}))
vi.mock('./agent-interactions', () => ({ interactions: () => ({
  retainParked: async (paneId: string, sessionId: string, item: any) => { env.rows.set(item.id, { seq: ++env.seq, paneId, sessionId, item, retainedAt: 1 }) },
  retainedParked: async (after: number) => [...env.rows.values()].filter(r => r.seq > after),
  removeRetained: async (id: string) => { env.rows.delete(id) },
  get: async (id: string) => ({ id, status: env.status, source: { sessionId: 'lead' }, target: { sessionId: 'pty-old' } }),
  finish: async (_id: string, status: string) => { env.status = status },
}) }))
vi.mock('./agent-auto-reply', () => ({ autoReplies: () => undefined }))
// 669 r2: the receiver's transcript is its accepted turns (the replay's first version answered `confirmed` for any text,
// so a brief that never reached a turn read as arrived); `block` holds the post-submit receipt, as a slow transcript does.
vi.mock('./agent-receipt', () => ({ transcriptTargetForPane: () => ({}), watchAgentTranscript: async (_target: unknown, opts?: { since?: number }) => ({ confirm: async (sent: string) => {
  if (!opts?.since) { env.confirming = true; if (env.block) await new Promise(() => {}) }
  return env.accepted.some((a: string) => a.includes(sent)) ? { status: 'confirmed', receivedChars: sent.length } : { status: 'unconfirmed', reason: 'the brief did not appear in the agent transcript in time' }
} }) }))
vi.mock('./logger', () => ({ getLogger: () => ({ warn: () => {}, info: () => {} }) }))
vi.mock('./tab-store', () => ({ tabStore: {
  findPaneBySessionId: () => ({ leaf: { id: 'pane-b', sessionId: env.leafSession } }),
  findPaneById: () => env.gone ? null : ({ leaf: { id: 'pane-b', sessionId: env.leafSession } }),
  listActiveAgentPanes: () => [],
  // tab-store.ts wakeArchivedSession: an asleep pane opens a PTY and fires its resume; the leaf takes the new id.
  wakeArchivedSession: (id: string) => { env.wakes.push(id); if (env.refused) throw new Error('out of terminals'); env.leafSession = 'pty-woken'; env.live.add('pty-woken'); return 'pty-woken' },
} }))
vi.mock('./pty-manager', () => ({ sanitizePasteBody: (s: string) => s, ptyManager: {
  setInboxRetention: (p: any) => { env.retain = p },
  getSession: (id: string) => (env.live.has(id) ? { kind: 'claude' } : undefined),
  getAssignedClaudeSessionId: () => undefined,
  queueInput: (s: string, text: string, meta: any) => { env.queued.push(s); return env.box.submit(s, text, meta) },
} }))
const flush = async () => { for (let i = 0; i < 80; i++) await Promise.resolve() }
const newBox = () => new DraftInbox({ exists: () => true, quickHold: () => ({ hold: true, reason: 'queued for a slot', paused: true }), deliver: vi.fn(), retain: (s: string, item: any) => env.retain(s, item) } as any)


const accepted = env.accepted
const brief = 'fixture-brief'
const receiver = (submitted: boolean) => new DraftInbox({
  exists: () => true, quickHold: () => ({hold:false}),
  deliver: async (_: string, text: string) => {
    if (submitted) accepted.push(text)
    return {typed:true, submitted, method:'bracketed-paste', ...(submitted ? {} : {enterWithheld:'no-composer'})}
  }
} as any)
async function boot(submitted: boolean) {
  vi.resetModules()
  env.box = receiver(submitted)
  const host = (await import('./retained-inbox-host')).startRetainedInbox()
  await host.recover(); await flush()
  return host
}
beforeEach(() => {
  accepted.length=0; env.confirming=false; env.block=false; env.gone=false; env.refused=false
  env.seq=1; env.status='pending'; env.queued=[]; env.wakes=[]; env.leafSession='pty-old'; env.live.clear()
  env.rows.clear()
  env.rows.set('brief',{seq:1,paneId:'pane-b',sessionId:'pty-old',retainedAt:1,item:{id:'brief',text:brief,createdAt:1,interactionId:'i-brief'}})
})
it('review: second boot after Enter was withheld still has a brief to submit', async () => {
  await boot(false)
  expect(accepted).toEqual([])
  env.box.dispose()
  await boot(true)
  expect(accepted).toEqual([brief])
})
it('review: second boot after receiver acceptance before receipt commit does not submit twice', async () => {
  env.block=true
  await boot(true)
  expect(accepted).toEqual([brief]); expect(env.confirming).toBe(true)
  expect(env.rows.size).toBe(1); expect(env.status).toBe('pending')
  env.box.dispose()
  env.block=false
  await boot(true)
  expect(accepted).toEqual([brief])
})
it('review: freeing a terminal after the first refused wake delivers the parked brief', async () => {
  env.refused=true
  const host=await boot(true)
  expect(env.wakes).toHaveLength(1); expect(env.rows.size).toBe(1)
  env.refused=false
  await host.recover(); await flush()
  expect(accepted).toEqual([brief])
})
it('review: receiver closed before recovery settles its original receipt once', async () => {
  env.gone=true
  await boot(true); await boot(true)
  expect(env.status).toBe('failed'); expect(env.rows.size).toBe(0); expect(accepted).toEqual([])
})

it('669: an asleep pane is woken by its kept message, which waits on the woken session once, and stays one row across another quit', async () => {
  env.box = newBox()
  const host = (await import('./retained-inbox-host')).startRetainedInbox()
  await host.recover(); await flush()
  expect(env.wakes).toEqual(['pane-b'])
  expect(env.queued).toEqual(['pty-woken'])
  expect(env.box.pending('pty-woken')).toBe(1)
  await host.recover(); await flush()
  expect(env.queued, 'a second pass never queues it again').toEqual(['pty-woken'])
  // Another quit while it still waits for the slot: kept again under the same id, one row, no hand-over mark.
  await env.box.failAll('quit', 1_000); await flush(); env.box.dispose()
  expect([...env.rows.keys()]).toEqual(['brief'])
  expect(env.rows.get('brief').item.handedAt).toBeUndefined()
  expect(env.status).toBe('pending')
})

it('669 r2: a restart right after the paste was marked, before any receipt, reads the conversation first: never arrived → sent once', async () => {
  env.rows.set('brief', { seq: 1, paneId: 'pane-b', sessionId: 'pty-old', retainedAt: 1, item: { id: 'brief', text: brief, createdAt: 1, interactionId: 'i-brief', handedAt: 1, handedVia: 'typed' } })
  await boot(true)
  expect(accepted).toEqual([brief])
  env.box.dispose()
  await boot(true)
  expect(accepted, 'the receipt of the first copy settled it; nothing is sent again').toEqual([brief])
})

it('669 r2: a brief handed to a hook before a restart cannot be told apart: failed with that reason, never sent blind', async () => {
  env.rows.set('brief', { seq: 1, paneId: 'pane-b', sessionId: 'pty-old', retainedAt: 1, item: { id: 'brief', text: brief, createdAt: 1, interactionId: 'i-brief', handedAt: 1, handedVia: 'hook' } })
  await boot(true)
  expect(accepted).toEqual([])
  expect(env.status).toBe('failed')
  expect(env.rows.size).toBe(0)
})

it('669 r2: the Enter was withheld and the HUMAN then sent it from the composer before the restart: the next start finds the turn and settles it, never a second copy', async () => {
  await boot(false)
  expect(env.rows.get('brief').item.handedVia).toBe('typed')
  env.accepted.push(brief) // the human pressed Enter on Workspace's typed brief
  env.box.dispose()
  await boot(true)
  expect(accepted).toEqual([brief])
  expect(env.status).toBe('delivered')
  expect(env.rows.size).toBe(0)
})
