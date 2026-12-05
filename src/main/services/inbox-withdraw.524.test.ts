/** 524: a waiting message can be taken back by its sender, and a withdrawn message is a SETTLED interaction (before 524
 *  `queueInputOutcome` read it as "not reading input" and left the interaction pending for good). The store's side:
 *  agent-interactions.withdraw.524.test.ts (it runs in the sqlite pool). */
import { describe, expect, it } from 'vitest'
import { queueInputOutcome } from './queue-input-confirm'
import { installInboxWithdrawApi, type InboxWithdrawHost } from './inbox-withdraw-routes'
import type { AgentInteraction } from '../../shared/agent-interactions'

const source = { sessionId: 's-lead', paneId: 'p-lead', projectId: 'hw', title: 'Lead' }
const target = { sessionId: 's-node', paneId: 'p-node', projectId: 'bb', title: 'Node' }

describe('524 · a withdrawn delivery is settled, by whoever withdrew it', () => {
  it.each(['sender', 'human', 'workspace'] as const)('withdrawn by %s: interaction "withdrawn", never "pending"', (by) => {
    const o = queueInputOutcome('int-1', { typed: false, submitted: false, method: 'raw', withdrawn: true, withdrawnBy: by }, null)
    expect(o.interaction).toBe('withdrawn')
    expect(o.body).toMatchObject({ ok: false, withdrawn: true, withdrawnBy: by, typed: false })
    expect(String(o.body.warning)).toMatch(/withdrawn by .* before delivery; nothing was typed/)
  })

  it('524 R2: kept for the restart (Workspace quit) stays pending: neither delivered nor lost, and the restart settles it', () => {
    const o = queueInputOutcome('int-1', { typed: false, submitted: false, method: 'raw', retained: true }, null)
    expect(o.interaction).toBe('pending')
    expect(o.body).toMatchObject({ ok: false, retained: true })
    expect(String(o.body.warning)).toMatch(/kept for the restart.*do not resend/)
  })

})

describe('524 · POST /api/agents/inbox/withdraw', () => {
  type Handler = (req: unknown, res: unknown) => Promise<void> | void
  function harness(over: Partial<Omit<InboxWithdrawHost, 'caller'>> & { item?: Partial<AgentInteraction> | null; caller?: string | null } = {}) {
    const routes = new Map<string, Handler>()
    const app = { post: (p: string, _a: unknown, h: Handler) => routes.set(p, h) }
    const withdrawn: string[] = []
    const recorded: Array<[string, string | undefined]> = []
    const item = over.item === null ? undefined : { id: 'int-1', status: 'pending', source, target, ...over.item } as AgentInteraction
    // Panes by any id they have had: the lead rotated (s-lead-old → s-lead), the node is live. `caller` is the calling
    // pane as its pane token proves it (524 R1; the production adapter is inbox-withdraw-identity.524.test.ts).
    const panes: Record<string, { paneId: string; sessionId: string }> = {
      's-lead': { paneId: 'p-lead', sessionId: 's-lead' }, 's-lead-old': { paneId: 'p-lead', sessionId: 's-lead' }, 'p-lead': { paneId: 'p-lead', sessionId: 's-lead' },
      'p-node': { paneId: 'p-node', sessionId: 's-node' }, 's-other': { paneId: 'p-other', sessionId: 's-other' },
    }
    installInboxWithdrawApi(app as never, (() => {}) as never, {
      caller: () => { const id = over.caller === undefined ? 's-lead' : over.caller; return id ? { paneId: panes[id]?.paneId ?? null, sessionId: id } : null },
      interaction: async () => item,
      pane: (id) => panes[id] ?? null,
      withdraw: over.withdraw ?? ((sessionId, interactionId) => { withdrawn.push(`${sessionId}:${interactionId}`); return { ok: true, itemId: 'inbox-1', interactionId } }),
      record: over.record ?? (async (id, reason) => { recorded.push([id, reason]) }),
    })
    const call = async (body: unknown) => {
      let status = 200, json: unknown
      const res = { status: (s: number) => { status = s; return res }, json: (j: unknown) => { json = j; return res } }
      await routes.get('/api/agents/inbox/withdraw')!({ body }, res)
      return { status, json: json as Record<string, unknown> }
    }
    return { call, withdrawn, recorded }
  }

  it('its sender takes it back from the target pane\'s CURRENT PTY, and the reason is recorded', async () => {
    const h = harness()
    const r = await h.call({ interactionId: 'int-1', reason: 'superseded' })
    expect(r).toMatchObject({ status: 200, json: { ok: true, withdrawn: true, interactionId: 'int-1' } })
    expect(h.withdrawn).toEqual(['s-node:int-1'])
    expect(h.recorded).toEqual([['int-1', 'superseded']])
  })

  it('a rotated sender (a former PTY of the same pane) still qualifies', async () => {
    const h = harness({ caller: 's-lead-old' })
    expect((await h.call({ interactionId: 'int-1' })).status).toBe(200)
  })

  it('anyone else is refused, and nothing is touched', async () => {
    for (const caller of ['s-other', null]) {
      const h = harness({ caller })
      expect((await h.call({ interactionId: 'int-1' })).status).toBe(403)
      expect(h.withdrawn).toEqual([])
    }
  })

  it('409 when it is not waiting any more: settled, or with the agent already; 404 for an unknown one', async () => {
    expect((await harness({ item: { status: 'delivered' } }).call({ interactionId: 'int-1' })).status).toBe(409)
    const handed = harness({ withdraw: () => ({ ok: false, code: 'handed', error: 'already handed to the agent at a hook boundary; it may have read it' }) })
    expect(await handed.call({ interactionId: 'int-1' })).toMatchObject({ status: 409, json: { code: 'handed' } })
    expect(handed.recorded).toEqual([])
    expect((await harness({ item: null }).call({ interactionId: 'nope' })).status).toBe(404)
    expect((await harness().call({})).status).toBe(400)
  })

  it('RC327 R1: never says withdrawn unless the withdrawal is recorded (the receipt is what recovery checks before a replay)', async () => {
    const h = harness({ record: async () => { throw new Error('SQLITE_IOERR') } })
    const r = await h.call({ interactionId: 'int-1' })
    expect(r).toMatchObject({ status: 500, json: { ok: false, withdrawn: false, code: 'not-recorded' } })
    expect(String(r.json.error)).toMatch(/could not be recorded.*a restart may still deliver it/)
  })
})

describe('RC327 R1 · a parked delivery\'s late rejection never tells the sender "not delivered" for a message it withdrew', () => {
  // The production callbacks, read from source (api-server.ts cannot be imported), as Kip G.'s X8 runs them.
  const callback = async (file: string, finishes: boolean) => {
    const { readFileSync } = await import('node:fs')
    const ts = await import('typescript')
    const source = readFileSync(`src/main/services/${file}`, 'utf8')
    const marker = 'void handle.delivery.then(settle, async (err: unknown) => {'
    const at = source.indexOf(marker)
    const indent = source.slice(source.lastIndexOf('\n', at) + 1, at)
    const body = source.slice(at + marker.length, source.indexOf(`\n${indent}})`, at))
    const js = ts.transpileModule(`(async (err: unknown) => {${body}})`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
    const told: unknown[] = []
    const run = new Function('interactions', 'item', 'tellSender', `let recorded = false; return ${js}`)(
      () => ({ finish: async () => finishes }), { id: 'int-1', source, target }, (n: unknown) => { told.push(n) })
    await run(new Error('SQLITE_IOERR'))
    return told
  }
  it.each(['api-server.ts', 'queue-input-deliver.ts'])('%s: told only when the failure was recorded', async (file) => {
    expect(await callback(file, false)).toEqual([]) // withdrawn: the store kept the withdrawal
    expect(await callback(file, true)).toMatchObject([{ event: 'message-not-delivered' }])
  })
})
