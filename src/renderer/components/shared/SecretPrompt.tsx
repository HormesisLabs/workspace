import { useEffect, useRef, useState, type FormEvent } from 'react'
import { destinationLine, type SecretPromptMeta } from '../../../shared/secrets'
import { SecretFilePrompt } from './SecretFilePrompt'
import './secret-prompt.css'

/**
 * 306: the human's masked input for a secret an agent asked for. Mounted once in App.
 *
 * Main opens it (the card's "Enter secret…" button); the value goes from this input straight to main over IPC
 * (`window.workspace.secrets.submit`). It is never React state, never logged, never sent anywhere else: the
 * input is uncontrolled and is cleared the moment the dialog submits or closes.
 */
export function SecretPrompt() {
  const [queue, setQueue] = useState<SecretPromptMeta[]>([])
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const current = queue[0]

  useEffect(() => window.workspace.secrets?.onPrompt((meta) => {
    setQueue((q) => (q.some((m) => m.requestId === meta.requestId) ? q : [...q, meta]))
  }), [])

  useEffect(() => {
    setError(undefined)
    if (current) input.current?.focus()
  }, [current?.requestId])

  const close = () => {
    if (input.current) input.current.value = ''
    setQueue((q) => q.slice(1))
  }

  useEffect(() => {
    if (!current) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); close() } }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [current?.requestId])

  if (!current) return null

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    const el = input.current
    if (!el || busy) return
    if (!el.value) { setError('Paste the value first.'); return }
    setBusy(true)
    try {
      const r = await window.workspace.secrets.submit({ requestId: current.requestId, value: el.value })
      if (r.ok) close()
      else setError(r.error)
    } catch {
      setError('Could not store the secret. Nothing was saved.')
    } finally {
      setBusy(false)
    }
  }

  const decline = async () => {
    await window.workspace.secrets.decline({ requestId: current.requestId }).catch(() => undefined)
    close()
  }

  // 587: a secret that is a file: the human chooses it (main reads it on Save); nothing is typed into this dialog.
  if (current.type) return <SecretFilePrompt key={current.requestId} meta={current} onClose={close} onDecline={() => void decline()} />

  // 661: an agent asks to use a STORED secret in one more way: the human allows or declines; nothing is typed and the
  // value stays as it is. Same answer path as 439's Allow (main's `answerAllow`, top frame only).
  if (current.kind === 'grant') {
    const allowGrant = async () => {
      if (busy) return
      setBusy(true)
      try {
        const r = await window.workspace.secrets.allow({ requestId: current.requestId })
        if (r.ok) close()
        else setError(r.error)
      } catch {
        setError('Could not record that. Nothing changed.')
      } finally {
        setBusy(false)
      }
    }
    return (
      <div className="secret-prompt-backdrop" onClick={close}>
        <form className="secret-prompt" role="dialog" aria-modal="true" aria-labelledby="secret-prompt-title" onClick={(e) => e.stopPropagation()} onSubmit={(e) => { e.preventDefault(); void allowGrant() }}>
          <header className="secret-prompt-head">
            <h2 id="secret-prompt-title">New use for <code>{current.name}</code></h2>
            {current.projectName && <span className="secret-prompt-project">{current.projectName}</span>}
          </header>
          <div className="secret-prompt-body">
            <p className="secret-prompt-ask"><strong>{current.requestedBy}</strong> asks to also use it this way: {current.purpose}</p>
            <ul className="secret-prompt-where">
              {(current.adds ?? []).map((d) => <li key={d}>{destinationLine(d, current)}</li>)}
            </ul>
            <p className="secret-prompt-note">
              The secret is already stored, so there is nothing to paste. Its value does not change, and agents still never see it.
            </p>
            {error && <p className="secret-prompt-error" role="alert">{error}</p>}
          </div>
          <footer className="secret-prompt-foot">
            <button type="button" className="secret-prompt-btn" onClick={decline} disabled={busy}>Decline</button>
            <button type="button" className="secret-prompt-btn" onClick={close} disabled={busy}>Later</button>
            <button type="submit" className="secret-prompt-btn secret-prompt-btn-primary" disabled={busy}>Allow</button>
          </footer>
        </form>
      </div>
    )
  }

  // 439: a project's first use of a shared key: the human allows or declines; nothing is typed.
  if (current.kind === 'allow') {
    const project = current.projectName || 'this project'
    const allow = async (shareAll: boolean) => {
      if (busy) return
      setBusy(true)
      try {
        const r = await window.workspace.secrets.allow({ requestId: current.requestId, ...(shareAll ? { shareAll } : {}) })
        if (r.ok) close()
        else setError(r.error)
      } catch {
        setError('Could not record that. Nothing changed.')
      } finally {
        setBusy(false)
      }
    }
    return (
      <div className="secret-prompt-backdrop" onClick={close}>
        <form className="secret-prompt" role="dialog" aria-modal="true" aria-labelledby="secret-prompt-title" onClick={(e) => e.stopPropagation()} onSubmit={(e) => { e.preventDefault(); void allow(false) }}>
          <header className="secret-prompt-head">
            <h2 id="secret-prompt-title">Shared key <code>{current.name}</code></h2>
            {current.projectName && <span className="secret-prompt-project">{current.projectName}</span>}
          </header>
          <div className="secret-prompt-body">
            <p className="secret-prompt-ask"><strong>{current.requestedBy}</strong> asks to use it in {project}: {current.purpose}</p>
            <ul className="secret-prompt-where">
              {current.destinations.map((d) => <li key={d}>{destinationLine(d, current)}</li>)}
              <li>Any agent in {project} can use it once you allow it</li>
            </ul>
            <p className="secret-prompt-note">
              It is your organisation&apos;s shared key, so there is nothing to paste. Agents still never see it.
            </p>
            <button type="button" className="secret-prompt-link" onClick={() => void allow(true)} disabled={busy}>Share with all projects and allow</button>
            {error && <p className="secret-prompt-error" role="alert">{error}</p>}
          </div>
          <footer className="secret-prompt-foot">
            <button type="button" className="secret-prompt-btn" onClick={decline} disabled={busy}>Decline</button>
            <button type="button" className="secret-prompt-btn" onClick={close} disabled={busy}>Later</button>
            <button type="submit" className="secret-prompt-btn secret-prompt-btn-primary" disabled={busy}>Allow for {project}</button>
          </footer>
        </form>
      </div>
    )
  }

  return (
    <div className="secret-prompt-backdrop" onClick={close}>
      <form className="secret-prompt" role="dialog" aria-modal="true" aria-labelledby="secret-prompt-title" onClick={(e) => e.stopPropagation()} onSubmit={submit}>
        <header className="secret-prompt-head">
          <h2 id="secret-prompt-title">{current.kind === 'rotate' ? 'New value for' : 'Secret for'} <code>{current.name}</code></h2>
          {current.projectName && <span className="secret-prompt-project">{current.projectName}</span>}
        </header>
        <div className="secret-prompt-body">
          {current.org
            ? <p className="secret-prompt-ask">{current.purpose}. Every project allowed to use this shared key gets the new value on its next use.</p>
            : <p className="secret-prompt-ask"><strong>{current.requestedBy}</strong> asks: {current.purpose}</p>}
          {!current.org && (
            <ul className="secret-prompt-where">
              {current.destinations.map((d) => <li key={d}>{destinationLine(d, current)}</li>)}
              <li>{current.scope === 'requester' ? `Only ${current.requestedBy} can use it` : `Any agent in ${current.projectName || 'this project'} can use it`}</li>
            </ul>
          )}
          <label className="secret-prompt-label" htmlFor="secret-prompt-value">Value</label>
          <input
            id="secret-prompt-value" ref={input} className="secret-prompt-input" type="password"
            autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false} data-1p-ignore data-lpignore="true"
            placeholder="Paste it here" aria-describedby="secret-prompt-note"
          />
          <p id="secret-prompt-note" className="secret-prompt-note">
            Agents never see it. It is stored encrypted with your Mac's keychain and used by name only.
            A command an agent runs can still read it, so prefer a key with the least access that works.
          </p>
          {error && <p className="secret-prompt-error" role="alert">{error}</p>}
        </div>
        <footer className="secret-prompt-foot">
          <button type="button" className="secret-prompt-btn" onClick={decline} disabled={busy}>Decline</button>
          <button type="button" className="secret-prompt-btn" onClick={close} disabled={busy}>Later</button>
          <button type="submit" className="secret-prompt-btn secret-prompt-btn-primary" disabled={busy}>Save secret</button>
        </footer>
      </form>
    </div>
  )
}
