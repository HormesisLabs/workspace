import { useEffect, useState } from 'react'
import type { Domain } from '../../../shared/types'
import { FEATURES } from '../../../shared/feature-flags'
import type { PlacementStatus, ProjectAccountPlacement } from '../../../shared/accounts'
import { TAB_COLORS, swatchForColorId } from '../../../shared/tabColors'
import type { HelperModel } from '../../../shared/agent-model'
import { toast, toastError } from '../../lib/toast'
import { ProjectSecretsTab } from './ProjectSecretsTab'

/**
 * Per-project Settings overlay. The right home for everything that
 * was previously stuffed into the right-click menu or DevTools.
 *
 *   - General: name, path, description, color, icon
 *   - Behavior: default pane kind, mute toasts, built-in subagents (366), workers in their own worktree (435 S8),
 *     workers spread across accounts (511 S4), sidebar pin order
 *   - Remote: default SSH host + tmux session (Enkidu pattern)
 *   - Secrets (443 r1): the project's stored secrets by name, and "Replace value…" (the founder's own rotate)
 *
 * Triggered from the project right-click menu → "Project settings…".
 * Closes on Esc / backdrop click. Each field commits to the DB on
 * blur or toggle; no global "Save" button.
 */

interface Props {
  domain: Domain
  onClose: () => void
}

type Tab = 'general' | 'behavior' | 'remote' | 'secrets'

export function ProjectSettingsOverlay({ domain, onClose }: Props) {
  const [tab, setTab] = useState<Tab>('general')

  // Form state, hydrated from `domain` and committed on blur.
  const [name, setName] = useState(domain.name)
  const [projectPath, setProjectPath] = useState(domain.projectPath ?? '')
  const [description, setDescription] = useState(domain.description ?? '')
  const [defaultPaneKind, setDefaultPaneKind] = useState<Domain['defaultPaneKind']>(
    domain.defaultPaneKind ?? null,
  )
  const [muteToasts, setMuteToasts] = useState(domain.muteToasts)
  const [defaultSshHost, setDefaultSshHost] = useState(domain.defaultSshHost ?? '')
  const [ntfyTopic, setNtfyTopic] = useState(domain.ntfyTopic ?? '')
  const [defaultTmuxSession, setDefaultTmuxSession] = useState(
    domain.defaultTmuxSession ?? '',
  )
  // 366: null until read; the hook refuses subagents unless this is true.
  const [subagentsAllowed, setSubagentsAllowed] = useState<boolean | null>(null)
  // 435 S8: null until read; on (`worktree`) by default for a git project.
  const [workVolume, setWorkVolume] = useState<'internal' | 'ssd' | null>(null)
  const [savingVolume, setSavingVolume] = useState(false)
  const [workerTrees, setWorkerTrees] = useState<'worktree' | 'shared' | null>(null)
  // T-65DHC7: this project's approvals helper model; `project` null = it follows the default in Settings.
  const [helperModel, setHelperModel] = useState<{ model: HelperModel; project: HelperModel | null } | null>(null)
  const [placement, setPlacement] = useState<PlacementStatus | null>(null)

  useEffect(() => {
    let live = true
    Promise.resolve()
      .then(() => window.workspace?.settings?.getSubagentsAllowed?.(domain.id))
      .then((r) => { if (live && r) setSubagentsAllowed(r.allowed) })
      .catch(() => undefined)
    Promise.resolve()
      .then(() => window.workspace?.settings?.getWorkerTreesMode?.(domain.id))
      .then((r) => { if (live && r) setWorkerTrees(r.mode) })
      .catch(() => undefined)
    Promise.resolve()
      .then(() => window.workspace?.settings?.getWorkVolume?.(domain.id))
      .then((r) => { if (live && r) setWorkVolume(r) })
      .catch(() => undefined)
    Promise.resolve()
      .then(() => window.workspace?.settings?.getApprovalHelperModel?.(domain.id))
      .then((r) => { if (live && r) setHelperModel(r) })
      .catch(() => undefined)
    Promise.resolve()
      .then(() => window.workspace?.accounts?.placement?.status(domain.id))
      .then((r) => { if (live && r) setPlacement(r) })
      .catch(() => undefined)
    return () => { live = false }
  }, [domain.id])

  async function changeWorkVolume(volume: 'internal' | 'ssd') {
    setSavingVolume(true)
    try {
      const saved = await window.workspace.settings.setWorkVolume(domain.id, volume)
      if (!saved) throw new Error('Work drive was not saved')
      setWorkVolume(saved)
    } catch (err) { toastError('Failed to save work drive', err) }
    finally { setSavingVolume(false) }
  }

  async function changeHelperModel(value: string) {
    const model = value === 'sonnet' || value === 'opus' ? value : null
    try { setHelperModel(await window.workspace.settings.setApprovalHelperModel(model, domain.id)) }
    catch (err) { toastError('Failed to save the approvals helper model', err) }
  }

  async function toggleWorkerTrees() {
    const prev = workerTrees
    const next = workerTrees === 'shared' ? 'worktree' : 'shared'
    setWorkerTrees(next)
    try {
      const r = await window.workspace.settings.setWorkerTreesMode(domain.id, next)
      setWorkerTrees(r?.mode ?? prev)
    } catch (err) {
      setWorkerTrees(prev)
      toastError('Failed to save', err)
    }
  }

  async function changePlacement(mode: ProjectAccountPlacement) {
    try {
      const r = await window.workspace.accounts.placement.setProject(domain.id, mode)
      setPlacement(r.status)
      if (!r.ok) toastError('Could not change where workers start', new Error(r.error ?? 'refused'))
    } catch (err) { toastError('Failed to save', err) }
  }

  async function toggleSubagents() {
    const next = !subagentsAllowed
    setSubagentsAllowed(next)
    try {
      const r = await window.workspace.settings.setSubagentsAllowed(domain.id, next)
      setSubagentsAllowed(r.allowed)
    } catch (err) {
      setSubagentsAllowed(!next)
      toastError('Failed to save', err)
    }
  }

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  async function commit(patch: Omit<Parameters<typeof window.workspace.updateDomain>[0], 'domainId'>) {
    try {
      await window.workspace.updateDomain({ domainId: domain.id, ...patch })
    } catch (err) {
      toastError('Failed to save', err)
    }
  }

  async function setColor(colorId: string | null) {
    try {
      await window.workspace.setDomainColor({ domainId: domain.id, colorId })
    } catch (err) {
      toastError('Set color failed', err)
    }
  }

  async function reDetectIcon() {
    try {
      const r = await window.workspace.detectDomainIcon({ domainId: domain.id })
      if (!r.ok) {
        toast({
          severity: 'warn',
          title: 'No icon found',
          detail: 'Looked in conventional paths but found nothing. Use "Choose…" to pick any image, or drop one at assets/icon.* / resources/icon.*.',
          ttlMs: 6000,
        })
      }
    } catch (err) {
      toastError('Icon detection failed', err)
    }
  }

  async function chooseIcon() {
    try {
      const path = await window.workspace.openImageDialog({
        title: `Choose an icon for ${domain.name}`,
        defaultPath: domain.projectPath ?? undefined,
      })
      if (!path) return
      const r = await window.workspace.setDomainIcon({ domainId: domain.id, path })
      if (!r.ok) {
        toast({
          severity: 'warn',
          title: 'Could not set icon',
          detail: r.error ?? 'Pick a PNG / SVG / JPG under 256KB.',
          ttlMs: 6000,
        })
      }
    } catch (err) {
      toastError('Set icon failed', err)
    }
  }

  async function pickFolder() {
    try {
      const next = await window.workspace.openDirectoryDialog({
        title: `Set folder for ${domain.name}`,
      })
      if (!next) return
      setProjectPath(next)
      await commit({ projectPath: next })
      void window.workspace.detectDomainIcon({ domainId: domain.id }).catch(() => undefined)
    } catch (err) {
      toastError('Set folder failed', err)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-[min(640px,92vw)] max-h-[85vh] flex flex-col bg-[rgb(var(--bg-panel))] border border-[rgb(var(--border-strong))] rounded-lg shadow-2xl overflow-hidden"
      >
        <header className="px-4 py-2.5 border-b border-[rgb(var(--border))] flex items-center justify-between">
          <div className="flex items-center gap-2 min-w-0">
            {domain.iconDataUrl ? (
              <img src={domain.iconDataUrl} alt="" className="w-5 h-5 rounded object-contain flex-shrink-0" />
            ) : domain.colorId ? (
              <span
                className="w-4 h-4 rounded-sm flex-shrink-0"
                style={{ backgroundColor: swatchForColorId(domain.colorId) }}
              />
            ) : null}
            <h2 className="text-xs font-semibold uppercase tracking-[0.2em] text-[rgb(var(--fg))] truncate">
              {domain.name} — settings
            </h2>
          </div>
          <button
            onClick={onClose}
            title="Close (Esc)"
            className="text-[10px] text-[rgb(var(--fg-faint))] hover:text-[rgb(var(--fg))] px-2 py-0.5 rounded border border-[rgb(var(--border))] font-mono"
          >
            Esc
          </button>
        </header>

        <nav className="flex items-center gap-0.5 px-2 py-1 border-b border-[rgb(var(--border))] flex-shrink-0">
          {(['general', 'behavior', 'remote', 'secrets'] as const).map((t) => (
            <button
              key={t}
              onClick={() => setTab(t)}
              className={`px-2 h-6 text-[10px] uppercase tracking-wider rounded transition-colors ${
                tab === t
                  ? 'bg-[rgb(var(--bg-elev))] text-[rgb(var(--fg))]'
                  : 'text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--fg))] hover:bg-[rgb(var(--bg-elev))]/50'
              }`}
            >
              {t}
            </button>
          ))}
        </nav>

        <div className="flex-1 min-h-0 overflow-y-auto px-4 py-3">
          {tab === 'general' && (
            <section className="space-y-3">
              <Field label="Name">
                <input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  onBlur={() => name.trim() && commit({ name: name.trim() })}
                  className="w-full bg-[rgb(var(--bg))] border border-[rgb(var(--border))] rounded px-2 py-1.5 text-xs text-[rgb(var(--fg))] focus:outline-none focus:border-[rgb(var(--accent))]/50"
                />
              </Field>
              <Field label="Folder" hint="Where this project lives on disk. The project icon scan + git status both use this.">
                <div className="flex gap-2">
                  <input
                    value={projectPath}
                    readOnly
                    className="flex-1 bg-[rgb(var(--bg))] border border-[rgb(var(--border))] rounded px-2 py-1.5 text-[11px] text-[rgb(var(--fg))] font-mono focus:outline-none"
                  />
                  <button
                    onClick={pickFolder}
                    className="text-[11px] px-2 rounded border border-[rgb(var(--border))] hover:bg-[rgb(var(--bg-elev))] text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--fg))]"
                  >
                    Pick…
                  </button>
                </div>
              </Field>
              <Field
                label="Description"
                hint="Free-form note shown on hover in the sidebar. Useful for the 'what is this codebase' refresher."
              >
                <textarea
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  onBlur={() => commit({ description: description.trim() || null })}
                  rows={3}
                  placeholder="(optional)"
                  className="w-full bg-[rgb(var(--bg))] border border-[rgb(var(--border))] rounded px-2 py-1.5 text-xs text-[rgb(var(--fg))] focus:outline-none focus:border-[rgb(var(--accent))]/50 resize-none"
                />
              </Field>
              <Field label="Color">
                <div className="flex items-center justify-between mb-1.5">
                  <span className="text-[9px] text-[rgb(var(--fg-faint))]">Pick one or clear.</span>
                  <button
                    onClick={() => void setColor(null)}
                    className="text-[9px] text-[rgb(var(--fg-faint))] hover:text-[rgb(var(--fg))]"
                  >
                    Clear
                  </button>
                </div>
                <div className="grid grid-cols-12 gap-1">
                  {TAB_COLORS.map((c) => {
                    const active = domain.colorId === c.id
                    return (
                      <button
                        key={c.id}
                        onClick={() => void setColor(c.id)}
                        title={c.name}
                        className={`w-6 h-6 rounded transition-transform hover:scale-110 ${
                          active ? 'ring-2 ring-[rgb(var(--accent))]' : ''
                        }`}
                        style={{ backgroundColor: c.swatch }}
                      />
                    )
                  })}
                </div>
              </Field>
              <Field label="Icon" hint="Pick any image with “Choose…”, or “Auto-detect” to scan conventional paths (assets/icon.* / resources/icon.* / public/favicon.* …).">
                <div className="flex items-center gap-2">
                  {domain.iconDataUrl ? (
                    <img src={domain.iconDataUrl} alt="" className="w-8 h-8 rounded object-contain border border-[rgb(var(--border))]" />
                  ) : (
                    <div className="w-8 h-8 rounded border border-dashed border-[rgb(var(--border))] flex items-center justify-center text-[9px] text-[rgb(var(--fg-faint))]">
                      none
                    </div>
                  )}
                  <button
                    onClick={() => void chooseIcon()}
                    className="text-[11px] px-3 py-1 rounded border border-[rgb(var(--accent))]/40 text-[rgb(var(--accent))] hover:bg-[rgb(var(--accent))]/10"
                  >
                    Choose…
                  </button>
                  <button
                    onClick={() => void reDetectIcon()}
                    disabled={!domain.projectPath}
                    className="text-[11px] px-3 py-1 rounded border border-[rgb(var(--border))] hover:bg-[rgb(var(--bg-elev))] text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--fg))] disabled:opacity-40"
                  >
                    Auto-detect
                  </button>
                </div>
              </Field>
            </section>
          )}

          {tab === 'behavior' && (
            <section className="space-y-3">
              <Field
                label="Default pane kind"
                hint="What the workspace's '+ New tab' button spawns by default in this project. Leave 'inherit' to use the global default."
              >
                <div className="grid grid-cols-5 gap-1">
                  {([
                    ['inherit', null],
                    ['shell', 'shell'],
                    ['claude', 'claude'],
                    ['codex', 'codex'],
                    ['ssh', 'ssh'],
                  ] as const).map(([label, value]) => {
                    const active = defaultPaneKind === value
                    return (
                      <button
                        key={label}
                        onClick={() => {
                          setDefaultPaneKind(value)
                          void commit({ defaultPaneKind: value })
                        }}
                        className={`px-2 py-1.5 text-[11px] rounded border transition-colors capitalize ${
                          active
                            ? 'border-[rgb(var(--accent))]/60 bg-[rgb(var(--accent))]/10 text-[rgb(var(--accent))]'
                            : 'border-[rgb(var(--border))] text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--fg))]'
                        }`}
                      >
                        {label}
                      </button>
                    )
                  })}
                </div>
              </Field>

              <Field
                label="Mute toasts from this project"
                hint="Drops toasts that come from this project's panes (Claude notifications, restore failures, etc.). Doesn't affect global system messages."
              >
                <button
                  onClick={() => {
                    const next = !muteToasts
                    setMuteToasts(next)
                    void commit({ muteToasts: next })
                  }}
                  className="inline-flex items-center gap-2 text-[11px]"
                >
                  <span
                    className={`relative inline-block w-8 h-4 rounded-full transition-colors ${
                      muteToasts
                        ? 'bg-[rgb(var(--accent))]'
                        : 'bg-[rgb(var(--bg-elev))] border border-[rgb(var(--border))]'
                    }`}
                  >
                    <span
                      className={`absolute top-0.5 left-0.5 w-3 h-3 rounded-full bg-[rgb(var(--bg))] transition-transform ${
                        muteToasts ? 'translate-x-4' : ''
                      }`}
                    />
                  </span>
                  <span className="text-[rgb(var(--fg-muted))]">{muteToasts ? 'Muted' : 'Unmuted'}</span>
                </button>
              </Field>

              <Field
                label="Built-in subagents"
                hint="Off: an agent in this project's panes that calls its CLI's built-in subagents (Agent/Task) is refused and told to open a visible pane instead, so all work stays on the map. On: hidden subagents are allowed in this project."
              >
                <button
                  onClick={() => void toggleSubagents()}
                  disabled={subagentsAllowed === null}
                  aria-pressed={subagentsAllowed === true}
                  className="inline-flex items-center gap-2 text-[11px] disabled:opacity-40"
                >
                  <span
                    className={`relative inline-block w-8 h-4 rounded-full transition-colors ${
                      subagentsAllowed
                        ? 'bg-[rgb(var(--accent))]'
                        : 'bg-[rgb(var(--bg-elev))] border border-[rgb(var(--border))]'
                    }`}
                  >
                    <span
                      className={`absolute top-0.5 left-0.5 w-3 h-3 rounded-full bg-[rgb(var(--bg))] transition-transform ${
                        subagentsAllowed ? 'translate-x-4' : ''
                      }`}
                    />
                  </span>
                  <span className="text-[rgb(var(--fg-muted))]">{subagentsAllowed ? 'Allowed' : 'Refused (visible panes only)'}</span>
                </button>
              </Field>

              <Field label="Approvals helper" hint="The model of this project's approvals helper, which settles routine approvals for its Fable and Codex panes. Applies to helpers started from now on. If Sonnet cannot run, Workspace starts the helper on Opus once and tells you.">
                <select aria-label="Approvals helper model" value={helperModel?.project ?? 'default'} disabled={helperModel === null}
                  className="text-[11px] bg-[rgb(var(--bg-elev))] border border-[rgb(var(--border))] rounded px-2 py-1"
                  onChange={(e) => void changeHelperModel(e.target.value)}>
                  <option value="default">Default ({helperModel?.model === 'opus' ? 'Opus' : 'Sonnet'})</option>
                  <option value="sonnet">Sonnet</option>
                  <option value="opus">Opus</option>
                </select>
              </Field>
              {/* B-8: the only other drive is the founder's own; a public build offers no drive choice. */}
              {FEATURES.founderTools && (
                <Field label="Work drive" hint="New worker trees and lane copies only. Existing work stays where it is. If the SSD is unavailable or nearly full, new work uses internal storage and shows a notice.">
                  <select aria-label="Work drive" value={workVolume ?? 'internal'} disabled={workVolume === null || savingVolume}
                    className="text-[11px] bg-[rgb(var(--bg-elev))] border border-[rgb(var(--border))] rounded px-2 py-1"
                    onChange={(e) => void changeWorkVolume(e.target.value as 'internal' | 'ssd')}>
                    <option value="internal">Internal drive</option>
                    <option value="ssd">HormesisSSD0 · external SSD</option>
                  </select>
                </Field>
              )}
              <Field
                label="Workers in their own worktree"
                hint="On: a worker an agent spawns in this git project gets its own git worktree and branch, and a separate agent reviews it before it is merged. Leads and the panes you open yourself stay in the shared checkout, and a worker that cannot get a worktree (the disk nearly full, git refusing) shares it and is told why. Off: workers share this project's checkout, as before."
              >
                <button
                  onClick={() => void toggleWorkerTrees()}
                  disabled={workerTrees === null}
                  aria-pressed={workerTrees === 'worktree'}
                  className="inline-flex items-center gap-2 text-[11px] disabled:opacity-40"
                >
                  <span
                    className={`relative inline-block w-8 h-4 rounded-full transition-colors ${
                      workerTrees === 'worktree'
                        ? 'bg-[rgb(var(--accent))]'
                        : 'bg-[rgb(var(--bg-elev))] border border-[rgb(var(--border))]'
                    }`}
                  >
                    <span
                      className={`absolute top-0.5 left-0.5 w-3 h-3 rounded-full bg-[rgb(var(--bg))] transition-transform ${
                        workerTrees === 'worktree' ? 'translate-x-4' : ''
                      }`}
                    />
                  </span>
                  <span className="text-[rgb(var(--fg-muted))]">{workerTrees === 'shared' ? 'Off (shared checkout)' : 'On (own worktree)'}</span>
                </button>
              </Field>
              {placement && (
                <Field
                  group
                  label="Spread workers across accounts"
                  hint={`Spread: a worker an agent starts in this project goes to the Claude account with the most room in its 5-hour window, then its week. Leads, resumed agents and the panes you open yourself stay where they are. As in Settings: Settings → Accounts decides (now ${placement.mode === 'spread' && placement.accepted ? 'spread' : 'not spread'}).`}
                >
                  <div className="grid grid-cols-3 gap-1" role="group" aria-label="Spread workers across accounts">
                    {([
                      ['As in Settings', 'inherit'],
                      ['Spread', 'spread'],
                      ['Don’t spread', 'default'],
                    ] as const).map(([label, value]) => {
                      const active = (placement.project ?? 'inherit') === value
                      const locked = value === 'spread' && !placement.accepted
                      return (
                        <button
                          key={value}
                          onClick={() => { if (!active) void changePlacement(value) }}
                          disabled={locked}
                          aria-pressed={active}
                          title={locked ? 'Accept the usage-terms notice in Settings → Accounts first' : undefined}
                          className={`px-2 py-1.5 text-[11px] rounded border transition-colors disabled:opacity-40 ${
                            active
                              ? 'border-[rgb(var(--accent))]/60 bg-[rgb(var(--accent))]/10 text-[rgb(var(--accent))]'
                              : 'border-[rgb(var(--border))] text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--fg))]'
                          }`}
                        >
                          {label}
                        </button>
                      )
                    })}
                  </div>
                </Field>
              )}
            </section>
          )}

          {tab === 'remote' && (
            <section className="space-y-3">
              <Field
                label="Default SSH host"
                hint='e.g. "user@host.example" or an ~/.ssh/config alias. When set, "+ New claude" spawns an SSH-attached pane.'
              >
                <input
                  value={defaultSshHost}
                  onChange={(e) => setDefaultSshHost(e.target.value)}
                  onBlur={() =>
                    commit({ defaultSshHost: defaultSshHost.trim() || null })
                  }
                  placeholder="user@host  or  ssh-alias"
                  className="w-full bg-[rgb(var(--bg))] border border-[rgb(var(--border))] rounded px-2 py-1.5 text-[11px] text-[rgb(var(--fg))] font-mono focus:outline-none focus:border-[rgb(var(--accent))]/50"
                />
              </Field>
              <Field
                label="Default tmux session"
                hint='Optional. Pair with an SSH host: "+ New claude" runs `ssh -t <host> "tmux attach -t <name> || tmux new -s <name>"` — claude lives in tmux on the remote, survives disconnects.'
              >
                <input
                  value={defaultTmuxSession}
                  onChange={(e) => setDefaultTmuxSession(e.target.value)}
                  onBlur={() =>
                    commit({ defaultTmuxSession: defaultTmuxSession.trim() || null })
                  }
                  placeholder="e.g. enkidu"
                  className="w-full bg-[rgb(var(--bg))] border border-[rgb(var(--border))] rounded px-2 py-1.5 text-[11px] text-[rgb(var(--fg))] font-mono focus:outline-none focus:border-[rgb(var(--accent))]/50"
                />
              </Field>
              {defaultSshHost && (
                <div className="text-[9px] text-[rgb(var(--fg-faint))] leading-relaxed bg-[rgb(var(--bg-elev))]/40 rounded p-2 font-mono">
                  Pane will spawn:
                  <br />
                  {defaultTmuxSession
                    ? `ssh -t ${defaultSshHost} 'tmux attach -t ${defaultTmuxSession} || tmux new -s ${defaultTmuxSession}'`
                    : `ssh ${defaultSshHost}`}
                </div>
              )}

              <Field
                label="ntfy topic"
                hint="Cross-machine notifications: agents call workspace.agents.notify → POSTs here. Subscribe elsewhere with `ntfy subscribe <topic>` or the ntfy app. Pick something unguessable."
              >
                <input
                  value={ntfyTopic}
                  onChange={(e) => setNtfyTopic(e.target.value)}
                  onBlur={() => {
                    const v = ntfyTopic.trim()
                    if (v !== (domain.ntfyTopic ?? '')) void commit({ ntfyTopic: v || null })
                  }}
                  placeholder="my-app-a8f3c2"
                  spellCheck={false}
                  className="w-full bg-[rgb(var(--bg))] border border-[rgb(var(--border))] rounded px-2 py-1.5 text-xs font-mono text-[rgb(var(--fg))] focus:outline-none focus:border-[rgb(var(--accent))]/50"
                />
              </Field>
            </section>
          )}

          {tab === 'secrets' && <ProjectSecretsTab projectId={domain.id} />}
        </div>
      </div>
    </div>
  )
}

function Field({
  label,
  hint,
  children,
  group,
}: {
  label: string
  hint?: string
  children: React.ReactNode
  /** 511 S4: a row of buttons, not one control: a <label> would name every button after itself and press the first on
   *  any click in the hint. */
  group?: boolean
}) {
  const Tag = group ? 'div' : 'label'
  return (
    <Tag className="block">
      <span className="text-[9px] uppercase tracking-[0.2em] text-[rgb(var(--fg-faint))]">
        {label}
      </span>
      <div className="mt-1">{children}</div>
      {hint && (
        <p className="text-[9px] text-[rgb(var(--fg-faint))] mt-1 leading-relaxed">{hint}</p>
      )}
    </Tag>
  )
}
