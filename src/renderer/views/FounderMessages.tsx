import { useCallback, useEffect, useRef, useState } from 'react'
import type { BroadcastSnapshot } from '../../shared/founder-broadcast'
import './founder-messages.css'

const statusLabel = { delivered: 'Delivered', parked: 'Waiting', failed: 'Failed', uncertain: 'Check conversation' }
const when = (at: number) => new Date(at).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })

/** Only mounted in Organisation's Messages tab. No background polling while hidden. */
export function FounderMessages({ visible }: { visible: boolean }) {
  const [snapshot, setSnapshot] = useState<BroadcastSnapshot>({ leads: [], messages: [] })
  const [loaded, setLoaded] = useState(false)
  const [selected, setSelected] = useState<string[]>([])
  const [text, setText] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  // Keep an id after a lost IPC reply: clicking Send again asks about the SAME dispatch.
  const request = useRef<{ id: string; text: string; paneIds: string[] } | null>(null)
  const inFlight = useRef(false)
  const load = useCallback(async () => {
    try {
      const r = await window.workspace.founderBroadcast.list()
      if (!r.ok) { setError(r.error); return }
      setSnapshot(r.snapshot); setLoaded(true)
    } catch { setError('Couldn’t load messages. Try Refresh.') }
  }, [])
  useEffect(() => {
    if (!visible) return
    void load()
    const timer = setInterval(() => void load(), 3000)
    return () => clearInterval(timer)
  }, [visible, load])
  const send = async () => {
    if (inFlight.current) return
    inFlight.current = true; setBusy(true); setError('')
    const p = request.current ?? { id: crypto.randomUUID(), text, paneIds: selected }
    request.current = p
    try {
      const r = await window.workspace.founderBroadcast.send(p)
      if (!r.ok) {
        setError(r.retrySame ? `${r.error} Press Send again to check the same message without sending a duplicate.` : r.error)
        if (!r.retrySame) request.current = null
        return
      }
      setSnapshot(r.snapshot); setText(''); request.current = null
    } catch { setError('The reply was interrupted. Press Send again to check the same message without sending a duplicate.') }
    finally { inFlight.current = false; setBusy(false) }
  }
  const retry = async (id: string, paneId: string) => {
    setError('')
    try {
      const r = await window.workspace.founderBroadcast.retry({ id, paneId })
      if (r.ok) setSnapshot(r.snapshot); else setError(r.error)
    } catch { setError('Couldn’t retry. Refresh to check whether the message arrived.') }
  }
  const editLocked = busy || !!request.current
  return <section className="founder-messages" aria-label="Messages to leads">
    <div className="founder-message-heading"><h2>Message your leads</h2><button type="button" className="org-btn" onClick={() => { setError(''); void load() }}>Refresh</button></div>
    <p>Choose who should receive your message. Each lead receives it as an instruction from you.</p>
    {error && <p className="org-warn" role="alert">{error}</p>}
    {!loaded && <p role="status">Loading leads…</p>}
    {loaded && !snapshot.leads.length && <p>No leads are available. Open a lead’s pane, then refresh.</p>}
    <fieldset disabled={editLocked}>
      <legend>Recipients · {selected.length} selected</legend>
      <label className="org-check"><input type="checkbox" checked={snapshot.leads.length > 0 && snapshot.leads.every(l => selected.includes(l.paneId))}
        onChange={e => setSelected(e.target.checked ? snapshot.leads.map(l => l.paneId) : [])} />All leads shown below ({snapshot.leads.length})</label>
      <ul className="founder-recipient-list">{snapshot.leads.map(l => <li key={l.paneId}><label className="org-check">
        <input type="checkbox" checked={selected.includes(l.paneId)} onChange={e => setSelected(s => e.target.checked ? [...s, l.paneId] : s.filter(id => id !== l.paneId))} />
        <span><strong>{l.project}</strong> · {l.name}</span>
      </label></li>)}</ul>
      <label className="founder-message-label" htmlFor="founder-message">Your message</label>
      <textarea id="founder-message" rows={5} maxLength={20000} value={text} onChange={e => setText(e.target.value)} />
    </fieldset>
    <div className="founder-message-actions"><button type="button" className="org-btn org-btn-primary" disabled={busy || !text.trim() || !selected.length} onClick={() => void send()}>
      {busy ? 'Sending…' : `Send to ${selected.length} ${selected.length === 1 ? 'lead' : 'leads'}`}</button></div>
    <h2>Recent messages</h2>
    <p>Delivered means the lead received the message, not that the work is finished.</p>
    {loaded && !snapshot.messages.length && <p>No messages sent yet.</p>}
    <ol className="founder-message-history">{snapshot.messages.map(b => <li key={b.id}>
      <time dateTime={new Date(b.createdAt).toISOString()}>{when(b.createdAt)} · {b.receipts.length} recipients</time>
      <p className="founder-message-body">{b.text}</p>
      <ul className="founder-receipts">{b.receipts.map(r => <li key={r.paneId}>
        <div><strong>{r.project}</strong> · {r.name}<p className="founder-receipt-reason">{r.reason}</p></div>
        <span className="founder-receipt-status" data-status={r.status} title={when(r.updatedAt)}>{statusLabel[r.status]}</span>
        {r.status === 'parked' && <button type="button" className="org-btn" onClick={() => void retry(b.id, r.paneId)} aria-label={`Retry delivery to ${r.name}`}>Retry delivery</button>}
      </li>)}</ul>
    </li>)}</ol>
  </section>
}
