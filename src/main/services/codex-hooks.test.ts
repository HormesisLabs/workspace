import { expect, it } from 'vitest'
import { runInNewContext } from 'node:vm'
import * as crypto from 'node:crypto'
import { mergeCodexHooks, codexStateScript } from './codex-hooks'

it('preserves user hooks and installs workspace hooks idempotently', () => {
  const existing = { hooks: { PermissionRequest: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'my-policy' }] }] } }
  const command = "node '/app/hormesis-codex-state.cjs'"
  const first = mergeCodexHooks(JSON.stringify(existing), command)
  expect(mergeCodexHooks(first, command)).toBe(first)
  expect(JSON.parse(first).hooks.PermissionRequest[0]).toEqual(existing.hooks.PermissionRequest[0])
  expect(JSON.parse(first).hooks.PreToolUse[0].matcher).toContain('request_user_input')
})

it.each([
  ['UserPromptSubmit', 'working'], ['PermissionRequest', 'blocked'],
  ['PreToolUse', 'awaiting'], ['PostToolUse', 'working'], ['Interrupt', 'idle'],
])('reports %s as %s without changing permission decisions', (event, state) => {
  const callbacks: Record<string, (data?: string) => void> = {}
  let sent: Record<string, unknown> = {}
  runInNewContext(codexStateScript('/key', 7020), {
    setTimeout: () => 1,
    process: { env: { HORMESIS_PANE_ID: 'pty' }, exit: () => {}, stdin: {
      setEncoding: () => {}, on: (name: string, callback: (data?: string) => void) => { callbacks[name] = callback },
    } },
    require: (name: string) => name === 'node:crypto' ? crypto : name === 'node:fs' ? { readFileSync: () => 'key' } : {
      request: () => ({ on: () => {}, end: (raw: string) => { sent = JSON.parse(raw) } }),
    },
  })
  callbacks.data(JSON.stringify({ hook_event_name: event, tool_name: 'functions.request_user_input' }))
  callbacks.end()
  expect(sent).toMatchObject({ paneId: 'pty', state })
  expect(sent).not.toHaveProperty('decision')
})

it('selects native invocation evidence and only synchronous input, including the functions namespace', () => {
  const config = JSON.parse(mergeCodexHooks('{}', 'node hormesis-codex-state.cjs'))
  const matcher = new RegExp(config.hooks.PreToolUse[0].matcher)
  for (const name of ['request_user_input', 'functions.request_user_input', 'Bash', 'exec_command', 'functions.exec_command', 'mcp__fixture__tool']) expect(matcher.test(name)).toBe(true)
  for (const name of ['request_user_input_async', 'functions.request_user_input_async', 'functions.exec']) expect(matcher.test(name)).toBe(false)
})

it('observes ID-less cmd permissions with a unique local identity and an actual action detail', () => {
 const callbacks: Record<string, (data?: string) => void> = {}
 let sent: Record<string, unknown> = {}
 runInNewContext(codexStateScript('/fixture-key',7020), {
  setTimeout:()=>1, process:{env:{HORMESIS_PANE_ID:'pty'},exit:()=>{},stdin:{setEncoding:()=>{},on:(name:string,cb:any)=>{callbacks[name]=cb}}},
  require:(name:string)=>name==='node:crypto'?crypto:name==='node:fs'?{readFileSync:()=> 'fixture-key'}:{request:()=>({on:()=>{},end:(raw:string)=>{sent=JSON.parse(raw)}})},
 })
 callbacks.data(JSON.stringify({hook_event_name:'PermissionRequest',tool_name:'exec_command',session_id:'parent',turn_id:'root-turn',cwd:'/fixture',tool_input:{cmd:'fixture-command',justification:'fixture-reason'}}))
 callbacks.end()
 expect(sent.observationId).toMatch(/^observation:/)
 expect(sent.toolUseId).toBeUndefined()
 expect(sent).toMatchObject({detail:'fixture-command',providerSessionId:'parent',providerChild:false,rootTurnId:'root-turn'})
 expect(sent.actionKey).toMatch(/^[0-9a-f]{64}$/)
 expect(sent).not.toHaveProperty('decision')
})

it('matches a child approval to its own guardian thread and inherited root turn without rebinding the CLI', async () => {
 const fs = await import('node:fs')
 const os = await import('node:os')
 const path = await import('node:path')
 const dir = fs.mkdtempSync(path.join(os.tmpdir(),'hw190-child-hook-'))
 try {
  const transcript = path.join(dir,'rollout.jsonl')
  fs.writeFileSync(transcript,[
   {type:'session_meta',payload:{id:'child',session_id:'root',thread_source:'subagent',source:{subagent:{thread_spawn:{parent_thread_id:'root'}}}}},
   {type:'turn_context',payload:{turn_id:'inherited',root_turn_id:'wrong-turn'}},
   {type:'turn_context',payload:{turn_id:'child-turn',root_turn_id:'root-turn'}},
  ].map(x=>JSON.stringify(x)).join('\n')+'\n')
  const callbacks: Record<string, (data?: string) => void> = {}
  let sent: any
  runInNewContext(codexStateScript('/fixture-key',7020), {
   Buffer, setTimeout:()=>1, process:{env:{HORMESIS_PANE_ID:'pty'},exit:()=>{},stdin:{setEncoding:()=>{},on:(name:string,cb:any)=>{callbacks[name]=cb}}},
   require:(name:string)=>name==='node:crypto'?crypto:name==='node:fs'?{...fs,readFileSync:(p:string,...args:any[])=>p==='/fixture-key'?'fixture-key':(fs.readFileSync as any)(p,...args)}:{request:()=>({on:()=>{},end:(raw:string)=>{sent=JSON.parse(raw)}})},
  })
  callbacks.data(JSON.stringify({hook_event_name:'PermissionRequest',tool_name:'Bash',session_id:'root',agent_id:'child',turn_id:'child-turn',transcript_path:transcript,cwd:'/fixture',tool_input:{command:'fixture-command'}}))
  callbacks.end()
  expect(sent).toMatchObject({providerSessionId:'root',providerChild:true,approvalThreadId:'child',rootTurnId:'root-turn'})
  const { CodexApprovalObserver } = await import('./codex-approval-observer')
  const resolved: string[] = []
  const observer = new CodexApprovalObserver(async parent => parent==='child'?[{id:'guardian:review',parentSessionId:'child',rootTurnId:'root-turn',actionKey:sent.actionKey,requestedAt:sent.observedAt,completedAt:sent.observedAt,outcome:'allow'}]:[])
  observer.track({...sent,requestId:sent.observationId,providerSessionId:sent.approvalThreadId},()=>true,()=>resolved.push('resolved'))
  await observer.poll()
  expect(resolved).toEqual(['resolved'])
  observer.forget('pty')
 } finally { fs.rmSync(dir,{recursive:true,force:true}) }
})

it.each(['wrong-session','wrong-thread','guardian','missing-turn','conflicting-turn','missing-file'])(
 'refuses child correlation with %s evidence', async mode => {
 const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path')
 const { codexChildApprovalContext } = await import('./codex-hooks')
 const dir = fs.mkdtempSync(path.join(os.tmpdir(),'hw190-child-negative-'))
 try {
  const transcript = path.join(dir,'rollout.jsonl')
  const records:any[]=[{type:'session_meta',payload:{id:mode==='wrong-thread'?'other':'child',session_id:mode==='wrong-session'?'other':'root',thread_source:mode==='guardian'?'guardian_review':'subagent',source:{subagent:{thread_spawn:{parent_thread_id:'root'}}}}}]
  if(mode!=='missing-turn') records.push({type:'turn_context',payload:{turn_id:'local',root_turn_id:'root-turn'}})
  if(mode==='conflicting-turn') records.push({type:'turn_context',payload:{turn_id:'local',root_turn_id:'other-turn'}})
  if(mode!=='missing-file') fs.writeFileSync(transcript,records.map(x=>JSON.stringify(x)).join('\n')+'\n')
  expect(codexChildApprovalContext({agent_id:'child',session_id:'root',turn_id:'local',transcript_path:transcript},fs)).toBeUndefined()
 } finally { fs.rmSync(dir,{recursive:true,force:true}) }
 })
