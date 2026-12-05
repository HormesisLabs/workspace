import { readFileSync } from 'fs'
import { describe, expect, it } from 'vitest'

/** The four surfaces the brief names are wired to the one service. */
describe('Workspace Health surfaces', () => {
  const mcp = readFileSync('mcp-server/server.ts', 'utf8')
  const api = readFileSync('src/main/services/api-server.ts', 'utf8')
  const ipc = readFileSync('src/main/ipc/handlers.ts', 'utf8')
  const main = readFileSync('src/main/index.ts', 'utf8')
  const bar = readFileSync('src/renderer/components/shared/StatusBar.tsx', 'utf8')

  it('MCP exposes workspace.health.list and workspace.health.act over the HTTP API, dry run by default', () => {
    expect(mcp).toContain("name: 'workspace.health.list'")
    expect(mcp).toContain("name: 'workspace.health.act'")
    expect(mcp).toContain("return api(`/api/health/findings${qs ? `?${qs}` : ''}`)")
    expect(mcp).toMatch(/api\('\/api\/health\/act'[\s\S]*apply: args\.apply === true/)
    expect(api).toContain("app.get('/api/health/findings', requireAuth")
    expect(api).toMatch(/app\.post\('\/api\/health\/act', requireAuth[\s\S]*via: 'mcp'/)
  })

  it('the UI acts as the human (via: ui) and main starts and stops the service', () => {
    expect(ipc).toMatch(/IPC\.HEALTH_ACT[\s\S]*via: 'ui'/)
    expect(main).toContain('startWorkspaceHealth()')
    expect(main).toContain("runStep('stopWorkspaceHealth'")
    expect(bar).toContain('<HealthPill />')
  })
})
