import { describe, it, expect } from 'vitest'
import type { IpcMain } from 'electron'
import { registerThroughputProfileHandlers } from './profile-api'
import { ThroughputProfileBindings } from './profile-bindings'
import { IPC } from '../../../shared/ipc-channels'
describe('profile binding IPC boundary', () => {
  it('binds only an explicitly selected current native session, with no auth operation', async () => {
    const handlers = new Map<string, (...args: unknown[]) => unknown>()
    const ipc = { handle: (key: string, fn: (...args: unknown[]) => unknown) => handlers.set(key, fn) } as unknown as IpcMain
    const store = new ThroughputProfileBindings()
    const p = store.create({ provider: 'claude', label: 'Work' })
    let native = 'native1'
    registerThroughputProfileHandlers(ipc, () => [{ sessionId: 'pane', kind: 'claude', claudeSessionId: native, codexSessionId: null }], async () => store)
    const bind = (data: object) => handlers.get(IPC.THROUGHPUT_PROFILES_BIND)!(null, data)
    expect(await bind({ sessionId: 'pane', nativeSessionId: 'wrong', profileId: p.id })).toMatchObject({ ok: false })
    expect(store.lookup('claude', native)).toBeNull()
    expect(await bind({ sessionId: 'pane', nativeSessionId: native, profileId: p.id })).toMatchObject({ ok: true })
    native = 'native2'
    expect(store.lookup('claude', native)).toBeNull()
    expect(await bind({ sessionId: 'pane', nativeSessionId: 'native1', profileId: p.id })).toMatchObject({ ok: false })
    const secret = 'sk-private-never-echo'
    const result = await bind({ sessionId: 'pane', nativeSessionId: native, profileId: p.id, apiKey: secret })
    expect(result).toMatchObject({ ok: false }); expect(JSON.stringify(result)).not.toContain(secret)
  })
})
