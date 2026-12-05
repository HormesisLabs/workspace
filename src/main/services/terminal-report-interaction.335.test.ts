import { it, expect, vi } from 'vitest'

// Same stubs as pty-manager-shell.test.ts: enough for create() under Node.
vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: vi.fn(() => []) } }))
vi.mock('node-pty', () => ({
  spawn: () => ({ pid: 4242, write: vi.fn(), onData: vi.fn(), onExit: vi.fn(), resize: vi.fn(), kill: vi.fn() }),
}))
vi.mock('./logger', () => ({
  getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }),
}))
vi.mock('./toast', () => ({ pushToast: () => {} }))
vi.mock('./scrollback-journal', () => ({
  appendScrollback: () => {},
  readScrollback: () => Promise.resolve({ data: '' }),
}))
vi.mock('./terminal-theme', () => ({ getColorScheme: () => 'dark', colorfgbgFor: () => '15;0' }))
vi.mock('./claude-discovery', () => {
  const agentOwnsForeground = vi.fn(async (_pid: number, _agent: 'claude' | 'codex') => false)
  return {
    findClaudeDescendantPid: vi.fn(async () => null),
    findAgentDescendantPid: vi.fn(async () => null),
    agentOwnsForeground,
    // The gate reads ownership WITH its observation time; tests drive the
    // ownership answer through agentOwnsForeground and observe it "now".
    agentForegroundObservation: vi.fn(async (pid: number, agent: 'claude' | 'codex') => ({
      owned: await agentOwnsForeground(pid, agent),
      takenAt: Date.now(),
    })),
  }
})
vi.mock('../../shared/claude', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../shared/claude')>()),
  claudeEnvPrefix: () => '',
  claudeThemeFlag: () => '',
  claudeSpawnPromptFlag: () => '',
}))

import { isTerminalReport, ptyManager, takeHumanKeyInput } from './pty-manager'


import { genuineWorkAt } from '../../shared/work-activity'
import { mainLeads, type ArchiveSnapshot } from './pane-archive'

import {readFileSync} from 'node:fs'
import {transformSync} from 'esbuild'
import {observeTerminalWrite} from './terminal-input-diagnostics'
/** 335 r6 (the agent, R5-F1, her probe): the renderer's automatic terminal answers (an OSC 11 colour reply) pass through the
 *  real TERMINAL_WRITE handler slice; they must not stamp the tab interaction clock the main-lead pick reads. A human keystroke
 *  still does (positive control). */
it('335 r5 independent F1: terminal reports through actual IPC do not win main-lead selection',()=>{
 vi.useFakeTimers();const start=1_800_000_000_000;vi.setSystemTime(start)
 const id=ptyManager.create({cwd:process.cwd(),kind:'claude'})
 try{
  const source=readFileSync('src/main/ipc/handlers.ts','utf8')
  const begin=source.indexOf('  const lastTypedBySession =')
  const end=source.indexOf('\n  ipcMain.',source.indexOf('ipcMain.on(IPC.TERMINAL_WRITE',begin)+1)
  const code=transformSync(source.slice(begin,end),{loader:'ts',target:'es2022'}).code
  let handler:any, interaction=0
  new Function('ipcMain','IPC','ptyManager','observeTerminalWrite','BrowserWindow','tabStore','isTerminalReport','takeHumanKeyInput',code)(
   {on:(_c:any,fn:any)=>handler=fn},{TERMINAL_WRITE:'terminal:write'},ptyManager,observeTerminalWrite,
   {fromWebContents:()=>({isFocused:()=>false})},{markInteractionBySession:(sid:string)=>{expect(sid).toBe(id);interaction=Date.now()}},isTerminalReport,takeHumanKeyInput) // 672b r10: the handler takes the human-key input
  vi.setSystemTime(start+120_000)
  handler({sender:{isFocused:()=>false}},{id,data:'\x1b]11;rgb:0000/0000/0000\x07'})
  const work=genuineWorkAt(ptyManager.getSessionRuntime(id))
  expect(work).toBe(0) // r3 correctly filters the PTY evidence path.
  const pane=(paneId:string)=>({paneId,sessionId:paneId,tabId:paneId,kind:'claude' as const,title:paneId,projectId:'p',group:'Lead',state:'idle' as const,suspended:false,archived:false,visible:false,pinned:false,conversationId:paneId,lastAgentOutputAt:0,lastHumanInputAt:0,lastOutputAt:0})
  const snap:ArchiveSnapshot={gc:{now:start+120_000,panes:[pane('worked'),pane('report-only')],runs:[],interactions:[],assignments:[],isResumable:()=>true},signals:new Map([['worked',{workedAt:start+90_000}],['report-only',{workedAt:work,lastInteractionAt:interaction}]]),shells:[],archived:[]}
  console.log({work,interaction,actualMain:mainLeads(snap).get('p')})
  // Positive control: without the synthetic interaction the genuinely working lead wins.
  expect(mainLeads({...snap,signals:new Map([['worked',{workedAt:start+90_000}],['report-only',{workedAt:work}]])}).get('p')).toBe('worked')
  expect(mainLeads(snap).get('p')).toBe('worked')
  expect(interaction).toBe(0)
  // A human keystroke through the same handler still stamps the interaction clock.
  vi.setSystemTime(start+130_000)
  handler({sender:{isFocused:()=>true}},{id,data:'a'})
  expect(interaction).toBe(start+130_000)
 }finally{ptyManager.kill(id);vi.useRealTimers()}
})
