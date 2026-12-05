import { readFileSync } from 'fs'
import { resolve } from 'path'
import { describe, expect, it } from 'vitest'
// Dynamic import through a variable, as mcp-spawn-args.449.test.ts does: mcp-server/ is its own tsc project.
const modPath = '../../../mcp-server/archive-args'
type Result = { ok: true; body: Record<string, unknown> } | { ok: false; error: string; code: string }
const load = async () => (await import(modPath)) as { archiveArgs: (args: Record<string, unknown>, accepted: readonly string[]) => Result }

/** 527 (BirdBite, 29 Oct): `workspace.agents.archive({ paneId })` read only `paneIds`, so the named pane was dropped and the
 *  call ran the global dry-run preview ("Nothing to archive"). A named target never falls back to the global plan. */
const ACCEPTED = ['dryRun', 'paneIds', 'paneId', 'planId', 'projectId']

describe('527: agents.archive takes paneId and refuses what it does not know', () => {
  it('630: forwards explicit undelivered history without losing the named target or dry run', async () => {
    const { archiveArgs } = await load()
    expect(archiveArgs({ paneId: 'p', keepUndelivered: true }, [...ACCEPTED, 'keepUndelivered']))
      .toEqual({ ok: true, body: { dryRun: true, paneIds: ['p'], keepUndelivered: true } })
  })

  it('paneId is read as [paneId] (the reported call), with or without paneIds', async () => {
    const { archiveArgs } = await load()
    expect(archiveArgs({ paneId: 'p1' }, ACCEPTED)).toEqual({ ok: true, body: { dryRun: true, paneIds: ['p1'] } })
    expect(archiveArgs({ paneId: 'p1', dryRun: false }, ACCEPTED)).toEqual({ ok: true, body: { dryRun: false, paneIds: ['p1'] } })
    expect(archiveArgs({ paneId: 'p1', paneIds: ['p2', 'p1'] }, ACCEPTED)).toEqual({ ok: true, body: { dryRun: true, paneIds: ['p1', 'p2'] } })
  })

  it('no target named: the archive-policy preview, as before (projectId scopes it)', async () => {
    const { archiveArgs } = await load()
    expect(archiveArgs({}, ACCEPTED)).toEqual({ ok: true, body: { dryRun: true } })
    expect(archiveArgs({ projectId: 'proj', dryRun: true }, ACCEPTED)).toEqual({ ok: true, body: { dryRun: true, projectId: 'proj' } })
    expect(archiveArgs({ paneIds: ['a'], dryRun: false, planId: 'plan-1' }, ACCEPTED)).toEqual({ ok: true, body: { dryRun: false, paneIds: ['a'], planId: 'plan-1' } })
  })

  it('refused, nothing archived or previewed: an unknown key, a bad paneId, an empty or mistyped paneIds', async () => {
    const { archiveArgs } = await load()
    const unknown = archiveArgs({ pane: 'p1', sessionId: 's1' }, ACCEPTED)
    expect(unknown).toMatchObject({ ok: false, code: 'unknown-argument' })
    if (!unknown.ok) expect(unknown.error).toBe('agents.archive does not take pane, sessionId: nothing was archived or previewed. It takes: dryRun, paneId, paneIds, planId, projectId.')
    expect(archiveArgs({ paneId: '' }, ACCEPTED)).toMatchObject({ ok: false, code: 'bad-argument' })
    expect(archiveArgs({ paneId: ['p1'] }, ACCEPTED)).toMatchObject({ ok: false, code: 'bad-argument' })
    expect(archiveArgs({ paneIds: [] }, ACCEPTED)).toMatchObject({ ok: false, code: 'bad-argument' })
    expect(archiveArgs({ paneIds: 'p1' }, ACCEPTED)).toMatchObject({ ok: false, code: 'bad-argument' })
  })

  it("server.ts: the tool's schema names paneId and the call checks its arguments before the API is reached", () => {
    const server = readFileSync(resolve('mcp-server/server.ts'), 'utf8')
    const def = server.slice(server.indexOf("name: 'workspace.agents.archive'"), server.indexOf("name: 'workspace.agents.unarchive'"))
    expect(def).toMatch(/paneId: \{ type: 'string'/)
    expect(def).toMatch(/additionalProperties: false/)
    const at = server.indexOf("case 'workspace.agents.archive':")
    const body = server.slice(at, server.indexOf("api('/api/agents/archive'", at))
    expect(body).toMatch(/archiveArgs\(args, acceptedArgs\('workspace\.agents\.archive'\)\)/)
  })
})
