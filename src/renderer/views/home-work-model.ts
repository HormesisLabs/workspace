import { FRESH_START_ACTION } from '../../shared/context-caps'
import type { TerminalTab } from '../stores/terminalStore'
import { leaves } from '../utils/splitTree'
import { neverReached, type AgentInteraction, type InteractionAgent } from '../../shared/agent-interactions'
import { findAgentByAnyId } from '../lib/pane-identity'
import { JUDGE_DISMISS_GONE_ACTION, approveBlocked, isApproveLabel, judgeAwaitsFounder, judgeThumbnail, type JudgeCard } from '../../shared/judge'
import type { AgentNotice, IntendedResponder } from '../../shared/agent-notification-policy'
import { COMPONENT_FOR_HUMAN_EVENT } from '../../shared/component-for-human'
import { LIMIT_STOP_ACTION } from '../../shared/limit-stop'
import { parseTermsAction } from '../../shared/terms-accept'
import { approvalAsk, askText, judgeNotAsk, markAnsweredAction, needsYouDiscardAction, needsYouDismissAction, NOT_A_QUESTION_ACTION } from '../../shared/needs-you-class'
import { monitorIncidentCount, monitorIncidentTitle, type MonitorIncidentNotice } from '../../shared/monitor-incident'
import { unresolvedAgentName } from '../../shared/agent-notice-presentation'
import { isNoticeAboutPane, noticePaneId } from '../../shared/notice-pane'
import { REFUSAL_RULE } from '../../shared/permission-refusal'
import type { GraphRunView } from './graph-model'
import { runActivity } from './graph-model'
import { dedupeHomeRuns, type HomeAgent } from './home-map-model'
import { openRequests, type WorkState } from './home-overview-model'
import { closesTask, finalAnswer } from '../../shared/answer-line'
import { handoffWhat, identityName, nodeWhat, OUTCOME, outcomeOf } from './home/work-row-words'
import { secretAskOf, secretAskTask, type SecretAsk } from '../lib/secret-ask'
import { isSecretAsk } from '../../shared/secrets'

export const WORK_GROUPS = ['Needs you', 'Working', 'In review', 'Waiting', 'Done today'] as const
export type WorkGroup = typeof WORK_GROUPS[number]
export interface WorkRow {
  limitRecovery?: Array<{ label: string; action: string; toastId: string }>
  /** 725: the grouped fresh-start item: one button per agent that is due, then Dismiss. */
  freshStart?: Array<{ label: string; action: string; toastId: string }>
  /** 519: Claude's terms screen: the item's own "Accept, training on" / "Accept, training off" actions (main checks the
   *  screen; the clicker chooses, card v3), and "All N" with the same pair when more than one pane waits on it. */
  termsAccept?: { toastId: string; on: string; off: string; all?: { count: number } }
  id: string; source: 'graph' | 'delivery' | 'obligation' | 'prompt' | 'activity' | 'inbox' | 'lane'
  task: string; group: WorkGroup; state: string; glyph: WorkState
  owner?: InteractionAgent; projectId?: string | null; provider?: string
  runId?: string; runName?: string; nodeId?: string; reason?: string
  attempt?: number; at?: number; receiptId?: string; details?: string
  /** 414: the task a delegation / review row stands for (one row per task, its newest brief). The ledger alone decides
   *  when such a row closes. */
  taskId?: string
  /** Delegation/review sender: rows read `sender → owner`. */
  sender?: InteractionAgent
  /** A judge card (J1): the row's action opens the viewer, not the pane. */
  judgeCardId?: string
  /** A lane (docs/PLAN-LANES.md): the record id and its state. */
  laneId?: string
  laneState?: string
  /** E1 (357): a lane row whose debtor (the party owing its next move) is not working now: what it does instead, in
   *  words (home/lane-debtor.ts). The Work list's word and the Tasks drawer's state read it; absent, the row runs. */
  debtor?: import('./home/lane-debtor').LaneDebtor
  /** Obligation rows only (founder.137 §2.1): the lead that owns the assignment, and the wake receipt that delivered
   *  it — `home-task-rows.ts` hosts the row on the first and dedupes it against the delivery named by the second. */
  lead?: { paneId: string }
  receipt?: string
  /** The card offers Approve (its choice labels include it); else the row offers Decide…. */
  judgeApprovable?: boolean
  /** 441 r3: a permission refusal's ask: `task` is what was refused, in plain words ("secrets rotate"). */
  refused?: true
  /** K1: Workspace's own notice about this agent (no agent notice; its pane in `source`, e.g. "moved and is waiting"):
   *  the row is that agent's and opens it, its words already name the agent (never "<agent> asks: <agent> …"), and it
   *  keeps its Dismiss. */
  aboutAgent?: true
  /** §14: the card's first image (or a pair's after), shown as the row's thumbnail. */
  judgeThumb?: string
  /** WS-027 r8: a parked agent message — the pane's session, so opening the row can focus its chip. */
  inboxSessionId?: string
  /** WS-027 r8: why the message waits — a likely draft, "Keep parked", or a countdown that ends at `redeliverAt`. */
  inbox?: { count: number; draft?: boolean; kept?: boolean; redeliverAt?: number }
  /** 222b: a Look-at item — the component pane it opens on the map's stage (its owner is the agent that opened it). */
  component?: { paneId: string }
  /** 230-r2 F3: what the human is asked to do, when it is more specific than the kind's word ("trust folder"). */
  ask?: string
  /** 341 (5): the item's one-click "Not a question" (main's toast action), when it carries one. */
  notAsk?: { toastId: string; action: string }
  /** 671: main's `calm` (`osc7501:<state>`): an ask read from the agent's words while its own status said it was not
   *  blocked. In Needs you without an alert; its row says so (`calmWords`). */
  calm?: string
  /** 671 r1 (D3): where the ask came from: a prompt in its pane, its last message, or sent through Workspace. */
  askSource?: 'prompt' | 'last-message' | 'declared'
  /** 341 (4): a permission prompt: `task` is what it asks in plain words ("run: pgrep …"), read "<agent> wants to …". */
  approval?: boolean
  /** 375: a Needs-you item whose asker's pane is not running (asleep, or closed after it asked): Open brings it back to
   *  answer, or names who answers instead. The card says so. */
  askerGone?: boolean
  /** 713: the asker of an ask in HIS Needs you is asleep or closed. The ask stays his; its row says "Agent gone" and
   *  links to wake or reopen the agent (`goneAsker`). */
  agentGone?: 'asleep' | 'closed'
  /** 713: an orphaned permission card: viewable and dismissable, never decidable. */
  orphaned?: true
  /** The notice a prompt row came from (its toast actions are addressed by it). */
  promptId?: string
  /** 375 r2: the item's attention key (prompt rows): names the ONE ask Open acts on. */
  attentionKey?: string
  /** 375 r2: Open found the asker cannot be resumed: the lead that took the ask, or nobody (`null`). */
  answerTo?: { paneId: string; name: string } | null
  /** 375 r5: such an item (transferred, or nobody to take it) is never closed by anything typed in a pane: the
   *  founder's one-click "Mark answered" (main's toast action) closes it. */
  markAnswered?: { toastId: string; action: string }
  /** 417: what the work WAS, for the Work list's title: the brief's own words (a hand-off), the graph and its step (a
   *  node). `task` stays the map's name for it (`workTaskTitle`); the list shows `what ?? task`. */
  what?: string
  /** 417: how it ended, in the worker's words (its DELIVERED / VERDICT line, else its report's first sentence). */
  outcome?: string
  /** 433: a `workspace.secrets.request`: every open of this row is the masked dialog (lib/secret-ask.ts), never a pane. */
  secret?: SecretAsk
  /** 438: a failing MONITOR (no asker, no pane): titled by the monitor, its count and last time as the reason, and
   *  cleared by Pause monitor / Snooze 2 h / Dismiss (main's toast actions on `toastId`) or by its next valid run. */
  monitor?: MonitorIncidentNotice & { toastId: string }
  /** 438: an item with no pane to answer in and nothing else that closes it (a source with no agent): the founder's
   *  Dismiss (main's toast action). */
  /** N1: `discard` marks the founder's Discard on an ASK (an escalation or a question whose asker has a pane, live or
   *  gone): the button says Discard and main closes that one item, typing nothing and learning nothing. Without it
   *  this is 438's Dismiss (an item with no pane to answer in). */
  dismiss?: { toastId: string; action: string; discard?: true }
}
/** 438: "14:32", local time, for a monitor row's "last" failure. */
const hhmm = (ms: number) => { const d = new Date(ms); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` }
/** WS-027 r8 #3: a parked message this old is a Needs-you item on Home and in the WORK panel. */
export const INBOX_NEEDS_YOU_AFTER_MS = 2 * 60_000
/** WS-027 r8: what pty-manager's inbox snapshot says about a pane's waiting messages. */
export interface WorkInboxEntry { count: number; oldestAt: number; reason: string; parkedSince?: number; redeliverAt?: number; draft?: boolean; kept?: boolean; plumbing?: boolean }
/** 282b: a parked message is a Needs-you item unless the human's own draft holds it or it is only plumbing for the agent. */
export const inboxNeedsHuman = (e: Pick<WorkInboxEntry, 'draft' | 'plumbing'>): boolean => !e.draft && !e.plumbing
/** "Message waiting · draft in composer" — the row's task line, one plain phrase (§16.4). */
export function inboxTask(e: Pick<WorkInboxEntry, 'count' | 'draft' | 'kept' | 'redeliverAt'>, now: number): string {
  const head = e.count === 1 ? 'Message waiting' : `${e.count} messages waiting`
  if (e.draft) return `${head} · draft in composer`
  if (e.kept) return `${head} · kept parked`
  if (e.redeliverAt !== undefined) {
    const s = Math.max(0, Math.ceil((e.redeliverAt - now) / 1000))
    return `${head} · delivers in ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
  }
  return head
}
/** A delegation/review unanswered this long is history, not open work — the
 *  same horizon agent-gc uses for an open handoff (OPEN_INTERACTION_HORIZON_MS
 *  in main/services/agent-gc.ts, which the renderer cannot import). */
export const OPEN_HANDOFF_HORIZON_MS = 72 * 3_600_000
/** What a recipient pane said last (`workspace.agents.lastMessage` / `GET /api/agents/last-message`). */
export interface WorkLastMessage { text: string | null; timestamp: number | null; turnEnded: boolean | null; turnStartedAt?: number | null }
export type WorkFinalLine = { kind: 'delivered' | 'not-delivered'; summary: string }
/** The assignment protocol's final line: `DELIVERED: …` or `NOT DELIVERED: …`, last non-empty line. */
export function finalLine(text: string | null | undefined): WorkFinalLine | undefined {
  // The last line answers the hand-off in any of the real formats (152 §5): `DELIVERED:`, `NOT DELIVERED:`,
  // `VERDICT: PASS|FAIL`, `**VERDICT**`, `ACK`. A FAIL verdict or NOT DELIVERED is the unhappy close.
  // 398: read by the shared rule (`shared/answer-line.ts`), the one the ledger's close logic uses.
  const a = finalAnswer(text)
  // 434e: an in-flight NOT DELIVERED ("waiting on Wade Z.'s review") does not end the hand-off: the row stays open.
  return a && closesTask(a) ? { kind: a.kind, summary: cleanWorkText(a.summary, 140) } : undefined
}
/**
 * §14c: a hand-off's row title is the lane or task, not the brief's first sentence. A lane id named in the brief
 * wins (`lane hr-live-card-icons` → "hr-live-card-icons", with its BRIEF § when given); otherwise the first line
 * without its addressing (`Orchestrator → the agent: …`, `BIG LEAD: …`), cut at the first sentence end.
 */
// Briefs are immutable across fleet polls. Bound both key count and retained text:
// an entry-only cap would keep megabytes of long delegation transcripts alive.
const taskTitles = new Map<string, string>()
const TITLE_CACHE_CHARS = 1_048_576
const TITLE_CACHE_ENTRIES = 512
let titleChars = 0
export function workTaskTitle(text: string | undefined): string {
  const key = text ?? ''
  const known = taskTitles.get(key)
  if (known !== undefined) return known
  const title = parseWorkTaskTitle(key)
  const cost = key.length + title.length
  if (cost <= TITLE_CACHE_CHARS) {
    while (taskTitles.size && (taskTitles.size >= TITLE_CACHE_ENTRIES || titleChars + cost > TITLE_CACHE_CHARS)) {
      const oldest = taskTitles.keys().next().value!
      titleChars -= oldest.length + taskTitles.get(oldest)!.length
      taskTitles.delete(oldest)
    }
    taskTitles.set(key, title)
    titleChars += cost
  }
  return title
}

function parseWorkTaskTitle(text: string | undefined): string {
  const raw = (text ?? '').replace(/```[\s\S]*?```/g, ' ')
  // 272b (founder: "where the heck is the task view?"): tasks are named in the mock's grammar ("193 · name scale at zoom-out").
  // 272 r2d (F1): the brief's own first line wins. LANE-RULES (1 Oct) opens every delegation with "Lane NNN · <short title>.";
  // a verifier's or a follow-up's brief also cites ANOTHER lane's folder, which is never this task's name.
  // Untruncated: the title is cut at 80 below, after a path or pointer is dropped (a 110 cut would end mid-sentence).
  const first = briefFirstLine(raw, 2000)
  // r2e: the header ends at its first sentence end (one-line briefs: "Lane 286 · drawer polish. Nils, the agent here. …"),
  // and keeps a round suffix ("Lane 272 r2d - focused recheck." → "272 r2d · focused recheck").
  const header = first.match(/^lane\s+(\d+[a-z0-9]*(?:\s+r\d+[a-z]?)?)\s*[·•:—–-]\s*(.+?)(?:[.!](?:\s|$)|$)/i)
  if (header) return cleanWorkText(`${header[1]} · ${header[2]}`, 80)
  // Otherwise the lane FOLDER (`tmp/next191/264-codex-chip/…`) names it, the first line being the PM's address to the worker
  // ("Nils, 264 came back REJECTED…"). A folder counts only if its number is the lane the first line names, or no lane is
  // named. It runs before the `lane` rule below, which would return the whole path ("lane 275 from tmp/…/BRIEF.md").
  const named = first.match(/\blane\s+(\d+[a-z0-9]*)\b/i)?.[1]
  const folder = [...raw.matchAll(/\btmp\/next\d+\/(\d+[a-z0-9]*)-([a-z0-9][a-z0-9-]*[a-z0-9])(?=[/\s:),.;'"`]|$)/gi)]
    .find(m => !named || m[1].toLowerCase() === named.toLowerCase())
  if (folder) return `${folder[1]} · ${folder[2].replace(/-/g, ' ')}`
  // r2d (F2): a brief that points at `<NAME>-BRIEF.md` is named by it ("E2E coverage 2"), never "Read docs/briefs/… in full".
  const briefFile = first.match(/(?:^|[\s/`"'(])([A-Z0-9][A-Z0-9_-]*?)[-_]BRIEF\.md\b/)?.[1]
  if (briefFile) {
    const name = briefFile.split(/[-_]+/).filter(Boolean).map(w => /\d/.test(w) && /[A-Z]/.test(w) ? w : w.toLowerCase()).join(' ')
    return name[0].toUpperCase() + name.slice(1)
  }
  const lane = raw.match(/\blane\b[^`"“'\n.]{0,24}?[`"“']?\b([a-z0-9][a-z0-9._/]*-[a-z0-9._/-]*[a-z0-9])/i)?.[1]
  // r2d (F2): never a path or a file ("lane 278, claude-screen.ts" named the task "claude-screen.ts")
  if (lane && !/^(?:tmp|docs)\/|\.md\b|\.[a-z]{1,5}$/i.test(lane)) {
    const section = raw.match(/§\s*(\d+[a-z]?)/i)?.[1]
    return section ? `${lane} · §${section}` : lane
  }
  const unaddressed = first
    // the greeting ("Hana, the agent here.") and the vocative ("Nils, …"): who is spoken to, never the task
    .replace(/^[A-Z][\p{L}'’-]{0,20}(?:\s[A-Z]\.)?,\s+[A-Z][\p{L}.'’ -]{0,40}?\s+here[.!:]\s*/u, '')
    .replace(/^(?!(?:Today|Tomorrow|Tonight|Please|Also|Now|First|Then|Next|Again|Finally|Meanwhile|Note|However|Okay|OK|Yes|No|So|Sorry|Thanks|Great|Good|Done|Right)\b)[A-Z][\p{L}'’-]{1,20}(?:\s[A-Z]\.)?,\s+(?=\S)/u, '')
    .replace(/^[^:→\n]{1,60}\s*(?:→|->)\s*[^:\n]{1,60}:\s*/, '')
    // 213: the sender's sign-off, `the agent (PM): …` — a name, never the task (every PM row read "the agent (PM)").
    .replace(/^[A-Z][\p{L}.'’ -]{0,40}\s\([^()\n]{1,24}\):\s*/u, '')
    .replace(/^[A-Z][A-Z0-9 ]{1,24}:\s*/, '')
  // r2d (F2): a sentence that only points at a file ("Your brief is in .agent-state/X.md (… section).", "Read a/b.md in full")
  // is skipped for the next one, and any path left in the title is dropped: a task is never named by a file path.
  // r2e: a pointer is a whole clause ("Read a/b.md in full."), never "Read README.md and fix the build"; only a path with a
  // directory is dropped from a title (a bare README.md stays), and a URL is never a path.
  const DIRPATH = String.raw`(?:~|\.{1,2})?\/?(?:[\w.@~-]+\/)+[\w.@~-]+\.\w+`
  const PATH = String.raw`${DIRPATH}|[\w-]+\.md\b`
  const urls: string[] = []
  const unaddressedSafe = unaddressed.replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, u => `\u0000${urls.push(u) - 1}\u0000`)
  const pointed = unaddressedSafe.replace(new RegExp(String.raw`^(?:new task[.:]\s*)?(?:(?:please\s+)?(?:read|open|see|follow)\s+(?:${PATH})(?:\s+in full)?(?:\s+(?:and\s+)?follow it(?:\s+exactly)?)?|(?:(?:please\s+)?read\s+)?your brief(?:\s+is)?\s+(?:in|at)\s+(?:${PATH})?(?:\s*\([^)]*\))?)\s*(?:[.:;,](?:\s+|$)|$)`, 'i'), '')
    // what follows a pointer is often a numbered part ("TASK 1: the debug-ZIP library …"): the label is not the name
    .replace(/^(?:task|step|part)\s*\d+[a-z]?\s*[:.]\s*/i, '')
  // a directory path too (`~/Work/X-captures/<uid>/`, which cleanWorkText leaves as "/Work/X-captures/ / /")
  const DIR = String.raw`(?:~|\.{1,2})?\/(?:[\w.@~-]+\/)+(?:\s*\/)*`
  const bare = (pointed || unaddressedSafe).replace(new RegExp(String.raw`\s*\(?\b(?:in|at|from|per)?\s*(?:${DIRPATH}|${DIR})\)?`, 'gi'), '')
    .replace(/\u0000(\d+)\u0000/g, (_, i) => urls[+i]).replace(/\s{2,}/g, ' ').trim()
  const sentence = bare.split(/(?<=[a-z0-9)]|[A-Z]{2})[.!?](?:\s|$)|\s[—–]\s|:\s/)[0]?.trim() ?? ''
  const title = cleanWorkText(sentence.length >= 8 ? sentence : bare, 80)
  return title ? title[0].toUpperCase() + title.slice(1) : ''
}


/** The judge store's pending cards as Needs-you rows, one per card (§14b): titled by the card, owned by its agent. */
export function judgeWorkRows(cards: JudgeCard[], owner: (paneId?: string, fallback?: InteractionAgent) => InteractionAgent | undefined, isKnown: (paneId: string) => boolean = () => false): WorkRow[] {
  return cards.filter(judgeAwaitsFounder).sort((a, b) => a.createdAt.localeCompare(b.createdAt)).map(c => {
    const p = c.provenance
    const fallback = p.paneId ? { paneId: p.paneId, sessionId: p.sessionId ?? '', title: cleanWorkText((p.agentName ?? '').replace(/\s+[—–-]\s+Agent$/, ''), 65), projectId: p.projectId ?? undefined, group: p.group ?? undefined } as InteractionAgent : undefined
    const known = owner(p.paneId ?? undefined, fallback)
    const notAsk = judgeNotAsk(c)
    return {
      id: `judge:${c.id}`, source: 'prompt' as const, task: cleanWorkText(c.title, 120) || cleanWorkText(c.question, 120) || 'Decision',
      details: c.question, group: 'Needs you' as const, state: 'Needs you', glyph: 'needs-you' as const,
      // A pane this map doesn't know is named by the card's recorded agent, never `Agent 1a2b3c4d`.
      owner: p.paneId && isKnown(p.paneId) ? known : fallback ?? known,
      projectId: p.projectId, runId: p.runId ?? undefined, nodeId: p.nodeId ?? undefined, at: Date.parse(c.createdAt) || undefined,
      judgeCardId: c.id, judgeApprovable: c.choices.approve && !approveBlocked(c),
      // 713: a permission card whose pane went: nothing to decide; his Dismiss is what removes it.
      ...(c.orphaned ? { orphaned: true as const, agentGone: 'closed' as const, dismiss: { toastId: `judge:${c.id}`, action: JUDGE_DISMISS_GONE_ACTION + c.id } } : {}),
      // 341 r2/r3 (verdict P2): "Not a question" on a judge row too. It teaches (agent × judge) and main withdraws the
      // card (judge-service), so the row leaves with it; this agent's later cards are withdrawn as they are posted.
      ...(notAsk && !c.orphaned ? { notAsk } : {}),
      // 563: the shared rule (a video's poster, never a video file an <img> cannot draw).
      judgeThumb: judgeThumbnail(c),
    }
  })
}

/** First line of a brief, skipping a leading `You are <name>.` identity line. */
export function briefFirstLine(text: string | undefined, limit?: number): string {
  const lines = (text ?? '').replace(/```[\s\S]*?```/g, ' ').split('\n').map(l => cleanWorkText(l, limit)).filter(Boolean)
  return (lines.length > 1 && /^you are\b.{1,60}$/i.test(lines[0]) ? lines[1] : lines[0]) ?? ''
}
/** Read-only projection of the shipped obligation API. No tracking mutations. */
export interface WorkObligation {
  assignmentId: string; obligationId: string; state: 'active' | 'paused' | 'completed' | 'cancelled'
  owner: { paneId: string }; nextActor: { paneId: string }; label: string; kind: string
  attempt: string; awaited: string; deliveryState: string
  /** 389 r2 `ask`: its worker is archived or closed, so the assignment's lead holds the ask (`heldBy`; the resolver is
   *  then that lead) or sent it back to the human (`sentUp`, the reason). */
  blocker?: { reason: string; resolver: { paneId: string } | 'human'; recovery: string; ask?: { heldBy?: { paneId: string; name: string }; closed?: boolean; sentUp?: string } }
  /** founder.137 §2.1. All read-only projections of fields the `Assignment`/`Obligation` records already store, added
   *  so Home can host the row on its lead, fold it into its run's row, age it, and recognise the delivery its own wake
   *  receipt produced. Optional throughout: a snapshot taken before the widening simply has none of them. */
  lead?: { paneId: string }; parentRunId?: string; parentNodeId?: string; at?: number; receipt?: string
}
export interface WorkPrompt {
  id: string; attentionKey?: string; title: string; detail?: string; createdAt: number
  pending: boolean; resolvedAt?: number; intendedResponder?: IntendedResponder; agentNotice?: AgentNotice
  attention?: { admission?: string }
  judge?: { cardId: string; choices?: string[] }
  /** Where the notice points; a Look-at item's `paneId` is its component pane (222). */
  source?: { paneId?: string; tabId?: string; domainId?: string }
  /** Main's presentation: names the agent when its pane is not on the map (282). */
  presentation?: { agent?: { name?: string }; kind?: string; action?: string; summary?: string; request?: string }
  /** The notice's buttons; 341 reads its "Not a question" action. */
  actions?: Array<{ label: string; action: string }>
  /** 671: main's `calm` (see WorkRow.calm). */
  calm?: string
  /** 671 r1: main's `askSource` (see WorkRow.askSource). */
  askSource?: 'prompt' | 'last-message' | 'declared'
  /** N1 r3: the newest toast id of the ask this prompt shows (notificationCenter `askId`). */
  askId?: string
}
/**
 * 282: one pending item = one row. A pane holds at most one native permission prompt, so every permission
 * notice from one agent is the same item, whatever key each hook event arrived under (the newest wins:
 * an answered prompt closes the row). Other notices keep their own attention key.
 */
export function promptItemKey(p: WorkPrompt): string {
  const n = p.agentNotice
  // 282 r2 (F2): a no-pane agent is told apart by its conversation before the tab (and never by its project).
  const agent = n?.kind === 'permission' ? n.paneId ?? (n.conversationId ? `conversation:${n.conversationId}` : undefined) ?? p.source?.tabId ?? n.sessionId : undefined
  return agent ? `permission:${agent}` : p.attentionKey ?? p.id
}
/**
 * 275 r3 (PM ruling): THE Needs-you rule, one predicate per source. `workRows` builds the Needs-you list with these and
 * the status bar's "N need you" chip counts with them (`needsYouCount`, views/home/needs-you.ts), so the chip can never
 * count an item the list does not show. A sticky notice nobody has to answer ("Update ready", a digest, Capacity) is not
 * one of them: it stays in the toast backlog.
 */
export const promptNeedsYou = (p: Pick<WorkPrompt, 'pending' | 'resolvedAt' | 'intendedResponder' | 'attention' | 'agentNotice'>): boolean => {
  if (!p.pending || p.resolvedAt || p.intendedResponder?.kind !== 'human' || p.attention?.admission === 'none') return false
  const n = p.agentNotice
  // Reconcile known legacy noise without declaring an ambiguous old request settled.
  if (!p.attention?.admission && n?.kind === 'question') {
    if (n.humanRequest?.basis === 'native-permission' || n.humanRequest?.basis === 'direct-user') return true
    if (n.turnWait?.stated && n.turnWait.asksNothing === true) return false
  }
  return true
}
export const obligationNeedsYou = (r: Pick<WorkObligation, 'state' | 'blocker'>): boolean =>
  (r.state === 'active' || r.state === 'paused') && r.blocker?.resolver === 'human'
// Delivery age is not human-only authority. Parked messages remain on the recipient's board.
export const inboxNeedsYou = (_e: WorkInboxEntry, _now: number): boolean => false
/** 282 r2 (F4): the newest event per item wins by createdAt, not by its position in [...history, ...pending]. Then the
 *  rule; with the judge store's cards given, a judge notice is the card's row, not a row of its own (§14b). */
export function needsYouPrompts(prompts: readonly WorkPrompt[], judgeCards?: readonly JudgeCard[]): WorkPrompt[] {
  const newest = new Map<string, WorkPrompt>()
  for (const p of prompts) {
    const key = promptItemKey(p), held = newest.get(key)
    if (!held || p.createdAt >= held.createdAt) newest.set(key, p)
  }
  return [...newest.values()].filter(p => promptNeedsYou(p) && !(judgeCards && p.judge))
}
/** The prompts `workRows` reads, from the notification store: its audit trail plus what is still pending. */
export const workPromptsOf = (s: { history?: readonly unknown[]; pending?: readonly unknown[] }): WorkPrompt[] =>
  [...(s.history ?? []), ...(s.pending ?? [])] as WorkPrompt[]
/** 230-r2 F3: a Claude dialog holding an agent (agent-dialog-notice, incident `dialog:<session>:<kind>`) in the card's words. */
const DIALOG_ASK: Record<string, string> = { 'codex-update': 'choose an update option', trust: 'trust folder', login: 'sign in', theme: 'pick a text style', 'api-key': 'approve API key', bypass: 'accept bypass mode' }
export function dialogAsk(notice: AgentNotice | undefined): string | undefined {
  if (notice?.sourceEvent !== 'agent-dialog') return undefined
  return dialogKindAsk(notice.incidentId?.split(':').pop() ?? '')
}
/** 373: the same words from a dialog KIND (an agent row's `dialog`, main's DialogWatch). */
export const dialogKindAsk = (kind: string): string => DIALOG_ASK[kind] ?? 'answer its screen'
/** 235: the map cleans the same few hundred strings (names, subjects, status lines) on every render, pan and zoom frame; the
 *  regex chain below was the map's top self-time at the founder's size (≈11 % of a pan). Pure in (value, limit): memoized,
 *  bounded (cleared when full, so a long session never grows it). */
const CLEAN_CACHE_MAX = 4000
/** 235 r2 (verifier F): callers also pass whole briefs (~20 KB); 4 000 of those held 155 MB. Only short texts (the map's
 *  names, subjects and status lines) are cached, so the cache stays under ~16 MB whatever it is fed. */
const CLEAN_CACHE_MAX_CHARS = 2000
const cleanCache = new Map<string, string>()
/** Test hook: the number of cached entries. */
export const cleanWorkTextCacheSize = (): number => cleanCache.size
/** 433: a secret request's task: its NAME exactly (underscores kept), then its project, cleaned like any label. */
function secretTaskText(title: string | undefined): string {
  const s = secretAskTask(title)
  return s ? `${s.name}${s.project ? ` · ${cleanWorkText(s.project)}` : ''}` : cleanWorkText(title)
}
export function cleanWorkText(value: string | undefined, limit = 110): string {
  if ((value?.length ?? 0) > CLEAN_CACHE_MAX_CHARS) return cleanWorkTextUncached(value, limit)
  const key = `${limit}\u0000${value ?? ''}`
  const hit = cleanCache.get(key)
  if (hit !== undefined) return hit
  if (cleanCache.size >= CLEAN_CACHE_MAX) cleanCache.clear()
  const out = cleanWorkTextUncached(value, limit)
  cleanCache.set(key, out)
  return out
}
function cleanWorkTextUncached(value: string | undefined, limit: number): string {
  const text = (value ?? '').replace(/```[\s\S]*?```/g, ' ').replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/<[^>]+>/g, ' ')
    .replace(/(^|\n)\s*(?:#{1,6}\s*|[-*>]\s+|\d+[.)]\s+)/g, '$1').replace(/[*_`~]/g, '')
    .replace(/(?:\/Users\/|\/private\/|\/var\/)[^\s,;]+/g, ' ').replace(/\s+/g, ' ').trim()
  if (text.length <= limit) return text
  const end = text.slice(0, limit - 1).lastIndexOf(' ')
  return end > 0 ? `${text.slice(0, end).replace(/[,;:]$/, '')}…` : 'Long task name · see details'
}
export function workOwnerName(agent: Partial<HomeAgent> | undefined): string {
  const assigned = agent?.displayName || agent?.agentIdentity?.name
  if (assigned) return cleanWorkText(assigned, 65)
  const title = agent?.title
  if (title && !/^\s*\[|action required|permission required|needs your/i.test(title)) return cleanWorkText(title, 65)
  return agent?.paneId ? `Agent ${agent.paneId.slice(0, 8)}` : 'Unnamed agent'
}
/** 410 (alpha audit S1: "Rig Lead — Lead asks: Rig Lead — Lead needs your answer: Which colour should the…"): what a notice
 *  with no detail asks. Its title is main's HEADLINE ("<who> needs your answer: <question cut at 60>"), so the row named the
 *  agent twice and cut the question. The question is the presentation's `request`; from an older record, the headline less
 *  its "<who> needs …" summary. Nothing when the headline is only the summary (the caller then says "Recorded question"). */
/** 410 r2: a question's row carries the question WHOLE (cleaned, never cut at the other rows' 110): the row's two-line
 *  clamp decides the ellipsis and the tooltip has all of it. Judge, dialog and approval rows keep their limits. */
const QUESTION_WHOLE = Number.POSITIVE_INFINITY
function questionOf(p: WorkPrompt): string | undefined {
  const request = p.presentation?.request?.trim()
  if (request) return request
  const summary = p.presentation?.summary?.trim()
  if (!summary || !p.title.startsWith(summary)) return undefined
  return p.title.slice(summary.length).replace(/^\s*:\s*/, '').trim() || ' '
}
/** 713: every pane of every tab, whatever the map draws (a folded or Archived-tier pane is not on it): live, or asleep
 *  (its leaf is archived). A pane in no tab is closed. */
export type PaneRoster = ReadonlyMap<string, 'live' | 'asleep'>
export function paneRoster(tabs: readonly Pick<TerminalTab, 'tree'>[]): PaneRoster {
  const out = new Map<string, 'live' | 'asleep'>()
  for (const tab of tabs) for (const leaf of leaves(tab.tree)) out.set(leaf.id, leaf.archived ? 'asleep' : 'live')
  return out
}

/** 713: mark each Needs-you ask whose agent is asleep or closed, from the pane roster, never from what the map shows.
 *  No roster (tabs not read yet) marks nothing. A prompt row with no other way to clear it gets the founder's Dismiss:
 *  nothing else removes it now that it stays his. */
function markGoneAskers(rows: WorkRow[], known: Map<string, HomeAgent>, panes: PaneRoster | undefined): void {
  if (!panes?.size) return
  for (const row of rows) {
    const paneId = row.owner?.paneId
    if (row.source !== 'prompt' || row.group !== 'Needs you' || !paneId || row.component || row.monitor || row.limitRecovery || row.freshStart || row.termsAccept) continue
    delete row.askerGone
    const agent = known.get(paneId), pane = panes.get(paneId)
    // An orphaned card's request ended with its pane: it keeps the mark even if that pane is open again.
    if (!row.orphaned) delete row.agentGone
    // An agent drawn awake is live even before its tab reaches the store (a pane just opened).
    if (pane === 'live' || (agent && !agent.asleep)) continue
    row.agentGone = pane === 'asleep' || agent ? 'asleep' : 'closed'
    if (!row.judgeCardId && !row.secret && !row.dismiss && row.attentionKey) {
      const toastId = row.promptId
      if (toastId) row.dismiss = { toastId, action: needsYouDismissAction(row.attentionKey) }
    }
  }
}

export function workRows({ runs, agents, panes, receipts, obligations = [], prompts = [], judgeCards, inbox = {}, reports = {}, now }: {
  runs: GraphRunView[]; agents: HomeAgent[]; receipts: AgentInteraction[]
  /** 713: `paneRoster(tabs)`. */
  panes?: PaneRoster
  obligations?: WorkObligation[]; prompts?: WorkPrompt[]
  /** §14b: the judge store's cards. When given, they are the Needs-you decisions (one row per pending card)
   *  and judge notices are not rows of their own. */
  judgeCards?: JudgeCard[]
  /** WS-027 r8: parked agent messages per pane session (inboxStore). */
  inbox?: Record<string, WorkInboxEntry>
  /** Last message per recipient paneId; closes handoffs reported DELIVERED / NOT DELIVERED. */
  reports?: Record<string, WorkLastMessage>; now: number
}): { rows: WorkRow[]; unconfirmedRequests: number } {
  const rows: WorkRow[] = [], day = new Date(now); day.setHours(0, 0, 0, 0)
  const known = new Map(agents.filter(a => a.paneId).map(a => [a.paneId!, a]))
  const owner = (paneId?: string, fallback?: InteractionAgent): InteractionAgent | undefined => {
    const a = paneId ? known.get(paneId) : undefined
    if (a) return { ...a, title: workOwnerName(a) }
    return paneId ? { ...fallback, paneId, sessionId: fallback?.sessionId ?? '', title: workOwnerName({ paneId }) } : undefined
  }
  // 282: a notice whose pane is not on the map still names its agent (main's presentation, else its session), never "An agent".
  const promptOwner = (p: WorkPrompt): InteractionAgent | undefined => {
    const n = p.agentNotice
    // K1: a notice Workspace raises about an agent names it in `source` alone (shared/notice-pane.ts).
    if (!n) return owner(noticePaneId(p))
    const named = n.paneId ? known.get(n.paneId) : undefined
    if (named) return owner(n.paneId)
    const title = p.presentation?.agent?.name || unresolvedAgentName(n)
    return title ? { ...(n.paneId ? { paneId: n.paneId } : {}), sessionId: n.sessionId ?? '', title } : owner(n.paneId)
  }
  for (const run of dedupeHomeRuns(runs)) {
    const live = runActivity(run, now)
    const resume = (run as GraphRunView & { needsResume?: Array<{ node: string; reason?: string }> }).needsResume ?? []
    for (const [id, node] of Object.entries(run.nodes)) {
      const passed = node.state === 'passed', ended = passed || ['failed', 'cancelled', 'interrupted'].includes(node.state)
      const at = passed ? node.reportAt ?? run.finished?.at : node.state==='pending' ? undefined : node.promptAt
      if (ended && !(passed && at && at >= day.getTime() && at <= now)) continue
      if ((run.finished || run.interrupted) && !ended && !live.working.some(([key]) => key === id) && !live.waiting.some(([key]) => key === id)) continue
      const needsResume = resume.find(n => n.node === id)
      const dependencies = (run.edges[id] ?? []).filter(dep => run.nodes[dep]?.state !== 'passed')
      const reviewer = Object.entries(run.verifies).find(([, target]) => target === id)?.[0]
      const working = live.working.some(([key]) => key === id)
      const reviewing = !run.finished && !run.interrupted && (node.state === 'awaiting-verify' || !!run.verifies[id] && node.state === 'running')
      const repair = node.state === 'running' && node.attempts > 0 && !!node.lastVerdict
      const reason = needsResume ? cleanWorkText(needsResume.reason) || 'Paused after a restart'
        : node.state === 'awaiting-verify' && reviewer ? `Waiting for ${reviewer}`
        : dependencies.length && node.state === 'pending' ? `Waiting for ${dependencies.map(dep => `${dep}${run.nodes[dep]?.state === 'failed' ? ' (failed)' : ''}`).join(', ')}`
        : repair ? `After review FAIL: ${cleanWorkText(node.lastVerdict)}` : undefined
      const answer = prompts.filter(p => p.pending && !p.resolvedAt && (!!node.paneId && p.agentNotice?.paneId === node.paneId || p.agentNotice?.runId === run.runId && p.agentNotice?.nodeId === id)).sort((a,b)=>b.createdAt-a.createdAt)[0]?.intendedResponder
      const answerName = answer?.kind === 'lead' ? workOwnerName(findAgentByAnyId(agents, answer.sessionId)) : undefined
      const answerLabel = answer?.kind === 'human' ? 'Needs you' : answer?.kind === 'lead' && answerName !== 'Unnamed agent' ? `Waiting for ${answerName}` : 'Waiting'
      const state = passed ? 'Done' : needsResume ? 'Paused · Resume' : repair ? `${live.fresh && node.liveAgentState === 'starting' ? 'Starting · ' : ''}Attempt ${node.attempts + 1}`
        : reviewing ? node.state === 'awaiting-verify' ? 'Waiting for review' : 'Review assigned'
        : working ? 'Working' : live.fresh && node.liveAgentState === 'starting' ? 'Starting'
        : live.fresh && node.liveAgentState === 'blocked' ? 'Needs you'
        : node.state === 'pending' ? 'Not started' : live.fresh && node.liveAgentState === 'awaiting' ? answerLabel : live.fresh && node.liveAgentState === 'idle' ? 'Idle' : live.fresh && node.liveAgentState === 'monitoring' ? 'Monitoring' : 'No updates yet'
      const group: WorkGroup = passed ? 'Done today' : needsResume ? 'Waiting' : reviewing ? 'In review' : working ? 'Working' : 'Waiting'
      // 417: a finished step's pane is closed and off the map: it is named by the identity line Workspace wrote for it,
      // never "Agent 220b2340" while that exists.
      const named = node.paneId && !known.has(node.paneId) ? identityName(node.latestPrompt) : undefined
      const doer = named ? { paneId: node.paneId, sessionId: '', title: named } : owner(node.paneId)
      rows.push({ id: `node:${JSON.stringify([run.runId, id])}`, source: 'graph', what: nodeWhat(run.graph, id), ...(ended && outcomeOf(node.latestReport) ? { outcome: outcomeOf(node.latestReport) } : {}), task: `${id.replace(/_/g, ' ')} · ${cleanWorkText(repair ? node.lastVerdict : node.brief) || cleanWorkText(run.graph) || 'graph node'}`,
        details: [node.lastVerdict&&`Recorded review: ${node.lastVerdict}`, node.latestReport&&`Last report: ${node.latestReport}`, node.brief&&`Assignment: ${node.brief}`].filter(Boolean).join('\n\n'),
        group, state, glyph: passed ? 'accepted' : reviewing ? 'review' : working ? 'working' : 'waiting', owner: doer, projectId: run.domainId,
        provider: node.agent, runId: run.runId, runName: run.graph, nodeId: id, reason, attempt: node.attempts > 0 ? node.attempts + 1 : undefined, at })
    }
  }
  // 389 r3 (founder ruling): a blocked assignment whose ask its lead holds (the worker is archived or closed) is not the
  // founder's: no row at all until that lead re-raises it (`ask.sentUp`, resolver human again).
  for (const r of obligations.filter(r => (r.state === 'active' || r.state === 'paused') && !r.blocker?.ask?.heldBy)) {
    const human = obligationNeedsYou(r), actor = owner(r.nextActor.paneId)
    const working = r.state === 'active' && !r.blocker && r.awaited !== 'ack' && known.get(r.nextActor.paneId)?.state === 'working'
    const group: WorkGroup = human ? 'Needs you' : r.kind === 'review' && working ? 'In review' : working ? 'Working' : 'Waiting'
    rows.push({ id: `obligation:${r.obligationId}`, source: 'obligation', task: cleanWorkText(r.label) || 'Recorded assignment', group,
      // §2.1: without these the row cannot be matched to the run it belongs to, and `workRowRelated` never fires for it.
      runId: r.parentRunId, nodeId: r.parentNodeId, at: r.at, lead: r.lead, receipt: r.receipt,
      state: human ? 'Needs you' : r.state === 'paused' ? 'Paused' : r.awaited === 'ack' ? `Waiting for ${actor?.title ?? 'a reply'}` : working ? r.kind === 'review' ? 'In review' : 'Working' : `Waiting for ${actor?.title ?? 'a checkpoint'}`,
      glyph: human ? 'needs-you' : working ? r.kind === 'review' ? 'review' : 'working' : 'waiting', owner: actor, projectId: actor?.projectId,
      reason: cleanWorkText([r.blocker?.reason, human ? r.blocker?.ask?.sentUp : undefined].filter(Boolean).join(' · ')) || undefined })
  }
  rows.push(...handoffRows({ runs, receipts, now, owner, stateOf: paneId => paneId ? known.get(paneId)?.state : undefined }))
  // History beyond the open-handoff horizon: reachable from the message log, never open work.
  const stillOpen = new Set(openRequests(receipts).map(r => r.id))
  // 414 r2: the 72 h horizon hides hand-offs from before task ids only; an open TASK stays listed until it closes.
  const unconfirmedRequests = handoffs(receipts).filter(r => !r.taskId && stillOpen.has(r.id) && now - r.at > OPEN_HANDOFF_HORIZON_MS).length
  if (judgeCards) rows.push(...judgeWorkRows(judgeCards, owner, paneId => known.has(paneId)))
  // 275 r3: the shared Needs-you rule (newest event per item, human responder, judge cards own their notices).
  for (const p of needsYouPrompts(prompts, judgeCards)) {
    if (p.agentNotice?.sourceEvent === 'limit-stop' && p.agentNotice.limitStop) {
      rows.push({ id: `prompt:${p.attentionKey ?? p.id}`, source: 'prompt', task: p.title, details: p.detail,
        group: 'Needs you', state: 'Stopped on limit', glyph: 'needs-you', owner: promptOwner(p), projectId: p.source?.domainId,
        at: p.agentNotice.limitStop.at, ...(p.attentionKey ? { dismiss: { toastId: p.id, action: needsYouDismissAction(p.attentionKey) } } : {}), limitRecovery: [...(p.actions ?? []).filter(a => a.action.startsWith(LIMIT_STOP_ACTION)).map(a => ({ ...a, toastId: p.id })), ...(p.attentionKey ? [{ label: 'Dismiss', toastId: p.id, action: needsYouDismissAction(p.attentionKey) }] : [])] })
      continue
    }
    if (p.actions?.some(a => a.action.startsWith(FRESH_START_ACTION))) {
      rows.push({ id: `prompt:${p.attentionKey ?? p.id}`, source: 'prompt', task: p.title, details: p.detail, reason: p.detail,
        group: 'Needs you', state: 'Needs you', glyph: 'needs-you', at: p.createdAt, ...(p.attentionKey ? { attentionKey: p.attentionKey } : {}),
        freshStart: [...p.actions.filter(a => a.action.startsWith(FRESH_START_ACTION)).map(a => ({ ...a, toastId: p.id })), ...(p.attentionKey ? [{ label: 'Dismiss', toastId: p.id, action: needsYouDismissAction(p.attentionKey) }] : [])] })
      continue
    }
    // 438: a failing monitor is its own kind of row: never "<agent> asks: <the script's error>", never "Open to answer".
    const monitor = p.agentNotice?.monitor
    if (monitor) {
      rows.push({ id: `prompt:${p.attentionKey ?? p.id}`, source: 'prompt', task: cleanWorkText(p.title) || monitorIncidentTitle(monitor), details: p.detail,
        group: 'Needs you', state: 'Needs you', glyph: 'needs-you', projectId: p.source?.domainId, at: p.createdAt, reason: monitorIncidentCount(monitor, hhmm),
        ...(p.attentionKey ? { attentionKey: p.attentionKey } : {}), monitor: { ...monitor, toastId: p.id } })
      continue
    }
    const notAsk = p.actions?.find(a => a.action.startsWith(NOT_A_QUESTION_ACTION))
    // Both choices, or none: a notice that does not name both (raised before card v3) is answered in the pane.
    const termsOf = (t: 'ON' | 'OFF') => p.actions?.find(a => { const x = parseTermsAction(a.action); return !!x && !x.all && x.training === t })?.action
    const termsOn = termsOf('ON'), termsOff = termsOf('OFF')
    const dialog = dialogAsk(p.agentNotice)
    // 341 (4): a permission prompt reads as what it asks ("run: pgrep -fl founder-build"), never "asks: Requested: …".
    const approval = !dialog && !p.judge && (p.agentNotice?.kind === 'permission' || p.presentation?.kind === 'approval')
    // Only a named request: the presentation's action, or a detail that starts "Requested:" (never the unnamed boilerplate).
    const asked = approval ? approvalAsk(p.presentation?.action ?? (/^\s*Requested:/i.test(p.detail ?? '') ? askText(p.detail) : undefined)) : undefined
    // 433: a secret request (its own "Enter secret…" action) names the secret it asks for and opens the masked dialog.
    const secret = secretAskOf(p)
    // 441 r3 (founder, 18 Oct): a refusal's ask is titled by what was refused, never by its cut detail.
    const refused = !secret && !approval && p.agentNotice?.turnWait?.rule === REFUSAL_RULE ? cleanWorkText(p.agentNotice.turnWait.refused) || undefined : undefined
    const asker = promptOwner(p)
    const aboutAgent = isNoticeAboutPane(p) && !!asker?.paneId
    // 438 (ruling 5): a prompt with no pane to answer in (a source with no agent) and nothing else that closes it would
    // offer only "Open to answer", which goes nowhere: it gets the founder's Dismiss.
    const component = p.agentNotice?.sourceEvent === COMPONENT_FOR_HUMAN_EVENT && !!p.source?.paneId
    // N1 (founder, 3 Dec: "this remains and I can't close it … it should be some sort of generic discard"): every ask
    // (an escalation or a question) whose asker has a pane gets his Discard, whatever that agent is doing. Not a secret
    // (Decline), a decision card (its buttons), a permission prompt or a dialog (answered on its screen), or a terms
    // screen. r2 (review 3): an ask whose asker could not be resumed keeps Mark answered (he answered it) and gets
    // Discard too (he did not, and wants it gone): the journal tells the two apart.
    const discardable = !!asker?.paneId && !aboutAgent && p.agentNotice?.kind === 'question' && !secret && !isSecretAsk(p.agentNotice) && !p.agentNotice?.limitStop && !p.judge && !approval && !dialog && !component && !(termsOn && termsOff)
    // K1: Workspace's notice about an agent keeps its Dismiss beside the agent's pane (main gave it one).
    const dismiss = !p.attentionKey ? undefined
      // r3: by the id of the question the row shows now (a row refreshed in place keeps its first `id`).
      : discardable ? { toastId: p.askId ?? p.id, action: needsYouDiscardAction(p.attentionKey), discard: true as const }
      : (!asker?.paneId || aboutAgent) && !secret && !p.judge && !component && !p.agentNotice?.askerRecovery ? { toastId: p.id, action: needsYouDismissAction(p.attentionKey) } : undefined
    rows.push({ id: `prompt:${p.attentionKey ?? p.id}`, source: 'prompt', promptId: p.id, ...(secret ? { secret } : {}), ...(dismiss ? { dismiss } : {}), task: (secret ? secretTaskText(p.title) : refused ? refused : approval ? cleanWorkText(asked) || 'needs approval' : p.judge || dialog ? cleanWorkText(p.title) : cleanWorkText(askText(p.detail) || questionOf(p) || p.title, QUESTION_WHOLE)) || 'Recorded question', ...(approval ? { approval: true } : {}), ...(refused ? { refused: true as const } : {}), ...(dialog ? { ask: dialog } : {}), group: 'Needs you', state: 'Needs you', glyph: 'needs-you', owner: asker, ...(aboutAgent ? { aboutAgent: true as const } : {}), ...(known.size && noticePaneId(p) && !known.has(noticePaneId(p)!) ? { askerGone: true } : {}), ...(p.attentionKey ? { attentionKey: p.attentionKey } : {}), ...(p.agentNotice?.askerRecovery ? { answerTo: p.agentNotice.askerRecovery.state === 'lead' ? { paneId: p.agentNotice.askerRecovery.paneId, name: p.agentNotice.askerRecovery.name } : null, ...(p.attentionKey ? { markAnswered: { toastId: p.id, action: markAnsweredAction(p.attentionKey) } } : {}) } : {}), projectId: p.source?.domainId, runId: p.agentNotice?.runId, nodeId: p.agentNotice?.nodeId, at: p.createdAt, reason: cleanWorkText(p.intendedResponder?.kind === 'human' ? p.intendedResponder.reason : undefined),...(p.judge ? { judgeCardId: p.judge.cardId, judgeApprovable: (p.judge.choices ?? []).some(isApproveLabel) } : {}), ...(p.agentNotice?.sourceEvent === COMPONENT_FOR_HUMAN_EVENT && p.source?.paneId ? { component: { paneId: p.source.paneId } } : {}), ...(notAsk ? { notAsk: { toastId: p.id, action: notAsk.action } } : {}), ...(p.calm ? { calm: p.calm } : {}), ...(p.askSource ? { askSource: p.askSource } : {}), ...(termsOn && termsOff ? { termsAccept: { toastId: p.id, on: termsOn, off: termsOff } } : {}) })
  }
  markGoneAskers(rows, known, panes)
  // 519: "All N" on every terms row once more than one pane waits on that screen.
  const terms = rows.filter(r => r.termsAccept)
  if (terms.length > 1) for (const r of terms) r.termsAccept = { ...r.termsAccept!, all: { count: terms.length } }
  // WS-027 r8 #3: a message parked at a pane for over two minutes needs the human — send it, or say why it waits.
  // 282b (PM ruling, 1 Oct): except one held by the human's OWN draft (it waits on him by design: sending or clearing the
  // draft delivers it) and a delivery note for the agent itself (282 plumbing). Those stay a quiet chip on the pane.
  for (const [sessionId, e] of Object.entries(inbox)) {
    const since = e.parkedSince ?? e.oldestAt
    if (!e.count || now - since < INBOX_NEEDS_YOU_AFTER_MS || !inboxNeedsHuman(e)) continue
    const agent = findAgentByAnyId(agents, sessionId)
    rows.push({ id: `inbox:${sessionId}`, source: 'inbox', task: inboxTask(e, now), group: 'Waiting', state: 'Waiting', glyph: 'waiting',
      owner: owner(agent?.paneId, agent ? { paneId: agent.paneId, sessionId, title: workOwnerName(agent) } : undefined), projectId: agent?.projectId, at: since,
      reason: cleanWorkText(e.reason), inboxSessionId: sessionId, inbox: { count: e.count, draft: e.draft, kept: e.kept, redeliverAt: e.redeliverAt } })
  }
  // Activity without an assignment belongs on the map, not in the Work list.
  return { rows: applyWorkReports(rows, reports, now), unconfirmedRequests }
}
const handoffs = (receipts: AgentInteraction[]) =>
  [...new Map(receipts.map(r => [r.id, r])).values()].filter(r => (r.kind === 'delegation' || r.kind === 'review') && !r.id.startsWith('run:'))
const BUSY = new Set(['working', 'starting', 'blocked', 'awaiting', 'monitoring'])
/** 422: a live recipient that is not mid-task, as its card words it (lib/display-state.ts). Fixed words, never free text. */
const RESTING: Record<string, { glyph: WorkState; state: string }> = {
  monitoring: { glyph: 'monitoring', state: 'Monitoring' }, starting: { glyph: 'pending', state: 'Starting' },
  blocked: { glyph: 'waiting', state: 'Waiting' }, awaiting: { glyph: 'waiting', state: 'Waiting' },
}
const CLOSED_STATE: Record<NonNullable<AgentInteraction['closed']>['by'], string> = { 'pane-closed': 'Pane closed', delivered: 'Delivered', sender: 'Marked done', superseded: 'Replaced by a later brief' }
const SILENT_END = 'Finished a turn without reporting'
/** 414: an open task whose assignee's turn ended without a completion line. Said on the row; never a close. */
export const REPORTED_NOT_DONE = 'Reported, not marked done'
const startOfDay = (now: number) => { const day = new Date(now); day.setHours(0, 0, 0, 0); return day.getTime() }
/**
 * Delegations and reviews from the persisted interaction log (so they survive a
 * restart). Open = `openRequests` (not failed, no delivered reply) inside the
 * agent-gc open-handoff horizon. A handoff also closes when the graph node its
 * recipient runs finishes after it; `applyWorkReports` closes it on the
 * recipient's DELIVERED / NOT DELIVERED final line. Closed today → Done today.
 */
function handoffRows({ runs, receipts, now, owner, stateOf }: {
  runs: GraphRunView[]; receipts: AgentInteraction[]; now: number
  owner: (paneId?: string, fallback?: InteractionAgent) => InteractionAgent | undefined
  /** Live pane state; undefined when the recipient pane is not open. */
  stateOf: (paneId?: string) => string | undefined
}): WorkRow[] {
  const rows: WorkRow[] = [], today = startOfDay(now), all = handoffs(receipts)
  const open = new Set(openRequests(receipts).map(r => r.id))
  const nodeEnd = (paneId: string | undefined, after: number): number | undefined => {
    for (const run of runs) for (const node of Object.values(run.nodes)) {
      if (!paneId || node.paneId !== paneId || !['passed', 'failed', 'cancelled', 'interrupted'].includes(node.state)) continue
      const at = node.reportAt ?? run.finished?.at
      if (at && at >= after) return at
    }
    return undefined
  }
  // 414: a task is ONE row, its newest brief that was not refused (a retry or a re-send keeps the task's id).
  const newestOfTask = new Map<string, string>()
  // 524: a withdrawn brief is not open work either (it was taken back before it reached the agent).
  for (const r of all) if (r.taskId && !neverReached(r.status)) newestOfTask.set(r.taskId, r.id)
  for (const r of all) {
    // r2: the horizon is for hand-offs from before task ids. An open task is listed while the chips count it.
    if (neverReached(r.status) || (!r.taskId && now - r.at > OPEN_HANDOFF_HORIZON_MS)) continue
    if (r.taskId && newestOfTask.get(r.taskId) !== r.id) continue
    const recipient = owner(r.target.paneId, r.target), review = r.kind === 'review'
    // 417: what was asked, minus who speaks (this receipt's own sender or recipient), whole and sanitised.
    const what = handoffWhat(r.text, [r.source.title, r.target.title])
    const base = { source: 'delivery' as const, id: `delivery:${r.id}`, receiptId: r.id, ...(r.taskId ? { taskId: r.taskId } : {}), task: workTaskTitle(r.text) || (review ? 'Review request' : 'Delegated task'), ...(what ? { what } : {}), details: r.text,
      owner: recipient, sender: owner(r.source.paneId, r.source), projectId: r.target.projectId ?? recipient?.projectId }
    // 414 r2: a task ends as one thing. Its row (the newest brief) shows the close or the reply recorded on ANY of its
    // briefs, and nothing a graph node on the same pane did: the ledger alone says when a task is over.
    const kin = r.taskId ? all.filter(x => x.taskId === r.taskId) : [r], kinIds = new Set(kin.map(x => x.id))
    const closed = r.closed ?? kin.find(x => x.closed)?.closed
    const replyAt = closed || open.has(r.id) ? undefined : receipts.filter(x => x.kind === 'reply' && !!x.replyTo && kinIds.has(x.replyTo) && x.status === 'delivered').reduce((t, x) => Math.max(t, x.at), 0)
    // 213 B: a recorded close (pane closed · DELIVERED/DONE · marked done) is the hand-off's end: Done today, then gone.
    const closedAt = closed?.at || replyAt || (r.taskId ? undefined : nodeEnd(r.target.paneId, r.at))
    if (closedAt) {
      // 398: a NOT DELIVERED / VERDICT FAIL answer is the unhappy end, as the final-line close below already showed it;
      // a brief its sender replaced reads "Replaced by a later brief".
      if (closedAt >= today) rows.push({ ...base, group: 'Done today', glyph: closed?.failed ? 'failed' : 'accepted', at: closedAt,
        state: closed?.failed ? "Couldn't finish" : closed ? CLOSED_STATE[closed.by] : replyAt ? 'Replied' : 'Done', reason: closed?.evidence && closed.by !== 'superseded' ? cleanWorkText(closed.evidence, 140) : undefined,
        // 417: one fixed word from the completion line's keyword; a pane that only closed recorded no result.
        ...(closed?.by === 'delivered' && outcomeOf(closed.evidence) ? { outcome: outcomeOf(closed.evidence) } : {}) })
      continue
    }
    const state = stateOf(r.target.paneId), busy = !!state && BUSY.has(state)
    // 414: its last turn ended on this task with no completion line. A note on an OPEN row, while the agent rests.
    if (r.reported && !busy && r.status === 'delivered') { rows.push({ ...base, at: r.at, group: review ? 'In review' : 'Waiting', glyph: 'waiting', state: REPORTED_NOT_DONE, reason: cleanWorkText(r.reported.line, 140) }); continue }
    // 422: a brief is "Working" only while its recipient is mid-task. A recipient at its prompt with a background waiter,
    // stopped on a question or still starting is not working on it: the row says what its card says (416's display state)
    // and waits. An ask he can answer has its own Needs-you row; this row never joins that group.
    const resting = !review && busy && state !== 'working' ? RESTING[state!] : undefined
    rows.push({ ...base, at: r.at, group: r.status === 'pending' || resting ? 'Waiting' : busy && !review ? 'Working' : review ? 'In review' : 'Waiting',
      glyph: r.status === 'pending' ? 'pending' : resting ? resting.glyph : busy ? review ? 'review' : 'working' : 'waiting',
      state: r.status === 'pending' || !state || state === 'gone' ? 'Not opened yet'
        : resting ? resting.state : busy ? review ? 'In review' : 'Working' : review ? `Waiting for review by ${recipient?.title ?? 'the reviewer'}` : 'Sent' })
  }
  return rows
}
/** A handoff closed by its recipient's final line. Recorded once, keyed by receipt id,
 *  because the last message moves on: the recipient's next turn (or a restart that
 *  loses the in-memory report) must not reopen it. */
export interface WorkClose { kind: WorkFinalLine['kind']; summary: string; at: number }
export const WORK_CLOSES_KEY = 'hw.home.work-closes.v1'
const MAX_WORK_CLOSES = 500
/** Closes the current reports justify for open, delivered handoffs (not yet recorded). */
export function reportCloses(rows: WorkRow[], reports: Record<string, WorkLastMessage>): Record<string, WorkClose> {
  const out: Record<string, WorkClose> = {}
  for (const row of rows) {
    const report = row.owner?.paneId ? reports[row.owner.paneId] : undefined
    // 414: a task row closes on the ledger alone (main reads the same line and binds it to ONE task), so the rail, the
    // top chips and the cards count one open set. Only rows from before 414 still close here.
    if (row.taskId) continue
    if (row.source !== 'delivery' || !row.receiptId || row.group === 'Done today' || row.glyph === 'pending' || !row.at || !report?.turnEnded || !report.timestamp || report.timestamp < row.at) continue
    if (report.turnStartedAt != null && report.turnStartedAt < row.at) continue
    const line = finalLine(report.text)
    if (line) out[row.receiptId] = { kind: line.kind, summary: line.summary, at: report.timestamp }
  }
  return out
}
/** Apply recorded closes: open handoff rows become Done today (or drop when closed before today). */
export function applyWorkCloses(rows: WorkRow[], closes: Record<string, WorkClose>, now: number): WorkRow[] {
  const today = startOfDay(now)
  return rows.flatMap(row => {
    const close = row.receiptId ? closes[row.receiptId] : undefined
    if (row.source !== 'delivery' || row.group === 'Done today' || !close) return [row]
    if (close.at < today) return []
    const failed = close.kind === 'not-delivered'
    return [{ ...row, group: 'Done today' as const, glyph: failed ? 'failed' as const : 'accepted' as const, at: close.at,
      state: failed ? `Couldn't finish${close.summary ? `: ${close.summary}` : ''}` : 'Finished', reason: close.summary || undefined, outcome: failed ? OUTCOME.notDelivered : OUTCOME.delivered }]
  })
}
/** Close open handoffs whose recipient's turn, begun after the handoff, ended on a
 *  DELIVERED / NOT DELIVERED final line. Reports are keyed by recipient paneId;
 *  `closes` are the recorded ones and win over anything the reports say now. */
export function applyWorkReports(rows: WorkRow[], reports: Record<string, WorkLastMessage>, now: number, closes: Record<string, WorkClose> = {}): WorkRow[] {
  const closed = applyWorkCloses(rows, { ...reportCloses(rows, reports), ...closes }, now)
  return closed.map(row => {
    const report = row.owner?.paneId ? reports[row.owner.paneId] : undefined
    const silent = !row.taskId && row.source === 'delivery' && row.group !== 'Done today' && row.glyph !== 'pending' && !!row.at && !!report?.turnEnded && !!report.timestamp && report.timestamp >= row.at
      && (report.turnStartedAt == null || report.turnStartedAt >= row.at) && !finalLine(report.text)
    return silent ? { ...row, reason: SILENT_END } : row
  })
}
/** Bounded, versioned read of recorded closes; drops malformed entries and ones past the open-handoff horizon. */
export function readWorkCloses(raw: string | null, now: number): Record<string, WorkClose> {
  try {
    const data = raw && raw.length < 256_000 ? JSON.parse(raw) : undefined
    if (data?.version !== 1 || typeof data.closes !== 'object' || !data.closes) return {}
    const entries = Object.entries(data.closes as Record<string, Partial<WorkClose>>)
      .filter((e): e is [string, WorkClose] => (e[1]?.kind === 'delivered' || e[1]?.kind === 'not-delivered') && typeof e[1].summary === 'string' && Number.isFinite(e[1].at) && now - e[1].at! <= OPEN_HANDOFF_HORIZON_MS)
    return Object.fromEntries(entries.sort((x, y) => y[1].at - x[1].at).slice(0, MAX_WORK_CLOSES).map(([id, c]) => [id, { kind: c.kind, summary: c.summary.slice(0, 200), at: c.at }]))
  } catch { return {} }
}
export const serializeWorkCloses = (closes: Record<string, WorkClose>) => JSON.stringify({ version: 1, closes })
/** founder.137 §2.5: a Work item is related when it belongs to the selected pane, run, or HOME TASK ROW. `taskRowIds`
 *  is the selected row's `workRowIds` — membership, never a re-derivation, so Home and Work cannot disagree. */
export function workRowRelated(row: WorkRow, paneId?: string, runId?: string, taskRowIds?: readonly string[]): boolean {
  if (taskRowIds?.includes(row.id)) return true
  return !!paneId && row.owner?.paneId === paneId || !!runId && row.runId === runId
}
export function orderedWorkRows(rows: WorkRow[], order: Map<string, number>): WorkRow[] {
  for (const row of rows) if (!order.has(row.id)) order.set(row.id, order.size)
  return [...rows].sort((a, b) => WORK_GROUPS.indexOf(a.group) - WORK_GROUPS.indexOf(b.group) || order.get(a.id)! - order.get(b.id)!)
}
