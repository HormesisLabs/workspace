import { describe, it, expect } from 'vitest'
import { apiPort, secondaryInstanceProblem, mayInstallGlobalConfig, isSecondaryInstance } from './instance'

const DEMO = { HORMESIS_SECONDARY_INSTANCE: '1', HORMESIS_USERDATA_OVERRIDE: '/tmp/demo', HORMESIS_API_PORT: '7120' }

describe('instance', () => {
  it('a primary serves 7020 even when started from a pane that carries a route', () => {
    expect(apiPort({})).toBe(7020)
    expect(apiPort({ HORMESIS_API_PORT: '7120' })).toBe(7020)
  })

  it('a secondary serves its own port', () => {
    expect(isSecondaryInstance(DEMO)).toBe(true)
    expect(apiPort(DEMO)).toBe(7120)
  })

  it('refuses a secondary without its own data dir or with the primary port', () => {
    expect(secondaryInstanceProblem(DEMO)).toBeNull()
    expect(secondaryInstanceProblem({ ...DEMO, HORMESIS_USERDATA_OVERRIDE: undefined })).toMatch(/USERDATA_OVERRIDE/)
    expect(secondaryInstanceProblem({ ...DEMO, HORMESIS_API_PORT: '7020' })).toMatch(/must not use/)
    expect(secondaryInstanceProblem({ ...DEMO, HORMESIS_API_PORT: '80' })).toMatch(/1024/)
    expect(secondaryInstanceProblem({ ...DEMO, HORMESIS_API_PORT: undefined })).toMatch(/HORMESIS_API_PORT/)
    expect(secondaryInstanceProblem({})).toBeNull()
  })

  it('only a primary outside E2E installs global config', () => {
    expect(mayInstallGlobalConfig({})).toBe(true)
    expect(mayInstallGlobalConfig({ HORMESIS_E2E: '1' })).toBe(false)
    expect(mayInstallGlobalConfig(DEMO)).toBe(false)
  })
})
