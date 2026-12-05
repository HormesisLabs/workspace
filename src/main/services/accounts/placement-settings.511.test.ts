import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

vi.mock('electron', () => ({ app: { getPath: () => '/nonexistent-userdata' } }))

import { AccountStore } from './profiles'

/** 511: the spread setting sits behind the founder's usage-terms acceptance, and every setting survives a reload. */
let dir: string
let store: AccountStore
const make = () => new AccountStore({
  file: () => join(dir, 'account-profiles.json'),
  accountsRoot: () => join(dir, 'claude-accounts'),
  defaultClaudeDir: () => join(dir, 'dot-claude'),
  now: () => 1000,
})

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'hw-placement-'))
  store = make()
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('511 spread placement setting', () => {
  it('is off by default and cannot be turned on before the usage-terms notice is accepted', () => {
    expect(store.autoSwitch().placement).toBe('default')
    expect(() => store.setAutoSwitch({ placement: 'spread' })).toThrow(/usage-terms/)
    expect(store.autoSwitch().placement).toBe('default')
    expect(store.setAutoSwitch({ placement: 'spread', acceptPolicy: true }, 7000)).toMatchObject({ placement: 'spread', policyAcceptedAt: 7000 })
  })

  it('needs no group: spread is not automatic moves, and turning it on leaves moves off', () => {
    const on = store.setAutoSwitch({ placement: 'spread', acceptPolicy: true })
    expect(on.enabled).toBe(false)
    expect(on.profileIds).toEqual([])
  })

  it('refuses a value that is not a mode', () => {
    expect(() => store.setAutoSwitch({ placement: 'everywhere' as never })).toThrow(/placement/)
  })

  it('survives a restart (a fresh store reads the file)', () => {
    store.setAutoSwitch({ placement: 'spread', acceptPolicy: true })
    expect(make().autoSwitch().placement).toBe('spread')
  })

  it('a stored spread without an accepted notice reads as default (a hand-edited file never turns it on)', () => {
    store.setAutoSwitch({ placement: 'spread', acceptPolicy: true })
    const raw = JSON.parse(readFileSync(join(dir, 'account-profiles.json'), 'utf8'))
    raw.autoSwitch.policyAcceptedAt = null
    writeFileSync(join(dir, 'account-profiles.json'), JSON.stringify(raw))
    expect(make().autoSwitch().placement).toBe('default')
  })

  it('"route new agents by headroom" OFF survives a restart (it was dropped on load and came back on)', () => {
    store.setAutoSwitch({ routeNewAgentsByHeadroom: false })
    expect(make().autoSwitch().routeNewAgentsByHeadroom).toBe(false)
  })
})
