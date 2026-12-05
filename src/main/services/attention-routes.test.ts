import { describe, it, expect } from 'vitest'
import type { Express, Request } from 'express'
import { AGENT_LOCKED_CLASSES, installAttentionApi } from './attention-routes'
import type { AttentionPolicyHost } from './attention-policy-host'

/** review s1 r1: an agent cannot quiet permission / judge / escalation, nor route to `now`; its rule is pinned to its pane. */

type Handler = (req: unknown, res: unknown) => unknown
const routes: Record<string, Handler> = {}
const app = { get: (p: string, _a: unknown, h: Handler) => { routes[`GET ${p}`] = h }, post: (p: string, _a: unknown, h: Handler) => { routes[`POST ${p}`] = h }, delete: (p: string, _a: unknown, h: Handler) => { routes[`DELETE ${p}`] = h } } as unknown as Express
const added: unknown[] = []
const host = { addRule: async (raw: unknown, by: string) => { added.push({ raw, by }); return { ok: true, rule: { id: 'r1', match: (raw as { class: string }).class ? { class: (raw as { class: string }).class } : {}, channel: 'mute', createdAt: 1, hits: 0 } } }, policy: () => ({ rules: [], mode: 'normal', offHours: { enabled: false, start: '', end: '' }, digestTimes: [] }), stats: () => ({}), removeRule: async () => true, why: () => ({}) } as unknown as AttentionPolicyHost
let caller: string | null = 'p-elena'
installAttentionApi(app, (() => {}) as never, { host: () => host, callerPaneId: () => caller })
async function call(key: string, body: unknown) {
  let status = 200; let out: unknown
  const res = { status: (s: number) => { status = s; return res }, json: (b: unknown) => { out = b } }
  await routes[key]({ body } as unknown as Request, res)
  return { status, body: out as Record<string, unknown> }
}

describe('POST /api/attention/route from an agent pane', () => {
  it('refuses permission, judge and escalation whatever the channel; refuses `now`; pins the rule to the caller pane', async () => {
    expect([...AGENT_LOCKED_CLASSES].sort()).toEqual(['escalation', 'judge', 'permission'])
    for (const cls of ['escalation', 'permission', 'judge']) {
      const r = await call('POST /api/attention/route', { class: cls, channel: 'mute' })
      expect(r.status).toBe(403); expect(String(r.body.error)).toMatch(new RegExp(`cannot route ${cls}s`))
    }
    expect((await call('POST /api/attention/route', { class: 'question', channel: 'now' })).status).toBe(403)
    expect(added).toEqual([])
    const ok = await call('POST /api/attention/route', { class: 'routine', channel: 'digest', paneId: 'p-other', projectId: 'hw' })
    expect(ok.status).toBe(200)
    expect(added).toEqual([{ raw: { class: 'routine', channel: 'digest', paneId: 'p-elena', projectId: 'hw' }, by: 'agent:p-elena' }])
  })

  it('a human call (no pane) may route any class, including escalations, and may name a pane', async () => {
    caller = null; added.length = 0
    expect((await call('POST /api/attention/route', { class: 'escalation', channel: 'digest', paneId: 'p-x' })).status).toBe(200)
    expect(added).toEqual([{ raw: { class: 'escalation', channel: 'digest', paneId: 'p-x' }, by: 'human:api' }])
  })
})
