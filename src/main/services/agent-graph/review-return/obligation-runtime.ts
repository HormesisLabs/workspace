import { app } from 'electron'
import { join } from 'node:path'
import { closeSync, fsyncSync, openSync, writeFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { memoryRequest } from '../../memory'
import { ptyManager } from '../../pty-manager'
import { pushToast } from '../../toast'
import { supervisorOwner } from '../supervision/runtime'
import { sameOwner, type Owner } from '../supervision/store'
import { ObligationLedger, type Capability } from './obligations'
import { ObligationWatchdog } from './watchdog'
let runtime:ObligationWatchdog|undefined
export function obligationCapability(owner:Owner):Capability{
  const actual=supervisorOwner(owner.ptyId)
  if(!actual)return ptyManager.getSession(owner.ptyId) ? {state:'unavailable',wakeAckProven:false,reason:'Live PTY has no verified provider conversation mapping'} : {state:'dead',wakeAckProven:false,reason:'Recorded worker PTY no longer exists'}
  if(!sameOwner(actual,owner))return {state:'stale',wakeAckProven:false,reason:'Recorded pane/PTY/provider conversation changed'}
  return {state:'unavailable',wakeAckProven:false,reason:'Native wake adapter not enabled/accepted; durable monitoring is active'}
}
export function obligationRuntime(){
  if(runtime)return runtime
  const root=join(app.getPath('userData'),'review-return');mkdirSync(root,{recursive:true})
  const ledger=new ObligationLedger(join(root,'obligations.json'))
  runtime=new ObligationWatchdog(ledger,{capability:obligationCapability,escalate:async e=>{
    // Existing durable mechanism deduplicates publication after a send/commit crash.
    await memoryRequest({action:'publishUpdate',params:{recipientId:e.recipient==='human'?'human:supervision':`pane:${e.recipient.paneId}`,requestKey:`obligation-stall:${e.id}`,version:'1',author:'Workspace supervision watchdog',content:`${e.reason}. ${e.recovery}`}})
    if(e.recipient==='human'){
      // Reserve toast once before emission. A crash can miss the transient toast,
      // but never loses the durable escalation; API status exposes it on restart.
      const notices=join(root,'announced.jsonl')
      const announced=existsSync(notices)?readFileSync(notices,'utf8').split('\n'):[]
      if(!announced.includes(e.id)){
        const fd=openSync(notices,'a',0o600)
        try{writeFileSync(fd,`${e.id}\n`);fsyncSync(fd)}finally{closeSync(fd)}
        pushToast({severity:'warn',title:'Supervision needs attention',detail:`${e.reason}. ${e.recovery}`,ttlMs:0})
      }
    }
  }})
  runtime.start();return runtime
}
export function stopObligationRuntime(){runtime?.stop();runtime=undefined}
