import { it, expect, vi, beforeEach, afterEach, describe } from 'vitest'
// 445 (PM rulings 1–3, 20 Oct): Codex 0.159.2 can fail its own start ("account/read failed during TUI bootstrap …
// workspace routing discovery timed out") about 16 s in and exit; what was typed during "Waiting for startup" is lost
// ("Unsent draft"). The same REAL create() → onData → launch watch → gate path as martin-retry.437, against a fake
// node-pty; Codex's screen is the bytes the rig recorded (tmp/next191/445-codex-resume/evidence/).
vi.mock('./claude-screen', async (orig) => ({ ...(await orig<typeof import('./claude-screen')>()), screenBlock: () => ({ block: null, composer: '' }), composerShowsBrief: () => ({ ok: true, composer: '' }) }))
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
  agentOwnsForeground: vi.fn(async () => false),
  agentForegroundObservation: vi.fn(async () => ({ owned: false, takenAt: Date.now() })),
}))
import { agentForegroundObservation, agentResidencyObservation } from './claude-discovery'
vi.mock('../../shared/claude', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../shared/claude')>()),
  claudeEnvPrefix: () => '', claudeThemeFlag: () => '', claudeSpawnPromptFlag: () => '',
}))
vi.mock('./agent-last-message', async original => ({ ...(await original<typeof import('./agent-last-message')>()), readAgentLastMessage: vi.fn(async () => ({ found: false })) }))
import { readAgentLastMessage } from './agent-last-message'
vi.mock('./codex-launch-receipt', () => ({ watchCodexLaunchReceipt: vi.fn() }))
vi.mock('./tab-store', () => ({ tabStore: { findPaneBySessionId: () => ({ leaf: { cwd: '/test' } }), listActiveAgentPanes: () => [] } }))
import { watchCodexLaunchReceipt } from './codex-launch-receipt'
import { ptyManager } from './pty-manager'

const internal = ptyManager as any
const ids: string[] = []
const confirm = vi.fn()
const tick = (ms = 2500) => vi.advanceTimersByTimeAsync(ms)
function ownership(owned: boolean) {
  vi.mocked(agentForegroundObservation).mockImplementation(async () => ({ owned, takenAt: Date.now() }))
  vi.mocked(agentResidencyObservation).mockImplementation(async () => ({ state: owned ? 'present' : 'absent', shellForeground: !owned, takenAt: Date.now() }))
}
const receipt = (over: Record<string, unknown> = {}) => ({ confirm, retryAllowed: true, setTypedAt() {}, dispose() {}, ...over })
beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(new Date('2026-10-20T13:46:00Z'))
  ownership(true)
  vi.mocked(readAgentLastMessage).mockResolvedValue({ found: false, conversationId: null, reason: 'fixture' } as never)
  confirm.mockReset(); confirm.mockResolvedValue({ status: 'confirmed' })
  vi.mocked(watchCodexLaunchReceipt).mockResolvedValue(receipt() as never)
})
afterEach(async () => {
  ids.splice(0).forEach(id => ptyManager.kill(id)); await internal.draftInbox.failAll('test over', 0)
  ptyManager.setCodexStartFailedListener?.(null)
  vi.useRealTimers(); vi.clearAllMocks()
})

// What Codex 0.159.2 drew in the rig: its TUI takes the terminal (paste mode on) with the startup banner up …
const BANNER = '\x1b[?2004h\x1b[1;1H>_ OpenAI Codex (v0.159.2)\x1b[3;3Hloading\x1b[36;1H› Ask Codex to do anything'
// … and, when its start is done, sets the terminal title, then draws the model footer.
const STARTED = '\x1b]0;HormesisWorkspace\x07\x1b[23;3HGPT-6-Astra default · ~/Work/rig'
const BOOT_ERROR = 'Error: account/read failed during TUI bootstrap: account/read failed: workspace routing discovery timed out (code -32603)'

function launch(command: string) {
  const id = ptyManager.create({ cwd: process.cwd(), kind: 'codex', autoCommand: command }); ids.push(id)
  const pty = ptyInstances.at(-1)!
  const out = (s: string) => pty.onData.mock.calls[0][0](s)
  out('\x1b]133;A\x07')
  const writes = () => pty.write.mock.calls.map(c => String(c[0]))
  return {
    id, out, s: internal.sessions.get(id),
    launches: () => writes().filter(w => w.includes('--approve-for-me')),
    typed: (text: string) => writes().filter(w => w.includes(text)),
  }
}
type Pane = ReturnType<typeof launch>
/** Codex exits to the shell: what it printed last, then the shim's exit and prompt marks. */
function die(p: Pane, printed: string, code = 1) {
  ownership(false)
  p.out(`\r\n${printed}\r\n\x1b]133;D;${code}\x07\x1b]133;A\x07$ `)
}
async function bootsAgain(p: Pane) { ownership(true); p.out(BANNER); await tick(1000) }


describe('Hana 445 readiness and late human input', () => {
  it('a startup banner with no hook or completion remains a hold after 40 seconds', async () => {
    const p = launch('codex --approve-for-me')
    await tick(500); p.out(BANNER)
    const delivery = ptyManager.typeSubmitWithResult(p.id, 'HANA-445 still booting')
    void delivery.catch(() => {})
    await tick(42_000)
    expect(p.typed('HANA-445 still booting'), 'elapsed time is not positive readiness evidence').toHaveLength(0)
  })
  it('a human key during the Relaunch foreground read prevents clearing their draft', async () => {
    const p = launch('codex --approve-for-me')
    await tick(500); p.out(BANNER); await tick(3000)
    // No automatic launch races: the human requested this one from the row.
    clearTimeout(p.s.launchWatch)
    die(p, BOOT_ERROR)
    let release!: (v: any) => void
    vi.mocked(agentResidencyObservation).mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
    const pending = ptyManager.relaunchAgent(p.id)
    await tick(1)
    expect(release).toBeTypeOf('function')
    ptyManager.write(p.id, 'human draft')
    const before = p.launches().length
    release({ state: 'absent', shellForeground: true, takenAt: Date.now() })
    const result = await pending
    expect(p.launches(), 'must not send Ctrl-U plus launch over the newer human input').toHaveLength(before)
    expect(result.ok).toBe(false)
  })
})
// Adopted as written (Hani F., 445 s1 review r1); this line only keeps tsc's unused-name check quiet.
void [STARTED, bootsAgain]
