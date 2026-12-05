import { crossedThresholds, parseSourceManifest, SOURCE_LIMITS, WIDGET_VIEWERS, type SourceApproval, type SourceManifest, type SourceRun, type SourceView, type WidgetAnchor, type WidgetRecord, type WidgetThreshold } from '../../../shared/widgets'
import { approvalHash, type RunResult } from './runner'

/**
 * Map widgets — service (lane 2: MCP + script sources + approval flow).
 *
 * Widgets are records (userData) pointing at surfaces; sources are FILES in the
 * project (`.hormesis/widgets/<name>.json` + script), found by scanning, so they
 * are diffable and reviewable like any code. A source runs only while at least
 * one widget is bound to it, only on its interval, and only when the human has
 * approved the exact hash of (interpreter, script name + bytes, env names,
 * output). A changed hash stops it and asks again. Every run is logged; three
 * failures in a row, a stale source, or a crossed threshold become notices.
 * All I/O through ports — the whole flow runs in a test.
 */

/** `answered` (343): a text-only reply, kept in `comment`; closed like a rejection, never an approval. */
export interface ApprovalRecord { hash: string; state: 'approved' | 'rejected' | 'answered' | 'pending'; cardId?: string; at: number; comment?: string }
/** The human's answer to an approval card: approve, reject, a text-only answer, or null (expired: ask again). */
export type ApprovalDecision = 'approved' | 'rejected' | { answered: string } | null

export interface WidgetsState {
  widgets: WidgetRecord[]
  /** `${projectId}::${name}` → the approval for one hash. */
  approvals: Record<string, ApprovalRecord>
  /** `${projectId}::${name}` → last runs, newest last. */
  runs: Record<string, SourceRun[]>
}

export interface ManifestFile { stem: string; path: string; raw: unknown | null; readError?: string }

export interface WidgetsPorts {
  roots(): Array<{ projectId: string; root: string }>
  listManifests(root: string): ManifestFile[]
  /** The script's bytes, or null when missing. */
  readScript(root: string, script: string): Buffer | null
  scriptPath(root: string, script: string): string
  run(input: { manifest: SourceManifest; scriptPath: string; cwd: string; projectId: string }): Promise<RunResult>
  /** Post the approval card; `decided` resolves with the human's answer (null = expired; `{ answered }` = text only). */
  /** `script` is the WHOLE script (≤ SOURCE_LIMITS.maxScriptChars): the human approves every line. */
  requestApproval(view: SourceView, hash: string, script: string): Promise<{ ok: true; cardId: string; decided: Promise<ApprovalDecision> } | { ok: false; error: string }>
  publishSurface(input: { title: string; viewer: string; key: string; data: Record<string, unknown>; ownerPaneId: string | null; projectId: string | null }): Promise<{ ok: true; surfaceId: string } | { ok: false; error: string }>
  updateSurface(surfaceId: string, data: Record<string, unknown>, owner: { paneId: string | null; projectId: string | null }): Promise<{ ok: boolean; error?: string }>
  removeSurface?(surfaceId: string): void
  /** A notice (routed through the attention policy by the host). */
  notice(n: { class: 'health' | 'routine'; title: string; detail: string; projectId: string | null }): void
  appendRunLog(line: string): void
  load(): WidgetsState
  save(s: WidgetsState): void
  now(): number
  newId(): string
  log: { info(msg: string): void; warn(msg: string): void }
}

export type WidgetResult<T = WidgetRecord> = { ok: true; widget: T } | { ok: false; error: string; code?: 'bad-input' | 'not-found' | 'not-owner' }

const RUNS_KEPT = 50
const FAIL_STREAK_NOTICE = 3
const key = (projectId: string, name: string) => `${projectId}::${name}`
/** 343: what an agent reads for a source the human answered in text (it does not run; changing the script asks again). */
const answeredOutcome = (comment: string | undefined) => `answered in text, not approved: "${comment ?? ''}" (change the script to ask again)`

export class WidgetsService {
  private state: WidgetsState
  private inflight = new Set<string>()
  private asking = new Set<string>()
  private noticed = new Map<string, string>()

  constructor(private readonly p: WidgetsPorts) {
    this.state = p.load()
  }

  // ── widgets ─────────────────────────────────────────────────────────────

  list(filter: { projectId?: string | null; includeHidden?: boolean } = {}): WidgetRecord[] {
    return this.state.widgets.filter((w) => (filter.projectId == null || w.projectId === filter.projectId) && (filter.includeHidden || !w.hidden))
  }

  async create(input: { title?: unknown; anchor?: unknown; viewer?: unknown; source?: unknown; data?: unknown; thresholds?: unknown }, caller: { paneId: string | null; projectId: string | null }): Promise<WidgetResult> {
    const title = typeof input.title === 'string' && input.title.trim() ? input.title.trim().slice(0, 80) : ''
    if (!title) return { ok: false, error: 'title: required', code: 'bad-input' }
    const anchor = parseAnchor(input.anchor, caller)
    if (!anchor) return { ok: false, error: 'anchor: { kind: "pane", paneId } | { kind: "project", projectId } | { kind: "free" } (default: your own pane)', code: 'bad-input' }
    const viewer = typeof input.viewer === 'string' && input.viewer.trim() ? input.viewer.trim() : 'metric'
    if (!(WIDGET_VIEWERS as readonly string[]).includes(viewer) && !/^[a-z0-9][a-z0-9_-]{0,47}$/.test(viewer)) return { ok: false, error: `viewer: ${WIDGET_VIEWERS.join(' | ')} or a registered viewer id`, code: 'bad-input' }
    const projectId = anchor.kind === 'project' ? anchor.projectId : caller.projectId
    const source = typeof input.source === 'string' && input.source.trim() ? input.source.trim() : null
    if (source) {
      if (!projectId) return { ok: false, error: 'source: a script source lives in a project; call from a project pane or anchor to a project', code: 'bad-input' }
      const view = this.sources(projectId).find((s) => s.name === source)
      if (!view) return { ok: false, error: `source: no .hormesis/widgets/${source}.json in the project (write the script + manifest first)`, code: 'bad-input' }
      if (!view.valid) return { ok: false, error: `source ${source} is invalid: ${view.errors.join('; ')}`, code: 'bad-input' }
    }
    const thresholds = parseThresholds(input.thresholds)
    if (thresholds === null) return { ok: false, error: 'thresholds: [{ field: "value" | "delta", op: "<" | ">", at: number, label? }] (≤ 5)', code: 'bad-input' }
    const id = this.p.newId()
    const initial = input.data && typeof input.data === 'object' && !Array.isArray(input.data) ? (input.data as Record<string, unknown>) : { pending: true }
    const pub = await this.p.publishSurface({ title, viewer, key: `widget:${id}`, data: initial, ownerPaneId: caller.paneId, projectId })
    if (!pub.ok) return { ok: false, error: `surface: ${pub.error}`, code: 'bad-input' }
    const now = this.p.now()
    const widget: WidgetRecord = { id, title, projectId, anchor, viewer, surfaceId: pub.surfaceId, source, ownerPaneId: caller.paneId, hidden: false, ...(thresholds.length ? { thresholds } : {}), createdAt: now, updatedAt: now }
    this.state.widgets.push(widget)
    this.save()
    // A new agent-authored widget is a notice ("New on the map"); a source it binds asks for approval on its first tick.
    if (caller.paneId) this.p.notice({ class: 'routine', title: `New on the map: ${title}`, detail: `${source ? `fed by .hormesis/widgets/${source} (runs after your approval)` : 'fed by its agent'} · ${describeAnchor(anchor)}`, projectId })
    this.p.log.info(`[widgets] created ${id} "${title}" (${viewer}${source ? `, source ${source}` : ''}) by ${caller.paneId ?? 'human'}`)
    return { ok: true, widget }
  }

  async update(id: string, patch: { title?: unknown; anchor?: unknown; viewer?: unknown; source?: unknown; thresholds?: unknown; hidden?: unknown; data?: unknown }, caller: { paneId: string | null; projectId: string | null }): Promise<WidgetResult> {
    const w = this.state.widgets.find((x) => x.id === id)
    if (!w) return { ok: false, error: `no widget ${id}`, code: 'not-found' }
    if (caller.paneId && w.ownerPaneId !== caller.paneId) return { ok: false, error: 'an agent can change only its own widgets', code: 'not-owner' }
    if (patch.hidden !== undefined && caller.paneId) return { ok: false, error: 'only the human hides or shows a widget', code: 'not-owner' }
    const next: WidgetRecord = { ...w }
    if (typeof patch.title === 'string' && patch.title.trim()) next.title = patch.title.trim().slice(0, 80)
    if (patch.anchor !== undefined) { const a = parseAnchor(patch.anchor, caller); if (!a) return { ok: false, error: 'anchor: invalid', code: 'bad-input' }; next.anchor = a }
    if (typeof patch.viewer === 'string' && patch.viewer.trim()) next.viewer = patch.viewer.trim()
    if (patch.source !== undefined) {
      const s = typeof patch.source === 'string' && patch.source.trim() ? patch.source.trim() : null
      if (s && !(w.projectId && this.sources(w.projectId).some((v) => v.name === s && v.valid))) return { ok: false, error: `source: no valid .hormesis/widgets/${s}.json in the project`, code: 'bad-input' }
      next.source = s
    }
    if (patch.thresholds !== undefined) { const t = parseThresholds(patch.thresholds); if (t === null) return { ok: false, error: 'thresholds: invalid', code: 'bad-input' }; next.thresholds = t }
    if (typeof patch.hidden === 'boolean') next.hidden = patch.hidden
    if (patch.data && typeof patch.data === 'object' && !Array.isArray(patch.data)) {
      if (next.source) return { ok: false, error: 'this widget is fed by a script source; its data comes from the script', code: 'bad-input' }
      const r = await this.p.updateSurface(w.surfaceId, patch.data as Record<string, unknown>, { paneId: w.ownerPaneId, projectId: w.projectId })
      if (!r.ok) return { ok: false, error: `surface: ${r.error}`, code: 'bad-input' }
    }
    next.updatedAt = this.p.now()
    this.state.widgets = this.state.widgets.map((x) => (x.id === id ? next : x))
    this.save()
    return { ok: true, widget: next }
  }

  remove(id: string, caller: { paneId: string | null }): WidgetResult<{ id: string }> {
    const w = this.state.widgets.find((x) => x.id === id)
    if (!w) return { ok: false, error: `no widget ${id}`, code: 'not-found' }
    if (caller.paneId && w.ownerPaneId !== caller.paneId) return { ok: false, error: 'an agent can remove only its own widgets', code: 'not-owner' }
    this.state.widgets = this.state.widgets.filter((x) => x.id !== id)
    this.p.removeSurface?.(w.surfaceId)
    this.save()
    return { ok: true, widget: { id } }
  }

  // ── sources ─────────────────────────────────────────────────────────────

  sources(projectId?: string | null): SourceView[] {
    const now = this.p.now()
    const out: SourceView[] = []
    for (const { projectId: pid, root } of this.p.roots()) {
      if (projectId != null && pid !== projectId) continue
      for (const f of this.p.listManifests(root)) {
        const parsed = f.raw === null ? { ok: false as const, errors: [f.readError ?? 'unreadable manifest'] } : parseSourceManifest(f.raw, f.stem)
        let errors = parsed.ok ? [] : parsed.errors
        let approval: SourceApproval = 'none'
        if (parsed.ok) {
          const bytes = this.p.readScript(root, parsed.manifest.script)
          if (!bytes) errors = [`script: .hormesis/widgets/${parsed.manifest.script} not found`]
          else if (bytes.toString('utf8').length > SOURCE_LIMITS.maxScriptChars) errors = [`script: ${bytes.toString('utf8').length} chars; the approval card shows every line, so a source script is at most ${SOURCE_LIMITS.maxScriptChars} chars — move the heavy lifting into a module the human reviews in the repo, or split it`]
          else approval = this.approvalOf(pid, parsed.manifest.name, approvalHash(parsed.manifest, bytes))
        }
        const runs = this.state.runs[key(pid, f.stem)] ?? []
        const lastOk = [...runs].reverse().find((r) => r.ok)
        const interval = parsed.ok ? parsed.manifest.intervalSec * 1000 : 0
        const lastAt = runs.at(-1)?.at ?? null
        out.push({
          name: f.stem, projectId: pid, title: parsed.ok ? parsed.manifest.title : f.stem, manifestPath: f.path,
          valid: parsed.ok && errors.length === 0, errors, manifest: parsed.ok ? parsed.manifest : null, approval, runs: runs.slice(-10),
          ...(parsed.ok && approval === 'answered' ? { approvalComment: this.state.approvals[key(pid, parsed.manifest.name)]?.comment ?? '' } : {}),
          stale: parsed.ok && this.bound(pid, f.stem) && approval === 'approved' && (!lastOk || now - lastOk.at > 2 * interval),
          nextRunAt: parsed.ok && approval === 'approved' && this.bound(pid, f.stem) ? (lastAt ?? now - interval) + interval : null,
        })
      }
    }
    return out
  }

  private approvalOf(projectId: string, name: string, hash: string): SourceApproval {
    const a = this.state.approvals[key(projectId, name)]
    if (!a) return 'none'
    if (a.hash !== hash) return a.state === 'approved' ? 'changed' : 'none'
    return a.state
  }

  private bound(projectId: string, name: string): boolean {
    return this.state.widgets.some((w) => w.projectId === projectId && w.source === name)
  }

  /** One scheduler pass: request approvals, run what is due and approved, feed widgets, notice failures. */
  async tick(): Promise<Array<{ source: string; projectId: string; outcome: string }>> {
    const now = this.p.now()
    const out: Array<{ source: string; projectId: string; outcome: string }> = []
    const roots = new Map(this.p.roots().map((r) => [r.projectId, r.root]))
    for (const v of this.sources()) {
      if (!v.valid || !v.manifest || !this.bound(v.projectId, v.name)) continue
      const k = key(v.projectId, v.name)
      const root = roots.get(v.projectId)!
      if (v.approval === 'none' || v.approval === 'changed') { out.push({ source: v.name, projectId: v.projectId, outcome: await this.ask(v, root) }); continue }
      if (v.approval !== 'approved') continue
      if (v.nextRunAt !== null && v.nextRunAt > now) continue
      if (this.inflight.has(k)) continue
      this.inflight.add(k)
      try { out.push({ source: v.name, projectId: v.projectId, outcome: await this.runOnce(v, root) }) } finally { this.inflight.delete(k) }
    }
    return out
  }

  /** Run now (the human's "Run now", or an agent after editing — still only when approved). */
  async runNow(projectId: string, name: string): Promise<{ ok: boolean; outcome: string }> {
    const v = this.sources(projectId).find((s) => s.name === name)
    if (!v) return { ok: false, outcome: `no source ${name}` }
    if (!v.valid) return { ok: false, outcome: `invalid: ${v.errors.join('; ')}` }
    const root = this.p.roots().find((r) => r.projectId === projectId)!.root
    if (v.approval !== 'approved') return { ok: false, outcome: await this.ask(v, root) }
    const outcome = await this.runOnce(v, root)
    return { ok: outcome === 'ok', outcome }
  }

  private async ask(v: SourceView, root: string): Promise<string> {
    const k = key(v.projectId, v.name)
    const bytes = this.p.readScript(root, v.manifest!.script)!
    const hash = approvalHash(v.manifest!, bytes)
    const existing = this.state.approvals[k]
    if ((existing?.state === 'pending' || existing?.state === 'rejected' || existing?.state === 'answered') && existing.hash === hash) return existing.state === 'pending' ? 'awaiting approval' : existing.state === 'answered' ? answeredOutcome(existing.comment) : 'rejected'
    if (this.asking.has(k)) return 'awaiting approval'
    this.asking.add(k)
    try {
      const posted = await this.p.requestApproval(v, hash, bytes.toString('utf8'))
      if (!posted.ok) { this.p.log.warn(`[widgets] approval card for ${v.name} not posted: ${posted.error}`); return `approval card failed: ${posted.error}` }
      this.state.approvals[k] = { hash, state: 'pending', cardId: posted.cardId, at: this.p.now() }
      this.save()
      void posted.decided.then((d) => {
        const cur = this.state.approvals[k]
        if (!cur || cur.hash !== hash) return // superseded by a newer change
        if (d === null) { delete this.state.approvals[k]; this.save(); return } // expired: ask again next tick
        // 343: a text-only answer closes this ask like a rejection (the script does not run); the text is kept.
        this.state.approvals[k] = typeof d === 'string' ? { ...cur, state: d, at: this.p.now() } : { ...cur, state: 'answered', comment: d.answered, at: this.p.now() }
        this.save()
        this.p.log.info(`[widgets] source ${v.name} (${v.projectId}) ${typeof d === 'string' ? d : 'answered in text'} (hash ${hash.slice(0, 12)})`)
      }).catch(() => {})
      return v.approval === 'changed' ? 'changed: re-approval requested' : 'approval requested'
    } finally { this.asking.delete(k) }
  }

  private async runOnce(v: SourceView, root: string): Promise<string> {
    const m = v.manifest!
    // Re-check the hash at run time: the file may have changed since the scan.
    const bytes = this.p.readScript(root, m.script)
    if (!bytes || this.approvalOf(v.projectId, v.name, approvalHash(m, bytes)) !== 'approved') return 'changed since approval: not run'
    const r = await this.p.run({ manifest: m, scriptPath: this.p.scriptPath(root, m.script), cwd: root, projectId: v.projectId })
    const k = key(v.projectId, v.name)
    this.state.runs[k] = [...(this.state.runs[k] ?? []), r.run].slice(-RUNS_KEPT)
    this.p.appendRunLog(JSON.stringify({ ...r.run, ...(r.stderrTail ? { stderr: r.stderrTail.slice(-400) } : {}) }))
    if (r.run.ok && r.data) {
      for (const w of this.state.widgets.filter((x) => x.projectId === v.projectId && x.source === v.name)) {
        const u = await this.p.updateSurface(w.surfaceId, { ...r.data, updatedAt: r.run.at, source: v.name }, { paneId: w.ownerPaneId, projectId: w.projectId })
        if (!u.ok) this.p.log.warn(`[widgets] ${w.id}: surface update failed: ${u.error}`)
        const crossed = crossedThresholds(r.data, w.thresholds)
        const sig = crossed.map((t) => `${t.field}${t.op}${t.at}`).join(',')
        const was = this.noticed.get(`thr:${w.id}`)
        if (sig && sig !== was) this.p.notice({ class: 'routine', title: `${w.title}: ${crossed.map((t) => t.label ?? `${t.field} ${t.op} ${t.at}`).join('; ')}`, detail: `value ${String(r.data.value)}${r.data.delta !== undefined ? `, delta ${String(r.data.delta)} %` : ''} · from .hormesis/widgets/${v.name}`, projectId: v.projectId })
        this.noticed.set(`thr:${w.id}`, sig)
      }
      this.noticed.delete(`fail:${k}`)
      this.save()
      return 'ok'
    }
    // Three failures in a row → one notice per streak.
    const runs = this.state.runs[k]
    const streak = runs.slice(-FAIL_STREAK_NOTICE)
    if (streak.length === FAIL_STREAK_NOTICE && streak.every((x) => !x.ok) && !this.noticed.has(`fail:${k}`)) {
      this.noticed.set(`fail:${k}`, '1')
      this.p.notice({ class: 'health', title: `Widget source ${v.name} failing`, detail: `${FAIL_STREAK_NOTICE} runs in a row: ${r.run.error ?? 'error'}${r.stderrTail ? ` · ${r.stderrTail.split('\n').filter(Boolean).at(-1)?.slice(0, 160) ?? ''}` : ''}`, projectId: v.projectId })
    }
    this.save()
    return r.run.error ?? 'failed'
  }

  /** For Health: bound sources that fail, are stale or wait for approval. */
  healthSnapshot(): Array<{ name: string; projectId: string; problem: 'failing' | 'stale' | 'awaiting-approval' | 'rejected' | 'answered' | 'invalid'; detail: string }> {
    const out: Array<{ name: string; projectId: string; problem: 'failing' | 'stale' | 'awaiting-approval' | 'rejected' | 'answered' | 'invalid'; detail: string }> = []
    for (const v of this.sources()) {
      if (!this.bound(v.projectId, v.name)) continue
      if (!v.valid) out.push({ name: v.name, projectId: v.projectId, problem: 'invalid', detail: v.errors.join('; ') })
      else if (v.approval === 'rejected') out.push({ name: v.name, projectId: v.projectId, problem: 'rejected', detail: 'you rejected this source; its widgets show no data' })
      else if (v.approval === 'answered') out.push({ name: v.name, projectId: v.projectId, problem: 'answered', detail: `you answered in text instead of approving ("${v.approvalComment ?? ''}"); it does not run until the script changes and you approve it` })
      else if (v.approval !== 'approved') out.push({ name: v.name, projectId: v.projectId, problem: 'awaiting-approval', detail: v.approval === 'changed' ? 'the script changed since you approved it' : 'first run waits for your approval' })
      else if (v.runs.slice(-FAIL_STREAK_NOTICE).length === FAIL_STREAK_NOTICE && v.runs.slice(-FAIL_STREAK_NOTICE).every((r) => !r.ok)) out.push({ name: v.name, projectId: v.projectId, problem: 'failing', detail: v.runs.at(-1)?.error ?? 'failing' })
      else if (v.stale) out.push({ name: v.name, projectId: v.projectId, problem: 'stale', detail: `no successful run for over ${Math.round((2 * (v.manifest?.intervalSec ?? 0)) / 60)} min` })
    }
    return out
  }

  private save(): void { try { this.p.save(this.state) } catch (err) { this.p.log.warn(`[widgets] state not saved: ${err}`) } }
}

function parseAnchor(raw: unknown, caller: { paneId: string | null; projectId: string | null }): WidgetAnchor | null {
  if (raw === undefined || raw === null) return caller.paneId ? { kind: 'pane', paneId: caller.paneId } : caller.projectId ? { kind: 'project', projectId: caller.projectId } : { kind: 'free' }
  if (typeof raw !== 'object') return null
  const a = raw as Record<string, unknown>
  if (a.kind === 'pane' && typeof a.paneId === 'string' && a.paneId) return { kind: 'pane', paneId: a.paneId }
  if (a.kind === 'project' && typeof a.projectId === 'string' && a.projectId) return { kind: 'project', projectId: a.projectId }
  if (a.kind === 'free') return { kind: 'free' }
  return null
}

function parseThresholds(raw: unknown): WidgetThreshold[] | null {
  if (raw === undefined || raw === null) return []
  if (!Array.isArray(raw) || raw.length > 5) return null
  const out: WidgetThreshold[] = []
  for (const t of raw) {
    const o = t as Record<string, unknown>
    if (!o || (o.field !== 'value' && o.field !== 'delta') || (o.op !== '<' && o.op !== '>') || typeof o.at !== 'number' || !Number.isFinite(o.at)) return null
    out.push({ field: o.field, op: o.op, at: o.at, ...(typeof o.label === 'string' ? { label: o.label.slice(0, 60) } : {}) })
  }
  return out
}

const describeAnchor = (a: WidgetAnchor) => (a.kind === 'pane' ? 'docked to its agent' : a.kind === 'project' ? 'on the project' : 'free on the map')

export { SOURCE_LIMITS }
