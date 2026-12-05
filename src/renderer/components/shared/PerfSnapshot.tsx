import { useEffect, useState } from 'react'
import { PERF_SNAPSHOT_IDLE, type PerfSnapshotStatus } from '../../../shared/perf-snapshot'
import { prettyPath } from '../../../shared/paths'
import { isMac } from '../../lib/platform'
import './PerfSnapshot.css'

const seconds = (ms: number) => Math.floor(ms / 1000)
const clock = (at: number) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

/**
 * 487: the founder's "Save performance snapshot" row in Workspace Health (mounted only with founderTools).
 * Main owns the capture and its single-flight rule; this row only asks for one and shows main's status,
 * so closing and reopening the panel mid-recording shows the same progress.
 */
export function PerfSnapshotHealth() {
  const [status, setStatus] = useState<PerfSnapshotStatus>(PERF_SNAPSHOT_IDLE)
  const [refusal, setRefusal] = useState<string | null>(null)
  const api = window.workspace?.perfSnapshot
  useEffect(() => {
    if (!api) return
    let live = true
    void api.status().then((s) => { if (live) setStatus(s) }).catch(() => {})
    const off = api.onStatus((s) => { if (live) setStatus(s) })
    return () => { live = false; off() }
  }, [api])
  if (!api) return null

  const busy = status.phase === 'recording' || status.phase === 'saving'
  const start = async () => {
    setRefusal(null)
    try {
      const result = await api.start()
      setStatus(result.status)
      if (!result.ok && result.reason !== 'error') setRefusal(result.message)
    } catch (e) {
      setRefusal(`Couldn’t start the snapshot. ${e instanceof Error ? e.message : String(e)}`)
    }
  }

  return (
    <section className="health-perf" aria-label="Performance snapshot" data-phase={status.phase}>
      <div className="health-perf-head">
        <strong>Performance snapshot</strong>
        <button type="button" className="health-action" disabled={busy} onClick={() => void start()}>Save performance snapshot</button>
      </div>
      <p className="health-perf-hint">30 s of CPU, memory and a trace, saved to the logs folder. No screenshots or terminal text.</p>
      {status.phase === 'recording' && (
        <div className="health-perf-progress" role="status">
          <span>Recording… {seconds(status.elapsedMs)} of {seconds(status.durationMs)} s · you can close this panel</span>
          <progress className="health-perf-bar" max={status.durationMs} value={status.elapsedMs} aria-label="Snapshot progress" />
        </div>
      )}
      {status.phase === 'saving' && <p className="health-perf-progress" role="status">Saving the trace…</p>}
      {(status.phase === 'done' || (status.phase === 'failed' && status.files.length > 0)) && status.dir && (
        <div className="health-perf-result" role="status">
          <span>{status.phase === 'done' ? `Saved at ${clock(status.finishedAt ?? Date.now())}` : 'Partly saved'}</span>
          <code className="health-perf-path" title={status.dir}>{prettyPath(status.dir)}</code>
          <button type="button" className="health-action health-action-quiet" onClick={() => void api.reveal()}>{isMac ? 'Show in Finder' : 'Show in folder'}</button>
        </div>
      )}
      {status.phase === 'failed' && status.error && <p className="health-perf-error" role="alert">{status.error}</p>}
      {refusal && <p className="health-perf-error" role="alert">{refusal}</p>}
    </section>
  )
}
