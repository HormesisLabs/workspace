/** 582: `workspace.agents.inbox` on the caller's OWN pane is a read: the agent gets every waiting message whole, and they
 *  count as delivered, so the "message waiting" badge (the inbox snapshot) clears. The production route is run from
 *  api-server.ts's source (it cannot be imported) against a real DraftInbox; only the pane lookup and the caller's pane
 *  token are stubbed. */
import { readFileSync } from 'node:fs'
import { EventEmitter } from 'node:events'
import ts from 'typescript'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DraftInbox, type InboxDeliveryResult, type InboxPort } from './draft-inbox'
import { answerOwnInboxRead } from './inbox-read'
import { parkedDelivery } from './queue-input-confirm'

type Handler = (req: unknown, res: unknown) => void

function inboxRoute(bindings: Record<string, unknown>): Handler {
  const source = readFileSync('src/main/services/api-server.ts', 'utf8')
  const start = source.indexOf("  app.get('/api/agents/inbox',")
  expect(start).toBeGreaterThan(0)
  const end = source.indexOf('\n  })\n', start) + '\n  })\n'.length
  const js = ts.transpileModule(source.slice(start, end), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
  let handler: Handler | undefined
  const app = { get: (_path: string, _auth: unknown, h: Handler) => { handler = h } }
  new Function('app', 'requireAuth', ...Object.keys(bindings), js)(app, () => {}, ...Object.values(bindings))
  return handler!
}

class Res extends EventEmitter {
  statusCode = 200
  body: Record<string, unknown> = {}
  writableFinished = false
  status(s: number) { this.statusCode = s; return this }
  json(b: Record<string, unknown>) { this.body = b; return this }
  /** The answer reached the socket (what Express emits once it is written out). */
  sent() { this.writableFinished = true; this.emit('finish'); this.emit('close') }
  /** The connection closed before the answer went out. */
  dropped() { this.emit('close') }
}

const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve() }

let inbox: DraftInbox
let callerPane: string | null
const typed: string[] = []
const port: InboxPort = {
  exists: () => true,
  // The human's draft holds every pane, so nothing is typed: messages wait, as on the haven planner.
  quickHold: () => ({ hold: true, reason: 'the human is typing here', draft: true }),
  deliver: async (_id, text): Promise<InboxDeliveryResult> => { typed.push(text); return { typed: true, submitted: true, method: 'raw' } },
}
const panes: Record<string, { leaf: { id: string; sessionId: string; paneKind: string } }> = {
  'p-planner': { leaf: { id: 'p-planner', sessionId: 's-planner', paneKind: 'codex' } },
  's-planner': { leaf: { id: 'p-planner', sessionId: 's-planner', paneKind: 'codex' } },
}
let route: Handler

beforeEach(() => {
  inbox = new DraftInbox(port)
  typed.length = 0
  callerPane = 'p-planner'
  const ptyManager = {
    getInboxItems: (id: string) => inbox.waiting(id),
    readOwnInbox: (id: string) => {
      const items = inbox.takeForRead(id, 'r1')
      return { items, settle: (received: boolean) => inbox.settleRead(id, 'r1', received) }
    },
  }
  route = inboxRoute({
    tabStore: { findPaneByAnyId: (id: string) => panes[id] ?? null },
    inboxItems: (id: string) => ptyManager.getInboxItems(id),
    parkedDelivery,
    ptyManager,
    secretsCaller: () => ({ paneId: callerPane, sessionId: callerPane ? 's-planner' : null, projectId: null }),
    answerOwnInboxRead,
  })
})
afterEach(() => inbox.dispose())

const badge = () => inbox.snapshot()['s-planner']?.count ?? 0
const read = (paneId = 'p-planner') => { const res = new Res(); route({ query: { paneId } }, res); return res }

describe('582 · the agent reads its own waiting messages', () => {
  it('a tool read clears exactly what it read: the whole text goes to the agent and the badge clears', async () => {
    const long = `Chief of Staff → HOME0 planner: ${'details '.repeat(80)}END-OF-MESSAGE`
    const a = inbox.submit('s-planner', long, { source: 'claude agent in pane 2158d2bd (agent-chosen title: "Chief of Staff")' })
    const b = inbox.submit('s-planner', 'Lane auto/home0-live-view PASSED.', { source: 'Workspace lane bus (harness)' })
    await a.decided
    expect(badge()).toBe(2)
    const res = read()
    expect(res.statusCode).toBe(200)
    expect(String(res.body.messages)).toContain('END-OF-MESSAGE') // whole, not the 400-character preview
    expect(String(res.body.messages)).toContain('Lane auto/home0-live-view PASSED.')
    expect(res.body).toMatchObject({ own: true, read: 2, count: 0 })
    res.sent()
    await flush()
    expect(badge()).toBe(0)
    await expect(a.delivery).resolves.toMatchObject({ typed: false, method: 'hook' })
    await expect(b.delivery).resolves.toMatchObject({ typed: false, method: 'hook' })
    expect(typed).toEqual([])
  })

  it('a later message stays waiting', async () => {
    await inbox.submit('s-planner', 'first').decided
    const res = read()
    const later = inbox.submit('s-planner', 'arrived after the read')
    await later.decided
    res.sent()
    await flush()
    expect(badge()).toBe(1)
    expect(inbox.waiting('s-planner').map(w => w.text)).toEqual(['arrived after the read'])
  })

  it('a read by a different pane does not clear it (the sender\'s view: a preview, nothing taken)', async () => {
    await inbox.submit('s-planner', `x${'y'.repeat(500)}`).decided
    callerPane = 'p-lead' // another pane's token
    const res = read()
    res.sent()
    await flush()
    expect(res.body.own).toBeUndefined()
    expect((res.body.items as Array<{ text: string }>)[0].text.endsWith('…')).toBe(true)
    expect(badge()).toBe(1)
    callerPane = null // no pane token at all (a script, the pane's shell)
    read().sent()
    await flush()
    expect(badge()).toBe(1)
  })

  it('a read whose answer never went out leaves the messages waiting, in order', async () => {
    await inbox.submit('s-planner', 'one').decided
    await inbox.submit('s-planner', 'two').decided
    read().dropped()
    await flush()
    expect(inbox.waiting('s-planner').map(w => w.text)).toEqual(['one', 'two'])
    expect(badge()).toBe(2)
  })
})
