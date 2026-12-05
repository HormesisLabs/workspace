import { describe, expect, it, vi } from 'vitest'
import { targetHooksEnsurer, type TargetHooksDeps } from './target-hooks'

const profile = { id: 'acct_b', label: 'Client Max', configDir: '/accounts/b' }

function deps(over: Partial<TargetHooksDeps> = {}, whole = { now: false }) {
  const install = vi.fn(async () => { whole.now = true; return { hooks: { status: 'updated' } } })
  const d: TargetHooksDeps = {
    paths: (dir) => ({ mcpJson: `${dir}/.claude.json`, settings: `${dir}/settings.json` }),
    current: vi.fn(() => whole.now),
    install,
    log: () => {},
    ...over,
  }
  return { d, install, whole }
}

describe('578: a move target gets the whole hook set first', () => {
  it('a whole folder writes nothing', async () => {
    const { d, install } = deps({}, { now: true })
    expect(await targetHooksEnsurer(d)(profile)).toBeNull()
    expect(install).not.toHaveBeenCalled()
  })

  it('a partial folder is repaired through its own paths', async () => {
    const { d, install } = deps()
    expect(await targetHooksEnsurer(d)(profile)).toBeNull()
    expect(install).toHaveBeenCalledWith({ mcpJson: '/accounts/b/.claude.json', settings: '/accounts/b/settings.json' })
  })

  it('a batch of moves into one folder shares one repair, and every move waits for it', async () => {
    let finish!: () => void
    const whole = { now: false }
    const install = vi.fn(() => new Promise<{ hooks: { status: string } }>((resolve) => { finish = () => { whole.now = true; resolve({ hooks: { status: 'updated' } }) } }))
    const ensure = targetHooksEnsurer(deps({ install }, whole).d)
    const moves = [ensure(profile), ensure(profile), ensure(profile)]
    let settled = 0
    moves.forEach((m) => { void m.then(() => { settled++ }) })
    await Promise.resolve()
    expect(settled, 'no move goes ahead of the repair').toBe(0)
    finish()
    expect(await Promise.all(moves)).toEqual([null, null, null])
    expect(install).toHaveBeenCalledTimes(1)
  })

  it('two folders repair separately', async () => {
    const repaired = new Set<string>()
    const install = vi.fn(async (paths: { settings: string }) => { repaired.add(paths.settings); return { hooks: { status: 'updated' } } })
    const ensure = targetHooksEnsurer(deps({ install, current: (settings) => repaired.has(settings) }).d)
    expect(await Promise.all([ensure(profile), ensure({ ...profile, id: 'acct_c', configDir: '/accounts/c' })])).toEqual([null, null])
    expect(install).toHaveBeenCalledTimes(2)
  })

  it('the default account has no folder to provision: nothing is read or written', async () => {
    const { d, install } = deps()
    expect(await targetHooksEnsurer(d)({ ...profile, configDir: null })).toBeNull()
    expect(d.current).not.toHaveBeenCalled()
    expect(install).not.toHaveBeenCalled()
  })

  it('no Node: the move goes on, since no folder can run hooks', async () => {
    const { d } = deps({ install: async () => ({ hooks: { status: 'error', message: 'no node' }, nodeMissing: true }) })
    expect(await targetHooksEnsurer(d)(profile)).toBeNull()
  })

  it('an install that fails, throws or leaves the set partial stops the move and says why', async () => {
    const failed = deps({ install: async () => ({ hooks: { status: 'error', message: 'settings.json is not valid JSON' } }) })
    expect(await targetHooksEnsurer(failed.d)(profile)).toMatch(/could not be installed for "Client Max" \(settings\.json is not valid JSON\)/)
    const threw = deps({ install: async () => { throw new Error('secondary instance') } })
    expect(await targetHooksEnsurer(threw.d)(profile)).toMatch(/\(secondary instance\)/)
    const partial = deps({ install: async () => ({ hooks: { status: 'unchanged' } }) })
    expect(await targetHooksEnsurer(partial.d)(profile)).toMatch(/the install answered unchanged/)
  })

  it('a failed repair is tried again by the next move', async () => {
    const whole = { now: false }
    const install = vi.fn().mockRejectedValueOnce(new Error('busy')).mockImplementationOnce(async () => { whole.now = true; return { hooks: { status: 'updated' } } })
    const ensure = targetHooksEnsurer(deps({ install }, whole).d)
    expect(await ensure(profile)).toMatch(/busy/)
    expect(await ensure(profile)).toBeNull()
    expect(install).toHaveBeenCalledTimes(2)
  })
})
