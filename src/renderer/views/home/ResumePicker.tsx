import { useEffect, useState } from 'react'

/**
 * 211c: "Resume…" on a Lead with no agent running. Lists EVERY conversation of this project that carried the title
 * the tab last showed (title, last activity, first line) and resumes the one the human clicks, in that pane only.
 * One candidate is still a click; several are listed, never picked for the human; none says so.
 */
export interface ResumeCandidate { sessionId: string; title: string; lastActivityAt: number; firstLine: string | null }
type Load = { state: 'loading' } | { state: 'error'; error: string } | { state: 'ready'; shownTitle: string; candidates: ResumeCandidate[] }

export function ago(at: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - at) / 1000))
  if (s < 60) return 'just now'
  const m = Math.round(s / 60)
  if (m < 60) return `${m} min ago`
  const h = Math.round(m / 60)
  if (h < 48) return `${h} h ago`
  return `${Math.round(h / 24)} days ago`
}

export function ResumePicker({ paneId, name, onClose, now = Date.now() }: { paneId: string; name: string; onClose: () => void; now?: number }) {
  const [load, setLoad] = useState<Load>({ state: 'loading' })
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    window.workspace.agents.resumeCandidates(paneId)
      // The title as words: the spinner glyph Claude leads its terminal title with is decoration, not part of the name.
      .then(r => { if (live) setLoad(r.ok ? { state: 'ready', shownTitle: r.shownTitle.replace(/^[^\p{L}\p{N}]+/u, ''), candidates: r.candidates } : { state: 'error', error: r.error }) })
      .catch((e: unknown) => { if (live) setLoad({ state: 'error', error: String(e) }) })
    return () => { live = false }
  }, [paneId])
  const resume = async (c: ResumeCandidate) => {
    setBusy(c.sessionId); setError(null)
    const r = await window.workspace.agents.resumeInPane(paneId, c.sessionId).catch((e: unknown) => ({ ok: false as const, error: String(e) }))
    setBusy(null)
    if (r.ok) onClose()
    else setError(r.error)
  }
  return (
    <div className="home-resume-picker" role="dialog" aria-label={`Resume a conversation for ${name}`} data-home-control onPointerDown={e => e.stopPropagation()}>
      <div className="home-resume-picker-head">
        <strong>Resume a conversation</strong>
        <button type="button" className="home-resume-picker-close" aria-label="Close" onClick={onClose}>×</button>
      </div>
      {load.state === 'loading' && <p className="home-resume-picker-note">Looking in this project's conversations…</p>}
      {load.state === 'error' && <p className="home-resume-picker-note" role="alert">{load.error}</p>}
      {load.state === 'ready' && <>
        <p className="home-resume-picker-note">
          {load.candidates.length === 0 ? `No conversation in this project was titled “${load.shownTitle}”.`
            : load.candidates.length === 1 ? `One conversation in this project was titled “${load.shownTitle}”.`
            : `${load.candidates.length} conversations in this project were titled “${load.shownTitle}”. Pick the one to resume.`}
        </p>
        <ul className="home-resume-picker-list">
          {load.candidates.map(c => (
            <li key={c.sessionId} className="home-resume-picker-item">
              <div className="home-resume-picker-title">{c.title}</div>
              <div className="home-resume-picker-meta">Last active {ago(c.lastActivityAt, now)}</div>
              {c.firstLine && <div className="home-resume-picker-first" title={c.firstLine}>“{c.firstLine}”</div>}
              <button type="button" className="home-resume-picker-go" disabled={!!busy} aria-label={`Resume “${c.title}”, last active ${ago(c.lastActivityAt, now)}`} onClick={() => void resume(c)}>
                {busy === c.sessionId ? 'Resuming…' : 'Resume'}
              </button>
            </li>
          ))}
        </ul>
      </>}
      {error && <p className="home-resume-picker-note" role="alert">{error}</p>}
    </div>
  )
}
