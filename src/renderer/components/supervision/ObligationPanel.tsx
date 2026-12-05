import { useEffect, useState } from 'react'
import type { ObligationStatus } from '../../../shared/obligations'
import { ProviderMark } from '../shared/ProviderMark'
/** Standalone integration component; Home owner chooses its placement. */
export function ObligationPanel() {
  const [status,setStatus]=useState<ObligationStatus>(),[error,setError]=useState(''),[busy,setBusy]=useState<string>(),[notes,setNotes]=useState<Record<string,string>>({})
  const refresh=()=>window.workspace.obligations.status().then(value=>{setStatus(value);setError('')}).catch(e=>setError(String(e)))
  useEffect(()=>{void refresh();const timer=setInterval(()=>void refresh(),5000);return()=>clearInterval(timer)},[])
  return <section aria-label="Assignment supervision">
    <h3>Assignment supervision</h3>
    <p>Tracks handoffs and overdue work. Recovery updates tracking; it does not wake an agent.</p>
    {(error||status?.monitorError)&&<p role="alert">Supervision unavailable: {error||status?.monitorError}</p>}
    {status&&!error&&!status.monitorError&&!status.assignments.length&&<p>No registered follow-ups.</p>}
    {status?.assignments.map(row=><article key={row.assignmentId}>
      <strong>{row.label}</strong><div>{row.assignmentId} · {row.kind}</div>
      <div>Next actor: <ProviderMark provider={row.nextActor.provider} className="pm-gap"/>{row.nextActor.paneId}</div>
      <div>{row.candidate} · {row.attempt}</div>
      <div>{row.awaited==='ack'?'ACK due':'Checkpoint due'}: {new Date(row.awaited==='ack'?row.ackBy:row.checkpointBy).toLocaleString()}</div>
      <p>{row.blocker?.recovery??row.capability.reason}</p>
      {row.state==='active'&&<textarea aria-label={`Recovery note for ${row.assignmentId}`} value={notes[row.obligationId]??''} onChange={e=>setNotes({...notes,[row.obligationId]:e.target.value})} />}
      {row.state==='active'&&<button disabled={busy===row.obligationId} onClick={async()=>{
        const evidence=notes[row.obligationId]
        if(!evidence?.trim())return
        setBusy(row.obligationId);setError('')
        try{await window.workspace.obligations.recover({id:row.assignmentId,obligationId:row.obligationId,evidence});await refresh()}catch(e){setError(String(e))}finally{setBusy(undefined)}
      }}>Record manual recovery / extend deadline</button>}
      {(row.state==='active'||row.state==='paused')&&<button onClick={async()=>{
        try{await window.workspace.obligations.recover({id:row.assignmentId,obligationId:row.obligationId,evidence:'User changed tracking state',action:row.state==='paused'?'resumeTracking':'pause'});await refresh()}catch(e){setError(String(e))}
      }}>{row.state==='paused'?'Resume deadline tracking':'Pause deadline tracking'}</button>}
    </article>)}
    <button onClick={()=>void refresh()}>Refresh supervision</button>
    {status?.nextCheckAt&&<small>Next app check: {new Date(status.nextCheckAt).toLocaleTimeString()}</small>}
  </section>
}
