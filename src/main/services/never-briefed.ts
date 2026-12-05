/**
 * C1 (357, 3 Dec): four BirdBite panes held live-agent slots for 10–16 h with no conversation while other starts queued.
 * Each was a `claude --session-id <uuid>` an agent had spawned, at its empty prompt: the spawner's second call (its brief)
 * never came or was never recorded. Nothing freed them: the budget sweep never offers a pane that cannot resume
 * (`agent-suspension.ts` `suspensionOrder`), 711's reclaim has no rule for a Claude at an empty prompt
 * (`stalled-reclaim.ts`), archive refuses it as `not-resumable`, and the only signal was a 12 s toast for the human
 * ("X is not a real target", `agent-liveness-host.ts`). The spawner was never told.
 *
 * Here: a pane an agent spawned that, `NEVER_BRIEFED_MS` after its start, has had no brief, no turn, no human key and
 * no conversation file in any account root stops counting against the live-agent budget (a queued start can begin),
 * and its spawner is told once. Its PTY and process stay: the physical PTY gate (`pty-budget.ts`) and the memory
 * admission gate (`shared/memory-admission.ts`) measure the resource itself and still see it. Nothing is closed, slept or
 * typed into the pane (putting such panes to sleep waits until the brief's intent is recorded at spawn: C2).
 *
 * Pure: the host (`never-briefed-host.ts`) gathers the facts each liveness sweep; pty-manager re-reads its own part
 * on every count (`unbriefedReleased`), so a first brief, turn or key counts the pane again at once.
 */
import type { AgentPaneState } from '../../shared/agent-busy'

/** How long after its start an agent-spawned pane may wait for its brief before it stops holding a live slot. The
 *  liveness sweep's `STUCK_AFTER_MS` (no conversation 10 min after start) is the same clock. */
export const NEVER_BRIEFED_MS = 10 * 60_000

/** The states of a Claude at its prompt with nothing running. `starting` is excluded (its TUI never painted: not "at an
 *  empty prompt"), and so are `awaiting` (a turn ended) and `monitoring` (its own background work). */
const AT_EMPTY_PROMPT: ReadonlySet<AgentPaneState> = new Set<AgentPaneState>(['idle', 'unknown'])
export const atEmptyPrompt = (state: AgentPaneState): boolean => AT_EMPTY_PROMPT.has(state)

/** What only the PTY knows (`ptyManager.neverBriefedFacts`). */
export interface NeverBriefedPtyFacts {
  kind: 'claude' | 'codex' | 'antigravity'
  state: AgentPaneState
  /** Asleep or queued for a slot: it holds no slot to release. */
  suspended: boolean
  /** `ptyManager.composerDraft`: only `false` proves the composer holds nothing of the human's. */
  composerDraft: boolean | undefined
  /** A CLI screen in front of the composer (trust, sign-in…): 415 tells the spawner about those. */
  dialog: string | undefined
  /** This run's start (`agentStartedAt ?? spawnedAt`); the release is for this run only. */
  run: number
  /** Nothing in this PTY's whole life: no resume launch, agent turn or tool, typed brief, human key or human submit. */
  untouched: boolean
  /** Messages for it not yet delivered (waiting, parked, handed to a hook unconfirmed). */
  inboxPending: number
}

export interface NeverBriefedFacts extends NeverBriefedPtyFacts {
  /** `LeafNode.spawnedByPaneId`: a pane the human opened and left at its prompt is not a failed brief. */
  spawnedBy: string | null | undefined
  /** The pane's record shows an earlier life: a former PTY (restored, restarted, woken), a retained conversation, a
   *  promoted shell, a sign-in pane. A conversation, then a fresh start in the same pane, is one. */
  earlierLife: boolean
  /** The liveness sweep's current verdict is `stuck` / `no-session`: the agent process is up, past its grace, and no
   *  conversation file exists for it in any account root (`resolveConversationPath`, own pane: every root). */
  noSession: boolean
  /** The interaction ledger holds a record addressed to this pane that may have reached it (delivered, pending or
   *  uncertain). `null`: the ledger could not be read, which proves nothing (fails closed). */
  addressed: boolean | null
}

export interface NeverBriefedProof { run: number; since: number; upMs: number }

/** The proof that this pane never got its brief and may stop holding a live slot, or null. Every clause needs a
 *  positive fact; an unread one keeps the pane counted. */
export function neverBriefedProof(f: NeverBriefedFacts, now: number): NeverBriefedProof | null {
  // Claude gets its conversation id before it starts, so a missing transcript means no turn ran. A Codex binds its id
  // later and can sit silent with no id after real work (711b): never taken. Antigravity: no verified conversation.
  if (f.kind !== 'claude') return null
  if (!f.spawnedBy || f.earlierLife) return null
  if (f.suspended || !f.untouched || f.composerDraft !== false || f.dialog !== undefined) return null
  if (f.inboxPending > 0 || f.addressed !== false) return null
  if (!atEmptyPrompt(f.state) || !f.noSession) return null
  if (!(f.run > 0) || now - f.run < NEVER_BRIEFED_MS) return null
  return { run: f.run, since: f.run + NEVER_BRIEFED_MS, upMs: now - f.run }
}

/** One line, no `@`, no control characters (it is typed into a composer or shown as a row). */
function flat(text: string, max: number): string {
  // eslint-disable-next-line no-control-regex
  const one = text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').replace(/@/g, '(at)').replace(/\s+/g, ' ').trim()
  return one.length > max ? `${one.slice(0, max - 1)}…` : one
}

export interface NeverBriefedPane {
  paneId: string; tabId: string; name: string; upMs: number
  /** r2 (Fable, EVALUATION.md §3.3): this run's start, so the spawner can tell which of its panes it is. */
  startedAt?: number
  /** Its role (`agentIdentity.role`), when Workspace knows it. */
  role?: string
  /** The newest failed record to the pane in the ledger: the best evidence of what its brief was. */
  failed?: { at: number; error?: string }
}

/** `HH:MMZ`, UTC like the rest of Workspace's lines (`slot-holds.ts`). */
export function clockOf(at: number): string {
  const d = new Date(at)
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}Z`
}

/** The one line its spawner gets: which pane (name, id, role, start), how long, any failed first attempt the ledger
 *  holds, and the two ways out. */
export function neverBriefedNote(p: NeverBriefedPane): string {
  const id = flat(p.paneId, 64)
  const min = Math.max(1, Math.floor(p.upMs / 60_000))
  const about = [`pane ${id}`, p.role ? flat(p.role, 40) : '', p.startedAt ? `started ${clockOf(p.startedAt)}` : ''].filter(Boolean).join('; ')
  const failed = p.failed ? `A message to it at ${clockOf(p.failed.at)} failed${p.failed.error ? ` (${flat(p.failed.error, 160)})` : ''}. ` : ''
  return `[workspace] ${flat(p.name, 80)} (${about}), which you started, has been up ${min} min and never got its brief: `
    + `no message reached it and it has no conversation. ${failed}It no longer holds a live-agent slot (nothing was closed or typed). `
    + `Send its brief: workspace.agents.queueInput({ paneId: '${id}', prompt: '<its brief>' }). `
    + `If it is not needed, close it: workspace.layout.closePane({ tabId: '${flat(p.tabId, 64)}', paneId: '${id}' }). Told once.`
}

/**
 * How the spawner's line can reach it. r2 (founder on card 802123df, 3 Dec: "Orchard lead should be awakened"; PM): an
 * awake, asleep or archived spawner is `wake`: its line goes through queueInput, which wakes an asleep pane
 * (`wakeSuspended`) or an archived one (`archivedWaker`), and it re-briefs or closes the pane itself. Only a spawner
 * that cannot be woken to act gets the founder's row: stopped at a usage limit or a sign-in, itself never briefed, or its
 * agent gone from the pane (and a closed one, which has no entry at all).
 */
export type SpawnerReach = 'wake' | 'limit' | 'sign-in' | 'unbriefed' | 'exited'

export function spawnerReach(f: { live: boolean; archived: boolean; capacityStop: 'usage' | 'model' | 'login' | null; exited: boolean; unbriefed: boolean }): SpawnerReach {
  if (!f.live) return f.archived ? 'wake' : 'exited'
  if (f.capacityStop) return f.capacityStop === 'login' ? 'sign-in' : 'limit'
  if (f.unbriefed) return 'unbriefed'
  return f.exited ? 'exited' : 'wake'
}

/** r2 (Fable, EVALUATION.md §3.1, PM 3 Dec): "told" is not "handled". After the line went out, the founder's row still
 *  comes, once and with no second wake: at once when the spawner's state shows it cannot act on it (its wake waits for a
 *  slot, it stopped at a limit or a sign-in, its resume never armed its hook, it closed or its agent exited), and by age
 *  only for what no state shows: a line still undelivered after `NEVER_BRIEFED_UNHEARD_MS`, or delivered and the pane
 *  still unbriefed after `NEVER_BRIEFED_ACT_MS`. Both ages are Fable's proposal, not a measurement. */
export const NEVER_BRIEFED_UNHEARD_MS = 15 * 60_000
export const NEVER_BRIEFED_ACT_MS = 30 * 60_000

/** Why the spawner will not hear it, or has not acted, as the founder's row says it.
 *  Before the line: `CannotTell`. After it (`at.told` given): any of those, or `FollowUp`. */
export type CannotTell = Exclude<SpawnerReach, 'wake'> | 'closed' | 'unreached'
export type FollowUp = 'slot' | 'resume' | 'unheard' | 'not-acted'
export type RowWhy = CannotTell | FollowUp

/** What the spawner is (or did), as a predicate after "which". */
const STATE: Record<Exclude<RowWhy, 'not-acted' | 'unreached'>, string> = {
  closed: 'is closed',
  limit: 'is stopped at its usage limit',
  'sign-in': 'is waiting at a sign-in',
  unbriefed: 'never got its own brief',
  exited: 'is no longer running',
  slot: 'is still waiting for a free running-agent place to wake up',
  resume: 'did not come back up to read it',
  unheard: `has not received the message in ${NEVER_BRIEFED_UNHEARD_MS / 60_000} min`,
}

function whyClause(why: RowWhy, at: { told?: number; delivered?: number }): string {
  if (why === 'not-acted') return `which got the message at ${clockOf(at.delivered ?? at.told ?? 0)} and has not acted on it in ${NEVER_BRIEFED_ACT_MS / 60_000} min`
  if (why === 'unreached') return at.told ? `which was told at ${clockOf(at.told)}, but the message never arrived` : 'which was woken and told, but the message never arrived'
  if (at.told) return `which was told at ${clockOf(at.told)} but ${STATE[why]}`
  if (why === 'unbriefed') return `which ${STATE.unbriefed} either`
  return `which ${STATE[why]}, so it cannot be told`
}

/** The founder's Needs-you row, raised only when the spawner will not hear it or has not acted (once per pane). */
export function neverBriefedRow(p: NeverBriefedPane, spawner: string, why: RowWhy, at: { told?: number; delivered?: number } = {}): { title: string; detail: string } {
  const min = Math.max(1, Math.floor(p.upMs / 60_000))
  return {
    title: `has had no brief for ${min} min`,
    detail: `It was started by ${flat(spawner, 80)}, ${whyClause(why, at)}. It no longer holds a live-agent slot. Open it and give it its task, or close it.`,
  }
}

/** What was told about one pane: when, to whom, whether it was delivered, and whether the founder's row came. */
export interface ToldRecord { run: number; at: number; spawnerPaneId?: string; deliveredAt?: number; row?: true }

/**
 * Who is due what, once per pane per run (a relaunch is a new run). In memory; across an app restart the host reads the
 * ledger before telling (r2, Fable §3.2), so a restart never wakes a spawner again for a pane it was told about.
 */
export class NeverBriefedTeller {
  private told = new Map<string, ToldRecord>()

  /** Forget every pane that is no longer up (closed or archived). A pane that counts again for a while (a message waited,
   *  then expired) and is released again in the same run is not told twice; a relaunch is a new run (`due`). */
  retain(alive: ReadonlySet<string>): void {
    for (const paneId of [...this.told.keys()]) if (!alive.has(paneId)) this.told.delete(paneId)
  }

  due(paneId: string, run: number): boolean { return this.told.get(paneId)?.run !== run }

  /** Recorded only once the line was handed to the spawner's inbox, the row was raised, or the ledger showed an earlier
   *  line, so a failed attempt is tried again on the next sweep. */
  noteTold(paneId: string, run: number, rec: Omit<ToldRecord, 'run'> = { at: 0 }): void { this.told.set(paneId, { ...rec, run }) }

  get(paneId: string): ToldRecord | undefined { return this.told.get(paneId) }

  delivered(paneId: string, run: number, at: number): void {
    const r = this.told.get(paneId)
    if (r?.run === run && r.deliveredAt === undefined) r.deliveredAt = at
  }

  rowRaised(paneId: string, run: number): void { const r = this.told.get(paneId); if (r?.run === run) r.row = true }

  /** r3 (review r2): its row was taken down while the pane was not proven. After a line: the follow-up may raise it
   *  again (never a second line). With no line (the row was all it got): due again, so the next proof recomputes the
   *  row; `unreached` and the ledger keep a line from being sent twice. */
  rowResolved(paneId: string, run: number): void {
    const r = this.told.get(paneId)
    if (r?.run !== run || !r.row) return
    if (r.spawnerPaneId) delete r.row
    else this.told.delete(paneId)
  }

  /** r2 (review r1): the line for this run was never delivered: due again. */
  forget(paneId: string, run: number): void { if (this.told.get(paneId)?.run === run) this.told.delete(paneId) }

  toldPanes(): string[] { return [...this.told.keys()] }
}
