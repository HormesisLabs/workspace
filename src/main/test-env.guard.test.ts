import { describe, it, expect } from 'vitest'

/**
 * F4d guard: no test runs with a live Workspace pane's API route in its environment. The shared setup
 * (src/test/setup.ts) deletes it; if it ever stops doing so, a test spawning a hook/statusLine script with
 * process.env posts its fixtures to whatever Workspace the developer's shell belongs to, with that app's key.
 */
describe('test environment carries no live pane route (F4d)', () => {
  it.each(['HORMESIS_API_PORT', 'HORMESIS_API_KEY_PATH', 'HORMESIS_PANE_ID', 'HORMESIS_WORKSPACE_API', 'HORMESIS_API_KEY'])('%s is unset', (k) => {
    expect(process.env[k]).toBeUndefined()
  })
})
