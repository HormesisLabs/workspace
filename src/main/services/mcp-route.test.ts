import { describe, it, expect } from 'vitest'
// Dynamic import through a variable, as agent-graph/supervision/store.test.ts
// does for supervisor-wait: mcp-server/ is its own tsc project.
const routePath = '../../../mcp-server/route'
const { resolveApiRoute } = (await import(routePath)) as {
  resolveApiRoute: (env: Record<string, string | undefined>, readKey: (p: string) => string | null, defaultKey: () => string) => { base: string; key: string }
}

/** F4: an MCP server started by an agent in a pane talks to the instance that owns the pane. */

const keys: Record<string, string> = { '/demo/api-key': 'demo-key' }
const readKey = (p: string) => keys[p] ?? null
const defaultKey = () => 'default-file-key'

describe('MCP server API route', () => {
  it('uses the pane route over the installed entry', () => {
    expect(resolveApiRoute({ HORMESIS_API_PORT: '7120', HORMESIS_API_KEY_PATH: '/demo/api-key', HORMESIS_API_KEY: 'installed-key' }, readKey, defaultKey))
      .toEqual({ base: 'http://127.0.0.1:7120', key: 'demo-key' })
  })

  it('keeps the installed entry when the pane has no route (agents outside Workspace, older panes)', () => {
    expect(resolveApiRoute({ HORMESIS_API_KEY: 'installed-key' }, readKey, defaultKey)).toEqual({ base: 'http://127.0.0.1:7020', key: 'installed-key' })
    expect(resolveApiRoute({}, readKey, defaultKey)).toEqual({ base: 'http://127.0.0.1:7020', key: 'default-file-key' })
  })

  it('fails closed: an unreadable pane key keeps the pane port and goes keyless, never back to 7020 with the installer key', () => {
    expect(resolveApiRoute({ HORMESIS_API_PORT: '7120', HORMESIS_API_KEY_PATH: '/missing', HORMESIS_API_KEY: 'installed-key' }, readKey, defaultKey))
      .toEqual({ base: 'http://127.0.0.1:7120', key: '' })
    expect(resolveApiRoute({ HORMESIS_API_PORT: '7120', HORMESIS_API_KEY: 'installed-key' }, readKey, defaultKey))
      .toEqual({ base: 'http://127.0.0.1:7120', key: '' })
  })

  it('an explicit HORMESIS_WORKSPACE_API still wins for the base', () => {
    expect(resolveApiRoute({ HORMESIS_WORKSPACE_API: 'http://127.0.0.1:9999', HORMESIS_API_KEY: 'k' }, readKey, defaultKey).base).toBe('http://127.0.0.1:9999')
  })
})
