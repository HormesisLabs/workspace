import { useCallback, useEffect, useMemo, useState, type CSSProperties } from 'react'
import { registerView, type ViewPaneProps } from './registry'
import { useDomainStore } from '../stores/domainStore'
import { swatchTripleForColorId } from '../../shared/tabColors'
import { KEYS_PAGE_TITLE, ORG_PROJECT, type OrgKeyView, type OrgKeysSnapshot, type OrgProjectKeyView, type OrgShare, type OrgShareView, type OrgUsageLine } from '../../shared/secrets'
import './org.css'
import { FounderMessages } from './FounderMessages'

/**
 * 439: the Org page (sidebar's top row, D3). Slice 1 is its Keys tab: the organisation's shared keys, which projects
 * use them (an allowed project solid, a pending ask dashed, a declined one struck), and the project keys that could be
 * shared. Every action is renderer IPC to main (window.workspace.org.*), which accepts only the app's top frame; the
 * page never holds a value: a rotation opens the same masked dialog as a project key.
 * 439 s2: leads may share a key themselves (workspace.secrets.share). Each share shows under "Shared by agents" with
 * Undo, and a key marked "Founder only" cannot be shared by an agent.
 */

type Snapshot = OrgKeysSnapshot & { orgName: string }
type Panel = { kind: 'share' | 'usage' | 'revoke'; name: string } | { kind: 'promote'; projectId: string; name: string } | null

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'never')

function ProjectChip({ projectId, state, title }: { projectId: string; state?: 'allowed' | 'denied' | 'pending' | 'shared'; title?: string }) {
  const domain = useDomainStore((s) => s.getDomain(projectId))
  const rgb = swatchTripleForColorId(domain?.colorId ?? undefined)
  const style = rgb ? ({ '--org-chip': rgb } as CSSProperties) : undefined
  const label = domain?.name ?? 'Removed project'
  return (
    <span className="org-chip" data-state={state ?? 'shared'} style={style} title={title ?? label}>
      <span className="org-chip-dot" aria-hidden />
      {label}
    </span>
  )
}

/** 439 s2: the human's "Founder only" switch on a key row (agents cannot share such a key). */
function FounderOnly({ on, onChange }: { on: boolean; onChange: (on: boolean) => void }) {
  return (
    <label className="org-check" title="Only you can share this key; agents cannot.">
      <input type="checkbox" checked={on} onChange={(e) => onChange(e.target.checked)} />
      Founder only
    </label>
  )
}

const STATE_WORDS: Record<'allowed' | 'denied' | 'pending', string> = { allowed: 'allowed', pending: 'asked, waiting for you', denied: 'declined' }

/** Who a key reaches: all projects, or a checked list. The source project of a promote is always included. */
function SharePicker({ initial, lockedProject, onSave, onCancel, saveLabel }: {
  initial: OrgShare
  lockedProject?: string
  onSave: (share: OrgShare) => void
  onCancel: () => void
  saveLabel: string
}) {
  const domains = useDomainStore((s) => s.domains)
  const [all, setAll] = useState(initial === 'all')
  const [picked, setPicked] = useState<Set<string>>(() => new Set([...(initial === 'all' ? [] : initial.projects), ...(lockedProject ? [lockedProject] : [])]))
  const toggle = (id: string) => setPicked((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n })
  return (
    <div className="org-panel" role="group" aria-label="Share with">
      <label className="org-check">
        <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />
        All projects (each one still asks you the first time)
      </label>
      {!all && (
        <ul className="org-pick-list">
          {domains.map((d) => (
            <li key={d.id}>
              <label className="org-check">
                <input type="checkbox" checked={picked.has(d.id)} disabled={d.id === lockedProject} onChange={() => toggle(d.id)} />
                <ProjectChip projectId={d.id} />
              </label>
            </li>
          ))}
        </ul>
      )}
      <div className="org-panel-actions">
        <button type="button" className="org-btn" onClick={onCancel}>Cancel</button>
        <button type="button" className="org-btn org-btn-primary" onClick={() => onSave(all ? 'all' : { projects: [...picked] })}>{saveLabel}</button>
      </div>
    </div>
  )
}

function UsagePanel({ name }: { name: string }) {
  const [lines, setLines] = useState<OrgUsageLine[] | null>(null)
  useEffect(() => {
    let live = true
    void window.workspace.org.usage({ name }).then((r) => { if (live) setLines(r.ok ? r.lines : []) }).catch(() => { if (live) setLines([]) })
    return () => { live = false }
  }, [name])
  if (!lines) return <div className="org-panel org-muted">Loading…</div>
  if (!lines.length) return <div className="org-panel org-muted">Nothing recorded yet.</div>
  return (
    <div className="org-panel">
      <ul className="org-usage">
        {lines.map((l, i) => (
          <li key={`${l.at}-${i}`}>
            <span className="org-usage-at">{when(l.at)}</span>
            {l.projectId === ORG_PROJECT ? <span className="org-muted">the key</span> : <ProjectChip projectId={l.projectId} />}
            <span className="org-usage-event">{l.event}</span>
            {l.agent && <span className="org-usage-agent">{l.agent}</span>}
            {l.detail && <span className="org-usage-detail" title={l.detail}>{l.detail}</span>}
          </li>
        ))}
      </ul>
    </div>
  )
}

function KeyRow({ k, panel, setPanel, act }: { k: OrgKeyView; panel: Panel; setPanel: (p: Panel) => void; act: (run: () => Promise<{ ok: boolean; error?: string }>) => void }) {
  const open = panel && panel.kind !== 'promote' && panel.name === k.name ? panel.kind : null
  const asked = new Set(k.grants.map((g) => g.projectId))
  const waiting = k.share === 'all' ? [] : k.share.projects.filter((p) => !asked.has(p))
  return (
    <li className="org-row" data-open={open ?? undefined}>
      <div className="org-row-main">
        <div className="org-row-title">
          <code className="org-key-name">{k.name}</code>
          <span className="org-last4" title="The last 4 characters (only you see them)">•••• {k.last4}</span>
        </div>
        {k.purpose && <p className="org-purpose">{k.purpose}</p>}
        <div className="org-chips" aria-label="Used by">
          {k.grants.map((g) => <ProjectChip key={g.projectId} projectId={g.projectId} state={g.state} title={`${g.sharedBy && g.state === 'allowed' ? `shared by ${g.sharedBy}` : STATE_WORDS[g.state]} · last used ${when(g.lastUsedAt)}`} />)}
          {waiting.map((p) => <ProjectChip key={p} projectId={p} title="Shared, not asked for yet" />)}
          {k.share === 'all' && <span className="org-chip" data-state="all">All projects</span>}
        </div>
        <p className="org-meta">Last used {when(k.lastUsedAt)} · {k.rotatedAt ? `rotated ${when(k.rotatedAt)}` : 'never rotated'}</p>
      </div>
      <div className="org-row-actions">
        <button type="button" className="org-btn" aria-expanded={open === 'share'} onClick={() => setPanel(open === 'share' ? null : { kind: 'share', name: k.name })}>Share with…</button>
        <button type="button" className="org-btn" onClick={() => act(() => window.workspace.org.rotate({ name: k.name }))}>Rotate…</button>
        <button type="button" className="org-btn" aria-expanded={open === 'usage'} onClick={() => setPanel(open === 'usage' ? null : { kind: 'usage', name: k.name })}>Usage</button>
        <button type="button" className="org-btn org-btn-danger" aria-expanded={open === 'revoke'} onClick={() => setPanel(open === 'revoke' ? null : { kind: 'revoke', name: k.name })}>Revoke</button>
        <FounderOnly on={!!k.founderOnly} onChange={(on) => act(() => window.workspace.org.founderOnly({ projectId: ORG_PROJECT, name: k.name, on }))} />
      </div>
      {open === 'share' && (
        <SharePicker initial={k.share} saveLabel="Save" onCancel={() => setPanel(null)}
          onSave={(share) => act(() => window.workspace.org.share({ name: k.name, share }))} />
      )}
      {open === 'usage' && <UsagePanel name={k.name} />}
      {open === 'revoke' && (
        <div className="org-panel" role="alertdialog" aria-label={`Revoke ${k.name}`}>
          <p className="org-warn">Revoke {k.name} for every project? Agents can no longer use it, and the value is deleted from this Mac.</p>
          <div className="org-panel-actions">
            <button type="button" className="org-btn" onClick={() => setPanel(null)}>Keep it</button>
            <button type="button" className="org-btn org-btn-danger" onClick={() => act(() => window.workspace.org.revoke({ name: k.name }))}>Revoke for all projects</button>
          </div>
        </div>
      )}
    </li>
  )
}

function ProjectKeyRow({ k, panel, setPanel, act }: { k: OrgProjectKeyView; panel: Panel; setPanel: (p: Panel) => void; act: (run: () => Promise<{ ok: boolean; error?: string }>) => void }) {
  const open = panel?.kind === 'promote' && panel.projectId === k.projectId && panel.name === k.name
  return (
    <li className="org-row" data-open={open ? 'promote' : undefined}>
      <div className="org-row-main">
        <div className="org-row-title">
          <code className="org-key-name">{k.name}</code>
          <ProjectChip projectId={k.projectId} />
        </div>
        {k.purpose && <p className="org-purpose">{k.purpose}</p>}
        <p className="org-meta">Last used {when(k.lastUsedAt)}{k.blocked ? ` · ${k.blocked}` : ''}</p>
      </div>
      <div className="org-row-actions">
        <button type="button" className="org-btn" disabled={!!k.blocked} title={k.blocked} aria-expanded={open}
          onClick={() => setPanel(open ? null : { kind: 'promote', projectId: k.projectId, name: k.name })}>Share with other projects</button>
        <FounderOnly on={!!k.founderOnly} onChange={(on) => act(() => window.workspace.org.founderOnly({ projectId: k.projectId, name: k.name, on }))} />
      </div>
      {open && (
        <SharePicker initial={{ projects: [] }} lockedProject={k.projectId} saveLabel="Share" onCancel={() => setPanel(null)}
          onSave={(share) => act(() => window.workspace.org.promote({ projectId: k.projectId, name: k.name, share }))} />
      )}
    </li>
  )
}

/** 439 s2: one share a lead made: "the agent shared ELEVENLABS_API_KEY with BirdBite", and Undo while it can run. */
function ShareRow({ x, act }: { x: OrgShareView; act: (run: () => Promise<{ ok: boolean; error?: string }>) => void }) {
  return (
    <li className="org-row" data-undone={x.undoneAt ? true : undefined}>
      <div className="org-row-main">
        <div className="org-row-title">
          <span className="org-usage-agent">{x.by}</span> shared <code className="org-key-name">{x.name}</code> with
          {x.toProjects.map((p) => <ProjectChip key={p} projectId={p} />)}
        </div>
        <p className="org-meta">From <ProjectChip projectId={x.projectId} /> · {when(x.at)}{x.undoneAt ? ` · undone ${when(x.undoneAt)}` : ''}</p>
      </div>
      {!x.undoneAt && (
        <div className="org-row-actions">
          <button type="button" className="org-btn" disabled={!!x.undoBlocked} title={x.undoBlocked} onClick={() => act(() => window.workspace.org.undoShare({ id: x.id }))}>Undo</button>
        </div>
      )}
    </li>
  )
}

export function OrgView({ visible }: ViewPaneProps) {
  const [tab, setTab] = useState<'keys' | 'messages'>('keys')
  const [snap, setSnap] = useState<Snapshot | null>(null)
  const [error, setError] = useState<string>()
  const [panel, setPanel] = useState<Panel>(null)

  const load = useCallback(async () => {
    try {
      const r = await window.workspace.org.keys()
      if (r.ok) { setSnap(r); setError(undefined) } else setError(r.error)
    } catch { setError('Could not load the shared keys.') }
  }, [])

  useEffect(() => {
    if (!visible) return
    void load()
    const t = setInterval(() => void load(), 15_000)
    return () => clearInterval(t)
  }, [visible, load])

  const act = useCallback((run: () => Promise<{ ok: boolean; error?: string }>) => {
    void run().then((r) => {
      if (!r.ok) { setError(r.error ?? 'That did not work.'); return }
      setPanel(null)
      void load()
    }).catch(() => setError('That did not work.'))
  }, [load])

  const projectKeys = useMemo(() => [...(snap?.projectKeys ?? [])].sort((a, b) => a.name.localeCompare(b.name)), [snap])

  return (
    <div className="org-view">
      <header className="org-head">
        <h1 className="org-title">{snap?.orgName ?? 'Organisation'}</h1>
        <div className="org-tabs" role="tablist">
          <button type="button" role="tab" aria-selected={tab === 'keys'} className="org-tab" onClick={() => setTab('keys')}>Keys</button>
          <button type="button" role="tab" aria-selected={tab === 'messages'} className="org-tab" onClick={() => setTab('messages')}>Messages</button>
        </div>
      </header>
      {tab === 'messages' ? <FounderMessages visible={visible} /> : <>
      {snap?.locked && <p className="org-warn" role="alert">The secret store is locked: {snap.locked}</p>}
      {error && <p className="org-warn" role="alert">{error}</p>}
      <section className="org-section" aria-labelledby="org-shared-h">
        <h2 id="org-shared-h" className="org-section-title">Shared keys</h2>
        {snap && !snap.keys.length && (
          <p className="org-muted">No shared keys yet. Share a project key below; each project&apos;s first use still asks you.</p>
        )}
        <ul className="org-list">
          {snap?.keys.map((k) => <KeyRow key={k.name} k={k} panel={panel} setPanel={setPanel} act={act} />)}
        </ul>
      </section>
      {!!snap?.shares?.length && (
        <section className="org-section" aria-labelledby="org-shares-h">
          <h2 id="org-shares-h" className="org-section-title">Shared by agents</h2>
          <ul className="org-list">
            {snap.shares.map((x) => <ShareRow key={x.id} x={x} act={act} />)}
          </ul>
        </section>
      )}
      <section className="org-section" aria-labelledby="org-project-h">
        <h2 id="org-project-h" className="org-section-title">Project keys</h2>
        {snap && !projectKeys.length && <p className="org-muted">No project keys.</p>}
        <ul className="org-list">
          {projectKeys.map((k) => <ProjectKeyRow key={`${k.projectId}:${k.name}`} k={k} panel={panel} setPanel={setPanel} act={act} />)}
        </ul>
      </section>
      </>}
    </div>
  )
}

registerView({ kind: 'org', displayName: KEYS_PAGE_TITLE, component: OrgView, initialState: () => ({}) })
