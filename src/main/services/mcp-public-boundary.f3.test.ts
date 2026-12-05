import { describe, expect, it } from 'vitest'
import { calledWith, founderFeatures, offeredBy, publicFeatures } from './mcp-tool-list.testutil'

/** RC F3 (Codex #6): the bundled MCP server refuses a tool of a switched-off feature at DISPATCH, before its handler
 *  sends anything to the app, whatever the client was offered (a client may call a name it was never listed). With no
 *  answer from the app the public defaults decide. A tool no flag owns, and a founder-build call, still reach the app. */
const REFUSED = /is not available in this build/

describe('RC F3: MCP dispatch enforces the feature boundary', () => {
  it('public flags: a hidden Railway link called directly is refused and nothing reaches the app', async () => {
    const r = await calledWith(publicFeatures(), 'workspace.railway.link', { projectId: 'p1', railwayProjectId: 'x' })
    expect(r.isError).toBe(true)
    expect(r.text).toMatch(REFUSED)
    expect(r.hits).toEqual([])
  }, 120_000)

  it('no answer from the app: perma list and the Railway link are refused (public defaults), an unowned tool still goes through', async () => {
    for (const name of ['workspace.permaAgents.list', 'workspace.railway.link']) {
      const r = await calledWith(null, name, { projectId: 'p1' })
      expect(r.isError, name).toBe(true)
      expect(r.text, name).toMatch(REFUSED)
      expect(r.hits, name).toEqual([])
    }
    const open = await calledWith(null, 'workspace.listProjects', {})
    expect(open.text).not.toMatch(REFUSED)
    expect(open.hits.length).toBeGreaterThan(0)
  }, 120_000)

  it('founder flags: the Railway link reaches the app as before (the probe sees a call)', async () => {
    const r = await calledWith(founderFeatures(), 'workspace.railway.link', { projectId: 'p1', railwayProjectId: 'x' })
    expect(r.text).not.toMatch(REFUSED)
    expect(r.hits).toContain('POST /api/projects/p1/railway/link')
  }, 120_000)
})

/** RC F3 r2 (the agent's probe): only a real boolean the app sends counts. An empty, partial or malformed /api/features reply
 *  keeps every other flag at its public default: the public list, and the Railway link refused at dispatch. */
describe('RC F3 r2: an incomplete /api/features reply is read with the public defaults', () => {
  const replies: Array<[string, Record<string, unknown>]> = [
    ['an empty map', {}],
    ['a partial map (only accounts true)', { accounts: true }],
    ['a non-boolean value (founderTools "yes", agentGraphs 1)', { founderTools: 'yes', agentGraphs: 1 }],
  ]
  it.each(replies)('%s: the public list is offered and the Railway link is refused', async (_label, features) => {
    const reply = features as unknown as Record<string, boolean>
    const [listed, publicList] = await Promise.all([offeredBy(reply), offeredBy(publicFeatures())])
    expect(listed.tools.map((t) => t.name)).toEqual(publicList.tools.map((t) => t.name))
    expect(listed.tools).toHaveLength(publicList.tools.length)
    const r = await calledWith(reply, 'workspace.railway.link', { projectId: 'p1', railwayProjectId: 'x' })
    expect(r.isError).toBe(true)
    expect(r.text).toMatch(REFUSED)
    expect(r.hits).toEqual([])
  }, 120_000)
})
