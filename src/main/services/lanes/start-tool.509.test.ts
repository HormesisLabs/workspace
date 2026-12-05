import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { LaneService, type LaneServicePorts } from './service'
import { MemoryLaneStore } from './store'

/**
 * 509 item 8 (26 Oct, found on lane auto/509 while it waited for a slot): every owner brief says
 * `workspace.lanes.start({ id })`, but the MCP server had no such tool (only POST /api/lanes/:id/start). An owner waiting
 * before its delivery could not leave `assigned`, so the idle pull re-briefed it every 30 min, tokens spent fleet-wide.
 */
const server = readFileSync(resolve('mcp-server/server.ts'), 'utf8')
const MIN = 60_000

describe('509 item 8 · every lane tool a brief names exists', () => {
  it('every lane brief names only tools the MCP server has, and lanes.start posts to the lane\'s start route', () => {
    // Every template, at every degradation level: the words the owners and reviewers are told to call.
    const briefs = readFileSync(resolve('src/main/services/lanes/events.ts'), 'utf8')
    const named = [...new Set([...briefs.matchAll(/workspace\.lanes\.([a-z]+)/g)].map((m) => m[1]))]
    expect(named).toContain('start')
    for (const verb of named) {
      expect(server, `MCP tool workspace.lanes.${verb}`).toContain(`name: 'workspace.lanes.${verb}'`)
      expect(server, `MCP route for workspace.lanes.${verb}`).toMatch(new RegExp(`case 'workspace\\.lanes\\.${verb}':`))
    }
    // It goes through the per-lane verb route: POST /api/lanes/<id>/start.
    const block = server.slice(server.indexOf("case 'workspace.lanes.start':"), server.indexOf("case 'workspace.lanes.next':"))
    expect(block).toContain('/api/lanes/${encodeURIComponent(id)}/${verb}')
  })

  it('an owner\'s start moves the lane out of assigned and stops the 30-min idle re-brief', async () => {
    const clock = { now: 1_793_043_000_000 }
    const briefs: string[] = []
    const ports: LaneServicePorts = {
      store: new MemoryLaneStore(),
      pane: (id) => ({ paneId: id, sessionId: `s-${id}`, name: id, projectId: 'hw', lastOutputAt: null }),
      brief: async (_t, text) => { briefs.push(text); return { status: 'delivered' as const, detail: '' } },
      runGate: async () => ({ ok: true, summary: 'ok', durationMs: 1 }),
      sha256: async () => null, fileExists: () => true, escalate: () => {}, inbox: () => {},
      now: () => clock.now, log: { info() {}, warn() {} },
    }
    const svc = new LaneService(ports)
    await svc.createAuto({ id: 'auto/509', title: 'fleet plumbing', owner: 'p-leo', lead: 'p-lena', base: '/base', brief: '/B.md', project: 'hw' })
    clock.now += 31 * MIN
    // 571: an automatic lane nobody took up is no longer pulled at all (it was the re-brief this lane kept getting).
    expect(await svc.idleTick([{ paneId: 'p-leo', idleForMs: 10 * MIN }])).toEqual([])
    expect(await svc.start('auto/509', 'p-leo')).toMatchObject({ ok: true, lane: { state: 'working' } })
    for (let i = 0; i < 4; i++) { clock.now += 31 * MIN; expect(await svc.idleTick([{ paneId: 'p-leo', idleForMs: 40 * MIN }])).toEqual([]) }
  })
})
