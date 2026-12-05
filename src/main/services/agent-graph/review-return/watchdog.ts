import { ObligationLedger, type Capability, type Escalation, type Obligation } from './obligations'
import type { Owner } from '../supervision/store'
export interface WatchdogHost {
  capability(owner:Owner):Capability
  escalate(event:Escalation):Promise<void>
  /** Absent unless the actual provider wake+ACK path has passed acceptance. */
  wake?(obligation:Obligation):Promise<string>
}
/** Cheap host timer, not model polling. One consumer; events trigger a coalesced
 * sweep. Only fresh eligible obligations reach wake. ACK/deadline checks work
 * with no wake adapter installed. */
export class ObligationWatchdog {
  private timer?:ReturnType<typeof setTimeout>
  private busy=false
  private dirty=false
  private stopped=false
  private cursor=0
  error?:string
  nextCheckAt?:number
  constructor(readonly ledger:ObligationLedger,private host:WatchdogHost,private interval=60000,private now=Date.now) {
    if(!Number.isSafeInteger(interval)||interval<1||interval>60000)throw Error('Watchdog interval must be 1–60000ms')
    ledger.recover()
  }
  start(){this.stopped=false;this.changed()}
  changed(){if(this.stopped)return;if(this.busy){this.dirty=true;return}this.arm(100)}
  private arm(delay:number){if(this.stopped)return;const at=this.now()+delay;if(this.timer&&this.nextCheckAt!<=at)return;clearTimeout(this.timer);this.nextCheckAt=at;this.timer=setTimeout(()=>{this.timer=undefined;this.nextCheckAt=undefined;void this.sweep()},delay)}
  async sweep(){
    if(this.stopped||this.busy){this.dirty=true;return}
    this.busy=true
    try{
      this.ledger.tick(o=>this.host.capability(o))
      const d=this.ledger.snapshot()
      // A fixed sweep budget prevents storms monopolizing the host or recipient.
      const recipientClaims=new Set<string>()
      const active=d.assignments.filter(a=>a.state==='active')
      const offset=active.length?this.cursor%active.length:0
      const batch=[...active.slice(offset),...active.slice(0,offset)].slice(0,64)
      this.cursor=active.length?(offset+batch.length)%active.length:0
      for(const a of batch){
        if(this.stopped)break
        const o=d.obligations.find(o=>o.id===a.next)!,key=o.owner.ptyId
        if(!this.host.wake||recipientClaims.has(key))continue
        if(d.obligations.some(p=>p.owner.ptyId===key&&p.claim))continue
        const claim=this.ledger.claim(o.id,this.host.capability(o.owner));if(!claim)continue
        recipientClaims.add(key)
        try{const receipt=await this.host.wake(claim.obligation);if(!this.stopped)this.ledger.sent(o.id,claim.token,receipt)}
        catch{this.ledger.uncertain(o.id,claim.token)}
      }
      const current=this.ledger.snapshot()
      const actionable=new Set(current.assignments.filter(a=>a.state==='active').map(a=>a.next))
      for(const e of current.escalations.filter(e=>actionable.has(e.obligationId)&&e.state==='queued'&&e.attempts<3&&e.nextTryAt<=this.now()).slice(0,16)){
        if(this.stopped)break
        try{await this.host.escalate(e);this.ledger.escalationAttempt(e.id,true)}catch{this.ledger.escalationAttempt(e.id,false)}
      }
      this.error=undefined
    }catch(e){this.error=String(e)}
    finally{this.busy=false;const again=this.dirty;this.dirty=false;if(!this.stopped){if(again)this.arm(100);else if(this.error||this.ledger.snapshot().assignments.some(a=>a.state==='active'))this.arm(this.interval)}}
  }
  stop(){this.stopped=true;clearTimeout(this.timer);this.timer=undefined;this.nextCheckAt=undefined}
}
