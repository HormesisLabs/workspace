import { closeSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { fsyncDir, fsyncFile } from '../../durable-fs'
import { dirname } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { sameOwner, type Owner } from '../supervision/store'

export interface Capability { state: 'native' | 'manual' | 'unavailable' | 'dead' | 'stale'; wakeAckProven: boolean; reason: string }
export interface Assignment {
  id: string; parentRunId: string; parentNodeId: string; producer: Owner; reviewer: Owner; lead: Owner
  candidate: string; attempt: string; state: 'active' | 'paused' | 'completed' | 'cancelled'; next: string
  ackTimeoutMs: number; checkpointTimeoutMs: number
}
export interface Obligation {
  id: string; assignmentId: string; owner: Owner; kind: 'review' | 'repair' | 'integration'
  candidate: string; attempt: string; sourceEvent: string; evidence: string
  state: 'queued' | 'sent' | 'acknowledged' | 'running' | 'completed' | 'blocked'
  awaited: 'ack' | 'review_result' | 'repair_result' | 'integration_result' | 'none'
  at: number; ackBy: number; checkpointBy: number; capability: Capability
  /** 389 r2 `ask`: who holds a human-blocked ask whose worker is archived or closed. `heldBy`: the assignment's lead
   *  (the resolver is then that lead, not the human); `closed`: the lead closed it; `sentUp`: it came back to the human. */
  blocked?: { reason: string; resolver: Owner | 'human'; recovery: string; ask?: { heldBy?: { paneId: string; name: string }; closed?: boolean; sentUp?: string } }
  claim?: { token: string; until: number; uncertain: boolean }; receipt?: string; checkpointEvidence?: string; result?: Verdict
}
export interface Escalation { id: string; obligationId: string; recipient: Owner | 'human'; reason: string; recovery: string; state: 'queued' | 'sent'; attempts: number; nextTryAt: number }
interface Data { schema: 1; assignments: Assignment[]; obligations: Obligation[]; events: Record<string, string>; escalations: Escalation[] }
export interface Verdict { id: string; obligationId: string; candidate: string; attempt: string; kind: 'FAIL' | 'PASS' | 'REPAIRED' | 'INTEGRATED'; evidence: string; nextCandidate?: string; nextAttempt?: string }
const hash = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex')
const unavailable: Capability = { state: 'unavailable', wakeAckProven: false, reason: 'native wake not configured' }
function text(v: unknown, max = 500): asserts v is string { if (typeof v !== 'string' || !v.trim() || Buffer.byteLength(v) > max) throw Error('Invalid text field') }
function owner(v: Owner) { if (!v || !['claude', 'codex'].includes(v.provider)) throw Error('Invalid provider'); [v.paneId, v.ptyId, v.providerSessionId].forEach(s => text(s)) }

/** Deterministic obligations are independent of native delivery. Single Electron
 * host; each synchronous transaction reloads under an exclusive on-disk lock.
 * No provider call occurs inside a transaction. Unknown delivery is never replayed.
 */
export class ObligationLedger {
  constructor(readonly file: string, private now = Date.now) { this.transaction(() => {}) }
  private read(): Data {
    try {
      const d = JSON.parse(readFileSync(this.file, 'utf8')) as Data
      if (d.schema !== 1 || !Array.isArray(d.assignments) || !Array.isArray(d.obligations) || !Array.isArray(d.escalations) || !d.events) throw Error('Invalid obligation store')
      return d
    } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; return { schema: 1, assignments: [], obligations: [], events: {}, escalations: [] } }
  }
  private transaction<T>(edit: (d: Data) => T): T {
    mkdirSync(dirname(this.file), { recursive: true })
    // A crash during commit leaves a lock. Do not guess or steal it; host reports
    // storage recovery required rather than running a second writer.
    const lock = openSync(`${this.file}.lock`, 'wx', 0o600)
    try {
      writeFileSync(lock, JSON.stringify({ pid: process.pid }))
      const d = this.read(), result = edit(d), bytes = JSON.stringify(d)
      if (Buffer.byteLength(bytes) > 16 * 1024 * 1024) throw Error('Obligation capacity reached; archive required')
      // durable-fs: Windows flushes only through a write handle and never a folder (549, #125).
      const tmp = `${this.file}.tmp`; writeFileSync(tmp, bytes, { mode: 0o600 }); fsyncFile(tmp); renameSync(tmp, this.file)
      fsyncDir(dirname(this.file))
      return structuredClone(result)
    } finally { closeSync(lock); unlinkSync(`${this.file}.lock`) }
  }
  private add(d: Data, a: Assignment, kind: Obligation['kind'], sourceEvent: string, evidence: string) {
    const id = hash([a.id, a.candidate, a.attempt, kind, sourceEvent])
    const recipient = kind === 'review' ? a.reviewer : kind === 'repair' ? a.producer : a.lead
    const o: Obligation = { id, assignmentId: a.id, owner: structuredClone(recipient), kind, candidate: a.candidate, attempt: a.attempt, sourceEvent, evidence, state: 'queued', awaited: 'ack', at: this.now(), ackBy: this.now() + a.ackTimeoutMs, checkpointBy: this.now() + a.checkpointTimeoutMs, capability: { ...unavailable } }
    d.obligations.push(o); a.next = id
  }
  register(caller: Owner, input: Omit<Assignment, 'state' | 'next'>) {
    owner(caller); [input.producer, input.reviewer, input.lead].forEach(owner)
    ;[input.id, input.parentRunId, input.parentNodeId, input.candidate, input.attempt].forEach(s => text(s))
    if (!sameOwner(caller, input.lead) || sameOwner(input.producer, input.reviewer)) throw Error('Explicit lead and independent reviewer required')
    for (const n of [input.ackTimeoutMs, input.checkpointTimeoutMs]) if (!Number.isSafeInteger(n) || n < 1 || n > 86400000) throw Error('Deadline must be 1ms–24h')
    return this.transaction(d => {
      const key = `registration:${input.id}`, digest = hash(input)
      if (d.events[key]) { if (d.events[key] !== digest) throw Error('Registration conflict'); return d.assignments.find(a => a.id === input.id)! }
      const a: Assignment = { ...structuredClone(input), state: 'active', next: '' }; d.assignments.push(a); d.events[key] = digest; this.add(d, a, 'review', key, 'Review the registered exact candidate'); return a
    })
  }
  private obligation(d: Data, id: string, caller?: Owner) {
    const o = d.obligations.find(o => o.id === id); if (!o) throw Error('Unknown obligation')
    if (caller && !sameOwner(o.owner, caller)) throw Error('Caller does not own this obligation')
    return o
  }
  private active(d: Data, o: Obligation) { const a = d.assignments.find(a => a.id === o.assignmentId)!; if (a.state !== 'active' || a.next !== o.id) throw Error('Inactive or superseded obligation'); return a }
  acknowledge(caller: Owner, id: string, eventId: string) {
    text(eventId); return this.transaction(d => {
      const o = this.obligation(d, id, caller), key = `ack:${eventId}`, digest = hash([caller,id])
      if (d.events[key]) { if(d.events[key] !== digest) throw Error('ACK conflict'); return o }
      const a = this.active(d, o)
      // MCP ACK is actual recipient tool evidence, even when notification delivery
      // was uncertain or the recipient retrieved its assignment manually.
      o.state = 'acknowledged'; o.awaited = o.kind === 'review' ? 'review_result' : o.kind === 'repair' ? 'repair_result' : 'integration_result'; o.checkpointBy = this.now() + a.checkpointTimeoutMs
      delete o.claim; delete o.blocked; d.events[key] = digest; return o
    })
  }
  checkpoint(caller: Owner, id: string, evidence: string) {
    text(evidence, 64000); return this.transaction(d => { const o = this.obligation(d,id,caller), a = this.active(d,o); if (o.awaited === 'ack') throw Error('Acknowledge assignment first'); o.checkpointEvidence = evidence; o.checkpointBy = this.now()+a.checkpointTimeoutMs; o.state='acknowledged'; delete o.blocked; return o })
  }
  /** Host-only exact turn/receipt correlation; never called from title or idle. */
  running(id: string, receipt: string, evidence: string) {
    return this.transaction(d => { const o=this.obligation(d,id);this.active(d,o);if(!receipt || o.receipt!==receipt || o.awaited==='ack')throw Error('Uncorrelated provider activity');text(evidence,64000);o.state='running';o.checkpointEvidence=evidence })
  }
  report(caller: Owner, v: Verdict) {
    text(v.id);text(v.evidence,64000)
    return this.transaction(d => {
      const key=`result:${v.id}`,digest=hash([caller,v]);if(d.events[key]) { if(d.events[key]!==digest)throw Error('Result conflict');return }
      const o=this.obligation(d,v.obligationId,caller),a=this.active(d,o)
      if(o.candidate!==v.candidate || o.attempt!==v.attempt)throw Error('Stale candidate or attempt')
      if(o.awaited==='ack')throw Error('Explicit assignment ACK required')
      const valid=o.kind==='review' ? ['FAIL','PASS'] : o.kind==='repair' ? ['REPAIRED'] : ['INTEGRATED']
      if(!valid.includes(v.kind))throw Error('Wrong result for obligation')
      if(v.kind==='REPAIRED') { text(v.nextCandidate);text(v.nextAttempt);if(v.nextCandidate===a.candidate || d.obligations.some(p=>p.assignmentId===a.id&&p.attempt===v.nextAttempt))throw Error('Fresh candidate/attempt required');a.candidate=v.nextCandidate;a.attempt=v.nextAttempt }
      o.result=structuredClone(v);o.state='completed';o.awaited='none';delete o.claim;delete o.blocked;d.events[key]=digest
      if(v.kind==='FAIL')this.add(d,a,'repair',v.id,v.evidence)
      else if(v.kind==='PASS')this.add(d,a,'integration',v.id,v.evidence)
      else if(v.kind==='REPAIRED')this.add(d,a,'review',v.id,v.evidence)
      else a.state='completed'
    })
  }
  pause(caller:Owner,id:string,value:boolean) { this.transaction(d=>{const a=d.assignments.find(a=>a.id===id);if(!a||!sameOwner(caller,a.lead)||!['active','paused'].includes(a.state))throw Error('Active lead assignment required');a.state=value?'paused':'active';if(!value){const o=this.obligation(d,a.next);o.ackBy=this.now()+a.ackTimeoutMs;o.checkpointBy=this.now()+a.checkpointTimeoutMs;if(o.state==='blocked')o.state=o.awaited==='ack'?'queued':'acknowledged';delete o.blocked}}) }
  cancel(caller: Owner, id: string) { this.transaction(d=>{const a=d.assignments.find(a=>a.id===id);if(!a||!sameOwner(caller,a.lead)||a.state==='completed')throw Error('Unfinished lead assignment required');a.state='cancelled'}) }
  claim(id: string, capability: Capability, leaseMs=30000) {
    return this.transaction(d=>{
      const o=this.obligation(d,id);this.active(d,o);o.capability=structuredClone(capability)
      if(!capability.wakeAckProven || capability.state!=='native' || o.claim || o.awaited!=='ack' || o.receipt)return undefined
      const token=randomUUID();o.claim={token,until:this.now()+leaseMs,uncertain:false};return {token,obligation:o}
    })
  }
  sent(id:string,token:string,receipt:string) { this.transaction(d=>{const o=this.obligation(d,id);if(o.claim?.token!==token)return;this.active(d,o);o.state='sent';o.receipt=receipt}) }
  uncertain(id:string,token:string) { this.transaction(d=>{const o=this.obligation(d,id);if(o.claim?.token===token)o.claim.uncertain=true}) }
  recover() { this.transaction(d=>{for(const o of d.obligations)if(o.claim)o.claim.uncertain=true}) }
  tick(probe:(owner:Owner)=>Capability) {
    this.transaction(d=>{
      for(const a of d.assignments.filter(a=>a.state==='active')) {
        const o=this.obligation(d,a.next), cap=probe(o.owner);o.capability=structuredClone(cap)
        const reason=cap.state==='dead'?'Worker stopped':cap.state==='stale'?'Worker session replaced':o.claim&&(o.claim.uncertain||o.claim.until<=this.now())?'Delivery uncertain':o.awaited==='ack'&&this.now()>=o.ackBy?(cap.wakeAckProven?'Handoff unacknowledged':'Supervision unavailable'):o.awaited!=='ack'&&this.now()>=o.checkpointBy?'Checkpoint overdue':undefined
        if(!reason)continue
        const leadCap=probe(a.lead),recipient=leadCap.state==='native'&&leadCap.wakeAckProven?a.lead:'human'
        const recovery=`Reconcile obligation ${o.id} for ${o.owner.paneId}; confirm exact owner/candidate, then acknowledge or provide a supported delivery path. Do not replay an uncertain send.`
        // 389 r2: an ask its lead holds (or sent back up) keeps its holder across ticks.
        const ask=o.blocked?.ask
        o.state='blocked';o.blocked={reason,resolver:ask?.heldBy?o.blocked!.resolver:recipient,recovery,...(ask?{ask}:{})}
        const eid=hash(['stall',o.id])
        if(!d.escalations.some(e=>e.id===eid))d.escalations.push({id:eid,obligationId:o.id,recipient:structuredClone(recipient),reason,recovery,state:'queued',attempts:0,nextTryAt:this.now()})
      }
    })
  }
  escalationAttempt(id:string,success:boolean) { this.transaction(d=>{const e=d.escalations.find(e=>e.id===id);if(!e)throw Error('Unknown escalation');e.attempts++;if(success)e.state='sent';else e.nextTryAt=this.now()+Math.min(900000,60000*2**e.attempts)}) }
  /** Human/lead recovery changes tracking only. Never sends input or claims ACK. */
  manualRecovery(assignmentId:string,expectedObligationId:string,evidence:string,replacement?:Owner) {
    text(evidence,64000);if(replacement)owner(replacement)
    return this.transaction(d=>{
      const a=d.assignments.find(a=>a.id===assignmentId);if(!a||a.state!=='active'||a.next!==expectedObligationId)throw Error('Stale recovery target')
      const o=this.obligation(d,a.next)
      if(o.claim||o.receipt)throw Error('Delivery evidence must be reconciled by the actual recipient; recovery will not replay it')
      if(replacement && ((o.kind==='review' && sameOwner(replacement,a.producer)) || (o.kind==='repair' && sameOwner(replacement,a.reviewer))))throw Error('Independent reviewer required')
      const previousOwner=structuredClone(o.owner)
      if(replacement){o.awaited='ack';o.owner=structuredClone(replacement);if(o.kind==='review')a.reviewer=structuredClone(replacement);else if(o.kind==='repair')a.producer=structuredClone(replacement);else a.lead=structuredClone(replacement)}
      o.checkpointEvidence=`Manual recovery: ${evidence}`;o.ackBy=this.now()+a.ackTimeoutMs;o.checkpointBy=this.now()+a.checkpointTimeoutMs
      o.state=o.awaited==='ack'?'queued':'acknowledged';delete o.blocked
      d.events[`recovery:${randomUUID()}`]=JSON.stringify({obligationId:o.id,evidence,previousOwner,replacement,at:this.now()})
      return o
    })
  }
  /** 389 r2: a human-blocked obligation whose worker is gone is handed to the assignment's lead. Tracking only: nothing
   *  is sent, acknowledged or replayed. False when it is not the active, human-blocked obligation of its assignment. */
  handBlockedToLead(id:string,lead:{paneId:string;name:string}) {
    return this.transaction(d=>{const o=d.obligations.find(o=>o.id===id),a=o&&d.assignments.find(a=>a.id===o.assignmentId);if(!o||!a||a.next!==o.id||!['active','paused'].includes(a.state)||o.blocked?.resolver!=='human')return false;o.blocked={...o.blocked,resolver:structuredClone(a.lead),ask:{heldBy:{...lead}}};return true})
  }
  /** 389 r2: the lead re-raised it, or went away: the human resolves it again, and it is not handed over a second time. */
  returnBlockedToHuman(id:string,why:string) {
    return this.transaction(d=>{const o=d.obligations.find(o=>o.id===id);if(!o?.blocked?.ask?.heldBy)return false;o.blocked={...o.blocked,resolver:'human',ask:{sentUp:why.slice(0,500)}};return true})
  }
  /** 389 r2: the lead that holds it closed its ask (it keeps the obligation; the human is not asked). */
  closeBlockedAsk(id:string) {
    return this.transaction(d=>{const o=d.obligations.find(o=>o.id===id);if(!o?.blocked?.ask?.heldBy)return false;o.blocked.ask={...o.blocked.ask,closed:true};return true})
  }
  snapshot() { return structuredClone(this.read()) }
  /** The renderer's read-only projection. founder.137 §2.1 widened it with `lead`, `parentRunId`, `parentNodeId`,
   *  `at` and `receipt` — all already on the `Assignment`/`Obligation` records — so Home can place an obligation on
   *  its lead's card, fold it into its run's row, and recognise the delivery its own wake receipt created. */
  view() {
    const d=this.read();return d.assignments.map(a=>{const o=this.obligation(d,a.next);return {assignmentId:a.id,state:a.state,owner:o.owner,nextActor:o.owner,kind:o.kind,candidate:o.candidate,attempt:o.attempt,obligationId:o.id,deliveryState:o.state,awaited:o.awaited,ackBy:o.ackBy,checkpointBy:o.checkpointBy,capability:o.capability,blocker:o.blocked,automaticallySupervised:o.capability.state==='native'&&o.capability.wakeAckProven,lead:a.lead,parentRunId:a.parentRunId,parentNodeId:a.parentNodeId,at:o.at,receipt:o.receipt,label:a.state==='completed'?'Integration completed':a.state==='cancelled'?'Stopped by user':a.state==='paused'?'Tracking paused by user':o.blocked?.reason??(o.state==='sent'?'Handoff unacknowledged':o.kind==='repair'?'Review failed—repair queued':o.kind==='integration'?'Integration pending':'Waiting for review') }})
  }
}
