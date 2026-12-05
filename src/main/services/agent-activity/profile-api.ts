import type { IpcMain } from 'electron'
import { IPC } from '../../../shared/ipc-channels'
import { ThroughputProfileBindings } from './profile-bindings'
import type { InstrumentProfile } from './instrument'
import type { CreateThroughputProfile } from '../../../shared/throughput-profile'
let store: Promise<ThroughputProfileBindings> | null = null
export function getThroughputProfiles(): Promise<ThroughputProfileBindings> {
  if (!store) store = (async () => {
    const { app } = await import('electron')
    const { join } = await import('node:path')
    return new ThroughputProfileBindings({ filePath: join(app.getPath('userData'), 'throughput-profiles-v1.json') })
  })()
  return store
}
export async function lookupInstrumentProfile(provider: 'claude' | 'codex', session: string): Promise<InstrumentProfile | null> {
  const profile = (await getThroughputProfiles()).lookup(provider, session)
  return profile ? { id: profile.id, label: profile.label,
    maximum: profile.declaredMaxOutputTokensPerMinute === null ? null : {
      value: profile.declaredMaxOutputTokensPerMinute, source: 'declared', at: profile.registeredAt } } : null
}
interface Pane { sessionId: string; kind: 'claude' | 'codex'; claudeSessionId: string | null; codexSessionId: string | null }
/** Binding changes an observation label only; it never configures an agent/provider. */
export function registerThroughputProfileHandlers(ipc: Pick<IpcMain, 'handle'>, panes: () => Pane[],
  getStore = getThroughputProfiles): void {
  const safe = <T>(fn: () => Promise<T>) => fn().then(value => ({ ok: true as const, value }), () => ({ ok: false as const, error: 'Profile operation unavailable or invalid. Existing bindings were preserved.' }))
  ipc.handle(IPC.THROUGHPUT_PROFILES_LIST, () => safe(async () => (await getStore()).listProfiles()))
  ipc.handle(IPC.THROUGHPUT_PROFILES_CREATE, (_event, input: CreateThroughputProfile) => safe(async () => (await getStore()).create(input)))
  ipc.handle(IPC.THROUGHPUT_PROFILES_BIND, (_event, input: unknown) => safe(async () => {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('invalid')
    const data = input as Record<string, unknown>
    if (Object.keys(data).some(k => !['sessionId', 'nativeSessionId', 'profileId'].includes(k)) ||
      !['sessionId', 'nativeSessionId', 'profileId'].every(k => typeof data[k] === 'string')) throw new Error('invalid')
    const pane = panes().find(p => p.sessionId === data.sessionId)
    if (!pane) throw new Error('gone')
    const native = pane.kind === 'claude' ? pane.claudeSessionId : pane.codexSessionId
    if (!native || native !== data.nativeSessionId) throw new Error('session-changed')
    return (await getStore()).bind(pane.kind, native, data.profileId as string)
  }))
}
