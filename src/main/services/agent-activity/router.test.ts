import { it, expect } from 'vitest'
import { ThroughputTracker } from './throughput'
import { ThroughputHistory } from './throughput-history'
import { AgentActivityService } from './index'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const t = 1_800_000_000_000
const event = (ms: number, payload: object) => ({ type: 'event_msg', timestamp: new Date(t + ms).toISOString(), payload })
const usage = (ms: number, input: number, output: number) => event(ms, { type: 'token_count', info: { total_token_usage: { input_tokens: input, cached_input_tokens: input - 10, output_tokens: output } } })
it('separates Codex cumulative input/output deltas; baseline, duplicate, reset and gap never flash', () => {
 const a = new ThroughputTracker('codex', 's')
 a.ingest(usage(0, 100, 20), t + 5000)
 expect(a.snapshot(t + 5000).inputTokensPerMinute).toBeNull()
 a.ingest(usage(1000, 150, 20), t + 5000)
 a.ingest(usage(2000, 150, 30), t + 5000)
 a.ingest(usage(3000, 150, 30), t + 5000)
 const b = a.export(t + 5000).buckets[0]
 expect(b).toMatchObject({ inputTokens: 50, outputTokens: 10, inputAt: t + 1000, outputAt: t + 2000 })
 a.gap(); a.ingest(usage(4000, 1000, 1000), t + 5000)
 expect(a.export(t + 5000).buckets[0]).toEqual(b)
})
it('persists additive Claude input dedup independently of output increments', async () => {
 const dir = await mkdtemp(join(tmpdir(), 'router-'))
 try {
 const a = new ThroughputTracker('claude', 's')
 const record = (ms: number, input: number, output: number) => ({type:'assistant',timestamp:new Date(t+ms).toISOString(),message:{id:'message',usage:{input_tokens:input,cache_read_input_tokens:80,cache_creation_input_tokens:10,output_tokens:output}}})
 a.ingest(record(1000, 10, 2), t+5000)
 const h = new ThroughputHistory(join(dir,'history')); h.update('claude','s',a.export(t+5000),t+5000); await h.flush(t+5000)
 const restored = new ThroughputHistory(join(dir,'history')); await restored.load(t+5000)
 const b = new ThroughputTracker('claude','s',restored.get('claude','s'))
 b.ingest(record(2000,10,3),t+5000); b.ingest(record(3000,20,3),t+5000)
 expect(b.export(t+5000).buckets[0]).toMatchObject({inputTokens:110,inputSamples:2,outputTokens:3,inputAt:t+3000,outputAt:t+2000})
 } finally { await rm(dir,{recursive:true,force:true}) }
})
it('reads native weekly quota without treating it as maximum; reset marks it stale', () => {
 const a = new ThroughputTracker('codex','s')
 a.ingest(event(0,{type:'token_count',rate_limits:{primary:{used_percent:73,window_minutes:10080,resets_at:t/1000+10},secondary:null,plan_type:'pro'}}),t)
 expect(a.snapshot(t+1000).quota).toMatchObject({stale:false,windows:[{usedPercent:73,windowMinutes:10080}]})
 expect(a.snapshot(t+10000).quota?.stale).toBe(true)
})
it('counts independent native conversations and unresolved working panes; duplicate native panes count once', async () => {
 const service = new AgentActivityService(async()=>null)
 const pane = {sessionId:'a',kind:'codex' as const,codexSessionId:'one',claudeSessionId:null,cwd:'.',state:'working'}
 const result = await service.poll([pane,{...pane,sessionId:'b'},{...pane,sessionId:'c',codexSessionId:'two'},{...pane,sessionId:'d',codexSessionId:null},{...pane,sessionId:'e',codexSessionId:'idle',state:'idle'}])
 expect(result.get('a')?.providerInstrument?.activeWorkers).toBe(3)
 expect(result.get('d')?.providerInstrument?.activeWorkers).toBe(3)
})
it('requires a stable same-session quota window and sufficient elapsed observations before a trend',()=>{
 const a=new ThroughputTracker('codex','s')
 const sample=(ms:number,used:number,reset=t/1000+86400)=>event(ms,{type:'token_count',rate_limits:{primary:{used_percent:used,window_minutes:10080,resets_at:reset}}})
 a.ingest(sample(0,70),t+600000);a.ingest(sample(60000,71),t+600000)
 expect(a.snapshot(t+60000).quota?.windows[0].trend).toBeUndefined()
 a.ingest(sample(600000,73),t+600000)
 expect(a.snapshot(t+600000).quota?.windows[0].trend).toMatchObject({samples:3,percentPerHour:18})
 a.ingest(sample(660000,1,t/1000+172800),t+660000)
 expect(a.snapshot(t+660000).quota?.windows[0].trend).toBeUndefined()
 a.ingest(sample(720000,0,t/1000+172800),t+720000)
 expect(a.snapshot(t+720000).quota?.windows[0].trend).toBeUndefined()
})

it('tracks uncached input beside cache-inclusive input: Claude three fields, Codex cached_input_tokens', async () => {
 const now = t + 240_000
 const claude = new ThroughputTracker('claude', 's')
 const reply = (ms: number, input: number, write: number, read: number, output: number) => ({ type: 'assistant', timestamp: new Date(t + ms).toISOString(), message: { id: 'm1', usage: { input_tokens: input, cache_creation_input_tokens: write, cache_read_input_tokens: read, output_tokens: output } } })
 claude.ingest(reply(200_000, 300, 3_600, 1_790_000, 2_700), now)
 expect(claude.snapshot(now)).toMatchObject({ inputTokensPerMinute: 1_793_900 / 4, freshInputTokensPerMinute: 3_900 / 4, outputTokensPerMinute: 2_700 / 4 })
 // A repeated record (streaming update) charges only its growth.
 claude.ingest(reply(210_000, 300, 3_700, 1_790_000, 2_800), now)
 expect(claude.snapshot(now).freshInputTokensPerMinute).toBe(4_000 / 4)
 const { makeInstrument } = await import('./instrument')
 const state = claude.export(now)
 expect(makeInstrument('claude', state.buckets, state.lastEvidenceAt, now, 1)).toMatchObject({ inputRate: 1_794_000 / 4, freshInputRate: 4_000 / 4 })
 // Persisted state keeps the uncached baseline, so a restore does not recount it.
 const dir = await mkdtemp(join(tmpdir(), 'router-fresh-'))
 try {
  const h = new ThroughputHistory(join(dir, 'history')); h.update('claude', 's', state, now); await h.flush(now)
  const restored = new ThroughputHistory(join(dir, 'history')); await restored.load(now)
  const again = new ThroughputTracker('claude', 's', restored.get('claude', 's'))
  again.ingest(reply(220_000, 300, 3_900, 1_790_000, 2_900), now)
  expect(again.snapshot(now).freshInputTokensPerMinute).toBe(4_200 / 4)
 } finally { await rm(dir, { recursive: true, force: true }) }

 const codex = new ThroughputTracker('codex', 's')
 const tokens = (ms: number, input: number, cached: number | undefined) => event(ms, { type: 'token_count', info: { total_token_usage: { input_tokens: input, ...(cached === undefined ? {} : { cached_input_tokens: cached }), output_tokens: 1 } } })
 codex.ingest(tokens(100_000, 10_000, 9_000), now)
 codex.ingest(tokens(110_000, 60_000, 58_000), now)
 expect(codex.snapshot(now)).toMatchObject({ inputTokensPerMinute: 50_000 / 4, freshInputTokensPerMinute: 1_000 / 4 })
 // A sample without cached_input_tokens cannot tell its uncached share: the window says unknown, not zero.
 codex.ingest(tokens(120_000, 70_000, undefined), now)
 expect(codex.snapshot(now).freshInputTokensPerMinute).toBeNull()
})
