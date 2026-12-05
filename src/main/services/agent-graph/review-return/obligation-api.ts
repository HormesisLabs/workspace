import type { Express, RequestHandler } from 'express'
import { sameOwner, type Owner } from '../supervision/store'
import type { ObligationWatchdog } from './watchdog'
import type { Assignment, Verdict } from './obligations'
export interface ObligationApiHost {
  runtime():ObligationWatchdog
  caller(req:Parameters<RequestHandler>[0]):Owner|undefined
  owner(ptyId:string):Owner|undefined
  history(runId:string,nodeId:string):Promise<boolean>
}
/** Status is independent of native-wake enablement. Mutations require host auth
 * and exact caller ownership; provider/body owner claims are never trusted. */
export function installObligationApi(app:Express,auth:RequestHandler,host:ObligationApiHost){
  app.get('/api/graph/obligations',(req,res)=>{
    try{const r=host.runtime();if(req.query?.obligationId){const obligation=r.ledger.snapshot().obligations.find(o=>o.id===req.query.obligationId);if(!obligation){res.status(404).json({error:'Unknown obligation'});return}res.json({obligation});return}res.json({assignments:r.ledger.view(),escalations:r.ledger.snapshot().escalations,nextCheckAt:r.nextCheckAt,monitorError:r.error??null,nativeWakeEnabled:false})}
    catch(e){res.status(503).json({state:'stalled',reason:'supervision_storage_unavailable',error:String(e)})}
  })
  app.post('/api/graph/obligations',auth,async(req,res)=>{
    try{
      const caller=host.caller(req);if(!caller){res.status(409).json({error:'Exact live caller owner required'});return}
      const r=host.runtime(),p=req.body??{}
      switch(p.action){
        case 'register':{
          const producer=host.owner(p.producerPtyId),reviewer=host.owner(p.reviewerPtyId)
          if(!producer||!reviewer)throw Error('Recorded live producer and reviewer required')
          if(!await host.history(p.parentRunId,p.parentNodeId))throw Error('Recorded historical run/node reference required')
          const input:Omit<Assignment,'state'|'next'>={id:p.id,parentRunId:p.parentRunId,parentNodeId:p.parentNodeId,producer,reviewer,lead:caller,candidate:p.candidate,attempt:p.attempt,ackTimeoutMs:p.ackTimeoutMs??300000,checkpointTimeoutMs:p.checkpointTimeoutMs??900000}
          r.ledger.register(caller,input);break
        }
        case 'acknowledge':r.ledger.acknowledge(caller,p.obligationId,p.eventId);break
        case 'checkpoint':r.ledger.checkpoint(caller,p.obligationId,p.evidence);break
        case 'result':{
          const v:Verdict={id:p.eventId,obligationId:p.obligationId,candidate:p.candidate,attempt:p.attempt,kind:p.kind,evidence:p.evidence,...(p.nextCandidate?{nextCandidate:p.nextCandidate}:{}),...(p.nextAttempt?{nextAttempt:p.nextAttempt}:{})}
          r.ledger.report(caller,v);break
        }
        case 'recover': { const row=r.ledger.snapshot().assignments.find(a=>a.id===p.id); if(!row || !sameOwner(row.lead,caller))throw Error('Lead recovery requires exact owner'); const replacement=p.replacementPtyId?host.owner(p.replacementPtyId):undefined; if(p.replacementPtyId&&!replacement)throw Error('Replacement owner is not live'); r.ledger.manualRecovery(p.id,p.obligationId,p.evidence,replacement); break }
        case 'pause':r.ledger.pause(caller,p.id,true);break
        case 'resumeTracking':r.ledger.pause(caller,p.id,false);break
        case 'cancel':r.ledger.cancel(caller,p.id);break
        default:throw Error('Unknown obligation action')
      }
      r.changed();res.json({ok:true,assignments:r.ledger.view()})
    }catch(e){res.status(409).json({error:String(e)})}
  })
}
