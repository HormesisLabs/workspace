import type { GraphRunView } from './graph-model'
import { useCallback, useEffect, useState } from 'react'
import { registerView, type ViewPaneProps } from './registry'
import { useTerminalStore } from '../stores/terminalStore'
import type { ContextSnapshot, MemoryCatalog, MemoryProposal, MemoryRecord, MemoryRequest } from '../../shared/memory'

const field = 'w-full min-w-0 rounded border border-[rgb(var(--border))] bg-[rgb(var(--bg))] p-2 text-sm'
const button = 'px-3 py-1.5 rounded border border-[rgb(var(--border))] text-xs hover:bg-[rgb(var(--bg-elev))] disabled:opacity-40'
const initial = { title: '', content: '', kind: 'fact', sources: '', tags: '', reason: '', expires: '' }
export function MemoryView({ tabId, visible }: ViewPaneProps) {
  const projectId = useTerminalStore(s => s.tabs[tabId]?.domainId ?? null)
  const [data, setData] = useState<MemoryCatalog>({ spaces: [], records: [], proposals: [], roles: [] })
  const [spaceId, setSpaceId] = useState('')
  const [section, setSection] = useState<'records' | 'proposals' | 'roles'>('records')
  const [query, setQuery] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [spaceName, setSpaceName] = useState('')
  const [editing, setEditing] = useState<MemoryRecord | null>(null)
  const [formOpen, setFormOpen] = useState(false)
  const [draft, setDraft] = useState(initial)
  const [reviewNote, setReviewNote] = useState('')
  const [selectedProposal, setSelectedProposal] = useState<MemoryProposal | null>(null)
  const [roleName, setRoleName] = useState('')
  const [instructions, setInstructions] = useState('')
  const [essentialIds, setEssentialIds] = useState<string[]>([])
  const [roleId, setRoleId] = useState('')
  const [task, setTask] = useState('')
  const [context, setContext] = useState<ContextSnapshot | null>(null)
  const load = useCallback(async () => {
    const value: MemoryCatalog = await window.workspace.memory.request({ action: 'list' })
    setData(value)
  }, [])
  useEffect(() => {
    if (!visible) return
    let disposed = false, timer: ReturnType<typeof setTimeout>
    const poll = async () => {
      try { const value = await window.workspace.memory.request({ action: 'list' }); if (!disposed) setData(value) }
      catch (e) { if (!disposed) setError(String(e)) }
      if (!disposed) timer = setTimeout(poll, 5000)
    }
    void poll()
    return () => { disposed = true; clearTimeout(timer) }
  }, [visible])
  useEffect(() => {
    if (!spaceId && data.spaces.length) setSpaceId((data.spaces.find(s => s.projectId === projectId) ?? data.spaces[0]).id)
  }, [spaceId, data.spaces, projectId])
  const perform = async (request: MemoryRequest) => {
    setBusy(true); setError(''); setNotice('')
    try { const result = await window.workspace.memory.request(request); await load(); return result }
    catch (e) { setError(String(e)); return null }
    finally { setBusy(false) }
  }
  const openRun = async (runId: string) => {
    setError('')
    try {
      const result = await window.workspace.graph.status({ runId })
      const run = result.runs as unknown as GraphRunView | null
      if (!run || run.runId !== runId) throw new Error('Run is unavailable')
      const tab = await window.workspace.tabs.createViewPane({ viewKind: 'agent-graph', domainId: run.domainId ?? null, cwd: run.root, title: run.graph, initialState: { runId } })
      window.dispatchEvent(new CustomEvent('workspace-navigate', { detail: { domainId: run.domainId, tabId: tab.id } }))
    } catch (e) { setError(String(e)) }
  }
  const records = data.records.filter(r => r.spaceId === spaceId)
  const proposals = data.proposals.filter(p => p.spaceId === spaceId && p.status === 'pending')
  const edit = (record: MemoryRecord) => {
    const r = record.revisions.at(-1)!
    setEditing(record); setFormOpen(true)
    setDraft({ title: r.title, content: r.content, kind: r.kind, sources: r.sources.join('\n'), tags: r.tags.join(', '), reason: '', expires: r.expiresAt ? new Date(r.expiresAt).toISOString().slice(0, 10) : '' })
  }
  const propose = async (archived = false) => {
    const result = await perform({ action: 'propose', params: { spaceId, recordId: editing?.id, baseVersion: editing?.revisions.at(-1)?.version ?? 0, ...draft, sources: draft.sources.split('\n').map(s => s.trim()).filter(Boolean), tags: draft.tags.split(',').map(s => s.trim()).filter(Boolean), author: 'workspace-user', archived, ...(draft.expires ? { expiresAt: Date.parse(draft.expires) } : {}) } })
    if (result) { setFormOpen(false); setEditing(null); setDraft(initial); setNotice('Proposal saved. A separate reviewer must check its sources before accepting it.'); setSection('proposals') }
  }
  return <div className="h-full overflow-auto p-4 space-y-4" style={{ scrollbarGutter: 'stable' }}>
    <header><h1 className="text-lg font-medium">Memory</h1><p className="text-xs text-[rgb(var(--fg-muted))] mt-1">Sourced knowledge, reviewed changes, and starting context for fresh workers.</p></header>
    {error && <p role="alert" className="text-sm text-red-400 break-words">{error}</p>}
    {notice && <p role="status" className="text-sm text-[rgb(var(--accent))]">{notice}</p>}
    <div className="flex flex-wrap gap-3 items-center">
      <select aria-label="Memory space" className={`${field} max-w-sm`} value={spaceId} onChange={e => { setSpaceId(e.target.value); setEditing(null); setFormOpen(false); setSelectedProposal(null); setEssentialIds([]); setContext(null) }}>
        <option value="">Choose a memory space</option>{data.spaces.map(s => <option key={s.id} value={s.id}>{s.name}{s.projectId === projectId && projectId ? ' · This project' : ''}</option>)}
      </select>
      <details><summary className="text-xs cursor-pointer">New space</summary><form className="flex gap-2 mt-2" onSubmit={async e => { e.preventDefault(); const result = await perform({ action: 'createSpace', params: { name: spaceName, projectId } }); if (result) { setSpaceId(result.id); setSpaceName('') } }}><input aria-label="Space name" className={field} value={spaceName} onChange={e => setSpaceName(e.target.value)} placeholder="Business, project, or topic" required /><button className={button} disabled={busy}>Create</button></form></details>
    </div>
    {!data.spaces.length && <p className="text-sm text-[rgb(var(--fg-muted))] py-6">Create a space for knowledge you want future agents to retain. Nothing from existing conversations is imported automatically.</p>}
    {spaceId && <>
      <nav aria-label="Memory sections" className="flex gap-4 border-b border-[rgb(var(--border))] text-sm">{(['records', 'proposals', 'roles'] as const).map(s => <button key={s} aria-pressed={section === s} className={`pb-2 border-b-2 ${section === s ? 'border-[rgb(var(--accent))]' : 'border-transparent text-[rgb(var(--fg-muted))]'}`} onClick={() => setSection(s)}>{s === 'records' ? 'Records' : s === 'proposals' ? `Proposals · ${proposals.length}` : 'Roles & context'}</button>)}</nav>
      {section === 'records' && <>
        <div className="flex gap-2"><input aria-label="Search memories" className={field} placeholder="Search this space…" value={query} onChange={e => setQuery(e.target.value)} /><button className={`${button} shrink-0`} onClick={() => { setEditing(null); setDraft(initial); setFormOpen(true) }}>Propose memory</button></div>
        {formOpen && <form className="space-y-3 border border-[rgb(var(--border))] rounded p-3" onSubmit={e => { e.preventDefault(); void propose() }}>
          <h2 className="text-sm font-medium">{editing ? 'Propose a new revision' : 'Propose memory'}</h2>
          <input aria-label="Memory title" className={field} value={draft.title} onChange={e => setDraft({ ...draft, title: e.target.value })} placeholder="Title" required />
          <select aria-label="Memory kind" className={field} value={draft.kind} onChange={e => setDraft({ ...draft, kind: e.target.value })}>{['fact', 'decision', 'procedure', 'preference', 'lesson', 'hypothesis'].map(k => <option key={k}>{k}</option>)}</select>
          <textarea aria-label="Memory content" className={field} rows={5} value={draft.content} onChange={e => setDraft({ ...draft, content: e.target.value })} placeholder="Knowledge to preserve; keep uncertainty explicit" required />
          <textarea aria-label="Memory sources" className={field} rows={2} value={draft.sources} onChange={e => setDraft({ ...draft, sources: e.target.value })} placeholder="Sources: URLs, file/commit references, run IDs — one per line" required />
          <input aria-label="Memory tags" className={field} value={draft.tags} onChange={e => setDraft({ ...draft, tags: e.target.value })} placeholder="Tags, separated by commas" />
          <label className="block text-xs">Review by (optional)<input aria-label="Review by" type="date" className={field} value={draft.expires} onChange={e => setDraft({ ...draft, expires: e.target.value })} /></label>
          <input aria-label="Change reason" className={field} value={draft.reason} onChange={e => setDraft({ ...draft, reason: e.target.value })} placeholder="Why should this knowledge be added or changed?" required />
          <div className="flex gap-2"><button className={button} disabled={busy}>Submit proposal</button>{editing && <button type="button" className={button} disabled={busy} onClick={() => void propose(true)}>Propose archival</button>}<button type="button" className={button} onClick={() => setFormOpen(false)}>Cancel</button></div>
        </form>}
        {records.filter(r => JSON.stringify(r.revisions.at(-1)).toLowerCase().includes(query.toLowerCase())).map(record => { const r = record.revisions.at(-1)!; return <article key={record.id} className="border border-[rgb(var(--border))] rounded p-3 space-y-2 text-sm">
          <div className="flex justify-between gap-2"><h2 className="font-medium break-words">{r.title}</h2><button className={`${button} shrink-0`} onClick={() => edit(record)}>Propose change</button></div>
          <p className="text-xs text-[rgb(var(--fg-muted))]">{r.kind} · v{r.version} · {r.archived ? 'Archived' : r.expiresAt && r.expiresAt <= Date.now() ? 'Needs freshness review' : 'Reviewed'} · {new Date(r.at).toLocaleDateString()}</p>
          <p className="whitespace-pre-wrap break-words">{r.content}</p><details><summary className="text-xs cursor-pointer">Sources & revision history</summary><div className="space-y-3 mt-2">{record.revisions.slice().reverse().map(rev => <div key={rev.version} className="text-xs break-words"><p>v{rev.version} · {rev.reviewedBy} · {rev.reviewNote}{rev.archived ? ' · Archived' : ''}</p><p className="whitespace-pre-wrap">{rev.content}</p>{rev.sources.map(source => <p key={source}>{source}</p>)}</div>)}</div></details>
        </article> })}
        {!records.length && !formOpen && <p className="text-sm text-[rgb(var(--fg-muted))] py-4">No accepted records yet. Propose a sourced memory, then have a separate reviewer check it.</p>}
      </>}
      {section === 'proposals' && <>
        {!proposals.length && <p className="text-sm text-[rgb(var(--fg-muted))] py-4">No pending proposals.</p>}
        {proposals.map(p => <article key={p.id} className="border border-[rgb(var(--border))] rounded p-3 text-sm space-y-2"><h2 className="font-medium">{p.change.title}{p.change.archived ? ' · Archive' : ''}</h2><p className="text-xs text-[rgb(var(--fg-muted))]">By {p.author} · Based on v{p.baseVersion} · {p.reason}</p><p className="whitespace-pre-wrap break-words">{p.change.content}</p>{p.origin && <button className="text-xs underline" onClick={() => void openRun(p.origin!.runId)}>Source run · {p.origin.nodeId} · {p.origin.attemptId}</button>}{p.change.sources.map(source => <p className="text-xs break-words" key={source}>{source}</p>)}<button className={button} onClick={() => { setSelectedProposal(p); setReviewNote('') }}>Review proposal</button></article>)}
        {selectedProposal && <form className="border border-[rgb(var(--border))] rounded p-3 space-y-2" onSubmit={e => e.preventDefault()}><h3 className="text-sm">Review: {selectedProposal.change.title}</h3><p className="text-xs text-[rgb(var(--fg-muted))]">Check the sources and compare existing records. Review does not automatically verify source contents.</p><textarea aria-label="Review evidence" className={field} value={reviewNote} onChange={e => setReviewNote(e.target.value)} placeholder="What evidence did you check?" />{selectedProposal.author === 'workspace-user' ? <p className="text-xs">This is your proposal. Ask a separate agent to review it through workspace.memory.</p> : <div className="flex gap-2">{(['accept', 'reject'] as const).map(decision => <button key={decision} className={button} disabled={busy || !reviewNote.trim()} onClick={async () => { const result = await perform({ action: 'review', params: { proposalId: selectedProposal.id, reviewer: 'workspace-user', note: reviewNote, decision } }); if (result) setSelectedProposal(null) }}>{decision === 'accept' ? 'Accept revision' : 'Reject proposal'}</button>)}</div>}</form>}
      </>}
      {section === 'roles' && <div className="space-y-4">
        <p className="text-xs text-[rgb(var(--fg-muted))]">Roles select memory spaces and essential records. Briefs use keyword matching; they do not invent summaries. Shared spaces and role updates are also available through MCP.</p>
        <form className="space-y-2" onSubmit={async e => { e.preventDefault(); const role = await perform({ action: 'saveRole', params: { name: roleName, instructions, spaceIds: [spaceId], essentialIds, baseVersion: 0 } }); if (role) { setRoleId(role.id); setRoleName(''); setInstructions(''); setEssentialIds([]) } }}>
          <input aria-label="Role name" className={field} value={roleName} onChange={e => setRoleName(e.target.value)} placeholder="Role name, e.g. researcher, support specialist" required /><textarea aria-label="Role instructions" className={field} value={instructions} onChange={e => setInstructions(e.target.value)} placeholder="Stable instructions for workers using this role" required />
          <fieldset className="text-xs space-y-1"><legend>Essential records (always included)</legend>{records.filter(r => !r.revisions.at(-1)!.archived).map(r => <label key={r.id} className="flex gap-2"><input type="checkbox" checked={essentialIds.includes(r.id)} onChange={e => setEssentialIds(v => e.target.checked ? [...v, r.id] : v.filter(id => id !== r.id))} />{r.revisions.at(-1)!.title}</label>)}</fieldset>
          <button className={button} disabled={busy}>Create role</button>
        </form>
        <form className="border-t border-[rgb(var(--border))] pt-3 space-y-2" onSubmit={async e => { e.preventDefault(); const result = await perform({ action: 'prepareContext', params: { roleId, task } }); if (result) setContext(result) }}>
          <select aria-label="Context role" className={field} value={roleId} onChange={e => setRoleId(e.target.value)}><option value="">Choose a role</option>{data.roles.filter(r => !r.lifecycle || r.lifecycle === 'active').map(r => <option key={r.id} value={r.id}>{r.name} · v{r.version}</option>)}</select><textarea aria-label="Context assignment" className={field} value={task} onChange={e => setTask(e.target.value)} placeholder="Assignment to prepare context for" required /><button className={button} disabled={busy || !roleId}>Prepare context</button>
        </form>
        {roleId && <p className="text-xs break-all">Graph node binding: <code>"contextRole": "{roleId}"</code></p>}
        {context && <article className="space-y-2 text-sm"><h2 className="font-medium">Saved starting context</h2><p className="text-xs break-all">{context.id} · {context.records.length} records · {context.text.length} characters</p><pre className="whitespace-pre-wrap break-words text-xs">{context.text}</pre><details><summary>Omitted records · {context.omitted.length}</summary>{context.omitted.map(r => <p className="text-xs break-all" key={r.id}>{r.id}: {r.reason}</p>)}</details></article>}
      </div>}
    </>}
  </div>
}
registerView({ kind: 'memory', displayName: 'Memory', component: MemoryView, initialState: () => ({}) })
