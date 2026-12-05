import { readFileSync } from 'node:fs'
import { transpileModule } from 'typescript'
import { expect, it, vi } from 'vitest'
import * as quitGuard from './quit-guard'
import * as instance from './instance'

// 654 · "random prompts to quit Hormesis Workspace": the soak / real-app rigs' secondary instances, stopped with SIGTERM
// while their agents were busy, showed the busy-agent sheet on the founder's screen and nothing logged who asked.
// This runs the REAL quit wiring of src/main/index.ts — the module-level flags, the guard functions, the window's close
// guard and the before-quit handler — with Electron, the PTYs and the services stubbed. A SIGTERM is an ordinary
// app.quit() to that code (Node never sees the signal), so `app.quit()` here is exactly what a rig's stop does.

const source = readFileSync('src/main/index.ts', 'utf8')
const between = (from: string, to: string): string => {
  const a = source.indexOf(from)
  const b = source.indexOf(to, a)
  if (a < 0 || b < 0) throw new Error(`index.ts no longer has ${JSON.stringify(from)} … ${JSON.stringify(to)}`)
  return source.slice(a, b)
}
const closeGuard = source.match(/  mainWindow\.on\('close', \(e\) => \{[\s\S]*?\n  \}\)\n/)?.[0]
if (!closeGuard) throw new Error("index.ts no longer has the window's close guard")

const trigger = await import('./quit-trigger').catch(() => ({}))
const RIG_ENV = { HORMESIS_SECONDARY_INSTANCE: '1', HORMESIS_USERDATA_OVERRIDE: '/rig/userData', HORMESIS_API_PORT: '54804', HORMESIS_RIG_QUIT_CONSENT: '1' }

async function drain() { for (let i = 0; i < 100; i++) await Promise.resolve() }

function boot(env: Record<string, string | undefined>, opts: { focused?: boolean } = {}) {
  const handlers: Record<string, (event: { preventDefault: () => void }) => void> = {}
  const windowHandlers: Record<string, (event: { preventDefault: () => void }) => void> = {}
  const showMessageBox = vi.fn(async () => ({ response: 0 }))
  const flushSessions = vi.fn()
  const lines: string[] = []
  const log = (...a: unknown[]) => { lines.push(a.map(String).join(' ')) }
  const win = { isDestroyed: () => false, isMinimized: () => false, isVisible: () => true, show: vi.fn(), focus: vi.fn(), restore: vi.fn(), close: vi.fn(), on: (n: string, fn: typeof handlers[string]) => { windowHandlers[n] = fn } }
  const app = {
    on: (name: string, fn: typeof handlers[string]) => { handlers[name] = fn },
    quit: vi.fn(function quitFromTest() { handlers['before-quit']({ preventDefault: vi.fn() }) }),
    exit: vi.fn(), getPath: () => env.HORMESIS_USERDATA_OVERRIDE ?? '/primary/userData', isPackaged: true,
  }
  const busyAgent = { sessionId: 'worker', state: 'working' as const }
  const known: Record<string, unknown> = {
    ...quitGuard, ...instance, ...trigger, quitQuestion: quitGuard.teardownQuestion,
    process: { env, pid: 4242, platform: 'darwin' },
    // index.ts calls these with their default (process.env): point them at this instance's env.
    isSecondaryInstance: () => instance.isSecondaryInstance(env), apiPort: () => instance.apiPort(env),
    app, mainWindow: win,
    BrowserWindow: { getAllWindows: () => [win], getFocusedWindow: () => (opts.focused ? win : null) },
    dialog: { showMessageBox },
    ptyManager: { getBusyAgents: () => [busyAgent], getBusyClaudeSessionIds: () => ['worker'], flushAllOutput: vi.fn(), shutdownAll: vi.fn(), killAllNow: () => 0 },
    tabStore: { listActiveClaudePanes: () => [{ sessionId: 'worker', displayName: 'Ava V. — Agent', agentIdentity: { name: 'Ava V. — Agent' } }], flushClaudeSessionsBeforeQuit: flushSessions, flushPendingSync: vi.fn(), stopClaudeDetectionSweep: vi.fn(), stopSuspensionSweep: vi.fn() },
    logger: { info: log, warn: log, error: log },
    listRunsForRestore: () => [],
    currentTeardownIntent: () => ({ label: 'quit', perform: () => app.quit() }),
    getRestorePrefsSync: () => ({ autoContinueInterrupted: true }),
    setTimeout: () => ({ unref: vi.fn() }), clearTimeout: vi.fn(),
  }
  // Everything else the wiring calls (service stops, flushes, toasts) is a no-op stub; JS globals stay real.
  const scope = new Proxy(known, {
    has: (t, k) => typeof k === 'string' && (k in t || !(k in globalThis)),
    get: (t, k) => (k in t ? t[k as string] : k === Symbol.unscopables ? undefined : vi.fn()),
  })
  const body = [
    between('let isQuitting = false', '// Timestamp of the last auto-reload'),
    between('function teardownCutoff()', 'function showOrCreateWindow(): void {'),
    closeGuard,
    between('let quitFlushDone = false', '// A restart asked for'),
  ].join('\n').replace(/import\('[^']+'\)/g, 'Promise.resolve(new Proxy({}, { get: () => () => {} }))')
  const js = transpileModule(body, { compilerOptions: { target: 99 /* ESNext */ } }).outputText
  new Function('scope', `with (scope) {\n${js}\n}`)(scope)
  // A before-quit Electron raises by itself (no JS app.quit() on the stack): what a SIGTERM, Dock Quit or ⌘Q is.
  const nativeQuit = () => handlers['before-quit']({ preventDefault: vi.fn() })
  return { app, nativeQuit, showMessageBox, flushSessions, lines, env, closeWindow: () => { const e = { preventDefault: vi.fn() }; windowHandlers.close(e); return e } }
}

it('654 (a): a rig instance launched with quit consent quits on SIGTERM without a sheet, busy agents and all', async () => {
  const h = boot({ ...RIG_ENV })
  h.app.quit() // what the rig's SIGTERM is to Electron
  await drain()
  expect(h.showMessageBox).not.toHaveBeenCalled()
  expect(h.flushSessions).toHaveBeenCalledOnce() // teardown began: the rig's app exits on its own, no SIGKILL needed
  expect(h.lines.join('\n')).toMatch(/quit guard: not asking: rig instance launched with quit consent.*1 busy agent/)
})

it('654 (a): ... and its window close never asks either', () => {
  const h = boot({ ...RIG_ENV })
  const e = h.closeWindow()
  expect(e.preventDefault).not.toHaveBeenCalled()
  expect(h.showMessageBox).not.toHaveBeenCalled()
})

it('654 (a): the consent is read once at start-up and removed, so no pane, agent or relaunch inherits it', () => {
  const h = boot({ ...RIG_ENV })
  expect(h.env.HORMESIS_RIG_QUIT_CONSENT).toBeUndefined()
})

it("654 (a): the founder's app (the primary) ignores the flag, whatever its env says, and still asks", async () => {
  const h = boot({ HORMESIS_RIG_QUIT_CONSENT: '1' })
  h.app.quit()
  await drain()
  expect(h.showMessageBox).toHaveBeenCalledOnce()
  expect(h.env.HORMESIS_RIG_QUIT_CONSENT).toBeUndefined()
})

it('654 (a): a secondary instance a human uses (the demo profile) has no consent and still asks', async () => {
  const { HORMESIS_RIG_QUIT_CONSENT: _, ...demo } = RIG_ENV
  const h = boot(demo)
  h.app.quit()
  await drain()
  expect(h.showMessageBox).toHaveBeenCalledOnce()
})

it('654 (b): a quit-guard prompt logs its trigger and which instance asks (a native quit, app in background)', async () => {
  const h = boot({ HORMESIS_SECONDARY_INSTANCE: '1', HORMESIS_USERDATA_OVERRIDE: '/demo/userData', HORMESIS_API_PORT: '51000' })
  h.nativeQuit()
  await drain()
  const line = h.lines.find((l) => l.startsWith('quit guard: asking'))
  expect(line).toBeDefined()
  expect(line).toMatch(/trigger: no app\.quit\(\) caller, app in background/)
  expect(line).toMatch(/instance: secondary pid 4242, API port 51000/)
  expect(line).toMatch(/1 busy agent/)
})

it('654 (b): with the app in front, a native quit reads as ⌘Q / the app menu', async () => {
  const h = boot({}, { focused: true })
  h.nativeQuit()
  await drain()
  expect(h.lines.find((l) => l.startsWith('quit guard: asking'))).toMatch(/trigger: no app\.quit\(\) caller, app in front: ⌘Q/)
})

it('654 (b): an in-app app.quit() names its caller', async () => {
  const h = boot({})
  function healthRestartForTest() { h.app.quit() }
  healthRestartForTest()
  await drain()
  const line = h.lines.find((l) => l.startsWith('quit guard: asking'))
  expect(line).toMatch(/trigger: app\.quit\(\) from healthRestartForTest /)
  expect(line).toMatch(/instance: primary pid 4242, API port 7020/)
})

it('654 (b): a window close names itself', () => {
  const h = boot({})
  h.closeWindow()
  const line = h.lines.find((l) => l.startsWith('quit guard: asking'))
  expect(line).toMatch(/trigger: window close/)
})

it('654 (b): the answer is logged too', async () => {
  const h = boot({})
  h.app.quit()
  await drain()
  expect(h.lines.join('\n')).toMatch(/quit guard: the human chose proceed/)
})
