import { expect, it } from 'vitest'
import { ClaudePlanUsageStore } from './claude-plan-usage'
import { AgentActivityService } from './index'
const pane=(session:string)=>({sessionId:session,kind:'claude' as const,claudeSessionId:session,codexSessionId:null,cwd:'.',state:'working'})
it('attaches exact-session receiver readings and paced usage, then clears on opt-out',async()=>{
 const now=Date.now(),store=new ClaudePlanUsageStore();let enabled=true
 const service=new AgentActivityService(async()=>null,undefined,undefined,async s=>enabled?store.quota(s):null)
 for(const [at,used] of [[now-600000,10],[now-300000,11],[now,12]]){
  store.record({sessionId:'one',observedAt:at,windows:{fiveHour:{usedPercentage:used,resetsAt:Math.floor(now/1000)+3600},sevenDay:{usedPercentage:99,resetsAt:Math.floor(now/1000)+86400}}},now)
  await service.poll([pane('one'),pane('two')])
 }
 const result=await service.poll([pane('one'),pane('two')])
 expect(result.get('one')?.throughput?.quota).toMatchObject({source:'claude-statusline',windows:[{usedPercent:12,trend:{samples:3,percentPerHour:12}},{usedPercent:99}]})
 expect(result.get('two')?.throughput?.quota).toBeNull()
 enabled=false;expect((await service.poll([pane('one')])).get('one')?.throughput?.quota).toBeNull()
})
