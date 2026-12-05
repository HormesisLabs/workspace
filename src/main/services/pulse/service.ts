import {
  PULSE_COALESCE_MS, PULSE_LIMITS, STALL_DEFAULTS, STATE_LABEL, DIGEST_SLOTS_DEFAULT,
  ageWords, aliveAt, buildDigest, readThreadStall, ownerStateOf, founderDeadline, founderDue, lastDigestSlot, parseEta, parseThreadUpdate, ThreadInputError, PULSE_ROUTING,
  type DigestAsk, type PaneLiveness, type PulseDigestData, type StallEpisode, type StallFacts, type StallThresholds,
  type ThreadAsk, type ThreadEvent, type ThreadPane, type ThreadRecord, type ThreadState, type ThreadUpdateInput,
} from '../../../shared/pulse'
import type { PulseProjectState, PulseStore } from './store'
import type { Asleep } from '../../../shared/awake-age'

/**
 * Project Pulse service (lane 360): threads per project, updated by one MCP call per state change, stalls detected from
 * what Workspace measures, lead first and the founder only when nobody takes it, and the twice-daily digest. Pure over
 * ports (host.ts wires the live ones), so every rule here runs in tests without Electron.
 */

export interface PulsePaneInfo {
  paneId: string
  name: string
  projectId: string | null
  sessionId: string | null
  isLead: boolean
  archived: boolean
}

export type SendStatus = 'delivered' | 'parked' | 'failed'

export interface PulsePorts {
  store: PulseStore
  pane(paneId: string): PulsePaneInfo | null
  /** The project's lead: its main lead, else a live lead pane, else an archived one (a perma lead wakes on delivery). */
  lead(projectId: string): PulsePaneInfo | null
  /** 505: who takes the lead's routine stall lines (a Fable/Codex lead's Opus approvals helper); absent or the lead
   *  itself: the lead. It may ack them too. The digest, founder deadlines and every other right stay the lead's. */
  coordinator?(lead: PulsePaneInfo): PulsePaneInfo
  liveness(paneId: string): PaneLiveness | null
  laneStall(laneId: string): string | null
  /** 694 rule 1: is this ask, linked to a thread, unresolved on the human now (a pending judge card, an open escalation)?
   *  `'unknown'` when its store cannot be read. Absent: no ask is ever open (the behaviour before 694). */
  askOpen?(ask: ThreadAsk): boolean | 'unknown'
  /** Draft-safe line to a pane (the lead's `[pulse]` line, the owner's nudge or resume). */
  send(pane: PulsePaneInfo, text: string): Promise<SendStatus>
  /** One Needs-you item for a red stall; returns its attention key (to resolve on recovery). */
  escalate(t: ThreadRecord, e: StallEpisode, owner: PulsePaneInfo | null): string | null
  resolveEscalation(attentionKey: string): void
  /** The founder's Esc in the owner's pane (a human click); false when refused (no turn running, a prompt is up). */
  interrupt(paneId: string): boolean
  /** Open asks for the digest (pending judge cards and open escalations of this project). */
  openAsks(projectId: string): DigestAsk[]
  publishDigest(d: PulseDigestData, lead: PulsePaneInfo | null): Promise<void>
  projectName(projectId: string): string
  changed(projectId: string, threads: ThreadRecord[]): void
  now(): number
  /** 431: ms of [from, to] the Mac was asleep; stalls and the founder's deadline count time awake. Absent: nothing is subtracted. */
  asleep?: Asleep
  thresholds?(): StallThresholds
  digestSlots?(): readonly string[]
  log: { info(m: string): void; warn(m: string): void }
}

export type PulseCode = 'bad-input' | 'no-project' | 'not-found' | 'not-owner' | 'full' | 'refused'
export type PulseResult = { ok: true; thread: ThreadRecord; warnings: string[] } | { ok: false; code: PulseCode; error: string }
const fail = (code: PulseCode, error: string): PulseResult => ({ ok: false, code, error })

/** Who is calling: an agent pane, or the human (no pane; must name the project). */
export interface PulseCaller { paneId: string | null; projectId?: string | null }

export const PULSE_SOURCE = 'Workspace Pulse (harness)'

export class PulseService {
  private readonly cache = new Map<string, PulseProjectState>()
  constructor(private readonly p: PulsePorts) {}

  private state(projectId: string): PulseProjectState {
    let s = this.cache.get(projectId)
    if (!s) {
      s = this.p.store.load(projectId)
      // 694: an episode saved before rule 2 has no `recoveredAt` (it is an open one); a thread has no fold. In memory
      // only: a read never writes.
      for (const e of Object.values(s.episodes)) e.recoveredAt ??= null
      for (const t of Object.values(s.threads)) { t.foldedAt ??= null; t.foldedFrom ??= null }
      this.cache.set(projectId, s)
    }
    return s
  }
  private commit(projectId: string): void {
    const s = this.state(projectId)
    this.retain(s)
    this.p.store.save(projectId, s)
    this.p.changed(projectId, this.sorted(s))
  }
  /** 360 r2 (F3): completed history is bounded too. A done thread keeps its last PULSE_LIMITS.doneEvents events; the
   *  newest PULSE_LIMITS.doneKept done threads stay for PULSE_LIMITS.doneDays days; older ones leave the store (the
   *  digest and the lead already reported them). Open threads are never touched. */
  private retain(s: PulseProjectState): void {
    const now = this.p.now()
    const done = Object.values(s.threads).filter((t) => t.state === 'done').sort((a, b) => b.stateSince - a.stateSince)
    done.forEach((t, i) => {
      if (i >= PULSE_LIMITS.doneKept || now - t.stateSince > PULSE_LIMITS.doneDays * 86_400_000) { delete s.threads[t.id]; return }
      if (t.events.length > PULSE_LIMITS.doneEvents) t.events.length = PULSE_LIMITS.doneEvents
    })
  }
  private sorted(s: PulseProjectState): ThreadRecord[] { return Object.values(s.threads).sort((a, b) => b.saidAt - a.saidAt) }
  private th(): StallThresholds { return { ...STALL_DEFAULTS, ...(this.p.thresholds?.() ?? {}) } }

  projects(): string[] { return [...new Set([...this.p.store.projects(), ...this.cache.keys()])] }
  list(projectId: string): ThreadRecord[] { return this.sorted(this.state(projectId)) }
  get(projectId: string, id: string): ThreadRecord | null { return this.state(projectId).threads[id] ?? null }

  /** May this caller change this thread? The owner, a helper, the project's lead, or the human. */
  private allowed(t: ThreadRecord, caller: PulsePaneInfo | null): boolean {
    if (!caller) return true
    // 360 r2 (F1): the caller's CURRENT project is authoritative for every mutation: a pane moved to another project
    // keeps no rights over the threads it owned or helped on here.
    if (caller.projectId !== t.projectId) return false
    if (caller.paneId === t.owner.paneId || t.helpers.some((h) => h.paneId === caller.paneId)) return true
    return caller.isLead && caller.projectId === t.projectId
  }

  private resolveCaller(c: PulseCaller): { pane: PulsePaneInfo | null; projectId: string } | { error: PulseResult } {
    if (c.paneId) {
      const pane = this.p.pane(c.paneId)
      if (!pane) return { error: fail('refused', 'calling pane not found') }
      // A pane's own project is authoritative: an explicit project only helps a pane that belongs to none.
      const projectId = pane.projectId ?? c.projectId ?? null
      if (!projectId) return { error: fail('no-project', 'this pane belongs to no project: pass project') }
      return { pane, projectId }
    }
    if (!c.projectId) return { error: fail('no-project', 'project is required') }
    return { pane: null, projectId: c.projectId }
  }

  private event(t: ThreadRecord, e: ThreadEvent, coalesce = false): void {
    const last = t.events[0]
    if (coalesce && last?.plain && e.plain && last.source === e.source && last.by === e.by && e.at - last.at < PULSE_COALESCE_MS) t.events[0] = e
    else t.events.unshift(e)
    if (t.events.length > PULSE_LIMITS.events) t.events.length = PULSE_LIMITS.events
  }

  /** `workspace.threads.update`: create on first use, then update. One call per state change; never a heartbeat. */
  update(raw: Record<string, unknown>, c: PulseCaller): PulseResult {
    let input: ThreadUpdateInput
    try { input = parseThreadUpdate(raw) } catch (err) { return fail('bad-input', err instanceof ThreadInputError ? err.message : String(err)) }
    const who = this.resolveCaller(c)
    if ('error' in who) return who.error
    const { pane: caller, projectId } = who
    const s = this.state(projectId)
    const now = this.p.now()
    const warnings: string[] = []
    let t = s.threads[input.thread]
    const created = !t
    if (!t) {
      const open = Object.values(s.threads).filter((x) => x.state !== 'done').length
      if (open >= PULSE_LIMITS.threadsPerProject) return fail('full', `this project has ${open} open threads: close finished ones (state: "done") first`)
      if (!input.title) return fail('bad-input', 'a new thread needs a title')
      // 360 r2 (F6): a thread created blocked names its blocker too; nothing is stored on refusal.
      if (input.state === 'blocked' && !input.blockedOn) return fail('bad-input', 'state "blocked" needs blockedOn: who or what it waits on')
      let owner: ThreadPane
      if (input.owner && input.owner !== caller?.paneId) {
        if (caller && !(caller.isLead && caller.projectId === projectId)) return fail('not-owner', 'only the project\'s lead (or the human) may open a thread for another agent')
        const o = this.p.pane(input.owner)
        if (!o) return fail('bad-input', `owner pane ${input.owner} not found`)
        if (o.projectId !== projectId) return fail('bad-input', `owner pane ${input.owner} belongs to another project`)
        owner = { paneId: o.paneId, name: o.name }
      } else if (caller) owner = { paneId: caller.paneId, name: caller.name }
      else return fail('bad-input', 'owner (a pane id) is required when the human opens a thread')
      t = {
        id: input.thread, projectId, title: input.title, area: input.area ?? 'other', state: input.state ?? 'working',
        next: '', blockedOn: '', note: '', eta: '', etaAt: null, links: [], owner, helpers: [], lanes: [], laneStates: {}, asks: [],
        expectEveryMs: null, createdAt: now, saidAt: now, saidBy: caller?.name ?? 'You', stateSince: now, events: [], stall: null,
        seenAt: null, ownerState: null, parked: 0, foldedAt: null, foldedFrom: null,
      }
      s.threads[t.id] = t
    } else {
      if (!this.allowed(t, caller)) return fail('not-owner', `thread "${t.id}" belongs to ${t.owner.name}: only its owner, helpers or the lead may update it`)
      if (input.owner && input.owner !== t.owner.paneId) {
        if (caller && !(caller.isLead && caller.projectId === projectId) && caller.paneId !== t.owner.paneId) return fail('not-owner', 'only the owner, the lead or the human may hand a thread to another agent')
        const o = this.p.pane(input.owner)
        if (!o) return fail('bad-input', `owner pane ${input.owner} not found`)
        if (o.projectId !== projectId) return fail('bad-input', `owner pane ${input.owner} belongs to another project`)
        this.event(t, { at: now, source: caller ? 'agent' : 'you', text: `Handed from ${t.owner.name} to ${o.name}`, by: caller?.name })
        t.owner = { paneId: o.paneId, name: o.name }
      }
      if (input.title) t.title = input.title
      if (input.area) t.area = input.area
    }
    const prevState = t.state
    if (input.next !== undefined) t.next = input.next
    if (input.blockedOn !== undefined) t.blockedOn = input.blockedOn
    if (input.note !== undefined) t.note = input.note
    if (input.eta !== undefined) {
      t.eta = input.eta
      t.etaAt = input.eta ? parseEta(input.eta, now) : null
      if (input.eta && t.etaAt === null) warnings.push(`eta "${input.eta}" is not a time Workspace can read ("today 17:00", "fri", "2026-10-09T12:00"): it is shown, never marked late`)
      else if (t.etaAt !== null && t.etaAt < now) warnings.push('eta is already in the past')
    }
    if (input.expectEveryMs !== undefined) t.expectEveryMs = input.expectEveryMs
    if (input.state && input.state !== t.state) {
      if (input.state === 'blocked' && !t.blockedOn) { if (created) delete s.threads[t.id]; return fail('bad-input', 'state "blocked" needs blockedOn: who or what it waits on') }
      t.state = input.state
      t.stateSince = now
      if (t.state !== 'blocked') t.blockedOn = input.blockedOn ?? ''
    }
    // 694 rule 4: any later threads.update reopens a folded thread in the state it had (an explicit state wins). After
    // the checks above, so a refused update leaves the fold as it was.
    const reopened = this.unfold(t, input.state === undefined, now)
    // 360 r2 (F2): pausing or finishing ends the stall episode AND resolves the founder's item, like the human's setState.
    if ((t.state === 'paused' || t.state === 'done') && (t.stall || Object.values(s.episodes).some((e) => e.threadKey === t.id))) this.clearStall(projectId, t, t.state === 'done' ? 'thread done' : 'thread paused', { closing: true })
    for (const h of input.helpers ?? []) {
      if (t.helpers.some((x) => x.paneId === h) || h === t.owner.paneId) continue
      const hp = this.p.pane(h)
      if (!hp) { warnings.push(`helper ${h} not found`); continue }
      if (hp.projectId !== projectId) { warnings.push(`helper ${h} belongs to another project`); continue }
      if (t.helpers.length >= PULSE_LIMITS.helpers) { warnings.push('helpers full'); break }
      t.helpers.push({ paneId: hp.paneId, name: hp.name })
    }
    if (input.lane && !t.lanes.includes(input.lane)) { if (t.lanes.length < PULSE_LIMITS.lanes) t.lanes.push(input.lane); else warnings.push('lanes full') }
    if (input.link) {
      const same = (l: { url?: string; file?: string; surface?: string }) => (l.url && l.url === input.link!.url) || (l.file && l.file === input.link!.file) || (l.surface && l.surface === input.link!.surface)
      t.links = [input.link, ...t.links.filter((l) => !same(l))].slice(0, PULSE_LIMITS.links)
    }
    t.saidAt = now
    t.saidBy = caller?.name ?? 'You'
    const parts = [
      reopened ? 'Reopened' : '',
      created ? 'Opened' : t.state !== prevState ? STATE_LABEL[t.state] : '',
      t.state === 'blocked' && (created || t.state !== prevState || input.blockedOn !== undefined) ? `on ${t.blockedOn}` : '',
      input.next ? `next: ${input.next}` : '',
      input.note ? input.note : '',
      input.eta && t.etaAt !== null ? `ETA ${input.eta}` : '',
    ].filter(Boolean)
    const plain = !created && t.state === prevState
    this.event(t, { at: now, source: caller ? 'agent' : 'you', text: parts.join(' · ') || 'Updated', by: caller?.name ?? 'You', ...(plain ? { plain: true as const } : {}) }, plain)
    this.commit(projectId)
    return { ok: true, thread: t, warnings }
  }

  /** A body's `thread` field on another call (lanes.create, judge.request, tasks.escalate, openClaudePane) links that
   *  object to the thread. Never throws and never fails the host call: a bad link is logged and dropped. */
  link(projectId: string | null, threadId: string, what: { lane?: string; ask?: Omit<ThreadAsk, 'at'>; helperPaneId?: string }, callerPaneId: string | null): boolean {
    try {
      if (!projectId) return false
      const t = this.state(projectId).threads[threadId.trim().toLowerCase().replace(/^#/, '')]
      if (!t) { this.p.log.info(`link to unknown thread ${threadId} in ${projectId} ignored`); return false }
      const caller = callerPaneId ? this.p.pane(callerPaneId) : null
      if (callerPaneId && !caller) return false
      if (!this.allowed(t, caller)) { this.p.log.info(`link to ${t.id} from a pane not on it ignored`); return false }
      const now = this.p.now()
      if (what.lane && !t.lanes.includes(what.lane) && t.lanes.length < PULSE_LIMITS.lanes) { t.lanes.push(what.lane); this.event(t, { at: now, source: 'lane', text: `Lane ${what.lane} linked` }) }
      // 694 r1/r2: an incident is one asker's: the same id from another pane is a separate ask (it is kept beside the
      // first), and a retry of a link saved before 694 r1 (no pane) records its asker. A judge card is one ask.
      const ask = what.ask
      const same = ask ? t.asks.filter((a) => a.kind === ask.kind && a.id === ask.id) : []
      const known = !ask ? null : ask.kind !== 'incident' || !callerPaneId ? same[0] ?? null : same.find((a) => a.paneId === callerPaneId) ?? same.find((a) => !a.paneId) ?? null
      if (known && ask?.kind === 'incident' && callerPaneId && !known.paneId) known.paneId = callerPaneId
      if (ask && !known) t.asks = [{ ...ask, at: now, ...(callerPaneId ? { paneId: callerPaneId } : {}) }, ...t.asks].slice(0, PULSE_LIMITS.asks)
      if (ask) {
        // 694 rule 4 (r3): every ask link is somebody asking the human now (a new ask, a legacy link claimed by its
        // asker, the same asker raising its id again): it reopens a folded thread in its prior state. A manual pause has
        // no fold and stays paused.
        const reopened = this.unfold(t, true, now)
        if (!known || reopened) this.event(t, { at: now, source: 'agent', text: `${reopened ? `Reopened (${STATE_LABEL[t.state]}) · ` : ''}${ask.kind === 'judge' ? 'Asked you on a decision card' : 'Asked you'}`, by: caller?.name })
      }
      if (what.helperPaneId && what.helperPaneId !== t.owner.paneId && !t.helpers.some((h) => h.paneId === what.helperPaneId) && t.helpers.length < PULSE_LIMITS.helpers) {
        const hp = this.p.pane(what.helperPaneId)
        if (hp && hp.projectId === t.projectId) { t.helpers.push({ paneId: hp.paneId, name: hp.name }); this.event(t, { at: now, source: 'agent', text: `${hp.name} joined`, by: caller?.name }) }
      }
      this.commit(projectId)
      return true
    } catch (err) { this.p.log.warn(`thread link failed: ${err}`); return false }
  }

  /** 360 r2: the lane store's transitions feed every thread that links the lane (state, timeline). */
  laneChanged(r: { id: string; project: string | null; state: string }): void {
    if (!r.project) return
    const s = this.state(r.project)
    const now = this.p.now()
    let dirty = false
    for (const t of Object.values(s.threads)) {
      if (!t.lanes.includes(r.id) || t.laneStates[r.id] === r.state) continue
      t.laneStates = { ...t.laneStates, [r.id]: r.state }
      this.event(t, { at: now, source: 'lane', text: `Lane ${r.id}: ${r.state}` })
      dirty = true
    }
    if (dirty) this.commit(r.project)
  }

  /** The founder sets a state by hand (Pause, Resume, Mark done). */
  setState(projectId: string, id: string, state: ThreadState): PulseResult {
    const t = this.state(projectId).threads[id]
    if (!t) return fail('not-found', `no thread ${id}`)
    if (state === 'blocked' && !t.blockedOn) return fail('bad-input', 'a blocked thread needs blockedOn')
    // 694 rule 4: the founder's own state replaces a fold (Pause on a folded thread makes it his pause: never reopened).
    if (t.foldedAt != null) { t.foldedAt = null; t.foldedFrom = null; if (t.state === state) { this.commit(projectId); return { ok: true, thread: t, warnings: [] } } }
    if (t.state === state) return { ok: true, thread: t, warnings: [] }
    const now = this.p.now()
    t.state = state
    t.stateSince = now
    if (state === 'paused' || state === 'done') this.clearStall(projectId, t, 'set by you', { closing: true })
    this.event(t, { at: now, source: 'you', text: `Set to ${STATE_LABEL[state]}`, by: 'You' })
    this.commit(projectId)
    return { ok: true, thread: t, warnings: [] }
  }

  /** "Ask for an update": one draft-safe line to the owner; its answer arrives as the owner's next threads.update. */
  async nudge(projectId: string, id: string): Promise<{ ok: boolean; status?: SendStatus; error?: string }> {
    const t = this.state(projectId).threads[id]
    if (!t) return { ok: false, error: `no thread ${id}` }
    const owner = this.p.pane(t.owner.paneId)
    if (!owner) return { ok: false, error: `${t.owner.name}'s pane is gone` }
    const status = await this.p.send(owner, `[pulse] The human asks where "${t.title}" stands. Reply with one call: workspace.threads.update({ thread: "${t.id}", state, next, eta }).`)
    this.event(t, { at: this.p.now(), source: 'you', text: `You asked for an update (${status})`, by: 'You' })
    this.commit(projectId)
    return { ok: status !== 'failed', status }
  }

  /** "Interrupt and resume" on a hung turn: Esc in the owner's pane (the founder's own click), then a draft-safe resume line. */
  async interrupt(projectId: string, id: string, delayMs = 1_500): Promise<{ ok: boolean; error?: string }> {
    const t = this.state(projectId).threads[id]
    if (!t) return { ok: false, error: `no thread ${id}` }
    const owner = this.p.pane(t.owner.paneId)
    if (!owner) return { ok: false, error: `${t.owner.name}'s pane is gone` }
    if (!this.p.interrupt(owner.paneId)) return { ok: false, error: `${t.owner.name} is not mid-turn (or a prompt is up): open the pane instead` }
    const now = this.p.now()
    this.event(t, { at: now, source: 'you', text: 'Interrupt and resume', by: 'You' })
    this.commit(projectId)
    await new Promise((r) => setTimeout(r, delayMs))
    const status = await this.p.send(owner, `[pulse] Your turn on "${t.title}" was interrupted after ${ageWords(now - (t.stall?.since ?? now))} with no progress. Summarise where you are in two lines, then continue, and call workspace.threads.update({ thread: "${t.id}", … }).`)
    return { ok: status !== 'failed' }
  }

  /** The lead (or the founder) takes the stall: ownership for the lease, not recovery. */
  ack(projectId: string, id: string, c: PulseCaller): PulseResult {
    const t = this.state(projectId).threads[id]
    if (!t) return fail('not-found', `no thread ${id}`)
    const caller = c.paneId ? this.p.pane(c.paneId) : null
    if (c.paneId && !caller) return fail('refused', 'calling pane not found')
    if (!this.allowed(t, caller) && !this.routineCoordinator(caller, projectId)) return fail('not-owner', 'only the lead, the owner, a helper or the human may ack a stall')
    const e = this.episodeOf(projectId, t)
    if (!e || !t.stall) return fail('not-found', `thread ${id} has no open stall`)
    const now = this.p.now()
    e.ackedUntil = now + PULSE_ROUTING.ackLeaseMs
    e.ackedBy = caller?.name ?? 'You'
    this.event(t, { at: now, source: caller ? 'agent' : 'you', text: `${e.ackedBy} took the stall (until ${new Date(e.ackedUntil).toTimeString().slice(0, 5)})`, by: e.ackedBy })
    this.commit(projectId)
    return { ok: true, thread: t, warnings: [] }
  }

  /** 505: the pane that takes this project's stall lines instead of its lead (and may ack them). */
  private toldFor(projectId: string): PulsePaneInfo | null {
    const lead = this.p.lead(projectId)
    if (!lead || !this.p.coordinator) return lead
    try { return this.p.coordinator(lead) } catch { return lead }
  }

  /** 694 rule 1: an ask linked to this thread is unresolved on the human now (asked of the host; never guessed): true
   *  when any is, else 'unknown' when any could not be read (the stall stays visible, no new founder item, no fold),
   *  else false. Pulse's own stall notices (`pulse:` incidents) never count: a stall must not silence itself. */
  private askOpen(t: ThreadRecord): boolean | 'unknown' {
    const port = this.p.askOpen
    if (!port || !t.asks.length) return false
    let unknown = false
    for (const a of t.asks) {
      if (a.kind === 'incident' && a.id.startsWith('pulse:')) continue
      let r: boolean | 'unknown'
      try { r = port(a) } catch (err) { this.p.log.warn(`[pulse] ask check failed: ${err}`); r = 'unknown' }
      if (r === true) return true
      if (r === 'unknown') unknown = true
    }
    return unknown ? 'unknown' : false
  }

  private routineCoordinator(caller: PulsePaneInfo | null, projectId: string): boolean {
    if (!caller || caller.projectId !== projectId) return false
    const lead = this.p.lead(projectId)
    return !!lead && lead.paneId !== caller.paneId && this.toldFor(projectId)?.paneId === caller.paneId
  }

  /** The thread's open episode (never a held one: see `StallEpisode.recoveredAt`). */
  private episodeOf(projectId: string, t: ThreadRecord): StallEpisode | null {
    const s = this.state(projectId)
    return Object.values(s.episodes).find((e) => e.threadKey === t.id && e.recoveredAt == null) ?? null
  }

  /** 694 rule 2: an ack lease of this thread's (open or held) that still runs at `now`. */
  private leaseOf(projectId: string, t: ThreadRecord, now: number): StallEpisode | null {
    return Object.values(this.state(projectId).episodes).find((e) => e.threadKey === t.id && e.ackedUntil !== null && now < e.ackedUntil) ?? null
  }

  /** Ends the thread's stall and resolves its founder item. `holdAck`: an ack lease still running keeps the episode as
   *  held (694 rule 2). `quiet`: no "Recovered" line (a fold writes its own one event). `closing`: the thread is paused
   *  or done, so its held leases end too and can never cover work reopened later (694 r1). */
  private clearStall(projectId: string, t: ThreadRecord, why: string, o: { holdAck?: boolean; quiet?: boolean; closing?: boolean } = {}): boolean {
    const s = this.state(projectId)
    const e = this.episodeOf(projectId, t)
    const now = this.p.now()
    let held = false
    if (o.closing) for (const h of Object.values(s.episodes)) if (h.threadKey === t.id && h.recoveredAt != null) this.endEpisode(s, h, now)
    if (e) {
      if (o.holdAck && e.ackedUntil !== null && now < e.ackedUntil) { this.retire(s, e); e.recoveredAt = now; held = true }
      else this.endEpisode(s, e, now)
    }
    if (t.stall && !o.quiet) this.event(t, { at: now, source: 'hw', text: `Recovered (${why}): ${t.stall.text}` })
    t.stall = null
    return held
  }

  /** 694 r3: resolve an episode's founder item. True once none is left; a failed resolve KEEPS the key, so a later
   *  tick (or a restart) retries it. Nothing that depends on the item being gone is written before this succeeds. */
  private retire(s: PulseProjectState, e: StallEpisode): boolean {
    if (!e.attentionKey) return true
    // 694 r4: the host keys a founder item by project, thread and kind, so a stall that returns re-uses the key. An
    // item an open episode holds now is that episode's: another episode only lets go of the key, it never resolves it.
    if (Object.values(s.episodes).some((o) => o !== e && o.recoveredAt == null && o.attentionKey === e.attentionKey)) { e.attentionKey = null; return true }
    try { this.p.resolveEscalation(e.attentionKey) } catch (err) { this.p.log.warn(`[pulse] resolving ${e.attentionKey} failed; kept for the next tick: ${err}`); return false }
    e.attentionKey = null
    return true
  }

  /** 694 r3: end an episode. It leaves the store once its founder item is resolved; until then it stays closed (held,
   *  with no lease, so it never comes due and is never inherited) and the founder scan retries it. True when it left. */
  private endEpisode(s: PulseProjectState, e: StallEpisode, now: number): boolean {
    if (this.retire(s, e)) { delete s.episodes[e.id]; return true }
    e.recoveredAt ??= now
    e.ackedUntil = null
    e.ackedBy = null
    return false
  }

  /** 694 rule 4: reopen a folded thread. `restore`: back to the state it had (else the caller sets one). */
  private unfold(t: ThreadRecord, restore: boolean, now: number): boolean {
    if (t.foldedAt == null) return false
    const back = t.foldedFrom ?? 'working'
    t.foldedAt = null
    t.foldedFrom = null
    if (restore && t.state === 'paused') { t.state = back; t.stateSince = now }
    return true
  }

  /** 694 rule 4: nobody on it for the window. Paused, one `hw` event; the lead's line is the caller's. Nothing deleted. */
  private fold(projectId: string, t: ThreadRecord, windowMs: number, now: number): string {
    this.clearStall(projectId, t, 'folded', { quiet: true, closing: true })
    const s = this.state(projectId)
    for (const e of Object.values(s.episodes)) if (e.threadKey === t.id) this.endEpisode(s, e, now)
    t.foldedFrom = t.state
    t.foldedAt = now
    t.state = 'paused'
    t.stateSince = now
    const text = `Folded after ${Math.round(windowMs / 3_600_000)} h with nobody on it`
    this.event(t, { at: now, source: 'hw', text })
    return text
  }

  /** The 30 s stall tick for every project with open threads. Returns how many lead lines and founder items it sent. */
  async tick(): Promise<{ leadLines: number; escalated: number }> {
    let leadLines = 0, escalated = 0
    const now = this.p.now()
    const th = this.th()
    for (const projectId of this.projects()) {
      const s = this.state(projectId)
      // 694 rule 4: a helper's progress after a fold reopens the thread, before this tick judges anything.
      let reopened = false
      for (const t of Object.values(s.threads)) {
        if (t.foldedAt == null || t.state !== 'paused') continue
        const seen = t.helpers.map((h) => ({ h, l: this.p.liveness(h.paneId) })).find(({ l }) => !!l && Math.max(l.progressAt ?? 0, l.transcriptAt ?? 0) > t.foldedAt!)
        if (!seen) continue
        this.unfold(t, true, now)
        this.event(t, { at: now, source: 'hw', text: `Reopened (${STATE_LABEL[t.state]}): ${seen.h.name} is on it` })
        reopened = true
      }
      const open = Object.values(s.threads).filter((t) => t.state !== 'done' && t.state !== 'paused')
      if (!open.length && !Object.keys(s.episodes).length) continue
      // 505: `lead` here is whoever takes the routine stall line (a Fable/Codex lead's Opus helper, else the lead).
      const lead = this.toldFor(projectId)
      const toLead: string[] = []
      const folded: string[] = []
      /** 694 rule 1: threads whose ask store could not be read: no new founder item from them this tick. */
      const askUnknown = new Set<string>()
      let dirty = reopened, broadcast = false
      // 694 rule 4: an owner's activity is a thread's sign of life only when it holds no other open thread here.
      const ownerOpen = new Map<string, number>()
      for (const t of open) ownerOpen.set(t.owner.paneId, (ownerOpen.get(t.owner.paneId) ?? 0) + 1)
      for (const t of open) {
        const owner = this.p.liveness(t.owner.paneId)
        const helpers = t.helpers.map((h) => this.p.liveness(h.paneId)).flatMap((l) => (l ? [l.progressAt ?? l.transcriptAt ?? l.lastOutputAt, l.transcriptAt] : [])).filter((x): x is number => typeof x === 'number')
        const laneStall = t.lanes.map((l) => this.p.laneStall(l)).find((x) => !!x) ?? null
        const facts: StallFacts = {
          owner, helpersAliveAt: helpers.length ? Math.max(...helpers) : null, laneStall,
          openAsk: this.askOpen(t), ownerShared: (ownerOpen.get(t.owner.paneId) ?? 0) > 1,
        }
        if (facts.openAsk === 'unknown') askUnknown.add(t.id)
        // The second clock and the owner's state: pushed when they change at minute grain, saved with the next commit.
        const seen = aliveAt(facts), ownerState = ownerStateOf(owner), parked = owner?.parked?.count ?? 0
        if (Math.floor((seen ?? 0) / 60_000) !== Math.floor((t.seenAt ?? 0) / 60_000) || ownerState !== t.ownerState || parked !== t.parked) {
          t.seenAt = seen; t.ownerState = ownerState; t.parked = parked; broadcast = true
        }
        const read = readThreadStall(t, facts, now, th, this.p.asleep)
        // 694 rule 4: fold, unless a lead's ack lease still runs (then the stall stays as it is until the lease ends).
        if (read.fold && !this.leaseOf(projectId, t, now)) {
          const text = this.fold(projectId, t, Math.max(th.foldMs, t.expectEveryMs ?? 0), now)
          if (lead) folded.push(`${t.title} (${t.owner.name}): ${text[0]!.toLowerCase()}${text.slice(1)}`)
          dirty = true
          continue
        }
        const stall = read.stall
        const prev = t.stall
        if (!stall) {
          if (prev) {
            // 694 rule 2: a recovery inside the lead's ack lease is held, silently: the lead already took it.
            const holding = this.clearStall(projectId, t, 'progress seen', { holdAck: true })
            dirty = true
            if (lead && !holding) toLead.push(`${t.title}: recovered`)
          }
          continue
        }
        if (prev && prev.kind === stall.kind && prev.tone === stall.tone) {
          if (prev.text !== stall.text) { t.stall = { ...stall, since: prev.since }; broadcast = true }
          continue
        }
        // A new episode: the board shows it now; the lead hears in this tick's line; the founder only at the deadline.
        // 694 rule 2: the same kind re-arming on this thread inside a running ack lease (held after a recovery, or the
        // open episode changing tone) inherits it, never lengthened; any other kind starts clean. Either way the old
        // and held episodes end here.
        const leased = (h: StallEpisode) => h.kind === stall.kind && h.ackedUntil !== null && now < h.ackedUntil
        // The lease is copied before the old episodes end (ending one whose founder item cannot be resolved yet clears
        // its lease, so it is never inherited twice).
        let inherit: Pick<StallEpisode, 'ackedUntil' | 'ackedBy' | 'leadToldAt'> | null = null
        for (const h of Object.values(s.episodes)) {
          if (h.threadKey !== t.id) continue
          if (leased(h) && (!inherit || h.ackedUntil! > inherit.ackedUntil!)) inherit = { ackedUntil: h.ackedUntil, ackedBy: h.ackedBy, leadToldAt: h.leadToldAt }
          this.endEpisode(s, h, now)
        }
        t.stall = stall
        const liveLead = !!lead && lead.paneId !== t.owner.paneId
        const tell = liveLead && !inherit
        const e: StallEpisode = {
          id: `${t.id}:${stall.kind}:${now}`, threadKey: t.id, kind: stall.kind, tone: stall.tone, openedAt: now,
          founderAt: founderDeadline(stall.kind, stall.tone, now, owner?.turnStartedAt ?? owner?.progressAt ?? null, liveLead, this.p.asleep),
          leadToldAt: inherit ? inherit.leadToldAt : liveLead ? now : null, founderToldAt: null, attentionKey: null,
          ackedUntil: inherit?.ackedUntil ?? null, ackedBy: inherit?.ackedBy ?? null, recoveredAt: null,
        }
        s.episodes[e.id] = e
        const said = tell ? ` · told ${lead!.name}` : inherit ? ` · ${inherit.ackedBy ?? 'the lead'} has it until ${new Date(inherit.ackedUntil!).toTimeString().slice(0, 5)}` : ''
        this.event(t, { at: now, source: 'hw', text: `${stall.text}${said}`, tone: stall.tone })
        if (tell) toLead.push(`${t.title} (${t.owner.name}): ${stall.text}`)
        dirty = true
      }
      // Founder deadlines (persisted: a restart recomputes nothing, it just reads `founderAt`).
      for (const e of Object.values(s.episodes)) {
        const t = s.threads[e.threadKey]
        // 694 rule 2: a held episode only waits for its lease to end (or its thread to close); it never comes due. 694 r3:
        // one still holding a founder item it could not resolve retries it on every tick.
        if (e.recoveredAt != null) {
          if (e.attentionKey && this.retire(s, e)) dirty = true
          if (!t || t.state === 'done' || t.state === 'paused' || e.ackedUntil === null || now >= e.ackedUntil) { if (this.endEpisode(s, e, now)) dirty = true }
          continue
        }
        if (!t || !t.stall || t.state === 'done' || t.state === 'paused') { this.endEpisode(s, e, now); dirty = true; continue }
        // 694 r2: a parked pile is never the founder's. An item a build before 694 already sent for one is retired
        // here; the episode stays (the board and the lead keep it). r3: the key is cleared only once resolved.
        if (e.kind === 'parked' && e.attentionKey && this.retire(s, e)) dirty = true
        if (!founderDue(e, now, this.p.asleep) || askUnknown.has(t.id)) continue
        const owner = this.p.pane(t.owner.paneId)
        let key: string | null = null
        // 694 r3: told only once it was sent: an escalation that throws is retried at the next tick.
        try { key = this.p.escalate(t, e, owner) } catch (err) { this.p.log.warn(`stall escalation failed; retried at the next tick: ${err}`); continue }
        e.founderToldAt = now
        e.attentionKey = key
        // 694 r4: the item is this episode's now; a closed episode still retrying the same key lets go of it (saved, so a
        // restart cannot resolve it either).
        if (key) for (const o of Object.values(s.episodes)) if (o !== e && o.recoveredAt != null && o.attentionKey === key) o.attentionKey = null
        this.event(t, { at: now, source: 'hw', text: `Needs you: ${t.stall.text}${e.leadToldAt ? `, ${lead?.name ?? 'the lead'} didn't take it` : ', no lead to take it'}`, tone: 'red' })
        escalated++
        dirty = true
      }
      if ((toLead.length || folded.length) && lead) {
        const parts = [
          toLead.length ? `${toLead.join(' · ')}. Take one with workspace.threads.ack({ thread }) or fix it; the human hears about red stalls after ${Math.round(PULSE_ROUTING.leadAckMs / 60_000)} min.` : '',
          folded.length ? `${folded.join(' · ')}, now paused. The owner's next workspace.threads.update reopens it.` : '',
        ].filter(Boolean)
        const text = `[pulse] ${this.p.projectName(projectId)}: ${parts.join(' ')}`
        void this.p.send(lead, text).then((st) => { if (st === 'failed') this.p.log.warn(`[pulse] lead line to ${lead.name} failed`) })
        leadLines++
      }
      if (dirty) this.commit(projectId)
      else if (broadcast) this.p.changed(projectId, this.sorted(s))
    }
    return { leadLines, escalated }
  }

  /** The 09:00 / 17:30 digest: once per slot per project, caught up once after a restart (within 6 h of the slot). */
  async digestTick(): Promise<number> {
    const now = this.p.now()
    const slot = lastDigestSlot(now, this.p.digestSlots?.() ?? DIGEST_SLOTS_DEFAULT)
    if (slot === null || now - slot > 6 * 3_600_000) return 0
    let sent = 0
    for (const projectId of this.projects()) {
      const s = this.state(projectId)
      if ((s.digest.lastSlotAt ?? 0) >= slot) continue
      const threads = Object.values(s.threads)
      const since = s.digest.lastSlotAt ?? slot - 12 * 3_600_000
      s.digest.lastSlotAt = slot
      this.p.store.save(projectId, s)
      if (!threads.length) continue
      // Asks for the digest: what the host knows (pending judge cards) plus Pulse's own founder items still open.
      const own = Object.values(s.episodes).filter((e) => e.founderToldAt !== null && e.recoveredAt == null && e.kind !== 'parked').flatMap((e) => { const t = s.threads[e.threadKey]; return t?.stall ? [{ title: `${t.title}: ${t.stall.text}`, threadTitle: t.title, at: e.founderToldAt! }] : [] })
      const asks = [...this.p.openAsks(projectId), ...own]
      const lead = this.p.lead(projectId)
      const d = buildDigest({ projectId, projectName: this.p.projectName(projectId), slotAt: slot, sinceAt: since, threads, asks })
      if (!d) continue
      try { await this.p.publishDigest(d, lead); sent++ } catch (err) { this.p.log.warn(`[pulse] digest for ${projectId} not published: ${err}`) }
    }
    return sent
  }
}
