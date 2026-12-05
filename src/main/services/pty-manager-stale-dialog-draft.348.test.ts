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
const leaf = vi.hoisted(() => ({ cwd: '/test' } as { cwd: string; codexSessionId?: string }))
vi.mock('./tab-store', () => ({ tabStore: { findPaneBySessionId: () => ({ leaf }), listActiveAgentPanes: () => [] } }))
import { watchCodexLaunchReceipt } from './codex-launch-receipt'
import { ptyManager } from './pty-manager'

// release348 RC (Codex interaction re-review r2, tmp/next191/release348/REVIEW-INTERACTIONS-codex-r2.md; probe by the
// Codex PM, kept verbatim in its assertions): a Codex startup dialog latched after Codex repainted its idle composer must
// not turn the human's next digit into a dialog answer. RED on 13c4b013 (full and last-three-rows: 1 paste + 1 Enter),
// GREEN once a key counts as the dialog's only when the screen shows the dialog. Harness: 595's fake node-pty.
const internal = ptyManager as any
const ids: string[] = []
const confirm = vi.fn()
const tick = (ms = 2500) => vi.advanceTimersByTimeAsync(ms)
function ownership(owned: boolean) {
  vi.mocked(agentForegroundObservation).mockImplementation(async () => ({ owned, takenAt: Date.now() }))
  vi.mocked(agentResidencyObservation).mockImplementation(async () => ({ state: owned ? 'present' : 'absent', shellForeground: !owned, takenAt: Date.now() }))
}
const receipt = () => ({ confirm, retryAllowed: true, setTypedAt() {}, dispose() {} })
const saved = new Map<string, any>()
const notices: string[] = []
beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(new Date('2026-11-07T12:40:00Z'))
  ownership(true)
  delete leaf.codexSessionId
  vi.mocked(readAgentLastMessage).mockResolvedValue({ found: false, conversationId: null, reason: 'fixture' } as never)
  confirm.mockReset(); confirm.mockResolvedValue({ status: 'confirmed' })
  vi.mocked(watchCodexLaunchReceipt).mockResolvedValue(receipt() as never)
  saved.clear(); notices.length = 0
  ptyManager.setSerialInboxPersistence({
    save: async (_id, item) => { saved.set(item.id, { ...item }) },
    remove: async id => { saved.delete(id) },
    notice: async (_id, item, reason) => { notices.push(`${item.text}: ${reason}`) },
  })
})
afterEach(async () => {
  ids.splice(0).forEach(id => ptyManager.kill(id)); await internal.draftInbox.failAll('test over', 0)
  ptyManager.setSerialInboxPersistence(undefined)
  vi.useRealTimers(); vi.clearAllMocks()
})

const BANNER = '\x1b[?2004h\x1b[1;1H>_ OpenAI Codex (v0.159.2)\x1b[3;3Hloading\x1b[36;1H› Ask Codex to do anything'
const STARTED = '\x1b]0;HormesisWorkspace\x07\x1b[23;3HGPT-6-Astra default · ~/Work/rig'

async function codexPane(autoCommand = 'codex --approve-for-me') {
  const id = ptyManager.create({ cwd: process.cwd(), kind: 'codex', autoCommand }); ids.push(id)
  const pty = ptyInstances.at(-1)!
  const out = (s: string) => pty.onData.mock.calls[0][0](s)
  out('\x1b]133;A\x07')
  await tick(500); out(BANNER); out(STARTED); await tick(3000)
  const writes = () => pty.write.mock.calls.map(c => String(c[0]))
  const typed = (text: string) => writes().filter(w => w.includes(text))
  const enters = () => writes().filter(w => w === '\r').length
  return { id, out, typed, enters, writes }
}

const fullDialog='  Folder access\n  /Users/x/Work/HormesisWorkspace/tmp/codex-start-check/check/shared\n' +
  '  Config, hooks, and exec policies from untrusted folders stay disabled. Trusted project folders can still contribute settings. Skills still load,\n' +
  '  and tools follow your permission settings. Opening will not change saved trust.\n' +
  '› 1. Open restricted\n  2. Back to Agent Command Center\n  enter continue · esc back\n'

it.each(['none','full','last three rows'])('stale startup followed by a human digit preserves the displayed draft (saw dialog=%s)',async stale=>{
  const p=await codexPane()
  const draw=(value:string)=>'\x1b[2J\x1b[H>_ OpenAI Codex (v0.172.0)\x1b[12;1H› '+value+'\x1b[14;1H? for shortcuts\x1b[12;'+(3+(value==='Ask Codex to do anything'?0:value.length))+'H'
  if(stale !== 'none') p.out('\x1b[2J\x1b[H'+(stale === 'full' ? fullDialog : fullDialog.slice(fullDialog.indexOf('› 1. Open restricted'))).replace(/\r?\n/g,'\r\n'))
  p.out(draw('Ask Codex to do anything'))
  await tick(1800)
  const initialKind=ptyManager.agentDialog(p.id)?.kind??null
  ptyManager.write(p.id,'1')
  p.out(draw('1'))
  await tick(2200)
  expect(ptyManager.agentDialog(p.id)).toBeNull()
  const session=ptyManager.getSession(p.id)!
  const visible=session.screen?.readNow()?.lines.join('\n')??''
  expect(visible).toContain('› 1')
  const draft=ptyManager.composerDraft(p.id)
  const before=p.enters()
  const h=ptyManager.queueInput(p.id,'R2-SYNTHETIC-MESSAGE')
  void h.delivery.catch(()=>{})
  await tick(15000)
  const result={draft,pastes:p.typed('R2-SYNTHETIC-MESSAGE').length,enters:p.enters()-before}
  console.log(JSON.stringify({stale,initialKind,...result}));expect(result).toEqual({draft:true,pastes:0,enters:0})
})

it('control: a restricted dialog the screen still shows takes the key, so the composer stays clean', async () => {
  const p = await codexPane()
  p.out('\x1b[2J\x1b[H' + fullDialog.replace(/\r?\n/g, '\r\n'))
  await tick(1800)
  expect(ptyManager.agentDialog(p.id)?.kind).toBe('codex-restricted')
  ptyManager.write(p.id, '\r')
  await tick(200)
  expect(ptyManager.composerDraft(p.id)).toBe(false)
})
