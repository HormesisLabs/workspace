import { it, expect, vi, beforeEach, afterEach } from 'vitest'
vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: vi.fn(() => []) } }))
vi.mock('node-pty', () => {
  const instances: Array<Record<string, unknown>> = []
  return {
    spawn: () => {
      const inst = { pid: 4242, write: vi.fn(), onData: vi.fn(), onExit: vi.fn(), resize: vi.fn(), kill: vi.fn() }
      instances.push(inst)
      return inst
    },
    __ptyInstances: instances,
  }
})
import * as nodePty from 'node-pty'
type FakePty = { write: ReturnType<typeof vi.fn>; onData: ReturnType<typeof vi.fn> }
const ptyInstances = (nodePty as unknown as { __ptyInstances: FakePty[] }).__ptyInstances
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('./toast', () => ({ pushToast: () => {} }))
vi.mock('./scrollback-journal', () => ({ appendScrollback: () => {}, readScrollback: () => Promise.resolve({ data: '' }) }))
vi.mock('./terminal-theme', () => ({ getColorScheme: () => 'dark', colorfgbgFor: () => '15;0' }))
vi.mock('./claude-discovery', () => ({
  findClaudeDescendantPid: vi.fn(async () => null),
  findAgentDescendantPid: vi.fn(async () => null),
  agentResidencyObservation: vi.fn(async () => ({ state: 'present', shellForeground: false, takenAt: Date.now() })),
  agentOwnsForeground: vi.fn(async () => true),
  agentForegroundObservation: vi.fn(async () => ({ owned: true, takenAt: Date.now() })),
}))
vi.mock('../../shared/claude', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../shared/claude')>()),
  claudeEnvPrefix: () => '', claudeThemeFlag: () => '', claudeSpawnPromptFlag: () => '',
}))
vi.mock('./agent-last-message', async original => ({ ...(await original<typeof import('./agent-last-message')>()), readAgentLastMessage: vi.fn(async () => ({ found: false })) }))
import { readAgentLastMessage } from './agent-last-message'
vi.mock('./codex-launch-receipt', () => ({ watchCodexLaunchReceipt: vi.fn() }))
const leaf = vi.hoisted(() => ({ cwd: '/test' } as { cwd: string; codexSessionId?: string }))
vi.mock('./tab-store', () => ({ tabStore: { findPaneBySessionId: () => ({ leaf }), listActiveAgentPanes: () => [] } }))
import { watchCodexLaunchReceipt } from './codex-launch-receipt'
import { ptyManager, takeHumanKeyInput } from './pty-manager'

/**
 * 672b r8 (PM, after review R7 / 715 R4): every Workspace PTY write needs a live fence token; the runtime refuses the rest.
 * the agent's guard attacks (each passed the static scan) are main-process-shaped code in `__fixtures__/unfenced-writers.ts`
 * (not a test file, so no test allowance): every one must THROW under test and write nothing. The human's own keys
 * (humanKeys) and the whole suite's real paths (which hold tokens) still write.
 */
import * as attack from './__fixtures__/unfenced-writers'
import { UnfencedWriteError } from './pty-write'
const internal = ptyManager as any
const ids: string[] = []
const tick = (ms = 2500) => vi.advanceTimersByTimeAsync(ms)
beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(new Date('2026-11-20T11:30:00Z'))
  delete leaf.codexSessionId
  vi.mocked(readAgentLastMessage).mockResolvedValue({ found: false, conversationId: null, reason: 'fixture' } as never)
  vi.mocked(watchCodexLaunchReceipt).mockResolvedValue({ confirm: vi.fn(async () => ({ status: 'confirmed' })), retryAllowed: true, setTypedAt() {}, dispose() {} } as never)
  ptyManager.setSerialInboxPersistence({ save: async () => {}, remove: async () => {}, notice: async () => {} })
})
afterEach(async () => {
  ids.splice(0).forEach(id => ptyManager.kill(id)); await internal.draftInbox.failAll('test over', 0)
  ptyManager.setSerialInboxPersistence(undefined)
  vi.useRealTimers(); vi.clearAllMocks()
})

/** Codex 0.166's idle frame, 80 × 24, as measured: `› ` then the placeholder in SGR 2, a blank row, the footer; the
 *  cursor right after the marker. `composer` replaces the placeholder with typed (normal) text, cursor after it. */
function frame(opts: { composer?: string; below?: string; cursorX?: number } = {}): string {
  const row = opts.composer === undefined ? '› \x1b[2mAsk Codex to do anything\x1b[22m' : `› ${opts.composer}`
  const cursorX = opts.cursorX ?? (opts.composer === undefined ? 2 : 2 + opts.composer.length)
  return '\x1b[2J\x1b[H>_ OpenAI Codex (v0.166.0)'
    + `\x1b[19;1H${row}`
    + `\x1b[20;1H${opts.below ?? ''}`
    + '\x1b[22;1H  GPT-6.2-Astra high · ~/Work/rig'
    + '\x1b[23;1H  ← for agents · ? for shortcuts'
    + `\x1b[19;${cursorX + 1}H`
}

async function codexPane() {
  const id = ptyManager.create({ cwd: process.cwd(), kind: 'codex', autoCommand: 'codex' }); ids.push(id)
  const pty = ptyInstances.at(-1)!
  const out = (s: string) => pty.onData.mock.calls[0][0](s)
  out('\x1b]133;A\x07')
  // 595's boot bytes: bracketed paste on (Codex reads input), then its title once started.
  await tick(500); out('\x1b[?2004h' + frame()); out('\x1b]0;HormesisWorkspace\x07' + frame()); await tick(3000)
  ptyManager.setCodexLifecycle(id, 'idle', { event: 'Stop' }); await tick(1000)
  const writes = () => pty.write.mock.calls.map(c => String(c[0]))
  const typed = (text: string) => writes().filter(w => w.includes(text))
  const enters = () => writes().filter(w => w === '\r').length
  return { id, out, typed, enters }
}


const ATTACKS: Array<[string, (p: { id: string }) => Promise<void>]> = [
  ['a synchronous helper called after an await', (p) => attack.helperAfterAwait(ptyManager, p.id)],
  ['a queueMicrotask callback', (p) => attack.microtask(ptyManager, p.id)],
  ['a promise .then callback', (p) => attack.thenCallback(ptyManager, p.id)],
  ['an alias of the funnel', (p) => attack.alias(ptyManager, p.id)],
  ['a computed member call', (p) => attack.computed(ptyManager, p.id)],
  ['the primitive with no pass', (p) => attack.rawPrimitive(internal.sessions.get(p.id))],
  ['minting its own capability (r9: the authority is PtyManager\'s alone)', (p) => attack.mintOwn(internal.sessions.get(p.id))],
  ['a forged exemption string', (p) => attack.forgedExemption(internal.sessions.get(p.id))],
]

it.each(ATTACKS)('672b r8: %s, writing around the fence: refused (throws under test), nothing reaches the PTY', async (_name, run) => {
  const p = await codexPane()
  const pty = ptyInstances.at(-1)!
  const before = pty.write.mock.calls.length
  let error: unknown
  const done = run(p).catch((e: unknown) => { error = e })
  await tick(50); await done
  expect(error instanceof UnfencedWriteError || String(error).includes('already issued'), String(error)).toBe(true)
  expect(pty.write.mock.calls.slice(before).map((c) => String(c[0])).filter((w) => w.startsWith('x-'))).toEqual([])
})

// 672b r10 (review R6, the agent item 3): the human-key exemption is no PtyManager method: aliasing it writes nothing, and
// its one entry (the IPC handler's closure) can be taken only once. On 003c6f07 the alias wrote 'x-human-alias'.
it('672b r10: aliasing PtyManager\'s human-key entry (`.bind(pm)`) writes nothing: there is no such entry', async () => {
  const p = await codexPane()
  const pty = ptyInstances.at(-1)!
  const before = pty.write.mock.calls.length
  let error: unknown
  const done = attack.humanKeysAlias(ptyManager, p.id).catch((e: unknown) => { error = e })
  await tick(50); await done
  expect(String(error)).toMatch(/no humanKeys entry/)
  expect(pty.write.mock.calls.slice(before).map((c) => String(c[0]))).not.toContain('x-human-alias')
})

it('672b r10: the human-key input is taken once (by the IPC handler); a second take throws, and writes nothing', async () => {
  const p = await codexPane()
  const pty = ptyInstances.at(-1)!
  const ipc = takeHumanKeyInput() // what registerIpcHandlers does at start-up
  ipc(p.id, 'x-human-ipc')
  expect(pty.write.mock.calls.map((c) => String(c[0]))).toContain('x-human-ipc')
  let error: unknown
  const done = attack.takeHumanKeys(takeHumanKeyInput, p.id).catch((e: unknown) => { error = e })
  await tick(50); await done
  expect(String(error)).toMatch(/already taken/)
  expect(pty.write.mock.calls.map((c) => String(c[0]))).not.toContain('x-human-take')
})
