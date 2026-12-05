import { describe, it, expect, vi } from 'vitest'
import type { IpcMain } from 'electron'
import { ClaudePlanUsageControl, registerClaudePlanUsageHandlers, STATUSLINE_DRIFTED_LINE, type ClaudePlanUsageDeps } from './claude-plan-usage-ipc'
import { CLAUDE_PLAN_USAGE_IPC } from '../../shared/claude-plan-usage'

function fakeDeps(over: Partial<ClaudePlanUsageDeps> = {}) {
  const log: string[] = []
  let enabled = false
  let installed = false
  const deps: ClaudePlanUsageDeps = {
    isEnabled: () => enabled,
    persist: async (v) => { log.push(`persist:${v}`); enabled = v },
    enable: async () => { log.push('enable'); installed = true; return { chained: true } },
    disable: async () => { log.push('disable'); installed = false },
    installStatus: async () => ({ installed, chained: installed }),
    clearReadings: async () => { log.push('clear') },
    discardScript: async () => { log.push('discard') },
    hasPendingState: () => false,
    log: (line) => { log.push(`log:${line}`) },
    ...over,
  }
  return { deps, log, set: (e: boolean, i: boolean) => { enabled = e; installed = i } }
}

describe('Show Claude plan usage control', () => {
  it('is off by default and installs nothing until enabled', async () => {
    const f = fakeDeps()
    const control = new ClaudePlanUsageControl(async () => f.deps, {})
    expect(await control.status()).toEqual({ enabled: false, install: 'not-installed', chained: false })
    await control.syncOnBoot()
    expect(f.log).toEqual([])
  })

  it('enable installs before persisting; disable persists off first, restores, clears readings', async () => {
    const f = fakeDeps()
    const control = new ClaudePlanUsageControl(async () => f.deps, {})
    expect(await control.setEnabled(true)).toEqual({ ok: true, status: { enabled: true, install: 'installed', chained: true } })
    expect(await control.setEnabled(false)).toEqual({ ok: true, status: { enabled: false, install: 'not-installed', chained: false } })
    expect(f.log).toEqual(['enable', 'persist:true', 'persist:false', 'disable', 'clear'])
  })

  it('a failed install leaves the setting off and removes the unused script', async () => {
    const f = fakeDeps({ enable: async () => { throw new Error('settings.json is not valid JSON') } })
    const control = new ClaudePlanUsageControl(async () => f.deps, {})
    const r = await control.setEnabled(true)
    expect(r).toMatchObject({ ok: false, error: 'settings.json is not valid JSON', status: { enabled: false } })
    expect(f.log).toEqual(['discard'])
  })

  it('refuses to enable under E2E (throwaway userData)', async () => {
    const f = fakeDeps()
    const control = new ClaudePlanUsageControl(async () => f.deps, { HORMESIS_E2E: '1' })
    expect(await control.setEnabled(true)).toMatchObject({ ok: false })
    expect(f.log).toEqual([])
  })

  it('boot repairs an enabled entry, never reinstalls one the user removed, and finishes an interrupted opt-out', async () => {
    const f = fakeDeps()
    const control = new ClaudePlanUsageControl(async () => f.deps, {})
    f.set(true, true)
    await control.syncOnBoot()
    expect(f.log).toEqual(['enable'])
    f.log.length = 0
    f.set(true, false)
    await control.syncOnBoot()
    // Never reinstalled; the drift is logged, once per boot (gauges item 7: a silent 3-day outage).
    expect(f.log).toEqual([`log:${STATUSLINE_DRIFTED_LINE}`])
    expect(STATUSLINE_DRIFTED_LINE).toBe('claude statusLine: plan usage on but not installed (drifted)')
    expect((await control.status()).install).toBe('drifted')
    const pending = fakeDeps({ hasPendingState: () => true })
    await new ClaudePlanUsageControl(async () => pending.deps, {}).syncOnBoot()
    expect(pending.log).toEqual(['disable'])
  })

  it('IPC accepts only {enabled: boolean}', async () => {
    const f = fakeDeps()
    const control = new ClaudePlanUsageControl(async () => f.deps, {})
    const handlers = new Map<string, (...args: unknown[]) => unknown>()
    registerClaudePlanUsageHandlers({ handle: (k: string, fn: (...a: unknown[]) => unknown) => handlers.set(k, fn) } as unknown as IpcMain, control)
    const set = handlers.get(CLAUDE_PLAN_USAGE_IPC.setEnabled)!
    for (const bad of [null, {}, { enabled: 'true' }, { enabled: true, command: 'rm -rf ~' }]) {
      expect(await set(null, bad)).toMatchObject({ ok: false, error: 'invalid input' })
    }
    expect(f.log).toEqual([])
    expect(await set(null, { enabled: true })).toMatchObject({ ok: true })
    expect(await handlers.get(CLAUDE_PLAN_USAGE_IPC.status)!(null)).toEqual({ enabled: true, install: 'installed', chained: true })
  })

  it('serialises toggles', async () => {
    const order: string[] = []
    const f = fakeDeps({
      enable: vi.fn(async () => { order.push('enable:start'); await new Promise(r => setTimeout(r, 20)); order.push('enable:end'); return { chained: false } }),
      disable: vi.fn(async () => { order.push('disable') }),
    })
    const control = new ClaudePlanUsageControl(async () => f.deps, {})
    await Promise.all([control.setEnabled(true), control.setEnabled(false)])
    expect(order).toEqual(['enable:start', 'enable:end', 'disable'])
  })
})
