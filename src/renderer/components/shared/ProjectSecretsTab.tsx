import { useEffect, useState } from 'react'
import type { FounderSecretRow } from '../../../shared/secrets'
import { toastError } from '../../lib/toast'

/** 443 r2 (PM ruling 3): a shared key's row says how widely it is shared. */
export function sharedLabel(shared: FounderSecretRow['shared']): string | null {
  if (shared === undefined) return null
  return shared === 'all' ? 'Shared · all projects' : `Shared · ${shared} project${shared === 1 ? '' : 's'}`
}

/**
 * 443 r1 (PM rule 5): the project's stored secrets for the founder, by name (never a value), each with "Replace value…".
 * That button starts a rotation in his own name (no agent) and opens the same masked dialog (`SecretPrompt`) over
 * top-frame IPC; the old value keeps working until he saves the new one. r2: a shared key shared with this project is
 * listed too ("Shared · N projects"), and its Replace is the founder's shared rotation (main decides by the row).
 */
export function ProjectSecretsTab({ projectId }: { projectId: string }) {
  const [secrets, setSecrets] = useState<FounderSecretRow[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    void window.workspace.secrets.listForFounder({ projectId }).then((r) => {
      if (!live) return
      if ('error' in r) { setError(r.error); setSecrets([]) } else setSecrets(r.secrets)
    }).catch(() => { if (live) { setError('Could not read the secrets.'); setSecrets([]) } })
    return () => { live = false }
  }, [projectId])

  const replace = async (name: string) => {
    setBusy(name)
    try {
      const r = await window.workspace.secrets.replace({ projectId, name })
      if (!r.ok) toastError(`Could not replace ${name}`, r.error)
    } finally { setBusy(null) }
  }

  if (secrets === null) return <p className="text-[11px] text-[rgb(var(--fg-muted))]" data-testid="project-secrets-loading">Loading…</p>
  return (
    <section className="space-y-2" data-testid="project-secrets">
      <p className="text-[9px] text-[rgb(var(--fg-faint))] leading-relaxed">
        Secrets agents in this project asked for. Values are never shown; agents use them by name. Replace value… asks you
        for a new one in the same masked dialog. The old value works until you save.
      </p>
      {error && <p className="text-[11px] text-[rgb(var(--err))]" role="alert">{error}</p>}
      {!error && secrets.length === 0 && <p className="text-[11px] text-[rgb(var(--fg-muted))]">No secrets stored for this project.</p>}
      {secrets.map((s) => (
        <div key={s.name} data-testid="project-secret-row" className="flex items-center gap-2 rounded border border-[rgb(var(--border))] px-2 py-1.5">
          <div className="min-w-0 flex-1">
            <div className="font-mono text-[11px] text-[rgb(var(--fg))] truncate">{s.name}</div>
            <div className="text-[9px] text-[rgb(var(--fg-faint))] truncate">
              {sharedLabel(s.shared) ? `${sharedLabel(s.shared)} · ` : ''}{s.last4 ? `…${s.last4} · ` : ''}updated {new Date(s.updatedAt).toLocaleDateString()}{s.purpose ? ` · ${s.purpose}` : ''}
            </div>
          </div>
          <button
            type="button"
            onClick={() => void replace(s.name)}
            disabled={busy === s.name}
            className="flex-shrink-0 px-2 h-6 text-[10px] rounded border border-[rgb(var(--border))] text-[rgb(var(--fg))] hover:bg-[rgb(var(--bg-elev))] disabled:opacity-50"
          >
            Replace value…
          </button>
        </div>
      ))}
    </section>
  )
}
