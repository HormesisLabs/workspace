import { describe, expect, it, vi } from 'vitest'
import { clearStaleLimitNotice, type LimitClearDeps } from './limit-stop-clear'
function setup() {
  const deps: LimitClearDeps = { isLead: c => c === 'lead', pane: () => ({ sessionId: 's' }),
    read: async () => ({ found: true, stopAt: 1000 }), clear: vi.fn() }
  return deps
}
describe('570 lead-only stale limit cleanup', () => {
  it.each([null, 'worker'])('refuses caller %s without reading or clearing', async caller => {
    const deps = setup(); deps.read = vi.fn()
    expect(await clearStaleLimitNotice('p', caller, deps)).toMatchObject({ ok: false, status: 403 })
    expect(deps.read).not.toHaveBeenCalled(); expect(deps.clear).not.toHaveBeenCalled()
  })
  it('refuses an agent still stopped, even if its notice was dismissed', async () => {
    const deps = setup()
    expect(await clearStaleLimitNotice('p', 'lead', deps)).toMatchObject({ ok: false, status: 409, error: expect.stringContaining('still stopped') })
    expect(deps.clear).not.toHaveBeenCalled()
  })
  it.each(['closed', 'archived', 'moved', 'working', 'recovered'])('clears %s', async mode => {
    const deps = setup()
    if (mode === 'closed') deps.pane = () => null
    if (mode === 'archived') deps.pane = () => ({ sessionId: 's', archived: true })
    if (mode === 'moved') deps.pane = () => ({ sessionId: 's', accountMovedAt: 2000 })
    if (mode === 'working') { deps.read = async () => ({ found: true }) }
    if (mode === 'recovered') deps.read = async () => ({ found: true })
    expect(await clearStaleLimitNotice('p', 'lead', deps)).toEqual({ ok: true, status: 200 })
    expect(deps.clear).toHaveBeenCalledWith('p')
  })
  it('keeps unknown evidence and refuses a race with replacement', async () => {
    const deps = setup(); deps.read = async () => ({ found: false })
    expect((await clearStaleLimitNotice('p', 'lead', deps)).ok).toBe(false)
    deps.read = async () => { deps.pane = () => ({ sessionId: 'replacement' }); return { found: true } }
    expect((await clearStaleLimitNotice('p', 'lead', deps)).ok).toBe(false)
    expect(deps.clear).not.toHaveBeenCalled()
  })
})
