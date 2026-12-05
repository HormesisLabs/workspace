import { useEffect, useRef, useState, type DragEvent, type FormEvent } from 'react'
import {
  ASC_ISSUER_ID_RE, ASC_KEY_ID_RE, ascKeyIdFromFileName, destinationLine, SECRET_FILE_MAX_BYTES,
  type SecretFileCandidate, type SecretPromptMeta,
} from '../../../shared/secrets'
import './secret-prompt.css'

/**
 * 587: the human's side of a secret that is a FILE (an App Store Connect .p8 with its Key ID and Issuer ID, a
 * service-account JSON). Opened by SecretPrompt for a request with a `type`. The human drops the file, picks it, or
 * confirms one the agent's proposed path matches; only its PATH, name and size live here. Save hands main the path and
 * main reads the file then: this view never holds the content. The Key ID and Issuer ID are identifiers from the key's
 * App Store Connect page (not the key), in uncontrolled inputs as the value dialog's.
 */

interface Chosen { path: string; name: string; size: number }

function size(n: number): string {
  return n < 1024 ? `${n} bytes` : `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`
}
function folderOf(path: string): string {
  const i = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  return i > 0 ? path.slice(0, i) : path
}
function day(iso: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
}

export function SecretFilePrompt({ meta, onClose, onDecline }: { meta: SecretPromptMeta; onClose(): void; onDecline(): void }) {
  const asc = meta.type === 'app-store-connect'
  const [chosen, setChosen] = useState<Chosen | null>(null)
  const [candidates, setCandidates] = useState<SecretFileCandidate[]>([])
  const [over, setOver] = useState(false)
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const picker = useRef<HTMLInputElement>(null)
  const keyId = useRef<HTMLInputElement>(null)
  const issuer = useRef<HTMLInputElement>(null)
  const prefilledKeyId = useRef('')

  function choose(c: Chosen) {
    setError(undefined)
    if (c.size > SECRET_FILE_MAX_BYTES) { setError('That file is larger than 1 MB, so it is not a key file.'); return }
    setChosen(c)
    // The Key ID is in a downloaded key's name (AuthKey_<Key ID>.p8): fill it unless the human typed their own.
    const id = asc ? ascKeyIdFromFileName(c.name) : null
    const field = keyId.current
    if (id && field && (!field.value || field.value === prefilledKeyId.current)) { field.value = id; prefilledKeyId.current = id }
  }

  function fromFile(file: File | undefined) {
    if (!file) return
    const path = window.workspace.secrets.pathForFile(file)
    if (!path) { setError('Could not tell where that file is. Use Choose file… instead.'); return }
    choose({ path, name: file.name, size: file.size })
  }

  useEffect(() => {
    if (!meta.proposedPath) return
    let live = true
    void window.workspace.secrets.fileCandidates({ requestId: meta.requestId }).then((r) => {
      if (!live || !r.ok) return
      setCandidates(r.candidates)
      // One usable match is chosen for the human to confirm with Save; several wait for their pick.
      const usable = r.candidates.filter((c) => !c.tooLarge)
      if (usable.length === 1) choose(usable[0])
    }).catch(() => undefined)
    return () => { live = false }
  }, [meta.requestId])

  const onDrop = (e: DragEvent) => {
    e.preventDefault()
    e.stopPropagation()
    setOver(false)
    fromFile(e.dataTransfer.files[0])
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (busy) return
    if (!chosen) { setError(asc ? 'Choose the .p8 key file first.' : 'Choose the file first.'); return }
    const fields = asc ? { KEY_ID: keyId.current?.value.trim() ?? '', ISSUER_ID: issuer.current?.value.trim() ?? '' } : undefined
    if (fields && !ASC_KEY_ID_RE.test(fields.KEY_ID)) { setError('The Key ID is 10 capital letters or digits; it is in the file name, AuthKey_<Key ID>.p8.'); keyId.current?.focus(); return }
    if (fields && !ASC_ISSUER_ID_RE.test(fields.ISSUER_ID)) { setError('Paste the Issuer ID from App Store Connect → Users and Access → Integrations.'); issuer.current?.focus(); return }
    setBusy(true)
    try {
      const r = await window.workspace.secrets.submitFile({ requestId: meta.requestId, path: chosen.path, ...(fields ? { fields } : {}) })
      if (r.ok) onClose()
      else setError(r.error)
    } catch {
      setError('Could not store the file. Nothing was saved.')
    } finally {
      setBusy(false)
    }
  }

  const what = asc ? 'App Store Connect key' : 'File'
  return (
    <div className="secret-prompt-backdrop" onClick={onClose}>
      <form className="secret-prompt" role="dialog" aria-modal="true" aria-labelledby="secret-prompt-title" onClick={(e) => e.stopPropagation()} onSubmit={submit}>
        <header className="secret-prompt-head">
          <h2 id="secret-prompt-title">{meta.kind === 'rotate' ? `New ${asc ? 'key' : 'file'} for` : `${what} for`} <code>{meta.name}</code></h2>
          {meta.projectName && <span className="secret-prompt-project">{meta.projectName}</span>}
        </header>
        <div className="secret-prompt-body">
          <p className="secret-prompt-ask"><strong>{meta.requestedBy}</strong> asks: {meta.purpose}</p>
          <ul className="secret-prompt-where">
            {meta.destinations.map((d) => <li key={d}>{destinationLine(d, meta)}</li>)}
            <li>{meta.scope === 'requester' ? `Only ${meta.requestedBy} can use it` : `Any agent in ${meta.projectName || 'this project'} can use it`}</li>
          </ul>

          <span className="secret-prompt-label">{asc ? 'Key file (.p8)' : 'File'}</span>
          <div
            className={`secret-prompt-drop${over ? ' is-over' : ''}${chosen ? ' has-file' : ''}`}
            onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; setOver(true) }}
            onDragLeave={() => setOver(false)}
            onDrop={onDrop}
          >
            {chosen
              ? (
                <span className="secret-prompt-file">
                  <span className="secret-prompt-file-name">{chosen.name}</span>
                  <span className="secret-prompt-file-meta" title={chosen.path}>{folderOf(chosen.path)} · {size(chosen.size)}</span>
                </span>
              )
              : <span className="secret-prompt-drop-hint">Drop the {asc ? '.p8 file' : 'file'} here, or</span>}
            <button type="button" className="secret-prompt-btn" onClick={() => picker.current?.click()} disabled={busy}>{chosen ? 'Change…' : 'Choose file…'}</button>
            <input ref={picker} type="file" hidden accept={asc ? '.p8' : undefined} onChange={(e) => { fromFile(e.target.files?.[0]); e.target.value = '' }} />
          </div>

          {meta.proposedPath && (
            <div className="secret-prompt-suggest">
              <span>{meta.requestedBy} suggested <code>{meta.proposedPath}</code>{candidates.length ? '' : ': nothing there matches'}</span>
              {/* One match already chosen is shown once, above; the list is for choosing between several. */}
              {candidates.length > 0 && !(candidates.length === 1 && chosen?.path === candidates[0].path) && (
                <ul className="secret-prompt-candidates">
                  {candidates.map((c) => (
                    <li key={c.path}>
                      <button
                        type="button" className={`secret-prompt-candidate${chosen?.path === c.path ? ' is-chosen' : ''}`}
                        aria-pressed={chosen?.path === c.path} disabled={busy || !!c.tooLarge} title={c.path} onClick={() => choose(c)}
                      >
                        <span className="secret-prompt-candidate-name">{c.name}</span>
                        <span className="secret-prompt-candidate-meta">{c.tooLarge ? 'over 1 MB' : `${size(c.size)} · ${day(c.modifiedAt)}`}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {asc && (
            <>
              <div className="secret-prompt-fields">
                <label className="secret-prompt-field">
                  <span className="secret-prompt-label">Key ID</span>
                  <input
                    ref={keyId} className="secret-prompt-input" type="text" maxLength={10} placeholder="XXXXXXXXXX"
                    autoComplete="off" autoCorrect="off" autoCapitalize="characters" spellCheck={false} data-1p-ignore data-lpignore="true"
                  />
                </label>
                <label className="secret-prompt-field">
                  <span className="secret-prompt-label">Issuer ID</span>
                  <input
                    ref={issuer} className="secret-prompt-input" type="text" maxLength={36} placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx" autoFocus
                    autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false} data-1p-ignore data-lpignore="true"
                  />
                </label>
              </div>
              <p className="secret-prompt-hint">Both are on App Store Connect → Users and Access → Integrations → App Store Connect API.</p>
            </>
          )}

          <p className="secret-prompt-note">
            Workspace reads the file only when you press Save and keeps it encrypted with your Mac&apos;s keychain. Agents
            use it by name: each command they run gets a private copy, deleted when the command ends, and the file&apos;s
            content is hidden from what they see. The command itself can read the copy, so give it only to an agent you
            would trust with the key.
          </p>
          {error && <p className="secret-prompt-error" role="alert">{error}</p>}
        </div>
        <footer className="secret-prompt-foot">
          <button type="button" className="secret-prompt-btn" onClick={onDecline} disabled={busy}>Decline</button>
          <button type="button" className="secret-prompt-btn" onClick={onClose} disabled={busy}>Later</button>
          <button type="submit" className="secret-prompt-btn secret-prompt-btn-primary" disabled={busy || !chosen}>{asc ? 'Save key' : 'Save file'}</button>
        </footer>
      </form>
    </div>
  )
}
