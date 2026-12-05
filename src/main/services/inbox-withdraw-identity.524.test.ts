/** 524 R1 (Kip G.'s cross-review X1): who may withdraw is decided by the calling pane's TOKEN, through the production
 *  adapter in api-server.ts, never by the caller-written `x-hormesis-source-pane` or pid headers. The adapter expression
 *  is read from api-server.ts itself (it must not grow identifiers, so it cannot be imported) and run with the real
 *  pane-token store and secrets caller. */
import { afterEach, describe, expect, it } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import { dropPaneToken, mintPaneToken, resetPaneTokensForTest } from './pane-token'
import { secretsCallerOf } from './secrets/caller'
import { installInboxWithdrawApi } from './inbox-withdraw-routes'
import type { AgentInteraction } from '../../shared/agent-interactions'

type Handler = (req: unknown, res: unknown) => Promise<void>
const src = readFileSync(join(__dirname, 'api-server.ts'), 'utf8')
const expression = src.slice(src.indexOf('installInboxWithdrawApi(app,')).match(/caller: \(req\) => ([^\n]+),/)![1]
// Live leaves by PTY session: the lead rotated (s-lead-old → s-lead, one pane), a foreign worker, and a session whose pane closed.
const leaves: Record<string, { tabId: string; paneId: string }> = { 's-lead': { tabId: 't', paneId: 'p-lead' }, 's-lead-old': { tabId: 't', paneId: 'p-lead' }, 's-other': { tabId: 't', paneId: 'p-other' } }
const secretsCaller = (req: { header(n: string): string | undefined }) => secretsCallerOf((n) => req.header(n), { leafForSession: (s) => leaves[s] ?? null, projectForTab: () => 'hw' })
const adapter = new Function('req', 'secretsCaller', 'callerSession', `return ${expression}`) as (req: unknown, s: typeof secretsCaller, c: unknown) => unknown

function route() {
  let handler!: Handler
  const writes: string[] = []
  const panes: Record<string, { paneId: string; sessionId: string }> = { 'p-lead': { paneId: 'p-lead', sessionId: 's-lead' }, 's-lead': { paneId: 'p-lead', sessionId: 's-lead' }, 'p-target': { paneId: 'p-target', sessionId: 's-target' } }
  installInboxWithdrawApi({ post: (_p: string, _a: unknown, h: Handler) => { handler = h } } as never, (() => {}) as never, {
    caller: (req) => adapter(req, secretsCaller, () => 's-lead') as never, // a header-trusting adapter would read the forged header and get s-lead
    interaction: async () => ({ id: 'int-1', status: 'pending', source: { sessionId: 's-lead', paneId: 'p-lead', title: 'Lead' }, target: { sessionId: 's-target', paneId: 'p-target', title: 'Node' } }) as AgentInteraction,
    pane: (id) => panes[id] ?? null,
    withdraw: (s, i) => { writes.push(`${s}:${i}`); return { ok: true, itemId: 'inbox-1', interactionId: i } },
    record: async () => true,
  })
  const call = async (headers: Record<string, string>) => {
    let status = 200
    const res = { status: (n: number) => { status = n; return res }, json: () => res }
    await handler({ body: { interactionId: 'int-1' }, header: (n: string) => headers[n] }, res)
    return status
  }
  return { call, writes }
}

const FORGED = { 'x-hormesis-source-pane': 's-lead', 'x-hormesis-source-pids': String(process.pid) }
afterEach(() => resetPaneTokensForTest())

describe('524 R1 · the withdraw route knows its caller by pane token only (production adapter)', () => {
  it('the adapter reads the pane token (secretsCaller), not the header-derived session', () => {
    expect(expression).toContain('secretsCaller(req)')
    expect(expression).not.toContain('callerSession')
  })

  it('refused with no token, an unknown token, a closed pane\'s token, or another pane\'s valid token plus forged headers', async () => {
    const other = mintPaneToken('s-other').token
    const gone = mintPaneToken('s-gone').token // its session has no live leaf
    const retired = mintPaneToken('s-lead-retired').token
    dropPaneToken('s-lead-retired', retired)
    for (const headers of [FORGED, { ...FORGED, 'x-hormesis-pane-token': 'not-a-token' }, { ...FORGED, 'x-hormesis-pane-token': gone }, { ...FORGED, 'x-hormesis-pane-token': retired }, { ...FORGED, 'x-hormesis-pane-token': other }]) {
      const r = route()
      expect(await r.call(headers)).toBe(403)
      expect(r.writes).toEqual([])
    }
  })

  it('its sender\'s token is accepted, also from a rotated PTY of the same pane', async () => {
    for (const session of ['s-lead', 's-lead-old']) {
      const r = route()
      expect(await r.call({ 'x-hormesis-pane-token': mintPaneToken(session).token })).toBe(200)
      expect(r.writes).toEqual(['s-target:int-1'])
    }
  })
})
