// 672b r5: the agent's review R4 probe, copied verbatim from her detached tree (only this line and the unused-name line added).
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


import {CODEX_TRUST_DIALOG,CODEX_HOOKS_REVIEW_0172,CODEX_RESTRICTED_DIALOG} from './agent-dialogs.fixtures'
const clear='\x1b[2J\x1b[H'
const update='Update available! 0.159.2 -> 0.160.0\r\n> 1. Update now (runs brew upgrade --cask codex)\r\n2. Skip\r\n3. Skip until next version\r\nPress enter to continue'
void [fullDialog, CODEX_TRUST_DIALOG, CODEX_RESTRICTED_DIALOG, update] // 672b r5: kept from the reviewer's copy (unused cases)
const idle=(text='Ask Codex to do anything',upper='')=>clear+'>_ OpenAI Codex (v0.172.0)\x1b[3;1H'+upper+'\x1b[13;1H› '+text+'\x1b[15;1H? for shortcuts\x1b[13;'+(text==='Ask Codex to do anything'?3:text.length+3)+'H'
const body='SYNTHETIC-R3-DELIVERY'
const crlf=(s:string)=>s.replace(/\r?\n/g,'\r\n')
const enqueue=(p: Awaited<ReturnType<typeof codexPane>>)=>{
 const h=ptyManager.queueInput(p.id,body); void h.delivery.catch(()=>{});return h
}

it.each(['plain', 'numbered', 'paragraphs'])('a %s draft survives a genuine hooks answer', async shape => {
  const p = await codexPane()
  const human = shape === 'plain' ? 'my unfinished text' : shape === 'numbered' ? '1. my unfinished text' : 'first paragraph\n\nlast paragraph'
  const frame = shape === 'paragraphs'
    ? clear + '>_ OpenAI Codex (v0.172.0)\x1b[13;1H› first paragraph\x1b[15;1H  last paragraph\x1b[17;1H? for shortcuts\x1b[15;17H'
    : idle(human)
  p.out(idle()); await tick(1000)
  ptyManager.write(p.id, shape === 'paragraphs' ? '\x1b[200~' + human + '\x1b[201~' : human)
  p.out(frame); await tick(1000)
  const initiallyTracked = ptyManager.composerDraft(p.id)
  p.out(clear + crlf(CODEX_HOOKS_REVIEW_0172)); await tick(1500)
  expect(ptyManager.agentDialog(p.id)?.kind).toBe('codex-hooks')
  ptyManager.write(p.id,'\x1b')
  p.out(frame); await tick(1500)
  expect(ptyManager.agentDialog(p.id)).toBeNull()
  const snap = ptyManager.getSession(p.id)!.screen!.readNow()
  expect(snap.lines.join('\n')).toContain(shape === 'paragraphs' ? 'last paragraph' : '› ' + human)
  const before = p.enters()
  enqueue(p); await tick(15000)
  const result = {pastes: p.typed(body).length, enters: p.enters()-before}
  console.log('Restored draft', shape, initiallyTracked, snap.cursorY, snap.cursorX, JSON.stringify(result))
  expect(result).toEqual({pastes: 0, enters: 0})
})
