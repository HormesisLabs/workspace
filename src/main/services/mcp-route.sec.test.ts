import { describe, expect, it, vi } from 'vitest'
// mcp-server/ is its own tsc project: load it by name, as mcp-route.test.ts does.
const routePath = '../../../mcp-server/route'
type Route = { base: string; key: string; refused?: string }
const { resolveApiRoute } = (await import(/* @vite-ignore */ routePath)) as {
  resolveApiRoute: (env: Record<string, string | undefined>, readKey: (p: string) => string | null, defaultKey: () => string) => Route
}

/**
 * SEC-H2 (359, Codex Astra's review): the MCP client took its destination from HORMESIS_WORKSPACE_API and sent the
 * install or pane key there. Only a loopback destination is accepted, and the check runs BEFORE any credential is read.
 */
const OFF_MACHINE = [
  'http://evil.example:7020', 'https://10.0.0.5', 'http://192.168.1.20:7020', 'http://127.0.0.1.evil.example',
  'http://localhost@evil.example', 'http://user:pw@127.0.0.1:7020', 'http://[::2]:7020', 'http://localhost.:7020',
  'ftp://127.0.0.1', 'file:///tmp/x', 'not a url', '',
]
const LOOPBACK = ['http://127.0.0.1:9999', 'http://localhost:7020', 'http://[::1]:7020', 'http://LOCALHOST:7020']

describe('SEC-H2 · the MCP client sends credentials only to this machine', () => {
  it.each(OFF_MACHINE)('%j: refused with a clear reason, and no key is ever read', (dest) => {
    for (const pane of [{}, { HORMESIS_API_PORT: '7120', HORMESIS_API_KEY_PATH: '/demo/api-key' }]) {
      const readKey = vi.fn(() => 'pane-key')
      const defaultKey = vi.fn(() => 'default-file-key')
      const r = resolveApiRoute({ ...pane, HORMESIS_WORKSPACE_API: dest, HORMESIS_API_KEY: 'installed-key' }, readKey, defaultKey)
      expect(r.key).toBe('')
      expect(r.refused ?? '').toMatch(/loopback/)
      expect(r.refused).not.toContain('installed-key')
      expect(readKey).not.toHaveBeenCalled()
      expect(defaultKey).not.toHaveBeenCalled()
    }
  })

  it.each(LOOPBACK)('%j: works as before', (dest) => {
    expect(resolveApiRoute({ HORMESIS_WORKSPACE_API: dest, HORMESIS_API_KEY: 'k' }, () => null, () => 'd')).toEqual({ base: dest, key: 'k' })
    expect(resolveApiRoute({ HORMESIS_WORKSPACE_API: dest }, () => null, () => 'd')).toEqual({ base: dest, key: 'd' })
    expect(resolveApiRoute({ HORMESIS_WORKSPACE_API: dest, HORMESIS_API_PORT: '7120', HORMESIS_API_KEY_PATH: '/p' }, () => 'pk', () => 'd'))
      .toEqual({ base: dest, key: 'pk' })
  })
})
