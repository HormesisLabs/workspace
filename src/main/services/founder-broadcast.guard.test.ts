import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const read = (p: string) => readFileSync(resolve(p), 'utf8')
describe('531 founder authority is not agent accessible', () => {
  it('exposes send and retry through preload IPC, never an agent HTTP or MCP route', () => {
    for (const file of ['src/main/services/api-server.ts', 'mcp-server/server.ts']) {
      expect(read(file)).not.toMatch(/queueFounderInput|retryFounderInput|founder-broadcast:|FounderBroadcasts/)
    }
    expect(read('src/preload/index.ts')).toContain('ipcRenderer.invoke(FOUNDER_BROADCAST_IPC.send')
    expect(read('src/main/ipc/handlers.ts')).toContain('registerFounderBroadcastIpc()')
  })
  it('strips the privileged flag from the agent queue and keeps Claude hook-only and Codex on the safe inbox', () => {
    const pty = read('src/main/services/pty-manager.ts')
    const agent = pty.slice(pty.indexOf('  queueInput(id:'), pty.indexOf('  queueFounderInput(id:'))
    expect(agent).toContain('founder: _ignoredFounder')
    const founder = pty.slice(pty.indexOf('  queueFounderInput(id:'), pty.indexOf('  retryFounderInput(id:'))
    expect(founder).toContain("founder: true, source: 'The user'")
    expect(founder).toContain("hookOnly: session.kind === 'claude'")
    expect(founder).toContain("sender: { who: 'The user', user: true }")
    expect(founder).not.toMatch(/typeSubmit|write\(/)
  })
})
