import type { Response } from 'express'
import type { InboxReadItem } from './draft-inbox'
import { hookHandover, UNIDENTIFIED_CALLER } from './hook-envelope'

/**
 * 582 (founder, 6 Nov): an agent that read its waiting messages with `workspace.agents.inbox` still showed them as
 * "waiting": the read answered a 400-character preview and changed nothing, so the badge (the inbox queue) never moved.
 *
 * GET /api/agents/inbox on the caller's OWN pane is now a read: the agent is handed every waiting message whole, in the
 * same envelope a hook hands over (provenance stated once, each body one JSON line: hook-envelope.ts), and those
 * messages leave the queue as delivered (`hook`, boundary `read`): the badge and the Needs-you chip clear. Only what
 * this answer carried: a message that arrives later waits as before. If the answer never goes out (the connection
 * closed first), they go back first in line (DraftInbox.settleRead).
 *
 * The caller is the pane only by its pane token (`secretsCaller`, 524 R1): the pane and pid headers are caller-written
 * and never decide it. A read by any other pane, or with no token, is the sender's view of the queue, unchanged.
 */
export interface OwnInboxReadHost {
  /** The calling pane from its pane token alone (secretsCaller, secrets/caller.ts). */
  caller(): { paneId: string | null } | null
  /** Hand the waiting messages to the pane's own read (pty-manager.readOwnInbox); null where there is no inbox. */
  read(sessionId: string): { items: InboxReadItem[]; settle(received: boolean): Promise<void> } | null
  /** How many messages still wait after the read (the head a delivery is typing, a slash command). */
  remaining(sessionId: string): number
}

/** Answer the read when the caller IS the pane; false otherwise (the route shows the queue as before). */
export function answerOwnInboxRead(res: Response, target: { paneId: string; sessionId: string }, host: OwnInboxReadHost): boolean {
  const from = host.caller()?.paneId
  if (!from || from !== target.paneId) return false
  const read = host.read(target.sessionId)
  if (!read) return false
  const { sessionId } = target
  const left = host.remaining(sessionId)
  const still = left ? ` ${left} still ${left === 1 ? 'waits' : 'wait'}: a message Workspace is typing into your composer right now, or a command it only ever types.` : ''
  if (!read.items.length) {
    res.json({ sessionId, own: true, read: 0, count: left, status: left ? 'waiting' : 'empty', note: `Nothing new was waiting for you.${still}` })
    return true
  }
  const { context } = hookHandover('read', read.items)
  let settled = false
  const settle = (received: boolean) => {
    if (settled) return
    settled = true
    void read.settle(received).catch(() => { /* the inbox keeps them waiting: never lost */ })
  }
  // Delivered once the answer is out to the agent's tool call; a connection that closed first puts them back.
  res.once('finish', () => settle(true))
  res.once('close', () => settle(res.writableFinished))
  const n = read.items.length
  res.json({
    sessionId, own: true, read: n,
    messages: context,
    items: read.items.map(i => ({ id: i.id, createdAt: i.createdAt, from: i.founder ? 'The user' : i.source ?? UNIDENTIFIED_CALLER })),
    count: left, status: left ? 'waiting' : 'empty',
    note: `${n === 1 ? 'The message that was' : `The ${n} messages that were`} waiting for you ${n === 1 ? 'is' : 'are'} in "messages", whole. Workspace now counts ${n === 1 ? 'it' : 'them'} delivered to you, so your "message waiting" badge clears; a message that arrives later waits again.${still}`,
  })
  return true
}
