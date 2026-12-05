import { useEffect, useState } from 'react'
import type { SshHost } from '../../../shared/types'

/**
 * Modal to spawn an SSH pane — and manage a saved list of hosts.
 *
 * Top: your saved instances (one click → connect, optionally launching claude
 * inside tmux so the remote session survives disconnects + restarts). Bottom: a
 * form to connect ad-hoc and optionally save it. The toggles (tmux / run claude
 * / cwd) are compiled into the remote command, so the parent's spawn flow
 * (`createTerminal({ ssh })` + `tabs.add`) is unchanged.
 *
 * Esc closes. Uses your local ~/.ssh/config + keys.
 */

interface Props {
  defaultTarget?: string
  onSubmit: (params: { target: string; remoteCommand?: string }) => void
  onClose: () => void
}

type HostSpec = Pick<SshHost, 'target' | 'cwd' | 'tmux' | 'tmuxName' | 'runClaude'>

/** POSIX single-quote a value so spaces / metacharacters in a remote path or
 *  tmux name can't break or inject into the remote command. */
function sq(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`
}

/** Compile a host's options into the single remote command ssh runs. The cmd
 *  is sent verbatim to the remote shell ($SHELL -c), which expands $SHELL etc.
 *  Interpolated values (cwd, tmux name) are single-quoted. When tmux is on we
 *  guard with `if command -v tmux` so a box WITHOUT tmux still lands you in a
 *  usable shell instead of erroring (tmux-durable is the default toggle). */
export function buildRemoteCommand(spec: HostSpec): string | undefined {
  const cwd = spec.cwd?.trim()
  const inner = spec.runClaude ? 'claude' : ''
  const cd = cwd ? `cd ${sq(cwd)} && ` : ''
  if (spec.tmux) {
    const name = spec.tmuxName?.trim() || 'hw'
    const tmuxCmd = `tmux new -A -s ${sq(name)}${cwd ? ` -c ${sq(cwd)}` : ''}${inner ? ` ${inner}` : ''}`
    const fallback = `${cd}${inner || 'exec $SHELL -l'}`
    return `if command -v tmux >/dev/null 2>&1; then ${tmuxCmd}; else ${fallback}; fi`
  }
  if (inner) return `${cd}${inner}`
  if (cd) return `${cd}exec $SHELL -l`
  return undefined
}

export function SshConnectModal({ defaultTarget = '', onSubmit, onClose }: Props) {
  const [hosts, setHosts] = useState<SshHost[]>([])
  const [label, setLabel] = useState('')
  const [target, setTarget] = useState(defaultTarget)
  const [cwd, setCwd] = useState('')
  const [tmux, setTmux] = useState(true) // durable-by-default
  const [runClaude, setRunClaude] = useState(true)

  useEffect(() => {
    void window.workspace.sshHosts.list().then(setHosts).catch(() => undefined)
  }, [])

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [onClose])

  function connectSpec(spec: HostSpec) {
    const t = spec.target.trim()
    if (!t) return
    onSubmit({ target: t, remoteCommand: buildRemoteCommand(spec) })
  }

  function currentSpec(): HostSpec {
    return { target: target.trim(), cwd: cwd.trim() || undefined, tmux, runClaude }
  }

  function handleConnect() {
    if (!target.trim()) return
    connectSpec(currentSpec())
  }

  async function handleSave() {
    if (!target.trim()) return
    const lbl = label.trim() || target.trim()
    // Update an existing host (same label or same target) instead of piling up
    // duplicates on repeated Save clicks.
    const existing = hosts.find((h) => h.label === lbl || h.target === target.trim())
    await window.workspace.sshHosts
      .save({ id: existing?.id, host: { label: lbl, ...currentSpec() } })
      .then((h) =>
        setHosts((prev) =>
          [...prev.filter((x) => x.id !== h.id), h].sort((a, b) => a.label.localeCompare(b.label)),
        ),
      )
      .catch(() => undefined)
  }

  async function deleteHost(id: string) {
    await window.workspace.sshHosts.delete(id).catch(() => undefined)
    setHosts((prev) => prev.filter((h) => h.id !== id))
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="w-[min(460px,92vw)] flex flex-col bg-[rgb(var(--bg-panel))] border border-[rgb(var(--border-strong))] rounded-lg shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="px-4 py-2.5 border-b border-[rgb(var(--border))]">
          <h2 className="text-xs font-semibold text-[rgb(var(--fg))]">Connect via SSH</h2>
          <p className="text-[10px] text-[rgb(var(--fg-muted))] mt-0.5">
            Uses your local <code className="font-mono">~/.ssh/config</code> and keys.
          </p>
        </header>

        {hosts.length > 0 && (
          <div className="px-4 pt-3">
            <div className="text-[9px] uppercase tracking-[0.2em] text-[rgb(var(--fg-faint))] mb-1">
              Saved instances
            </div>
            <div className="space-y-0.5 max-h-[160px] overflow-y-auto">
              {hosts.map((h) => (
                <div key={h.id} className="group flex items-center gap-2">
                  <button
                    onClick={() => connectSpec(h)}
                    className="flex-1 min-w-0 text-left px-2 py-1 rounded hover:bg-[rgb(var(--bg-elev))] flex items-center gap-2"
                  >
                    <span className="text-cyan-300/80 text-[11px]">⌁</span>
                    <span className="truncate text-xs text-[rgb(var(--fg))]">{h.label}</span>
                    <span className="ml-auto flex-shrink-0 flex items-center gap-1 text-[9px] text-[rgb(var(--fg-faint))]">
                      {h.runClaude && <span title="launches claude">✦</span>}
                      {h.tmux && <span title="tmux-durable">⧉</span>}
                      <span className="font-mono truncate max-w-[120px]">{h.target}</span>
                    </span>
                  </button>
                  <button
                    onClick={() => void deleteHost(h.id)}
                    title="Forget"
                    className="flex-shrink-0 w-4 h-4 text-[rgb(var(--fg-faint))] hover:text-[rgb(var(--err))] opacity-0 group-hover:opacity-100"
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="px-4 py-3 space-y-2.5">
          <div className="flex gap-2">
            <label className="flex flex-col gap-1 flex-1">
              <span className="text-[9px] uppercase tracking-[0.2em] text-[rgb(var(--fg-faint))]">Host</span>
              <input
                autoFocus
                value={target}
                onChange={(e) => setTarget(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    handleConnect()
                  }
                }}
                placeholder="user@host  or  alias"
                className="bg-[rgb(var(--bg))] border border-[rgb(var(--border))] rounded px-2 py-1.5 text-xs text-[rgb(var(--fg))] font-mono focus:outline-none focus:border-[rgb(var(--accent))]/50"
              />
            </label>
            <label className="flex flex-col gap-1 w-[42%]">
              <span className="text-[9px] uppercase tracking-[0.2em] text-[rgb(var(--fg-faint))]">
                Label <span className="opacity-50">(to save)</span>
              </span>
              <input
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder="prod box"
                className="bg-[rgb(var(--bg))] border border-[rgb(var(--border))] rounded px-2 py-1.5 text-xs text-[rgb(var(--fg))] focus:outline-none focus:border-[rgb(var(--accent))]/50"
              />
            </label>
          </div>

          <label className="flex flex-col gap-1">
            <span className="text-[9px] uppercase tracking-[0.2em] text-[rgb(var(--fg-faint))]">
              Remote dir <span className="opacity-50">(optional)</span>
            </span>
            <input
              value={cwd}
              onChange={(e) => setCwd(e.target.value)}
              placeholder="/home/me/project"
              className="bg-[rgb(var(--bg))] border border-[rgb(var(--border))] rounded px-2 py-1.5 text-xs text-[rgb(var(--fg))] font-mono focus:outline-none focus:border-[rgb(var(--accent))]/50"
            />
          </label>

          <div className="flex items-center gap-4 pt-0.5">
            <label className="flex items-center gap-1.5 text-[11px] text-[rgb(var(--fg-muted))] cursor-pointer">
              <input type="checkbox" checked={tmux} onChange={(e) => setTmux(e.target.checked)} />
              tmux (survives disconnect)
            </label>
            <label className="flex items-center gap-1.5 text-[11px] text-[rgb(var(--fg-muted))] cursor-pointer">
              <input type="checkbox" checked={runClaude} onChange={(e) => setRunClaude(e.target.checked)} />
              run claude
            </label>
          </div>
          <div className="text-[9px] text-[rgb(var(--fg-faint))] font-mono truncate">
            ssh -t {target.trim() || 'host'}
            {tmux ? ' · tmux' : ''}
            {runClaude ? ' · claude' : ''}
            {cwd.trim() ? ` · ${cwd.trim()}` : ''}
          </div>
        </div>

        <footer className="px-4 py-2 border-t border-[rgb(var(--border))] flex items-center gap-2">
          <button
            onClick={() => void handleSave()}
            disabled={!target.trim()}
            className="text-[11px] text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--fg))] px-2 py-1 rounded disabled:opacity-40"
          >
            Save
          </button>
          <div className="ml-auto flex items-center gap-2">
            <button
              onClick={onClose}
              className="text-[11px] text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--fg))] px-2 py-1 rounded transition-colors"
            >
              Cancel
            </button>
            <button
              onClick={handleConnect}
              disabled={!target.trim()}
              className="text-[11px] px-3 py-1 rounded border border-[rgb(var(--accent))]/40 text-[rgb(var(--accent))] hover:bg-[rgb(var(--accent))]/10 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
            >
              Connect
            </button>
          </div>
        </footer>
      </div>
    </div>
  )
}
