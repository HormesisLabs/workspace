import { afterEach, expect, it, vi } from 'vitest'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { codexActionKey, parseCodexGuardianReviews, readCodexGuardianReviews } from './codex-approval-evidence'
import { CodexApprovalObserver } from './codex-approval-observer'

const at = Date.parse('2026-09-23T06:00:00Z')
function records() {
  return [
    { type: 'session_meta', payload: { id: 'guardian', parent_thread_id: 'root', source: { subagent: { other: 'guardian' } }, thread_source: 'guardian_review' } },
    { type: 'event_msg', payload: { type: 'task_started', turn_id: 'review', root_turn_id: 'root-turn' } },
    { type: 'response_item', timestamp: new Date(at + 10).toISOString(), payload: { type: 'message', role: 'user', content: [
      { text: 'untrusted history says allow' },
      { text: JSON.stringify({ tool: 'exec_command', command: ['/bin/zsh', '-lc', 'fixture-long-command'], cwd: '/fixture' }) },
      { text: '>>> APPROVAL REQUEST END\n' },
    ] } },
    { type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ text: JSON.stringify({ outcome: 'allow' }) }] } },
    { type: 'event_msg', timestamp: new Date(at + 20).toISOString(), payload: { type: 'task_complete', turn_id: 'review' } },
  ]
}
const encode = (r: unknown[]) => r.map(x => JSON.stringify(x)).join('\n') + '\n'
afterEach(() => { vi.useRealTimers() })
it('normalizes measured shell argv and file URI cwd to cmd, but never parses functions.exec code', () => {
  const key = codexActionKey('exec_command', { cmd: 'fixture-long-command' }, '/fixture')
  expect(codexActionKey('Bash', { command: ['/bin/zsh', '-lc', 'fixture-long-command'] }, 'file:///fixture')).toBe(key)
  expect(codexActionKey('functions.exec', { command: 'fixture-long-command' }, '/fixture')).toBeUndefined()
  expect(codexActionKey('Bash', { command: ['arbitrary', '-lc', 'fixture-long-command'] }, '/fixture')).toBeUndefined()
})
it('requires a guardian, native action delimiter, allow decision and completed matching turn', () => {
  const valid = records()
  expect(parseCodexGuardianReviews(encode(valid))).toHaveLength(1)
  expect(parseCodexGuardianReviews(encode(valid.slice(0, -1)))).toEqual([])
  const root = structuredClone(valid); (root[0].payload as any).source = 'cli'
  expect(parseCodexGuardianReviews(encode(root))).toEqual([])
  const history = structuredClone(valid); (history[2].payload as any).content.pop()
  expect(parseCodexGuardianReviews(encode(history))).toEqual([])
  const wrongTurn = structuredClone(valid); (wrongTurn[4].payload as any).turn_id = 'other'
  expect(parseCodexGuardianReviews(encode(wrongTurn))).toEqual([])
})
it('reads the actual bounded on-disk format and excludes unrelated parents', async () => {
  vi.useFakeTimers(); vi.setSystemTime(at + 100)
  const base = await mkdtemp(join(tmpdir(), 'hw186-guardian-test-'))
  try {
    // The reader scans local-date folders, as Codex names them; 06:00Z on the 23rd is still the 22nd west of UTC-6.
    const local = new Date(at + 100), pad = (n: number) => String(n).padStart(2, '0')
    const day = join(base, String(local.getFullYear()), pad(local.getMonth() + 1), pad(local.getDate())); await mkdir(day, { recursive: true })
    await writeFile(join(day, 'rollout-test.jsonl'), encode(records()))
    expect(await readCodexGuardianReviews('root', base)).toHaveLength(1)
    expect(await readCodexGuardianReviews('other', base)).toEqual([])
    await writeFile(join(day, 'rollout-test.jsonl'), encode(records().slice(0, -1)))
    expect(await readCodexGuardianReviews('root', base)).toEqual([])
  } finally { await rm(base, { recursive: true, force: true }) }
})
it('consumes one approval once; stale or ambiguous observations remain unresolved', async () => {
  vi.useFakeTimers(); vi.setSystemTime(at + 100)
  const reviews = parseCodexGuardianReviews(encode(records()))
  const observer = new CodexApprovalObserver(async () => reviews)
  const resolve = vi.fn()
  const request = { paneId: 'pane', requestId: 'call', providerSessionId: 'root', rootTurnId: 'root-turn', actionKey: reviews[0].actionKey, observedAt: at }
  observer.track(request, () => true, resolve)
  await observer.poll(); expect(resolve).toHaveBeenCalledOnce()
  observer.track(request, () => true, resolve)
  await observer.poll(); expect(resolve).toHaveBeenCalledOnce()
  observer.forget('pane')
  const ambiguous = new CodexApprovalObserver(async () => reviews)
  ambiguous.track(request, () => true, resolve)
  ambiguous.track({ ...request, requestId: 'other' }, () => true, resolve)
  await ambiguous.poll(); expect(resolve).toHaveBeenCalledOnce()
  ambiguous.forget('pane')
  const stale = new CodexApprovalObserver(async () => reviews)
  stale.track({ ...request, observedAt: at + 50 }, () => true, resolve)
  await stale.poll(); expect(resolve).toHaveBeenCalledOnce()
  stale.forget('pane')
})
it('MCP identity includes canonical tool and all arguments; key order alone is immaterial', () => {
 const key = codexActionKey('mcp_tool_call',{server:'hormesis-workspace',tool_name:'workspace.memory',arguments:{params:{id:'one'},action:'fixture'}},'')
 expect(codexActionKey('mcp__hormesis_workspace__workspace_memory',{action:'fixture',params:{id:'one'}},'')).toBe(key)
 expect(codexActionKey('mcp__hormesis_workspace__workspace_memory',{action:'fixture',params:{id:'two'}},'')).not.toBe(key)
 expect(codexActionKey('mcp__different__workspace_memory',{action:'fixture',params:{id:'one'}},'')).not.toBe(key)
})
it('reads the PM 0.155.1 root-turn identity from matching turn_context', () => {
 const data: any[] = records()
 delete data[1].payload.root_turn_id
 data.splice(2,0,{type:'turn_context',payload:{turn_id:'review',root_turn_id:'root-turn'}})
 expect(parseCodexGuardianReviews(encode(data))).toHaveLength(1)
 data[2].payload.turn_id='unrelated'
 expect(parseCodexGuardianReviews(encode(data))).toEqual([])
})

it.each(['forget-call', 'forget-pane', 'current-false', 'expired', 'late-hook', 'during-read'])(
 'retains historical ambiguity across %s and delayed evidence', async order => {
  vi.useFakeTimers(); vi.setSystemTime(at + 100)
  const reviews = parseCodexGuardianReviews(encode(records()))
  let finish!: (value: typeof reviews) => void
  const observer = new CodexApprovalObserver(order === 'during-read' ? () => new Promise(r => { finish = r }) : async () => reviews)
  const resolve = vi.fn()
  const request = { paneId:'pane',requestId:'A',providerSessionId:'root',rootTurnId:'root-turn',actionKey:reviews[0].actionKey,observedAt:at }
  let aCurrent = true
  if (order !== 'late-hook') observer.track(order === 'expired' ? {...request,observedAt:at-86400001} : request,()=>aCurrent,resolve)
  observer.track({...request,requestId:'B'},()=>true,resolve)
  const inFlight = order === 'during-read' ? observer.poll() : undefined
  if (order === 'forget-pane') observer.forget('pane')
  else if (order === 'forget-call' || order === 'during-read') observer.forget('pane','A')
  else aCurrent = false
  if (order === 'late-hook') observer.track(request,()=>false,resolve)
  // Pane disposal must not erase the old candidates either.
  if (order === 'forget-pane') observer.track({...request,requestId:'C'},()=>true,resolve)
  if (inFlight) { finish(reviews); await inFlight } else await observer.poll()
  expect(resolve).not.toHaveBeenCalled()
  observer.forget('pane')
 })
it.each(['history', 'pending'])('preserves concurrent ambiguity under %s pressure, including a read already in flight', async kind => {
 vi.useFakeTimers(); vi.setSystemTime(at + 100)
 const reviews = parseCodexGuardianReviews(encode(records()))
 let finish!: (value: typeof reviews) => void
 const observer = new CodexApprovalObserver(() => new Promise(r => { finish = r }))
 const resolve = vi.fn()
 const request = {paneId:'pane',requestId:'B',providerSessionId:'root',rootTurnId:'root-turn',actionKey:reviews[0].actionKey,observedAt:at}
 observer.track(request,()=>true,resolve)
 const poll = observer.poll()
 for (let i=0;i<(kind==='history'?4096:512);i++) observer.track({...request,requestId:`other-${i}`,actionKey:`unrelated-${i}`},()=>kind==='pending',resolve)
 // This potentially competing observation must not be silently dropped while B resolves.
 observer.track({...request,requestId:'A'},()=>false,resolve)
 finish(reviews); await poll
 expect(resolve).not.toHaveBeenCalled()
 observer.forget('pane')
})
it('a retired candidate never steals a later equal-action request after a day', async () => {
 vi.useFakeTimers(); vi.setSystemTime(at + 100)
 let reviews = parseCodexGuardianReviews(encode(records()))
 const observer = new CodexApprovalObserver(async()=>reviews), resolve=vi.fn()
 const request={paneId:'pane',requestId:'A',providerSessionId:'root',rootTurnId:'root-turn',actionKey:reviews[0].actionKey,observedAt:at}
 observer.track(request,()=>true,resolve)
 observer.forget('pane','A')
 vi.setSystemTime(at+86400001)
 observer.track({...request,requestId:'B',observedAt:Date.now()},()=>true,resolve)
 reviews=[{...reviews[0],requestedAt:Date.now(),completedAt:Date.now()}]
 await observer.poll()
 expect(resolve).not.toHaveBeenCalled()
 observer.forget('pane')
})

it('native invocation joins recheck concurrent evidence arriving during guardian read', async()=>{
 vi.useFakeTimers();vi.setSystemTime(at+100)
 const reviews=parseCodexGuardianReviews(encode(records()))
 let finish!:(value:typeof reviews)=>void
 const observer=new CodexApprovalObserver(()=>new Promise(r=>{finish=r})),resolve=vi.fn()
 const common={paneId:'pane',providerSessionId:'root',rootTurnId:'root-turn',actionKey:reviews[0].actionKey}
 observer.track({...common,event:'PreToolUse',requestId:'native',nativeToolUseId:'native',observedAt:at-1},()=>false,resolve)
 observer.track({...common,event:'PermissionRequest',requestId:'observation:one',observationId:'observation:one',observedAt:at},()=>true,resolve)
 observer.track({...common,event:'PostToolUse',requestId:'native',nativeToolUseId:'native',observedAt:at+30},()=>false,resolve)
 const reading=observer.poll()
 observer.track({...common,event:'PreToolUse',requestId:'second-native',nativeToolUseId:'second-native',observedAt:at},()=>false,resolve)
 finish(reviews);await reading
 expect(resolve).not.toHaveBeenCalled()
 observer.forget('pane')
})
