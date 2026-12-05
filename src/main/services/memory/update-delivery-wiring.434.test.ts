import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * 434 A (the 14 h case): the publish route delivers to the pane through queueInput's own route, the sweep starts at
 * boot, and Workspace's own guidance no longer tells leads to use a channel that never delivers. Source-level, so it
 * fails on the release297 base as it stands: there the route only stores, and the instructions say pull-only.
 */
describe('434 A · wiring', () => {
  const read = (p: string) => readFileSync(join(__dirname, p), 'utf8')
  it('the API route delivers a publishUpdate through queueInput\'s own route, as the publisher, without holding the answer', () => {
    const api = read('../api-server.ts')
    const route = api.slice(api.indexOf("app.post('/api/memory'"), api.indexOf("app.get('/api/graph/templates'"))
    expect(route).toMatch(/res\.json\(result\)[\s\S]*action === 'publishUpdate'/)
    expect(route).toContain('/api/agents/queue-input')
    expect(route).toContain("'x-hormesis-source-pane': caller")
    expect(route).toContain("interactionKind: 'message'")
    expect(route).toContain('void deliverPublishedUpdate(')
  })
  it('the queue-input route itself is untouched by this lane (its probes slice it by text)', () => {
    const api = read('../api-server.ts')
    const route = api.slice(api.indexOf("app.post('/api/agents/queue-input'"), api.indexOf("app.get('/api/agents/interactions'"))
    expect(route).not.toMatch(/context update|deliverPublished/)
  })
  it('the sweep is started at boot', () => {
    expect(readFileSync(join(__dirname, '../../index.ts'), 'utf8')).toMatch(/update-delivery-host'\)\.then\(\(m\) => m\.startContextUpdateDelivery\(\)\)/)
  })
})

describe('434 A3 · Workspace no longer tells leads to use a channel that never delivers', () => {
  const root = join(__dirname, '../../../..')
  it('the MCP instructions say publishUpdate to a pane is delivered and reported', () => {
    const text = readFileSync(join(root, 'mcp-server/instructions.ts'), 'utf8')
    expect(text).not.toContain('Send context changes to established agents through `workspace.memory` `publishUpdate` when the connected tool lists it')
    expect(text).toContain('Workspace delivers it to that pane like a message and tells you if it has not landed after 20 minutes')
  })
  it('r2 (Ben J., P2): no pull-only claim is left beside the delivery promise', () => {
    const desc = readFileSync(join(root, 'mcp-server/server.ts'), 'utf8')
    expect(desc).not.toContain('Existing agents must poll; publishing alone does not update their context')
    expect(desc).toContain('delivered to a pane:<id> recipient')
    const skill = readFileSync(join(root, 'resources/skill/SKILL.md'), 'utf8')
    for (const old of ['cannot discover updates automatically', 'as a substitute for polling', 'agents that never\npull never see the update', 'versioned pull-inbox update', 'context changes go to its pull inbox, not its\n// composer']) expect(skill, old).not.toContain(old)
    expect(skill).toContain('recipientId: "pane:<Mara A.\'s paneId>"')
    expect(skill).toContain('A recipient that is not a pane (no pane:<paneId>) gets nothing delivered: it must poll.')
  })
  it('the sweep is single-flight in the host', () => {
    const host = readFileSync(join(__dirname, 'update-delivery-host.ts'), 'utf8')
    expect(host).toMatch(/if \(sweeping\) return sweeping/)
    expect(host).toMatch(/setInterval\(\(\) => \{ void sweepOnce\(resend\) \}/) // 509: the sweep sends a dead delivery again
  })
  it('the memory tool and the skill guide no longer promise "without touching any PTY"', () => {
    expect(readFileSync(join(root, 'mcp-server/server.ts'), 'utf8')).not.toContain('creates an idempotent durable update without typing into terminals')
    const skill = readFileSync(join(root, 'resources/skill/SKILL.md'), 'utf8')
    expect(skill).not.toContain('records availability without touching any PTY')
    expect(skill).toContain('Workspace also\ndelivers it there like a draft-safe queueInput message')
  })
})
