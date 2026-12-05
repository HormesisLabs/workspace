import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, vi } from 'vitest'
import { cleanup } from '@testing-library/react'
import { stripRouteVars } from '../shared/hermetic-env'

// 212: per worker too (global-setup.ts strips the main process before forking).
stripRouteVars(process.env)

// A test run must never reach a live Workspace (F4d). A shell inside a Workspace pane carries that pane's route —
// HORMESIS_API_PORT / HORMESIS_API_KEY_PATH / HORMESIS_PANE_ID (F4's pane route) — and a test that spawns a hook or
// statusLine script with `process.env` would post its fixtures to the live app with the real key (measured 25 Sep
// 16:37 on release210: five statusline tests did). Tests set the route they need explicitly.
export const PANE_ROUTE_ENV = ['HORMESIS_API_PORT', 'HORMESIS_API_KEY_PATH', 'HORMESIS_PANE_ID', 'HORMESIS_WORKSPACE_API', 'HORMESIS_API_KEY'] as const
for (const k of PANE_ROUTE_ENV) delete process.env[k]

// SEC-DEPS: happy-dom 20.14.6's Animation.cancel() rejects `finished` with an AbortError that nothing marks handled, so
// a test that unmounts PacketLayer (its runs cancel their animations) ends in thousands of unhandled rejections. Web
// Animations Level 1, "canceling an animation", sets that promise's [[PromiseIsHandled]] to true (Chromium does too);
// do the same here. Test DOM only: the app never reads `finished` and is unchanged.
const TestAnimation = (globalThis as { Animation?: { prototype: Animation } }).Animation
if (TestAnimation) {
  const cancel = TestAnimation.prototype.cancel
  TestAnimation.prototype.cancel = function (this: Animation) {
    this.finished?.catch(() => {})
    return cancel.call(this)
  }
}

// Reset DOM and timers between every test
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

beforeEach(() => {
  // Default mock for window.workspace — tests can override
  ;(globalThis as unknown as { window: Window }).window.workspace = createMockWorkspaceAPI()
})

function createMockWorkspaceAPI() {
  return {
    getPath: vi.fn(async () => '/Users/test'),
    listDomains: vi.fn(async () => []),
    createDomain: vi.fn(async () => null),
    listTasks: vi.fn(async () => []),
    createTask: vi.fn(async () => null),
    updateTask: vi.fn(async () => null),
    deleteTask: vi.fn(async () => null),
    createTerminal: vi.fn(async () => 'mock-terminal-id'),
    writeTerminal: vi.fn(),
    typeSubmitTerminal: vi.fn(async () => {}),
    onTerminalOutput: vi.fn(() => () => {}),
    onTerminalOutputForSession: vi.fn(() => () => {}),
    listGalleryImages: vi.fn(async () => ({ ok: true, files: [] })),
    resizeTerminal: vi.fn(),
    killTerminal: vi.fn(),
    listTerminals: vi.fn(async () => []),
    onTerminalExit: vi.fn(() => () => {}),
    onDomainsUpdated: vi.fn(() => () => {}),
    onOsThemeUpdated: vi.fn(() => () => {}),
    onSignalCreated: vi.fn(() => () => {}),
  } as unknown as Window['workspace']
}
