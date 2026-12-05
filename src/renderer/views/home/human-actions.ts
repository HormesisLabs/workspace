/**
 * The two dependency badges' model (GUIDELINES §3.8, §18.3). Pure: no React, no stores.
 *
 * - Human actions ("waits on you"): Needs-you work rows (questions and decisions from
 *   prompts and judge cards, obligations whose resolver is the human, graph steps held
 *   for a person), and nothing else. 416 (founder, 11 Oct: "a hand symbol next to them
 *   in the left pane as though they're waiting for an answer despite not waiting and
 *   despite it not showing up in work"): an agent's pane state alone (`blocked`,
 *   `awaiting`) used to add a hand with no row. The hand means "something here waits
 *   for YOU and you can answer it now": exactly what Work / Needs you lists, so every
 *   hand lands on its row. A pane stopped on an ask with no row shows at most the
 *   quiet waiting mark on its own card (lib/display-state.ts).
 * - Agent waits ("waits on agents"): hand-offs and reviews the agent sent and is still
 *   waiting on, graph steps waiting on unfinished dependencies or a reviewer, and
 *   messages queued to the agent that it hasn't opened yet.
 *
 * Counts roll up agent → group → project as unique items: an item touching two agents
 * in the same group counts once there.
 */
import type { WorkRow } from '../home-work-model'
import type { HomeAgent } from '../home-map-model'
import type { GraphRunView } from '../graph-model'
import { isAssignment, resolvePane } from './wait-closes'
import type { SecretAsk } from '../../lib/secret-ask'
import { MONITOR_INCIDENT_LABEL, monitorIncidentAction } from '../../../shared/monitor-incident'
import { termsAcceptAllAction, termsAcceptAllLabel, termsAcceptLabel } from '../../../shared/terms-accept'

export type HumanActionKind = 'approval' | 'question' | 'decision' | 'escalation' | 'hold' | 'message' | 'monitor'
export type HumanActionVerb = 'Approve in pane' | 'Answer in pane' | 'Decide…' | 'Open agent' | 'Open run' | 'Look at' | 'Enter secret…' | 'Dismiss'
/** 438: an action main performs on the item itself (its toast action): a monitor's Pause / Snooze / Dismiss, or the
 *  Dismiss of an item with no pane to answer in. */
export interface ItemClear { label: string; toastId: string; action: string; /** r2: the verb a failure names ("Couldn't pause: …"). */ doing: 'pause' | 'snooze' | 'dismiss' | 'discard' | 'resume' | 'accept the terms' }
export interface HumanAction {
  id: string
  kind: HumanActionKind
  paneId?: string
  owner: string
  /** K1: Workspace's own notice about this agent (WorkRow.aboutAgent): nothing was asked, so its action is "Open agent". */
  about?: true
  /** One plain line (§16.4 headline templates). */
  text: string
  at?: number
  verb: HumanActionVerb
  runId?: string
  judgeCardId?: string
  /** 222b: a Look-at item opens this component pane on the map's stage. */
  component?: { paneId: string }
  /** 230-r2 F3: the card's words for the ask, when more specific than its kind's ("trust folder"). */
  ask?: string
  /** 433: a secret request: every surface opens the masked dialog with it (lib/secret-ask.ts), never the pane. */
  secret?: SecretAsk
  /** 438: what clears it from the item itself (main's toast actions). */
  clears?: ItemClear[]
  /** 713: the asker is asleep or closed: the item says so and links to wake or reopen it (`row` is what Open takes). */
  gone?: { how: 'asleep' | 'closed'; row: WorkRow }
  /** 519: Claude's terms screen: its clears are the answer, and the pane is "Open pane". */
  terms?: true
  projectKey: string
  groupKey?: string
  /** 671: main's `calm`: the item came without an alert; its meta says why (`calmWords`). */
  calm?: string
  /** 671 r1 (D3): main's `askSource`; its meta names it (`askSourceWords`). */
  askSource?: 'prompt' | 'last-message' | 'declared'
}
/** 671 (PM ruling D1): what a calm item's meta line says. Read from its agent's words while the agent's own status said it
 *  was not blocked, so it arrived with no card and no sound. Plain words, no protocol name (GUIDELINES, Language 5). */
const CALM_STATE: Record<string, string> = {
  done: 'it said it was done', idle: 'it said it was idle', working: 'it said it was still working',
  error: 'it said it had stopped on an error', blocked: 'it said it was blocked, not on a question',
}
export function calmWords(calm: string | undefined): string | undefined {
  if (!calm) return undefined
  const said = CALM_STATE[calm.replace(/^osc7501:/, '')]
  return said ? `No alert: ${said}` : 'No alert'
}
/** 671 r1 (D3): where an agent's ask came from, in plain words for its meta line. */
const ASK_SOURCE_WORDS: Record<string, string> = { prompt: 'A prompt in its pane', 'last-message': 'Read from its last message', declared: 'Sent to you directly' }
/** 671 r2: a calm item's meta line LEADS with this, so a narrow row still shows it came without an alert. */
export const calmLead = (item: { calm?: string }): string | undefined => item.calm ? 'No alert' : undefined
/** The meta line's last part: where it came from, and for a calm one why it did not alert ("Read from its last message,
 *  no alert: it said it was done"). Both Needs-you rows use it, so they always say the same; the full line is the row's
 *  hover. */
export function askSourceWords(item: { askSource?: string; calm?: string }): string | undefined {
  const from = item.askSource ? ASK_SOURCE_WORDS[item.askSource] : undefined
  const said = item.calm ? CALM_STATE[item.calm.replace(/^osc7501:/, '')] : undefined
  if (from && said) return `${from}; ${said}`
  if (said) return said[0].toUpperCase() + said.slice(1)
  return from
}
/** 438: the row's own clearing actions: a monitor's three, else an agent-less item's Dismiss. */
export function itemClears(row: Pick<WorkRow, 'monitor' | 'dismiss' | 'limitRecovery' | 'freshStart' | 'termsAccept'>): ItemClear[] {
  if (row.freshStart) return row.freshStart.map(a => ({ ...a, doing: 'resume' as const }))
  if (row.limitRecovery) return row.limitRecovery.map(a => ({ ...a, doing: 'resume' as const }))
  // 519: Accept, training on / off (main reads the screen first), then All N with the same pair: the clicker chooses.
  if (row.termsAccept) {
    const { toastId, on, off, all } = row.termsAccept
    const doing = 'accept the terms' as const
    return [{ label: termsAcceptLabel('ON'), toastId, action: on, doing }, { label: termsAcceptLabel('OFF'), toastId, action: off, doing },
      ...(all ? (['ON', 'OFF'] as const).map((t) => ({ label: termsAcceptAllLabel(all.count, t), toastId, action: termsAcceptAllAction(t), doing })) : [])]
  }
  if (row.monitor) {
    const { incidentId, episode, round, toastId } = row.monitor
    return (['pause', 'snooze', 'dismiss'] as const).map(verb => ({ label: MONITOR_INCIDENT_LABEL[verb], toastId, action: monitorIncidentAction(verb, incidentId, episode, round), doing: verb }))
  }
  // N1: an ask's Discard is the same clearing act under its own word.
  return row.dismiss ? [row.dismiss.discard ? { label: 'Discard', toastId: row.dismiss.toastId, action: row.dismiss.action, doing: 'discard' } : { label: 'Dismiss', toastId: row.dismiss.toastId, action: row.dismiss.action, doing: 'dismiss' }] : []
}export type AgentWaitKind = 'handoff' | 'review' | 'step' | 'message' | 'lane'
export interface AgentWait {
  id: string
  kind: AgentWaitKind
  /** The agent that waits. */
  paneId: string
  /** Who or what it waits for. */
  otherPaneId?: string
  otherName: string
  text: string
  at?: number
  projectKey: string
  groupKey?: string
}

// Group keys, never shown: the map spells them 'Other agents' and 'No project'.
export const projectKeyOf = (a: Pick<HomeAgent, 'projectId' | 'projectName'> | undefined) => a?.projectId ?? a?.projectName ?? 'Unassigned'
export const groupKeyOf = (a: Pick<HomeAgent, 'projectId' | 'projectName' | 'group'>) => `${projectKeyOf(a)}::${a.group?.trim() || 'Ungrouped'}`
const clip = (text: string, n: number) => (text.length > n ? `${text.slice(0, n - 1).trimEnd()}…` : text)
// 282: never "An agent": an agent with no name is named by its session, so two of them can be told apart.
const nameOf = (a: Partial<HomeAgent> | undefined, fallback?: string) => a?.displayName || a?.agentIdentity?.name || a?.title || fallback || (a?.sessionId ? `Session ${a.sessionId.slice(0, 8)}` : 'Unnamed agent')
const stepName = (id: string) => id.replace(/[_-]+/g, ' ').replace(/^\w/, c => c.toUpperCase())

export function humanActions({ rows, agents, runs = [] }: { rows: WorkRow[]; agents: HomeAgent[]; runs?: GraphRunView[] }): HumanAction[] {
  const byPane = new Map(agents.filter(a => a.paneId).map(a => [a.paneId!, a]))
  const out: HumanAction[] = []
  for (const row of rows) {
    if (row.group !== 'Needs you') continue
    const agent = row.owner?.paneId ? byPane.get(row.owner.paneId) : undefined
    const owner = row.owner?.title || nameOf(agent)
    // 438 (ruling 6): an item from a source with no agent (no pane, no session, no name) is never "Unnamed agent asks:
    // …": its own words stand alone.
    const nameless = !row.owner?.title && !agent && !row.owner?.sessionId
    const task = clip(row.task, 60)
    const run = row.runId ? runs.find(r => r.runId === row.runId) : undefined
    const held = !!row.runId && !!row.nodeId && !row.judgeCardId && row.source !== 'prompt'
    const kind: HumanActionKind = row.limitRecovery || row.freshStart ? 'escalation' : row.monitor ? 'monitor' : row.judgeCardId ? 'decision' : row.source === 'inbox' ? 'message' : row.source === 'obligation' ? 'escalation' : held ? 'hold' : row.approval ? 'approval' : 'question'
    // 341 (4): "the agent wants to run: pgrep -fl founder-build", never "the agent asks: Requested: …".
    const text = row.limitRecovery || row.freshStart || kind === 'monitor' ? row.task
      // K1: Workspace's notice about an agent names it in its own words, like a nameless one.
      : (nameless || row.aboutAgent) && row.source === 'prompt' && !row.secret && !row.refused ? kind === 'approval' ? (row.task === 'needs approval' ? 'Approval needed' : `Approval needed: ${task}`) : row.task
      : row.secret ? `${owner} asks for ${row.secret.rotate ? 'a new value' : 'a secret'}: ${task}`
      : kind === 'approval' ?(row.task === 'needs approval' ? `${owner} needs approval` : `${owner} wants to ${task}`)
      : kind === 'decision' ? `${owner} needs a decision: ${task}`
      : kind === 'escalation' ? `${owner} needs you: ${task}`
      // 441 r3 (founder, 18 Oct): "the agent's command was blocked: secrets rotate", never "asks: The permission check refuse…".
      : row.refused ? nameless ? `A command was blocked: ${row.task}` : `${owner}'s command was blocked: ${row.task}`
      : kind === 'hold' ? `${run?.graph ?? row.runName ?? 'A run'} is waiting for your sign-off at ${stepName(row.nodeId!)}`
      : kind === 'message' ? `${owner} has ${/^\d/.test(task) ? task : `a ${task.replace(/^M/, 'm')}`}`
      // 410 (alpha audit S1): the question is the row and is never cut here: the item's two-line clamp (needs-you-item.css)
      // decides the ellipsis and its tooltip has the whole of it. A notice with no text reads like a pane's own prompt
      // ("asks a question"), never "asks: Recorded question".
      : row.task === 'Recorded question' ? `${owner} asks a question` : `${owner} asks: ${row.task}`
    out.push({
      id: row.id, kind, paneId: row.owner?.paneId, owner, text, at: row.at,
      verb: row.secret ? 'Enter secret…' : row.component ? 'Look at' : row.aboutAgent && row.owner?.paneId ? 'Open agent' : kind === 'monitor' || (row.dismiss && !row.owner?.paneId) ? 'Dismiss' : kind === 'decision' ? 'Decide…' : kind === 'hold' ? 'Open run' : kind === 'escalation' || kind === 'message' ? 'Open agent' : kind === 'approval' ? 'Approve in pane' : 'Answer in pane',
      runId: row.runId, judgeCardId: row.judgeCardId, ...(row.aboutAgent ? { about: true as const } : {}), ...(row.component ? { component: row.component } : {}), ...(row.ask ? { ask: row.ask } : {}), ...(row.secret ? { secret: row.secret } : {}),
      ...(itemClears(row).length ? { clears: itemClears(row) } : {}), ...(row.termsAccept ? { terms: true as const } : {}), ...(row.agentGone ? { gone: { how: row.agentGone, row } } : {}), ...(row.calm ? { calm: row.calm } : {}), ...(row.askSource ? { askSource: row.askSource } : {}),
      projectKey: agent ? projectKeyOf(agent) : row.projectId ?? run?.domainId ?? 'Unassigned', groupKey: agent ? groupKeyOf(agent) : undefined,
    })
  }
  return out.sort((a, b) => (a.at ?? Infinity) - (b.at ?? Infinity))
}

/** A hand-off older than this is history the Work rail may still list, but nobody is "waiting" on it (founder, 151 §3). */
export const WAIT_HORIZON_MS = 24 * 3_600_000

export interface AgentWaitInput {
  rows: WorkRow[]; agents: HomeAgent[]; runs?: GraphRunView[]; now?: number
  /** Latest answer per pane from outside the ledger (inbox DELIVERED / VERDICT / ACK lines, recorded final lines). A hand-off older than its recipient's answer is closed. */
  answeredAt?: Map<string, number>
  /** Hand-off text by receipt id, for the pre-assignment rule. */
  textOf?: (receiptId: string) => string | undefined
}
export function agentWaits({ rows, agents, runs = [], now = Date.now(), answeredAt, textOf }: AgentWaitInput): AgentWait[] {
  const byPane = new Map(agents.filter(a => a.paneId).map(a => [a.paneId!, a]))
  const out: AgentWait[] = []
  // An open hand-off counts when (152 §5): it is inside the horizon; its recipient resolves to a LIVE pane
  // (by pane id, then session id, then name + project, so an install restart's new session ids don't
  // double anyone; archived or exited targets drop out); the recipient has not answered since (inbox line
  // or recorded final line); and it is real work, not a pre-assignment.
  const live = (row: WorkRow): HomeAgent | undefined => {
    const target = row.owner && resolvePane(row.owner, agents)
    return target && target.paneId && target.state !== 'gone' && !(target as HomeAgent & { archived?: boolean }).archived ? target : undefined
  }
  const open = (row: WorkRow): { sender: string; recipient: HomeAgent } | undefined => {
    if (row.source !== 'delivery' || row.group === 'Done today' || row.group === 'Needs you' || !row.sender || !row.owner) return undefined
    if (row.at === undefined || now - row.at > WAIT_HORIZON_MS) return undefined
    const sender = resolvePane(row.sender, agents)?.paneId ?? row.sender.paneId
    const recipient = live(row)
    if (!sender || !recipient || sender === recipient.paneId) return undefined
    const answered = answeredAt?.get(recipient.paneId!)
    if (answered !== undefined && answered >= row.at) return undefined
    const text = row.receiptId ? textOf?.(row.receiptId) : undefined
    if (text !== undefined && isAssignment(row.glyph === 'review' || /review/i.test(row.state) ? 'review' : 'delegation', text)) return undefined
    return { sender, recipient }
  }
  // One wait per sender → recipient pair: the newest open hand-off stands for the thread, so a lead
  // that relayed to the same worker twenty times waits on one agent, not twenty messages.
  const newestPerPair = new Map<string, WorkRow>(), pairThreads = new Map<string, number>(), pairOf = new Map<WorkRow, { sender: string; recipient: HomeAgent }>()
  for (const row of rows) {
    const o = open(row)
    if (!o) continue
    pairOf.set(row, o)
    const key = `${o.sender}→${o.recipient.paneId}`
    pairThreads.set(key, (pairThreads.get(key) ?? 0) + 1)
    const held = newestPerPair.get(key)
    if (!held || (held.at ?? 0) < row.at!) newestPerPair.set(key, row)
  }
  const place = (paneId: string) => { const a = byPane.get(paneId); return { projectKey: projectKeyOf(a), groupKey: a ? groupKeyOf(a) : undefined } }
  for (const row of rows) {
    if (row.group === 'Done today' || row.group === 'Needs you') continue
    // A hand-off or review this agent sent and is still waiting on: only the newest open one per recipient.
    if (row.source === 'delivery') {
      const o = pairOf.get(row)
      if (!o) continue
      const key = `${o.sender}→${o.recipient.paneId}`
      if (newestPerPair.get(key) !== row) continue
      const other = nameOf(o.recipient)
      const review = row.glyph === 'review' || /review/i.test(row.state)
      const more = (pairThreads.get(key) ?? 1) - 1
      out.push({ id: `${row.id}:sender`, kind: review ? 'review' : 'handoff', paneId: o.sender, otherPaneId: o.recipient.paneId, otherName: other,
        text: `Waiting for ${other}: ${clip(row.task, 60)}${more ? ` (+${more} earlier)` : ''}`, at: row.at, ...place(o.sender) })
      // A message queued to the recipient that it hasn't opened yet.
      if (row.glyph === 'pending') {
        const from = row.sender?.title || nameOf(byPane.get(o.sender))
        out.push({ id: `${row.id}:recipient`, kind: 'message', paneId: o.recipient.paneId!, otherPaneId: o.sender, otherName: from,
          text: `Message from ${from} not opened yet`, at: row.at, ...place(o.recipient.paneId!) })
      }
      continue
    }
    // A graph step waiting on unfinished steps or on its reviewer.
    if (row.source === 'graph' && row.owner?.paneId && row.runId && row.nodeId && row.reason?.startsWith('Waiting for ')) {
      const run = runs.find(r => r.runId === row.runId)
      const deps = row.reason === `Waiting for ${Object.entries(run?.verifies ?? {}).find(([, t]) => t === row.nodeId)?.[0]}`
        ? [Object.entries(run!.verifies).find(([, t]) => t === row.nodeId)![0]]
        : (run?.edges[row.nodeId] ?? []).filter(dep => run!.nodes[dep] && run!.nodes[dep].state !== 'passed')
      for (const dep of deps.length ? deps : [row.reason.slice('Waiting for '.length)]) {
        const depPane = run?.nodes[dep]?.paneId
        const other = depPane ? nameOf(byPane.get(depPane), stepName(dep)) : stepName(dep)
        out.push({ id: `${row.id}:${dep}`, kind: 'step', paneId: row.owner.paneId, otherPaneId: depPane, otherName: other,
          text: `Waiting for ${other}: ${stepName(dep).toLowerCase()}`, at: row.at, ...place(row.owner.paneId) })
      }
    }
  }
  return out.sort((a, b) => (a.at ?? Infinity) - (b.at ?? Infinity))
}

/** Unique items per key. `keysOf` returns every level an item belongs to (pane, group, project). */
export function rollUp<T extends { id: string }>(items: T[], keysOf: (item: T) => Array<string | undefined>): Map<string, T[]> {
  const out = new Map<string, Map<string, T>>()
  for (const item of items) for (const key of new Set(keysOf(item))) {
    if (!key) continue
    if (!out.has(key)) out.set(key, new Map())
    out.get(key)!.set(item.id, item)
  }
  return new Map([...out].map(([k, v]) => [k, [...v.values()]]))
}

export const paneKey = (paneId: string) => `pane:${paneId}`
export const humanKeys = (a: HumanAction) => [a.paneId && paneKey(a.paneId), a.groupKey && `group:${a.groupKey}`, `project:${a.projectKey}`]
export const waitKeys = (w: AgentWait) => [paneKey(w.paneId), w.groupKey && `group:${w.groupKey}`, `project:${w.projectKey}`]

const KIND_NOUN: Record<HumanActionKind, [string, string]> = {
  approval: ['approval', 'approvals'], question: ['question', 'questions'], decision: ['decision', 'decisions'],
  escalation: ['request', 'requests'], hold: ['sign-off', 'sign-offs'], message: ['message waiting', 'messages waiting'],
  monitor: ['failing monitor', 'failing monitors'],
}
/** "3 things need you: 2 approvals, 1 question". */
export function humanActionSummary(items: HumanAction[]): string {
  if (!items.length) return ''
  const counts = new Map<HumanActionKind, number>()
  for (const i of items) counts.set(i.kind, (counts.get(i.kind) ?? 0) + 1)
  const parts = [...counts].map(([k, n]) => `${n} ${KIND_NOUN[k][n === 1 ? 0 : 1]}`)
  return `${items.length} ${items.length === 1 ? 'thing needs' : 'things need'} you: ${parts.join(', ')}`
}
/** "Waiting for Amira, Sam". */
export function agentWaitSummary(items: AgentWait[], now?: number): string {
  if (!items.length) return ''
  const names = [...new Set(items.map(i => i.otherName))]
  if (now === undefined) return `Waiting for ${names.length > 3 ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} others` : names.join(', ')}`
  // Tooltip (152 §5): who, since when. "Waiting for Amira (2 h), Sam (14 min)".
  const since = new Map<string, number>()
  for (const i of items) if (i.at !== undefined) since.set(i.otherName, Math.min(since.get(i.otherName) ?? Infinity, i.at))
  const part = (n: string) => since.has(n) ? `${n} (${ageLabel(since.get(n), now)})` : n
  return `Waiting for ${names.length > 6 ? `${names.slice(0, 6).map(part).join(', ')} and ${names.length - 6} more` : names.map(part).join(', ')}`
}

/** Age as a short label ("4 min", "2 h", "3 d"); empty when unknown. */
export function ageLabel(at: number | undefined, now: number): string {
  if (!at) return ''
  const m = Math.max(0, Math.round((now - at) / 60_000))
  return m < 60 ? `${m} min` : m < 48 * 60 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} d`
}
