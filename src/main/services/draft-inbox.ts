import { codexPromptHash } from './codex-delivery-evidence'
/**
 * Draft-safe delivery of agent-originated input (WS-027).
 *
 * Another agent's queueInput typed into the pane where the founder was writing
 * and destroyed the draft, three times in one morning. Readiness gating proves
 * the AGENT can take input; it says nothing about the HUMAN. So every
 * agent-originated submit goes through this inbox:
 *
 *  - the composer is untouched (no key press since Workspace last delivered)
 *    and nothing is waiting → type it now;
 *  - otherwise the message waits in the pane's FIFO inbox, shown as a
 *    "message waiting" chip, until the human clicks "Deliver now" or the
 *    agent reaches a hook boundary (takeForHook) — never typed onto a touched
 *    composer (r7).
 *
 * A delivery that pty-manager's last-moment guard refuses (the human pressed a
 * key after it started) goes back to the head of the queue. Nothing here ever
 * types on top of human text.
 *
 * Pure orchestration over a port, so the policy is tested without a terminal.
 */
import { DELIVERY_NOTICE_SOURCE } from '../../shared/delivery-plumbing'
import type { DeliverNowOutcome, HoldPrompt } from '../../shared/inbox-outcome'
import { senderName, type BriefSender } from './brief-cover'
import type { VerifiedRelay } from './human-prompts'
import type { RetainedInboxItem } from './retained-inbox-state'

export type { DeliverNowOutcome, HoldPrompt }

/** Proof from the inbox that this item never entered a hook/wake or typing attempt. */
export class InboxNotDispatchedError extends Error {}

export interface InboxDeliveryResult {
  typed: boolean
  submitted: boolean
  /** 'hook': handed to the agent at a hook boundary, never typed (r7). */
  method: 'bracketed-paste' | 'raw' | 'hook'
  /** 414, with `hook`: the boundary it was handed over at. A tool boundary is inside a running turn; a Stop is the
   *  turn's end; a wake reaches an idle agent and starts a turn. 582: `read`: the agent's own workspace.agents.inbox
   *  call returned it, inside a running turn. Not enumerable on a real result (hookResult). */
  boundary?: 'PostToolUse' | 'Stop' | 'wake' | 'read'
  typedAt?: number
  /** Nothing was typed: a human key press arrived first. */
  heldForHuman?: boolean
  /** 672b r4: nothing typed: the composer on screen was not the agent's own empty placeholder right before the write. */
  heldByComposer?: 'text' | 'unreadable'
  /** 672b r4: typed, and an Enter WAS written (submitted says whether the agent took it). */
  enterWritten?: boolean
  /** 571: nothing was typed: the live-agent budget holds the pane. It goes back first in line, `queued for a slot`. */
  heldForSlot?: boolean
  /** 595: nothing was typed: the agent's turn was found running at the last check before typing (a Codex rollout newer
   *  than the hook state). The inbox re-parks it like a working hold; never settled with this. */
  heldForTurn?: boolean
  /** Typed without an Enter, as asked (guard.submit false). */
  leftInComposer?: boolean
  /** Typed, but a key press before the Enter stopped the submit. */
  interruptedByHuman?: boolean
  /** Nothing typed or handed over: the sender's `stillWanted` said the message
   *  is stale (e.g. a restart "continue" after the agent already took a turn). */
  withdrawn?: boolean
  /** 524: who withdrew it: its sender or the human (`withdraw`), or Workspace (`stillWanted` false, a newer copy of a
   *  keyed message). Set whenever `withdrawn` is; not enumerable on a real result (withdrawnResult). */
  withdrawnBy?: InboxWithdrawer
  /** 524 R2: Workspace quit while it waited, and its bytes stay in the journal: the restarted inbox delivers them, with
   *  callbacks of its own. Neither delivered nor lost; whoever recorded it as waiting leaves it waiting. */
  retained?: boolean
  /** 532 R1: not queued: this inbox already holds this message (same journal id), restored by its other journal. That copy
   *  is its one owner and settles its receipt; the caller settles nothing. */
  ownedElsewhere?: boolean
  /** 278: typed, but the Enter was withheld, and why (pty-manager's TypeSubmitResult). */
  enterWithheld?: 'dialog' | 'prompt' | 'no-composer' | 'not-agent' | 'input-not-settled'
}

export type InboxWithdrawer = 'sender' | 'human' | 'workspace'
/** 524: what `withdraw` did. Refused once the message is with the agent: typing now, or handed to its hook. */
export type InboxWithdrawResult =
  | { ok: true; itemId: string; interactionId?: string }
  | { ok: false; code: 'not-found' | 'in-flight' | 'handed'; error: string }

export interface DeliveryGuard {
  /** 722c: called right after this delivery's text has been written into the pane. */
  onTyped?: () => void
  /** 561a: re-check after readiness waits, immediately before the first write. */
  stillWanted?: () => boolean
  /** 725: a typed command (`neverPark`): `stillWanted` is asked once more at its Enter, and a withdrawn one is erased. */
  command?: boolean
  /** Key presses after this moment stop the delivery. */
  requestedAt: number
  /** The human asked for this delivery (chip click): skip the quiet window. */
  humanRequested?: boolean
  /** false: type it but do NOT press Enter — the composer may hold the
   *  human's text, and only they may send that. Default true. */
  submit?: boolean
  /** 387: who the text is from, for the line typed before a brief that Claude Code would hand over as a bare paste
   *  (brief-cover.ts). `source` is the item's sender label, used when no fuller sender was given. */
  sender?: BriefSender
  source?: string
  /** 445: this is the one re-delivery of a brief Codex dropped as an unsent draft when its start died. */
  redelivery?: boolean
}

export type QuickHold =
  | { hold: false }
  /** `draft`: the composer likely holds the human's text (key presses that put
   *  text in it since their last submit or clear), so a click inserts without an
   *  Enter and idle redelivery never starts (r8 #4). Without `draft` the
   *  composer was only touched (navigation, a key during a delivery): idle
   *  redelivery may release it after `idleRedeliverMs` of quiet (r8 #2).
   *  `paused`: a harness hold (PLAN-CAPACITY-ALERTS `wall`: new turns paused on the
   *  account) — never idle-released; only the gate clearing or the human's click
   *  (Deliver now) lets it through (founder.170 review C1). */
  /** 595 `own`: Workspace's own typed message is still in the composer and Workspace sends it itself: not a draft, nothing
   *  for the human to do, and a click cannot type the next one beside it. */
  /** 672b `draftQuiet`: the composer may hold the human's text, but there is nothing to ASK now (a working Codex takes no
   *  typed message; a recall key's result is not drawn yet): the chip shows no draft choice, and a click still never
   *  types beside it. */
  | { hold: true; reason: string; draft?: boolean; paused?: boolean; dialog?: string; prompt?: HoldPrompt; own?: boolean; draftQuiet?: boolean }

/** What idle redelivery needs to know about the pane (r8 #2). */
export interface PaneQuiet {
  /** Last real human key press, or 0. */
  lastKeyAt: number
  /** Last agent output, or 0. */
  lastOutputAt: number
  /** The human hovered the pane (the chip resets its countdown), or 0. */
  lastHoverAt: number
}

export const CODEX_BRIEF_HOLD_LIMIT_MS = 15 * 60_000

export interface SerialInboxItem {
  id: string; text: string; createdAt: number; source?: string; sender?: BriefSender; replaceKey?: string
  interactionId?: string; dispatchedAt?: number; noticeAt?: number; unsubmitted?: boolean; hookOnly?: boolean; neverPark?: boolean
  /** 532 item 8: why Workspace cannot send its own typed brief itself (the composer changed since, or its Enter was not
   *  taken): the human must submit or clear it. Unset while Workspace may still send it. */
  ownStuck?: string
  /** 722 r3: written with a dispatch and removed once its outcome is recorded. Still there after a restart = nobody
   *  knows whether it was typed. */
  dispatchOpen?: true
  /** 722 r3: such a brief, restored: it waits and is typed only on the human's Deliver now. */
  askFirst?: true
}
/** 532 item 8: what `submitOwn` did with Workspace's own typed, unsubmitted brief. */
export type OwnBriefOutcome =
  /** Not now (the Codex turn still runs, a dialog is up): asked again at the next sweep. */
  | { kind: 'wait'; why: string }
  /** Workspace pressed Enter on its untouched text and Codex took it. */
  | { kind: 'submitted' }
  /** The composer is no longer provably Workspace's text: only the human may send or clear it. */
  | { kind: 'edited'; why: string }
  /** Enter pressed, never taken: never pressed again. */
  | { kind: 'failed'; why: string }
export interface SerialInboxPort {
  /** Synchronous receipt fence, checked after the last await before a deferred Enter. */
  isWithdrawn?(interactionId: string): boolean
  enabled(sessionId: string): boolean
  composerClearedAfter?(sessionId: string, at: number): boolean
  humanPending?(sessionId: string): boolean
  /** 532 item 8: send Workspace's own typed brief (see codex-own-brief.ts). Absent: the human submits or clears it. */
  submitOwn?(sessionId: string, claim: SerialInboxItem): Promise<OwnBriefOutcome>
  /** 532 item 8: Workspace sent it after all: the sender's receipt says so. */
  ownSent?(sessionId: string, claim: SerialInboxItem): Promise<void>
  notice?(sessionId: string, item: SerialInboxItem, reason: string, close?: boolean): Promise<void>
  ready?(sessionId: string): Promise<void>
  save(sessionId: string, item: SerialInboxItem): Promise<void>
  remove(itemId: string): Promise<void>
}

export interface InboxPort {
  /** 689: mail has waited `noHookAlertMs` at a pane no wake hook listens to: raise ONE Needs-you item (`alert`), or
   *  clear it (`null`) once the mail is gone, a hook is back or the human chose Keep parked. r2/r3: true only when the
   *  item was really raised (a window showed it) or cleared; anything else and the inbox asks again at the next sweep. */
  noHookAlert?(sessionId: string, alert: { waiting: number; since: number } | null): boolean
  /** Codex admits one outstanding automatic prompt; durable before any typing or parked acknowledgement. */
  serial?: SerialInboxPort
  exists(sessionId: string): boolean
  quickHold(sessionId: string, now: number): QuickHold
  /** 531: founder broadcasts wait for a Codex turn to end before entering its composer. */
  founderHold?(sessionId: string): string | undefined
  deliver(sessionId: string, text: string, guard: DeliveryGuard): Promise<InboxDeliveryResult>
  /** A message that will never be delivered (pane closed, app quit, inbox
   *  full, delivery threw). Called for every such message, awaited or not. */
  onUndelivered?(sessionId: string, itemId: string, err: Error): void
  /** r8 #2: quiet stamps for the idle countdown. Absent → no idle redelivery. */
  quiet?(sessionId: string): PaneQuiet | undefined
  /** r8 #2: `agentInbox.idleRedeliverMin` in ms; 0 = never (the r7 behaviour). */
  idleRedeliverMs?(): number
  /** 287: resolves once every byte the pane printed so far is on its screen mirror, so the next quickHold reads the
   *  screen as it is NOW. Awaited on Deliver now and every `promptRecheckMs` while a prompt holds the pane. */
  freshen?(sessionId: string): Promise<void>
  /** 277: may this pane's agent take its messages through a hook instead of typing? `wake`: idle, with a live wake
   *  poll (wake it now); `boundary`: mid-turn (its next PostToolUse/Stop takes them); null: type, as before.
   *  320: an idle agent whose wake cannot go now says why — `nohook`: no wake poll is listening (it ended); `backoff`:
   *  its poll is there but recent wakes showed no receipt, so it is not woken on its own for a while. */
  hookRoute?(sessionId: string): HookRoute | null
  /** 582: is this a Codex pane: an agent with a draft-safe composer and NO hook hand-over (hookRoute is always null
   *  there)? Then a hook-only message is typed draft-safe like any other message to it, as 531 does for the founder's;
   *  before 582 it waited for a hook that never comes and blocked its whole queue (the haven planner: 20 messages, the
   *  inbox cap). False or absent: hook-only waits for a hook (a Claude pane), and any other pane (a shell, where typing
   *  RUNS it) is never typed one. */
  typesHookOnly?(sessionId: string): boolean
  /** 277: wake the idle agent; it calls takeForWake when it releases. */
  wake?(sessionId: string): void
  /** 277 r2: the human's Deliver now for a hook-routed pane: release through its live wake poll now, whatever it is
   *  doing (never typed). False: no poll is listening; the messages keep waiting for its next hook. */
  forceWake?(sessionId: string): boolean
  /** 320: the human's Deliver now found no wake poll listening. May the head be TYPED (the click is consent)? Only
   *  into an idle agent's empty composer with no prompt or screen up; otherwise why not, in the chip's words. */
  clickMayType?(sessionId: string): { ok: true } | { ok: false; why: string; draft?: boolean }
  /** 532 item 4: keep a never-dispatched message with a receipt across a quit (by pane). True once it is durable. */
  retain?(sessionId: string, item: RetainedInboxItem): Promise<boolean>
  /** 595: the human chose "Send my draft first, then deliver": press Enter on THEIR composer as their own key (the click
   *  is their send), only where an Enter cannot answer a prompt or a screen. The waiting messages then follow by the
   *  pane's normal rules (a hook during that turn, or typed once it has ended). Absent: not offered. */
  sendDraft?(sessionId: string): Promise<{ ok: true } | { ok: false; why: string }>
}

/** 277/320: how a hook-routed pane takes its messages (see InboxPort.hookRoute). 330: `resuming` — a resumed Claude
 *  (woken from sleep, restored after a relaunch) whose session has sent no hook yet: its SessionStart(resume) poll
 *  takes the message; `resumeNoHook` — that poll did not arm within RESUME_HOOK_WAIT_MS. Neither is ever typed. */
export type HookRoute = 'wake' | 'boundary' | 'nohook' | 'backoff' | 'resuming' | 'resumeNoHook'

/** 330: how long a resumed Claude's SessionStart(resume) poll may take to arm before the chip says it never did. */
export const RESUME_HOOK_WAIT_MS = 90_000

export interface InboxItem {
  id: string
  text: string
  /** 531: set only by the renderer-only founder sender, never an agent's queueInput. */
  founder?: true
  /** 387: what Workspace's records say the sender is to this pane (its lead, the agent that opened it), for the hook hand-over. */
  standing?: string
  /** Verified founder relay (human-prompts.ts): the human's words Workspace recorded in the sender's pane. */
  relay?: VerifiedRelay
  createdAt: number
  reason: string
  source?: string
  /** 1 = next to go. */
  queuePosition: number
  /** When it was (last) parked; undefined while it is being delivered. */
  parkedSince?: number
  /** When idle redelivery will try it, if the pane stays quiet; undefined when a
   *  draft is likely, the human chose Keep parked, or idle redelivery is off. */
  redeliverAt?: number
  /** The composer likely holds the human's text: no countdown (r8 #4). */
  draft?: boolean
  /** The human chose "Keep parked": only Deliver now or a hook releases it. */
  kept?: boolean
  /** The hold is a harness pause (capacity wall): no countdown runs; it delivers when the pause lifts or on Deliver now. */
  paused?: boolean
  /** 230-r2 F4: held behind a Claude screen ("trust this folder"): delivered once someone answers it; Deliver now cannot pass it. */
  dialog?: string
  /** 287: the prompt rule and screen row that held it — live while it holds, else the last one seen when it was parked. */
  prompt?: HoldPrompt
  /** 277: waiting for the agent's own hook (next tool, end of turn, or a wake), never typed: no countdown. */
  viaHook?: boolean
}

/** 582: one message handed to the pane's own agent by its read (takeForRead): whole, with its sender as Workspace knows it. */
export interface InboxReadItem {
  id: string
  text: string
  createdAt: number
  source?: string
  standing?: string
  relay?: VerifiedRelay
  founder?: true
}

/** K1 r2: who is taking messages at a hook or wake: the Claude session id the hook (or the wake poll) carries, given only
 *  when it is the session the pane is bound to (pty-manager). A message bound to a conversation goes only to its own. */
export interface HookTaker {
  session?: string
}

/** K1 r3 (review r1 item 4): what a wake carries when the only message waiting is bound to the woken conversation. A
 *  wake's answer cannot be taken back once sent, and a /clear or resume before Claude reads it would hand it to another
 *  conversation, so a bound message never rides one (`takeForWake`). This names no task and asks nothing that matters
 *  in another conversation: it only starts the turn whose own Stop hook, inside the conversation, takes the message. */
export const WAKE_NUDGE = 'Workspace woke you to hand over a message meant for this conversation. It arrives when you end this turn: reply "Ready." and stop. If nothing arrives, there is nothing to do.'

export interface SubmitHandle {
  itemId: string
  /** Whether it had to wait, known once the first decision is made. */
  decided: Promise<{ parked: boolean; reason?: string; waiting: number }>
  /** Settles when the message is delivered (or can never be). */
  delivery: Promise<InboxDeliveryResult>
}

export interface InboxSnapshotEntry {
  count: number
  oldestAt: number
  reason: string
  /** r8: the head's parking, for the chip and Home. */
  parkedSince?: number
  redeliverAt?: number
  draft?: boolean
  kept?: boolean
  /** 230-r2 F4: the Claude screen the head waits behind. */
  dialog?: string
  /** 287: the prompt rule and screen row the head waits behind. */
  prompt?: HoldPrompt
  /** 282b: every waiting item is a delivery note for the agent itself (`tellSender`), nothing the human sent or must act on. */
  plumbing?: boolean
  /** 277/320: the head waits for the agent's own hook. */
  viaHook?: boolean
  /** 320: and no wake hook is listening in the pane (HOOK_REASON.nohook / noPoll): a click types it if it can. */
  noHook?: boolean
  /** 595: the human chose "Keep my draft, deliver after it": it waits for their draft, with nothing more to click. */
  afterDraft?: boolean
  /** 595: Workspace's own typed message is still in the composer; Workspace sends it itself (pty-manager sets it). */
  own?: boolean
}

interface Waiting extends Omit<InboxItem, 'queuePosition'> {
  /** 722 r3: `SerialInboxItem.askFirst`. */
  askFirst?: true
  /** 722 r2: when it was queued in this run (a restored brief keeps its old `createdAt`). */
  queuedAt?: number
  /** 722 r2: not tried again before this (a refusal that wrote nothing). */
  retryAt?: number
  /** 722 r2: the journal may still say dispatched although nothing was typed: save the waiting state again. */
  journalStale?: boolean
  /** Sticky even when an unconfirmed hook or typing attempt returns to the queue. */
  dispatchStarted?: boolean
  saved?: Promise<void>
  interactionId?: string
  noticeAt?: number
  parkedSince?: number
  onHandover?: () => void
  beforeDeliver?: () => Promise<void>
  onUndeliverable?: (reason: string) => Promise<void>
  stillWanted?: () => boolean
  neverPark?: boolean
  /** 296: only ever handed over by a hook, never typed (see submit). */
  hookOnly?: boolean
  /** K1 r2: for this one Claude conversation only (see submit's `conversation`). */
  conversation?: string
  /** K1 r3: a wake already went out to start the turn whose hook takes this bound message (`nudgeForWake`). */
  nudged?: boolean
  /** 387: the sender in Workspace's words, for the typed cover line (see DeliveryGuard.sender). */
  sender?: BriefSender
  /** 277: parked for a hook (see InboxItem.viaHook). */
  viaHook?: boolean
  /** 452: one waiting message per key in a pane's queue (see submit's `replaceKey`), and the order it was submitted in. */
  replaceKey?: string
  submitted?: number
  /** 582: its place in the pane's queue, kept while a read has it out: a read that fails merges it back by this key, so
   *  the order the reads settle in never reorders messages (the agent, 582 r1). Rising for appends; a message placed between
   *  two (a restored brief, a keyed replacement) takes a key between theirs. */
  order?: number
  resolve: (r: InboxDeliveryResult) => void
  reject: (e: Error) => void
  decide?: (d: { parked: boolean; reason?: string; waiting: number }) => void
}

/** 571: why a message waits at a pane the live-agent budget holds. The pane starts by itself; the message goes then. */
export const QUEUED_FOR_SLOT = 'queued for a slot'

/** 689: a pane's no-wake-hook outage (see DraftInbox.unheard). */
type Unheard = { since: number; rearmedAt?: number; alerted: boolean; asked?: boolean }

export const INBOX = {
  /** How often waiting inboxes are re-checked. */
  sweepMs: 1_000,
  /** Per pane: a flood of relays to an attended pane is a bug upstream. */
  maxPerPane: 20,
  /** r8 #2: the agent counts as idle after this much silence. */
  idleAfterMs: 30_000,
  /** r8 #2: the countdown length when the port has no setting. */
  idleRedeliverDefaultMs: 5 * 60_000,
  /** 287: while a prompt holds a pane, its screen is re-read (awaited, not the parse-so-far) this often. */
  promptRecheckMs: 5_000,
  /** 327: hook handovers a message may go out in without a receipt before it fails (the sender is told). */
  hookMaxMisses: 3,
  /** 689: a pane with mail and no wake hook listening this long is re-armed ONCE per outage, never by typing (r2): the
   *  slot path's re-check and a fresh ask to its wake. Claude's idle_prompt poll may come back by itself before. */
  noHookRearmMs: 60_000,
  /** 689: still unheard this long: ONE Needs-you item (only a person can reach a pane that typing alone could reach). */
  noHookAlertMs: 10 * 60_000,
}

/** The dialog label of the prompt hold (pty-manager's inboxQuickHold). */
export const ANSWER_A_PROMPT = 'answer a prompt'

/** 452: a combined Deliver now holds whole messages up to this many characters; the rest wait for the next click. */
export const COMBINED_MAX_CHARS = 48_000

function ageWords(ms: number): string {
  const min = Math.max(0, Math.round(ms / 60_000))
  if (min < 60) return `${min} min`
  const h = Math.floor(min / 60)
  return min % 60 ? `${h} h ${min % 60} min` : `${h} h`
}

/**
 * 452 (founder, 22 Oct): Deliver now on a pane with no wake hook typed only the FIRST message; the rest waited for hooks
 * that never came, so he clicked once per message. Now the click types them ALL as one message: in order, each labelled
 * `[i/N] From <sender> · waiting <age>` with its text whole. Pure. Whole messages only, never cut: the first always goes,
 * then each next one while the total stays within `maxChars`; what does not fit is counted in `left`.
 */
export function combineWaiting(items: ReadonlyArray<{ text: string; createdAt: number; source?: string; sender?: BriefSender }>, now: number, maxChars = COMBINED_MAX_CHARS): { text: string; count: number; left: number } {
  const n = items.length
  const head = `${n} messages were waiting for you. The human clicked Deliver now, so Workspace typed them here together, oldest first. Each one says who it is from; read each as that sender's message.`
  const parts: string[] = []
  let size = head.length
  for (const [i, item] of items.entries()) {
    const part = `[${i + 1}/${n}] From ${senderName(item.sender, item.source)} · waiting ${ageWords(now - item.createdAt)}:\n${item.text}`
    if (parts.length && size + part.length + 2 > maxChars) break
    parts.push(part)
    size += part.length + 2
  }
  const left = n - parts.length
  const tail = left ? `\n\n(${left} more ${left === 1 ? 'message is' : 'messages are'} still waiting: the human can click Deliver now again.)` : ''
  return { text: `${head}\n\n${parts.join('\n\n')}${tail}`, count: parts.length, left }
}

/** 532 item 7: the port's error says not a byte of the delivery was typed (pty-manager's readiness-gate errors). */
/** 722 r2: how long a Codex brief refused before a byte waits before the sweep tries it again (a click does not wait). */
export const NOT_READY_RETRY_MS = 15_000
/** …and how long after it was queued here a refusal still keeps it: past this the sender hears it failed (532 item 7). */
export const NOT_READY_LIMIT_MS = 5 * 60_000
/** 722 r3: why a restored brief whose dispatch has no recorded outcome waits for the human. */
export const ASK_FIRST_HOLD = 'Workspace restarted before it could record whether this was typed: check the pane, then Deliver now to send it'
export const neverTyped = (error: unknown): boolean => (error as { neverTyped?: unknown } | null)?.neverTyped === true

/** 532 item 8: why a Codex brief waits behind Workspace's own typed, unsubmitted one. Starts with UNSUBMITTED_HOLD only
 *  while the human must act (Needs-you reads it); while Workspace will send it itself, nobody must. */
export const UNSUBMITTED_HOLD = 'previous brief is still in the composer'
export const OWN_BRIEF_PENDING = 'Workspace typed the previous brief into the Codex composer and sends it itself when the current turn ends; this one follows (nothing for you to do)'
/** 595: why a message waits for a Codex pane: it is typed only at Codex's idle prompt, never into a running turn (that
 *  left briefs typed but unsent, and every later message parked behind them). Matches inboxGuidance's "agent is working". */
export const CODEX_WORKING_HOLD = 'the agent is working: Workspace types it into Codex the moment this turn ends (nothing for you to do)'
/** 672b: the same wait, with the human's text in Codex's composer: nothing is asked mid-turn, nothing is typed beside it. */
export const CODEX_WORKING_DRAFT_HOLD = 'the agent is working, and its composer holds your text: nothing is typed beside it; when this turn ends you choose to send your draft first or keep it'
/** 672b r3: keys in the composer may have left or brought text there that the agent does not show (a recall, an Enter, a
 *  cursor move, an interrupt, typing it has not drawn): nothing is typed until the composer is proven empty. */
export const RECALL_UNSEEN_HOLD = 'your last keys may have left or brought text into the composer that it does not show yet: nothing is typed until it is proven empty (send your line, or Ctrl-C on the idle agent clears it)'
/** 672b r4: why the last-moment screen check wrote nothing. */
export const COMPOSER_VETO_REASON: Record<'text' | 'unreadable', string> = {
  text: 'its composer shows text (a draft, a recalled or completed line): nothing typed beside it',
  unreadable: 'its composer is not showing the agent\'s own empty placeholder, so it cannot be proven empty: nothing typed',
}
/** 672b r3: the keys prove the composer empty; Workspace waits to SEE it empty (twice) before typing. Deliver now sends it. */
export const COMPOSER_SETTLING_HOLD = 'someone has used this pane: it is typed once its composer is seen empty (Deliver now sends it at once)'
/** 595: Codex is waiting on an approval or a question in its pane: typing (and its Enter) would answer it. */
export const CODEX_BLOCKED_HOLD = 'Codex is showing a prompt in this pane (an approval or a question), and typing would answer it; it is delivered once someone answers it there'
/** 595: Codex came back on its session picker (no conversation was recorded for the pane): a brief typed there is lost. */
export const CODEX_PICKER_HOLD = 'Codex is showing its session picker in this pane (no conversation was recorded for it): pick a conversation or start a new one there, and the message follows'
/** 595: the two ways on from a likely human draft (the chip offers both; a click never types beside it). */
export type DraftChoice = 'send-draft' | 'after-draft'
/** 595: the human chose "Keep my draft, deliver after it": nothing is typed until their draft is sent or cleared. */
export const AFTER_DRAFT_HOLD = 'kept for after your draft: delivered as soon as you send or clear what you are writing'

function unsubmittedReason(claim: SerialInboxItem, selfSend: boolean): string {
  if (selfSend && !claim.ownStuck) return OWN_BRIEF_PENDING
  return `${UNSUBMITTED_HOLD}${claim.ownStuck ? ` (${claim.ownStuck})` : ''}; submit or clear it before another delivery`
}

/** 287: what one pump did with the head of a queue. */
type PumpResult =
  | { kind: 'idle' }
  | { kind: 'busy' }
  | { kind: 'gone' }
  | { kind: 'held'; hold: Extract<QuickHold, { hold: true }> }
  | { kind: 'done'; result: InboxDeliveryResult }
  | { kind: 'error'; error: Error }
  /** 277: left for the agent's own hook, never typed. `woken`: Deliver now released it through the live wake poll.
   *  595 `draft`: the click could not type it because the composer likely holds the human's draft. */
  | { kind: 'hook'; woken: boolean; reason: string; draft?: boolean }
  /** 320: Deliver now typed the head because no wake hook was listening (the click is consent); `rest` still wait. */
  | { kind: 'typed-on-click'; result: InboxDeliveryResult; rest: number }

export class InboxFullError extends Error {
  constructor(count: number) {
    super(`this pane's inbox already holds ${count} undelivered messages; not queued`)
    this.name = 'InboxFullError'
  }
}

let seq = 0
/** 582: the next order key of a message appended to a queue (Waiting.order). */
let orderSeq = 0

/** 277: what the chip and the sender read while a message waits for a hook. */
export const HOOK_REASON = {
  wake: 'the agent is idle: Workspace is waking it through its hook (nothing is typed)',
  boundary: 'the agent is working: it gets the message at its next tool or when its turn ends (nothing is typed)',
  /** r2 F2: a wake went out but the agent's transcript never showed the message. */
  missed: 'Workspace woke the agent but did not see the message arrive: it waits for the agent\'s next hook (nothing is typed)',
  /** 327: handed to a PostToolUse/Stop hook, but the agent's transcript never showed it (the hook's reply was lost). */
  missedHook: 'Workspace handed it to the agent\'s hook but did not see it arrive: it goes again at the agent\'s next hook (nothing is typed)',
  /** r2 F2 / 320: Deliver now with no wake poll listening, and typing it was not safe (the reason is appended). */
  noPoll: 'no wake hook is listening in this pane (its wake poll ended)',
  /** 320: idle, and no wake poll is listening: nothing wakes it on its own. */
  nohook: 'the agent is idle, but no wake hook is listening in this pane (its wake poll ended), so Workspace cannot wake it: it gets this at its next turn, or click Deliver now to type it into its empty composer',
  /** 320: idle with a poll, but recent wakes showed no receipt: not woken on its own for a while. */
  backoff: 'the agent is idle; Workspace\'s last wake showed no receipt, so it waits before waking it again (nothing is typed): click Deliver now to wake it at once',
  /** Deliver now released it through the agent's wake hook; delivered once its transcript shows it. */
  forced: 'Workspace is handing it to the agent through its hook now (nothing is typed)',
  /** 296: a hook-only message to a pane with no hook route yet: it waits for the agent's next hook, never typed. */
  hookOnly: 'it goes only through the agent\'s own hooks: at its next tool, end of turn or wake (nothing is typed)',
  /** 330: a resumed agent (woken from sleep, or restored after a relaunch) whose session has sent no hook yet. */
  resuming: 'the agent is resuming: it gets this through its own wake hook as soon as its resumed session starts (nothing is typed)',
  /** 330: the resumed session's SessionStart poll never armed: nothing can wake it on its own. */
  resumeNoHook: `the agent resumed, but its wake hook did not start within ${RESUME_HOOK_WAIT_MS / 1000} s, so Workspace cannot wake it: it gets this at its next turn, or click Deliver now to type it into its empty composer`,
  /** 330: Deliver now on a resuming agent with no poll yet, and typing it was not safe (the reason is appended). */
  noPollResume: 'the resumed agent\'s wake hook has not started yet',
} as const

/** 320/330: the head waits with no wake hook listening (a click may type it): the chip's `noHook`. */
function noHookReason(reason: string): boolean {
  return reason === HOOK_REASON.nohook || reason === HOOK_REASON.resumeNoHook || reason.startsWith(HOOK_REASON.noPoll) || reason.startsWith(HOOK_REASON.noPollResume)
}

/** 414: a hook handover's result, with the boundary it was handed over at. The boundary is NOT enumerable: the result's
 *  shape (what a caller prints or spreads, and what every delivery test pins) stays `{ typed, submitted, method }`;
 *  only a reader that asks for `.boundary` on this very object sees it (queue-input-confirm's `deliveryOf`). */
/** RC353 r3 (726): message outcomes kept per pane for `outcomeOf` (the newest; a pane's queue is far shorter). */
const OUTCOMES_PER_PANE = 64

function hookResult(boundary?: 'PostToolUse' | 'Stop' | 'wake' | 'read'): InboxDeliveryResult {
  const result: InboxDeliveryResult = { typed: false, submitted: false, method: 'hook' }
  if (boundary) Object.defineProperty(result, 'boundary', { value: boundary, enumerable: false })
  return result
}

/** A withdrawn result. 524: who withdrew it rides along NOT enumerable, like `boundary` (hookResult): the shape every
 *  caller prints or spreads, and every delivery test pins, stays `{ typed, submitted, method, withdrawn }`. */
function withdrawnResult(by: InboxWithdrawer): InboxDeliveryResult {
  const result: InboxDeliveryResult = { typed: false, submitted: false, method: 'raw', withdrawn: true }
  Object.defineProperty(result, 'withdrawnBy', { value: by, enumerable: false })
  return result
}

/** 644 r2: why messages wait while a pane's terminal is replaced (`held`), and once its successor could not start (`failed`). */
export interface ReplacementWords { held: string; failed: string }
export const LIMIT_RECOVERY_WORDS: ReplacementWords = { held: 'waiting for limit recovery', failed: 'recovery could not start the agent; retry recovery' }
export const ACCOUNT_MOVE_WORDS: ReplacementWords = { held: 'waiting while the agent moves to another account', failed: 'the account move could not restart the agent; kept until it restarts' }

export class DraftInbox {
  private replacements = new Map<string, Waiting[]>()
  private replacementLocks = new Set<string>()
  /** 644 r2: the words a held message carries, per hold: limit recovery's by default, an account move's for a move. */
  private replacementWords = new Map<string, ReplacementWords>()
  private queues = new Map<string, Waiting[]>()
  /** RC353 (726): per pane, each recent message's outcome by its id: delivered for certain, or left typed with no Enter. */
  private outcomes = new Map<string, Map<string, { at: number; delivered: boolean }>>()
  private busy = new Set<string>()
  /** Panes whose human clicked "deliver": drain without the draft inference. */
  private forced = new Set<string>()
  /** Panes whose human chose "Keep parked" (r8 #2). */
  private kept = new Set<string>()
  /** 595: panes whose human chose "Keep my draft, deliver after it". */
  private afterDraft = new Set<string>()
  /** 287: when each prompt-held pane's screen was last re-read (awaited). */
  private rechecked = new Map<string, number>()
  /** 277: messages released to a wake poll, waiting for its receipt (settleWake). */
  private waking = new Map<string, Waiting[]>()
  /** 327: messages handed to a PostToolUse/Stop hook, per pane and handover, waiting for their receipt (settleHook). */
  private handing = new Map<string, Map<string, Waiting[]>>()
  /** 414: the hook event each handover went out at, by handover id. */
  /** 582: `read`: a handover to the agent's own workspace.agents.inbox read (takeForRead), settled by settleRead. */
  private handingAt = new Map<string, 'PostToolUse' | 'Stop' | 'read'>()
  /** 327: hook handovers each message went out in without a receipt (settleHook). */
  private hookMisses = new WeakMap<Waiting, number>()
  private readonly serialOutstanding = new Map<string, SerialInboxItem>()
  private readonly saving = new Set<string>()
  /** 722: claims whose Codex turn has completed, marked before completeSerialTurn's first await. */
  private readonly completedClaims = new WeakSet<SerialInboxItem>()
  /** 722c: claims whose delivery has written its text. */
  private readonly typedClaims = new WeakSet<SerialInboxItem>()
  /** 689: panes with mail and no wake hook listening (route nohook / resumeNoHook): since when, when this outage's one
   *  re-arm ran, and whether its Needs-you item is up (raised by the notice service, not merely asked for). r3: `asked`
   *  once the service was asked at all, so the record's end always reaches it (it may hold a retry). */
  private readonly unheard = new Map<string, Unheard>()
  private timer: ReturnType<typeof setInterval> | null = null

  constructor(private readonly port: InboxPort, private readonly now: () => number = () => Date.now()) {}

  /** `beforeDeliver` runs right before the bytes go out (after any wait), e.g.
   *  to anchor a transcript receipt at the moment of typing. */
  submit(
    sessionId: string,
    text: string,
    meta: {
      source?: string
      founder?: true
      interactionId?: string
      restored?: SerialInboxItem
      beforeDeliver?: () => Promise<void>
      /** 500: provisional handover, before receipt confirmation; preserves fast turn answers. Must not throw. */
      onHandover?: () => void
      /** Settle the sender's record when it can never be delivered (pane
       *  gone, app quitting). Awaited before the app goes down. */
      onUndeliverable?: (reason: string) => Promise<void>
      /** Asked right before the message is typed or handed to a hook, however
       *  long it waited: false withdraws it (resolved `withdrawn`, nothing typed). */
      stillWanted?: () => boolean
      /** Only ever typed at an idle prompt (a slash command): wherever it
       *  would park (at submit, on a hold, or when the human starts typing
       *  mid-delivery) it is withdrawn instead, so no hook takes it as text. */
      neverPark?: boolean
      /** 296: never typed — handed over only by the agent's own hook (a tool boundary, its Stop, or a wake). On a pane
       *  without a hook route yet it waits for one; a Deliver now cannot type it either. */
      hookOnly?: boolean
      /** K1 r2: for this one Claude conversation (session id) only. Hook-only on every pane (never typed, not on a Codex
       *  pane, not on a click), never handed to an inbox read, and handed over only to a hook or wake poll whose session id
       *  is this one (`HookTaker.session`); any other taker withdraws it (resolved `withdrawn`), so it never reaches
       *  another conversation's turn and its sender decides what follows. K1 r3: and only by a hook, synchronously in that
       *  conversation's turn: never in a wake's answer (a wake carries WAKE_NUDGE for it), and handed over ONCE: a
       *  handover with no receipt settles it `withdrawn`, never back in the queue. */
      conversation?: string
      /** 387: who this is from and under what standing, as Workspace knows it; typed before a brief that would
       *  otherwise reach a Claude agent as a paste with nothing said beside it. */
      sender?: BriefSender
      /** 452: at most ONE waiting message per key in this pane's queue. A message still waiting with the same key (not
       *  the head a delivery is typing) is REPLACED by this one, at its place in line, and settles `withdrawn`. The lane
       *  bus re-sent "Lane X is yours" every 30 min into a queue nobody drained: 16 of the agent's 18 were copies. */
      replaceKey?: string
      /** 532 R1: a message kept across a quit is queued again under its kept id, so another quit keeps the SAME row
       *  (retained-inbox-host.ts): one durable identity per message, however many restarts it waits through. */
      itemId?: string
    } = {},
  ): SubmitHandle {
    // 532 R1 (Kip's X6): a message with a journal identity (a restored Codex brief, a kept message re-queued) that this
    // inbox already holds, from the other journal, is never queued twice: the copy already here is its one owner. The
    // caller settles nothing for it (`ownedElsewhere`); the owner's own delivery settles its receipt.
    const knownId = meta.restored?.id ?? meta.itemId
    if (knownId !== undefined && this.holdsItem(knownId)) {
      const owned: InboxDeliveryResult = { typed: false, submitted: false, method: 'raw', ownedElsewhere: true }
      return { itemId: knownId, decided: Promise.resolve({ parked: true, reason: 'already waiting here (restored from its journal)', waiting: 0 }), delivery: Promise.resolve(owned) }
    }
    const queue = this.replacements.get(sessionId) ?? this.queues.get(sessionId) ?? []
    const replaces = meta.replaceKey !== undefined && queue.some((w, i) => w.replaceKey === meta.replaceKey && !(i === 0 && this.busy.has(sessionId)))
    if (queue.length >= INBOX.maxPerPane && !replaces) {
      const err = new InboxFullError(queue.length)
      const decided = Promise.reject(err)
      decided.catch(() => {}) // callers that only await delivery still see the error there
      return { itemId: '', decided, delivery: this.observed(sessionId, '', Promise.reject(err)) }
    }
    let item!: Waiting
    const delivery = new Promise<InboxDeliveryResult>((settle, reject) => {
      // RC353 (726): every settle of this item, from any path (typed, hook, wake, read, withdrawn), is noted once per pane.
      let noted = false
      const resolve = (r: InboxDeliveryResult) => { if (!noted) { noted = true; this.noteSettled(sessionId, item.id, r) } settle(r) }
      item = { id: meta.restored?.id ?? meta.itemId ?? `inbox-${Date.now().toString(36)}-${++seq}`, text, ...(meta.founder === true ? { founder: true } : {}), createdAt: meta.restored?.createdAt ?? this.now(), interactionId: meta.interactionId, noticeAt: meta.restored?.noticeAt, queuedAt: this.now(), ...(meta.restored?.askFirst ? { askFirst: meta.restored.askFirst } : {}), reason: 'waiting', source: meta.source, onHandover: meta.onHandover, beforeDeliver: meta.beforeDeliver, onUndeliverable: meta.onUndeliverable, stillWanted: meta.stillWanted, neverPark: meta.conversation === undefined ? meta.neverPark : undefined, hookOnly: meta.conversation !== undefined || (meta.hookOnly && !meta.neverPark), ...(meta.conversation !== undefined ? { conversation: meta.conversation } : {}), sender: meta.sender, ...(meta.replaceKey !== undefined ? { replaceKey: meta.replaceKey } : {}), submitted: seq, resolve, reject }
    })
    if (this.port.serial?.enabled(sessionId)) {
      item.saved = this.port.serial.save(sessionId, this.serialItem(item))
      item.saved.catch(() => {}) // pump reports persistence failure; never type an unjournaled brief
    }
    const decided = new Promise<{ parked: boolean; reason?: string; waiting: number }>((r) => { item.decide = r })
    const restoredPosition = meta.restored ? queue.findIndex((waiting, index) => waiting.createdAt > item.createdAt && !(index === 0 && this.busy.has(sessionId))) : -1
    if (restoredPosition >= 0) {
      const next = queue[restoredPosition].order ?? 0
      item.order = ((restoredPosition > 0 ? queue[restoredPosition - 1].order ?? next - 1 : next - 1) + next) / 2
      queue.splice(restoredPosition, 0, item)
    } else {
      item.order = ++orderSeq
      queue.push(item)
    }
    // release325 (500 + 501): a brief held for a replacement returns the same journal-aware handle as a queued one:
    // decided after its save, and an untyped, unhooked settle (a withdrawn command) removes it from the journal; a
    // `retained` one (524 R2: quit) is exactly what the journal keeps.
    const handle = (): SubmitHandle => ({ itemId: item.id, decided: decided.then(async value => { await item.saved; return value }),
      delivery: this.observed(sessionId, item.id, delivery.then(async result => {
        if (item.saved && !result.typed && result.method !== 'hook' && !result.retained) await this.port.serial!.remove(item.id)
        return result
      })) })
    if (this.replacements.has(sessionId)) {
      item.reason = (this.replacementWords.get(sessionId) ?? LIMIT_RECOVERY_WORDS).held
      if (item.neverPark) {
        queue.splice(queue.indexOf(item), 1)
        item.resolve(withdrawnResult('workspace'))
      } else if (replaces) this.collapseKeyed(sessionId)
      item.decide?.({ parked: true, reason: item.reason, waiting: queue.length })
      item.decide = undefined
      return handle()
    }
    this.queues.set(sessionId, queue)
    if (replaces) this.collapseKeyed(sessionId)
    // Anything already waiting (or in flight) goes first: order is kept.
    // 452: a replacement may have taken the head's place; the next pump (the sweep) re-reads the route for all of them.
    if (queue.indexOf(item) > 0 || this.busy.has(sessionId)) {
      this.park(sessionId, item, 'waiting behind earlier messages')
    } else {
      void this.pump(sessionId)
    }
    return handle()
  }

  /**
   * 452: keep ONE waiting message per `replaceKey` in this pane's queue: the newest submitted, at the place of the
   * oldest copy (the replaced message's place in line). The others settle `withdrawn` (their sender's `delivery`
   * resolves, nothing typed). The head a delivery is typing is never touched. Run on submit and when messages come back
   * from an unconfirmed wake or hook.
   */
  private collapseKeyed(sessionId: string): void {
    const queue = this.replacements.get(sessionId) ?? this.queues.get(sessionId)
    if (!queue) return
    const start = this.busy.has(sessionId) && queue.length ? 1 : 0
    const newest = new Map<string, Waiting>()
    for (const w of queue.slice(start)) {
      if (w.replaceKey === undefined) continue
      const n = newest.get(w.replaceKey)
      if (!n || (w.submitted ?? 0) > (n.submitted ?? 0)) newest.set(w.replaceKey, w)
    }
    if (!newest.size) return
    const kept: Waiting[] = queue.slice(0, start)
    const placed = new Set<string>()
    const superseded: Waiting[] = []
    const placeOrder = new Map<Waiting, number | undefined>()
    for (const w of queue.slice(start)) {
      const k = w.replaceKey
      if (k === undefined) { kept.push(w); continue }
      if (!placed.has(k)) { placed.add(k); kept.push(newest.get(k)!); placeOrder.set(newest.get(k)!, w.order) }
      if (w !== newest.get(k)) superseded.push(w)
    }
    if (!superseded.length) return
    for (const [w, order] of placeOrder) w.order = order // 582: the newest copy takes the oldest copy's place, and its key
    queue.splice(0, queue.length, ...kept)
    for (const w of superseded) {
      w.decide?.({ parked: true, reason: 'replaced by a newer message of the same kind', waiting: 0 })
      w.decide = undefined
      w.resolve(withdrawnResult('workspace'))
    }
  }

  /** Senders may fire and forget (typeSubmit without an await) or observe only
   *  `decided` (a full inbox). A failed delivery must never become an unhandled
   *  rejection in main — on pane close or quit it would for every such message —
   *  so every delivery is observed here: the failure goes to the port (logged),
   *  and a caller that does await still sees the rejection. */
  private observed(sessionId: string, itemId: string, delivery: Promise<InboxDeliveryResult>): Promise<InboxDeliveryResult> {
    delivery.catch((err: unknown) => {
      try {
        this.port.onUndelivered?.(sessionId, itemId, err instanceof Error ? err : new Error(String(err)))
      } catch { /* reporting must not throw back into the inbox */ }
    })
    return delivery
  }

  /** 531: a receipt retry requests an ordinary pump, without the Deliver now overrides. */
  retryWaiting(sessionId: string): void { void this.pump(sessionId) }

  /** RC353 (726): every message not yet settled for this pane (what `pending` counts), by id and sender's source. */
  pendingItems(sessionId: string): Array<{ id: string; source?: string }> {
    const handed = [...(this.handing.get(sessionId)?.values() ?? [])].flat()
    return [...(this.replacements.get(sessionId) ?? this.queues.get(sessionId) ?? []), ...(this.waking.get(sessionId) ?? []), ...handed]
      .map((item) => ({ id: item.id, ...(item.source !== undefined ? { source: item.source } : {}) }))
  }

  /** RC353 r3 (726): of the messages `ids`, the first handed to the agent for certain at or after `since` (`deliveredAt`:
   *  its Enter went in, or a hook, wake or read receipt) and the first left typed with no Enter (`pastedAt`). The sign-in
   *  recovery asks it about the messages ITS retry released, so another message's receipt (its own /login, one settled
   *  before the retry) never counts. Kept per pane for the last OUTCOMES_PER_PANE messages, until its PTY is dropped. */
  outcomeOf(sessionId: string, ids: Iterable<string>, since: number): { deliveredAt?: number; pastedAt?: number } {
    const pane = this.outcomes.get(sessionId)
    let deliveredAt: number | undefined, pastedAt: number | undefined
    for (const id of ids) {
      const o = pane?.get(id)
      if (!o || o.at < since) continue
      if (o.delivered) deliveredAt = Math.min(deliveredAt ?? Infinity, o.at)
      else pastedAt = Math.min(pastedAt ?? Infinity, o.at)
    }
    return { ...(deliveredAt !== undefined ? { deliveredAt } : {}), ...(pastedAt !== undefined ? { pastedAt } : {}) }
  }

  private noteSettled(sessionId: string, itemId: string, r: InboxDeliveryResult): void {
    const delivered = r.method === 'hook' || r.submitted
    if (!delivered && !r.typed) return
    const pane = this.outcomes.get(sessionId) ?? new Map<string, { at: number; delivered: boolean }>()
    pane.delete(itemId)
    pane.set(itemId, { at: this.now(), delivered })
    if (pane.size > OUTCOMES_PER_PANE) pane.delete(pane.keys().next().value as string)
    this.outcomes.set(sessionId, pane)
  }

  /** The human clicked the chip: deliver everything waiting, in order. */
  deliverNow(sessionId: string): number {
    const count = this.queues.get(sessionId)?.length ?? 0
    if (count === 0) return 0
    this.forced.add(sessionId)
    void this.pump(sessionId)
    return count
  }

  /**
   * 287: the chip's click, with an answer. The pane's screen is re-read first (awaited), so a prompt that is gone no
   * longer holds the message; then the head is delivered at once, or the click says why not — a prompt still up (its
   * rule and row), one of Claude's own screens, the human typing, a delivery in flight, or the failure. Never silent.
   */
  async deliverNowChecked(sessionId: string, choice?: DraftChoice): Promise<DeliverNowOutcome> {
    const count = this.queues.get(sessionId)?.length ?? 0
    // 595: the human answered the chip's draft choice. "Keep my draft": nothing is typed until it is sent or cleared, and
    // nothing more to click. "Send my draft first": their Enter, pressed for them where it cannot answer a prompt; the
    // waiting messages follow by the pane's own rules (its hooks during that turn, or typed once the turn has ended).
    if (choice && count) {
      if (choice === 'after-draft') {
        this.afterDraft.add(sessionId)
        this.ensureSweep()
        return { outcome: 'held', reason: AFTER_DRAFT_HOLD, afterDraft: true }
      }
      if (this.busy.has(sessionId)) return { outcome: 'busy', reason: 'a message is being typed into this pane right now; the others follow it in order' }
      let sent: { ok: true } | { ok: false; why: string }
      try { sent = await this.port.sendDraft?.(sessionId) ?? { ok: false, why: 'this pane cannot send your draft for you' } }
      catch (error) { sent = { ok: false, why: error instanceof Error ? error.message : String(error) } }
      if (!sent.ok) return { outcome: 'held', reason: sent.why }
      this.afterDraft.delete(sessionId)
      this.ensureSweep()
      return { outcome: 'busy', reason: 'Sent your draft. The waiting messages follow once the agent has taken it' }
    }
    if (count === 0) {
      // A typed but unsubmitted brief is still actionable even with no later queue items.
      const claim = this.serialOutstanding.get(sessionId)
      if (!claim?.unsubmitted) return { outcome: 'empty' }
      if (this.busy.has(sessionId)) return { outcome: 'busy', reason: 'Workspace is checking the earlier message in this pane' }
      try {
        await this.port.freshen?.(sessionId)
        await this.settleUnsubmitted(sessionId)
      } catch (error) {
        return { outcome: 'failed', reason: error instanceof Error ? error.message : String(error) }
      }
      if (!this.serialOutstanding.has(sessionId)) return { outcome: 'empty' }
      if (!claim.unsubmitted) return { outcome: 'delivered', count: 1 }
      return { outcome: 'held', reason: unsubmittedReason(claim, !!this.port.serial?.submitOwn) }
    }
    if (this.busy.has(sessionId)) {
      this.forced.add(sessionId)
      return { outcome: 'busy', reason: 'a message is being typed into this pane right now; the others follow it in order' }
    }
    try { await this.port.freshen?.(sessionId) } catch { /* a failed read leaves the parse-so-far: still fail-closed */ }
    this.forced.add(sessionId)
    const r = await this.pump(sessionId)
    switch (r.kind) {
      case 'idle': return { outcome: 'empty' }
      case 'busy': return { outcome: 'busy', reason: 'a message is being typed into this pane right now; the others follow it in order' }
      case 'gone': return { outcome: 'failed', reason: 'the pane closed before the message could be delivered' }
      // 595: a likely human draft holds it: the chip offers the two ways on (draftChoice) instead of a dead end.
      case 'held': return { outcome: 'held', reason: r.hold.reason, ...(r.hold.dialog ? { dialog: r.hold.dialog } : {}), ...(r.hold.prompt ? { prompt: r.hold.prompt } : {}), ...(r.hold.draft && !r.hold.dialog ? { draftChoice: true as const } : {}) }
      case 'error': return { outcome: 'failed', reason: r.error.message }
      // 277: a hook delivery is confirmed only by the agent's transcript, so a click never says "delivered" for it.
      case 'hook': return r.woken ? { outcome: 'busy', reason: r.reason } : { outcome: 'held', reason: r.reason, ...(r.draft ? { draftChoice: true as const } : {}) }
      case 'typed-on-click': {
        // 320: say that it was TYPED, why, and what happens to the rest.
        const res = r.result
        if (res.heldByComposer) return { outcome: 'held', reason: COMPOSER_VETO_REASON[res.heldByComposer] }
        if (res.heldForHuman) return { outcome: 'held', reason: 'the human started typing before it could be delivered' }
        if (res.withdrawn) return { outcome: 'empty' }
        if (res.submitted) return { outcome: 'delivered', count, typedNoHook: { rest: r.rest } }
        if (res.typed) return { outcome: 'inserted', count, enterWritten: !!res.enterWritten, reason: res.enterWritten ? 'typed (no wake hook was listening), and an Enter WAS pressed, but the agent has not confirmed it took the message' : res.enterWithheld === 'prompt' ? 'typed (no wake hook was listening), but a prompt came up before the Enter, so it was NOT sent: answer the prompt, then press Enter' : 'typed (no wake hook was listening), but the Enter was not sent: press Enter to send it' }
        return { outcome: 'failed', reason: 'no wake hook was listening, and typing it did not go through: nothing was typed' }
      }
      case 'done': {
        const res = r.result
        if (res.heldForSlot) return { outcome: 'held', reason: `${QUEUED_FOR_SLOT}: it goes when the pane starts` }
        if (res.heldByComposer) return { outcome: 'held', reason: COMPOSER_VETO_REASON[res.heldByComposer] }
        if (res.heldForHuman) return { outcome: 'held', reason: 'the human started typing before it could be delivered' }
        if (res.withdrawn) return { outcome: 'empty' }
        if (res.submitted || res.method === 'hook') return { outcome: 'delivered', count }
        if (res.typed) {
          const reason = res.leftInComposer ? 'inserted into the composer without Enter, because your draft may be there: press Enter to send it'
            : res.enterWritten ? 'typed, and an Enter WAS pressed, but the agent has not confirmed it took the message: check the pane before pressing Enter again'
            : res.enterWithheld === 'prompt' ? 'typed, but a prompt came up before the Enter, so it was NOT sent: answer the prompt, then press Enter'
            : res.interruptedByHuman ? 'typed, but a key press stopped the Enter: press Enter to send it'
            : `typed, but the Enter was not sent (${res.enterWithheld ?? 'not confirmed'}): press Enter to send it`
          return { outcome: 'inserted', count, reason, enterWritten: !!res.enterWritten }
        }
        return { outcome: 'failed', reason: 'nothing was typed into the pane' }
      }
    }
  }

  /** The human chose "Keep parked" (r8 #2): no idle redelivery for this pane
   *  until they click Deliver now (or the agent's hook takes it). */
  keepParked(sessionId: string): number {
    const count = this.queues.get(sessionId)?.length ?? 0
    if (count) this.kept.add(sessionId)
    return count
  }

  snapshot(): Record<string, InboxSnapshotEntry> {
    const out: Record<string, InboxSnapshotEntry> = {}
    for (const [id, q] of new Map([...this.queues, ...this.replacements])) {
      if (!q.length) continue
      const head = this.describe(id, q[0], 1)
      out[id] = { count: q.length, oldestAt: q[0].createdAt, reason: q[0].reason, parkedSince: head.parkedSince, redeliverAt: head.redeliverAt, draft: head.draft, kept: head.kept, ...(head.dialog ? { dialog: head.dialog } : {}), ...(head.dialog === ANSWER_A_PROMPT && head.prompt ? { prompt: head.prompt } : {}), ...(q.every((w) => w.source === DELIVERY_NOTICE_SOURCE) ? { plumbing: true } : {}), ...(head.viaHook ? { viaHook: true } : {}), ...(head.viaHook && noHookReason(q[0].reason) ? { noHook: true } : {}), ...(this.afterDraft.has(id) ? { afterDraft: true } : {}) }
    }
    for (const [id, claim] of this.serialOutstanding) {
      if (!claim.unsubmitted) continue
      const reason = unsubmittedReason(claim, !!this.port.serial?.submitOwn)
      out[id] = { ...out[id], count: (out[id]?.count ?? 0) + 1, oldestAt: claim.createdAt, reason }
    }
    return out
  }

  waiting(sessionId: string): InboxItem[] {
    return (this.replacements.get(sessionId) ?? this.queues.get(sessionId) ?? []).map((item, i) => this.describe(sessionId, item, i + 1))
  }

  /** 630: full bytes for archive history, never the 400-character UI preview.
   * Refuse an in-flight handover; the synchronous archive caller cannot race a new delivery. */
  archiveHistory(sessionId: string): SerialInboxItem[] | null {
    if (this.busy.has(sessionId) || this.waking.has(sessionId) || this.handing.has(sessionId) || this.replacementLocks.has(sessionId)) return null
    return (this.replacements.get(sessionId) ?? this.queues.get(sessionId) ?? []).map(item => this.serialItem(item))
  }

  /** Preserve waiting receipts across an explicit limit recovery. Never steal an in-flight handover. */
  holdsReplacement(sessionId: string): boolean { return this.replacements.has(sessionId) }

  holdForReplacement(sessionId: string, words: ReplacementWords = LIMIT_RECOVERY_WORDS): ((target: string | null, contextFirst?: boolean) => void) | null {
    if (this.replacementLocks.has(sessionId) || this.busy.has(sessionId) || this.waking.has(sessionId) || this.handing.has(sessionId)) return null
    this.replacementLocks.add(sessionId)
    this.replacementWords.set(sessionId, words)
    const queue = this.replacements.get(sessionId) ?? this.queues.get(sessionId) ?? []
    const kept = this.kept.has(sessionId)
    this.queues.delete(sessionId)
    this.replacements.set(sessionId, queue)
    this.kept.delete(sessionId); this.afterDraft.delete(sessionId)
    let restored = false
    return (target, contextFirst = false) => {
      if (restored) return
      restored = true
      this.replacementLocks.delete(sessionId)
      this.replacementWords.delete(sessionId)
      if (this.replacements.get(sessionId) !== queue) return // shutdown already settled these receipts
      this.replacements.delete(sessionId)
      if (target === null) {
        this.queues.set(sessionId, queue)
        void this.dropPane(sessionId, 'pane closed during recovery')
        return
      }
      const existing = this.queues.get(target) ?? []
      // A login resume belongs to its original PTY. Settle it even if the replacement never takes its inbox.
      const carried = target === sessionId ? queue : queue.filter(item => item.source !== 'login-resume' || !this.withdrawIfStale(item))
      const combined = contextFirst ? [...existing, ...carried] : [...carried, ...existing]
      for (const w of combined) w.order = ++orderSeq // 582: two panes' keys are not comparable; the combined order is the order
      if (!this.port.exists(target)) {
        for (const item of combined) item.reason = words.failed
        this.queues.delete(target)
        this.replacements.set(target, combined)
        if (kept) this.kept.add(target)
        return
      }
      this.queues.set(target, combined)
      this.collapseKeyed(target)
      if (kept) this.kept.add(target)
      if (queue.length) void this.pump(target)
    }
  }

  /** 437 r9: would takeForHook have anything to hand over (not counting the head a delivery is typing)? Cheap: no describe. */
  hasForHook(sessionId: string): boolean {
    return (this.queues.get(sessionId)?.length ?? 0) > (this.busy.has(sessionId) ? 1 : 0)
  }

  /** 437 r16: would takeForWake have anything to take (no wake out, no delivery typing)? Cheap: no describe. */
  hasForWake(sessionId: string): boolean {
    // K1 r3: a bound message whose wake already went out waits for that turn's hook; it wakes nothing again.
    return !this.waking.has(sessionId) && !this.busy.has(sessionId) && (this.queues.get(sessionId)?.some((item) => item.conversation === undefined || !item.nudged) ?? false)
  }

  /** One waiting item as the chip, Home and the sender see it (r8 #3). */
  private describe(sessionId: string, item: Waiting, position: number): InboxItem {
    const { id, text, createdAt, reason, source, parkedSince } = item
    const inFlight = position === 1 && this.busy.has(sessionId)
    const hold = this.port.quickHold(sessionId, this.now())
    const draft = hold.hold ? !!hold.draft : false
    // 715: the serial hold behind the human's submitted prompt is no countdown either (the pump re-parks it until that
    // prompt starts or the latch clears): a chip that read "delivers in 4:59" there never ran.
    const paused = (hold.hold && !!hold.paused) || (!!item.saved && this.serialOutstanding.has(sessionId))
      || (position === 1 && !!this.port.serial?.humanPending?.(sessionId))
    const dialog = hold.hold ? hold.dialog : undefined
    // 287: the live prompt while one holds the pane. r2 F3: the row recorded at parking is a fallback ONLY under the
    // "answer a prompt" hold — never shown under one of Claude's own screens (trust…) or any other hold.
    const prompt = hold.hold && hold.prompt ? { ...hold.prompt, seenAt: this.now() }
      : hold.hold && hold.dialog === ANSWER_A_PROMPT ? item.prompt : undefined
    const kept = this.kept.has(sessionId)
    const viaHook = !!item.viaHook
    const redeliverAt = position === 1 && !inFlight && !draft && !paused && !kept && !viaHook ? this.redeliverAt(sessionId, item) : undefined
    return { id, text, createdAt, reason, source, queuePosition: position, parkedSince: inFlight ? undefined : parkedSince, redeliverAt, draft: draft || undefined, kept: kept || undefined, paused: paused || undefined, ...(dialog ? { dialog } : {}), ...(prompt ? { prompt } : {}), ...(viaHook ? { viaHook } : {}), ...(item.sender?.relay ? { relay: item.sender.relay } : {}) }
  }

  /** r8 #2: when the idle countdown ends for a parked head — the later of the
   *  parking, the last key press and the last hover, plus idleRedeliverMs; the
   *  agent must also have been silent for INBOX.idleAfterMs. Undefined when the
   *  port cannot say or idle redelivery is off. */
  private redeliverAt(sessionId: string, item: Waiting): number | undefined {
    const wait = this.port.idleRedeliverMs?.() ?? INBOX.idleRedeliverDefaultMs
    const quiet = this.port.quiet?.(sessionId)
    if (!wait || !quiet) return undefined
    const since = Math.max(item.parkedSince ?? item.createdAt, quiet.lastKeyAt, quiet.lastHoverAt)
    return Math.max(since + wait, quiet.lastOutputAt + INBOX.idleAfterMs)
  }

  /** 532 R1: is a message with this id anywhere in this inbox: waiting, held for a replacement, handed to a hook or a
   *  wake, or the outstanding (dispatched) Codex brief of its pane? */
  private holdsItem(id: string): boolean {
    const hit = (list: Iterable<{ id: string }> | undefined): boolean => { for (const w of list ?? []) if (w.id === id) return true; return false }
    for (const q of this.queues.values()) if (hit(q)) return true
    for (const q of this.replacements.values()) if (hit(q)) return true
    for (const q of this.waking.values()) if (hit(q)) return true
    for (const m of this.handing.values()) for (const q of m.values()) if (hit(q)) return true
    return hit(this.serialOutstanding.values())
  }

  /** Test seam and shutdown: stop the sweep. */
  dispose(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  private park(sessionId: string, item: Waiting, reason: string, prompt?: HoldPrompt): void {
    if (prompt) item.prompt = { ...prompt, seenAt: this.now() }
    if (item.neverPark) {
      item.decide?.({ parked: true, reason, waiting: 0 })
      item.decide = undefined
      this.shift(sessionId, item)
      item.resolve(withdrawnResult('workspace'))
      this.after(sessionId)
      return
    }
    item.reason = reason
    item.parkedSince ??= this.now()
    item.decide?.({ parked: true, reason, waiting: this.queues.get(sessionId)?.length ?? 1 })
    item.decide = undefined
    this.ensureSweep()
  }

  private ensureSweep(): void {
    if (this.timer) return
    this.timer = setInterval(() => this.sweep(), INBOX.sweepMs)
    ;(this.timer as { unref?: () => void }).unref?.()
  }

  private sweep(): void {
    // 689: a queue emptied by a hook, a wake, a read, a move or a drop takes its unheard record (and item) with it.
    for (const id of [...this.unheard.keys()]) if (!this.queues.get(id)?.length) this.clearUnheard(id)
    let any = false
    for (const id of new Set([...this.queues.keys(), ...this.serialOutstanding.keys()])) {
      const q = this.queues.get(id) ?? []
      if (!q.length && !this.serialOutstanding.has(id)) continue
      any = true
      // 287: a pane held by a prompt gets an awaited re-read every promptRecheckMs (not only the parse-so-far), then a
      // pump: once no prompt is on screen the head is delivered — through the same fail-closed Enter gate as ever.
      const now = this.now()
      if (this.port.freshen && !this.busy.has(id) && this.heldByDialog(id, now)
        && now - (this.rechecked.get(id) ?? 0) >= INBOX.promptRecheckMs) {
        this.rechecked.set(id, now)
        void this.port.freshen(id).catch(() => {}).then(() => this.pump(id))
        continue
      }
      void this.pump(id)
    }
    if (!any) this.dispose()
  }

  private heldByDialog(sessionId: string, now: number): boolean {
    const hold = this.port.quickHold(sessionId, now)
    return hold.hold && !!hold.dialog
  }

  /** Everything waiting for this pane can never be delivered: settle it now
   *  (record callbacks first, then reject). Idempotent. */
  dropPane(sessionId: string, reason: string, quitting = false): Promise<void> {
    this.outcomes.delete(sessionId)
    const handed = [...(this.handing.get(sessionId)?.values() ?? [])].flat()
    // A replacement kills the old PTY before spawning its successor. Only a
    // completed (failed) replacement is terminal here; its receipts can no longer retry.
    const retained = this.replacementLocks.has(sessionId) ? [] : (this.replacements.get(sessionId) ?? [])
    if (!this.replacementLocks.has(sessionId)) this.replacements.delete(sessionId)
    const q = [...handed, ...(this.waking.get(sessionId) ?? []), ...(this.queues.get(sessionId) ?? []), ...retained]
    this.handing.delete(sessionId)
    this.waking.delete(sessionId)
    if (!q.length) return Promise.resolve()
    this.queues.delete(sessionId)
    this.forced.delete(sessionId)
    this.kept.delete(sessionId); this.afterDraft.delete(sessionId)
    return Promise.allSettled(
      q.map(async (item) => {
        if (quitting && item.saved && !item.dispatchStarted) {
          await item.saved // held bytes survive quit; their old callbacks must not mark them failed
          item.decide?.({ parked: true, reason: 'saved for restart', waiting: 0 })
          // 524 R2: and they settle: `retained`, neither delivered nor lost. The restarted delivery owns the bytes.
          item.resolve({ typed: false, submitted: false, method: 'raw', retained: true })
          return
        }
        // 532 item 4: a message with a receipt that never left the queue survives the quit too: kept by pane, delivered
        // to that pane after the restart (retained-inbox-host.ts), settled `retained` like a journaled Codex brief. Not one
        // that may have reached the agent (dispatched), nor one tied to this run's state (hook-only, stillWanted, a command).
        if (quitting && !item.saved && !item.dispatchStarted && item.interactionId && !item.hookOnly && !item.neverPark && !item.stillWanted && this.port.retain) {
          const kept = await this.port.retain(sessionId, { id: item.id, text: item.text, createdAt: item.createdAt, interactionId: item.interactionId,
            ...(item.source !== undefined ? { source: item.source } : {}), ...(item.sender ? { sender: item.sender } : {}), ...(item.replaceKey !== undefined ? { replaceKey: item.replaceKey } : {}) }).catch(() => false)
          if (kept) {
            item.decide?.({ parked: true, reason: 'saved for restart', waiting: 0 })
            item.resolve({ typed: false, submitted: false, method: 'raw', retained: true })
            return
          }
        }
        if (item.saved && !item.dispatchStarted) await this.port.serial!.remove(item.id)
        item.decide?.({ parked: true, reason, waiting: 0 })
        try {
          await item.onUndeliverable?.(reason)
        } finally {
          item.reject(item.dispatchStarted ? new Error(`${reason} — not delivered`) : new InboxNotDispatchedError(`${reason} — not delivered`))
        }
      }),
    ).then(() => undefined)
  }

  /**
   * A hook boundary in the agent (WS-027 r7): hand over every message that is
   * waiting — not one being typed right now. Nothing is typed; the caller emits
   * the text as the hook's context.
   *
   * 327: PROVISIONALLY, like a wake. The hook's reply can still be lost after this (Claude kills the hook, the human's
   * Esc cancels it, the connection breaks), so nothing is resolved here: settleHook(handoverId) decides — delivered on
   * the receipt, else back to the head of the queue for the next hook.
   */
  takeForHook(sessionId: string, event: string, handoverId = `hook-${++seq}`, by?: HookTaker): InboxItem[] {
    const queue = this.queues.get(sessionId)
    if (!queue?.length) return []
    // The head is in flight while a delivery runs; it stays with that delivery.
    const all = this.busy.has(sessionId) ? queue.splice(1) : queue.splice(0)
    if (!queue.length) {
      this.queues.delete(sessionId)
      this.forced.delete(sessionId)
      this.kept.delete(sessionId); this.afterDraft.delete(sessionId)
    }
    const taken = all.filter((item) => !this.withdrawIfStale(item) && !this.boundElsewhere(item, by))
    if (!taken.length) return []
    const pane = this.handing.get(sessionId) ?? new Map<string, Waiting[]>()
    pane.set(handoverId, [...(pane.get(handoverId) ?? []), ...taken])
    this.handing.set(sessionId, pane)
    if (event === 'PostToolUse' || event === 'Stop') this.handingAt.set(handoverId, event)
    for (const item of taken) { item.dispatchStarted = true; try { item.onHandover?.() } catch { /* observers cannot lose a message */ } }
    return taken.map(({ id, text, createdAt, reason, source, sender, founder }, i) => ({ id, text, createdAt, reason, source, ...(founder ? { founder } : {}), queuePosition: i + 1, ...(sender?.standing ? { standing: sender.standing } : {}), ...(sender?.relay ? { relay: sender.relay } : {}) }))
  }

  /**
   * 327: a hook handover's verdict. Delivered: settled `hook`. Not (no receipt, or the reply never reached Claude): back
   * FIRST in line, still for the agent's hook — never typed. A message that went out in `INBOX.hookMaxMisses` handovers
   * and never showed a receipt fails, so the sender is told (a receipt that can never be read must not repeat it forever).
   */
  settleHook(sessionId: string, handoverId: string, delivered: boolean): void {
    const pane = this.handing.get(sessionId)
    const items = pane?.get(handoverId)
    if (!pane || !items) return
    pane.delete(handoverId)
    if (!pane.size) this.handing.delete(sessionId)
    const boundary = this.handingAt.get(handoverId)
    this.handingAt.delete(handoverId)
    if (delivered) {
      for (const item of items) {
        item.decide?.({ parked: true, reason: item.reason, waiting: 0 })
        item.decide = undefined
        item.resolve(hookResult(boundary))
      }
      return
    }
    const back: Waiting[] = []
    for (const item of items) {
      // K1 r3 (review r1 item 3): a message bound to a conversation is handed over once. With no receipt it may still
      // have been read, so it is never handed again: settled `withdrawn`, and its sender falls back.
      if (item.conversation !== undefined) { this.settleSpent(item, 'handed to its hook once with no receipt: never handed again'); continue }
      const misses = (this.hookMisses.get(item) ?? 0) + 1
      this.hookMisses.set(item, misses)
      if (misses < INBOX.hookMaxMisses) { back.push(item); continue }
      const reason = `handed to the agent's hook ${misses} times, but its transcript never showed it`
      item.decide?.({ parked: true, reason, waiting: 0 })
      item.decide = undefined
      void Promise.resolve(item.onUndeliverable?.(reason)).catch(() => {}).finally(() => item.reject(new Error(`${reason} — not delivered`)))
    }
    if (!back.length) return
    const queue = this.queues.get(sessionId) ?? []
    // The head of a typing delivery in flight keeps its place; the returned messages go right behind it.
    queue.splice(this.busy.has(sessionId) && queue.length ? 1 : 0, 0, ...back)
    this.queues.set(sessionId, queue)
    this.collapseKeyed(sessionId) // 452: a newer copy that arrived meanwhile replaces a returned one
    for (const item of back) { if (!queue.includes(item)) continue; item.viaHook = true; this.park(sessionId, item, HOOK_REASON.missedHook) }
    this.after(sessionId)
  }

  /**
   * 582: the pane's own agent read its inbox (workspace.agents.inbox on its own pane, proved by its pane token): every
   * waiting message goes to that read, whole, the same messages a hook would take: not the head a delivery is typing
   * right now, and not a slash command (only ever typed). Out of the queue at once, so the badge counts only what still
   * waits; a message that arrives after the read waits as before. PROVISIONAL, like a hook (327): the read's answer can
   * still fail to reach the agent, so settleRead decides.
   */
  takeForRead(sessionId: string, readId = `read-${++seq}`): InboxReadItem[] {
    const queue = this.queues.get(sessionId)
    if (!queue?.length) return []
    const taken: Waiting[] = []
    for (const item of queue.slice(this.busy.has(sessionId) ? 1 : 0)) {
      // 722b: nor one nobody can say was typed (`askFirst`): a read would hand it over again without the human's choice.
      // K1 r2: nor one bound to a conversation (`conversation`): a read cannot say which conversation reads it.
      if (item.neverPark || item.askFirst || item.conversation !== undefined) continue
      queue.splice(queue.indexOf(item), 1)
      if (!this.withdrawIfStale(item)) taken.push(item)
    }
    if (!queue.length) {
      this.queues.delete(sessionId)
      this.forced.delete(sessionId)
      this.kept.delete(sessionId)
    }
    if (!taken.length) return []
    const pane = this.handing.get(sessionId) ?? new Map<string, Waiting[]>()
    pane.set(readId, [...(pane.get(readId) ?? []), ...taken])
    this.handing.set(sessionId, pane)
    this.handingAt.set(readId, 'read')
    for (const item of taken) { item.dispatchStarted = true; try { item.onHandover?.() } catch { /* observers cannot lose a message */ } }
    return taken.map(({ id, text, createdAt, source, sender, founder }) => ({ id, text, createdAt, ...(source !== undefined ? { source } : {}), ...(sender?.standing ? { standing: sender.standing } : {}), ...(sender?.relay ? { relay: sender.relay } : {}), ...(founder ? { founder } : {}) }))
  }

  /**
   * 582: the read's verdict. Received (its answer went out to the agent's tool call): each message settles delivered, the
   * way a hook handover does (`hook`, boundary `read`), and a Codex brief's journal row goes with it, so a restart never
   * delivers it a second time. Not received: back where each one was in line (its order key), unchanged, behind a head
   * being typed.
   */
  async settleRead(sessionId: string, readId: string, received: boolean): Promise<void> {
    if (this.handingAt.get(readId) !== 'read') return
    const pane = this.handing.get(sessionId)
    const items = pane?.get(readId)
    if (!pane || !items) return
    pane.delete(readId)
    if (!pane.size) this.handing.delete(sessionId)
    this.handingAt.delete(readId)
    if (received) {
      for (const item of items) {
        if (item.saved) await item.saved.then(() => this.port.serial!.remove(item.id)).catch(() => { /* a restart may repeat it: never lose it */ })
        item.decide?.({ parked: true, reason: item.reason, waiting: 0 })
        item.decide = undefined
        item.resolve(hookResult('read'))
      }
      this.after(sessionId)
      return
    }
    // Each goes back where it was, by its order key (Waiting.order), never simply at the head: two reads that fail in
    // either order leave the queue as it was (the agent, 582 r1). The head a delivery is typing keeps its place.
    const queue = this.queues.get(sessionId) ?? []
    const start = this.busy.has(sessionId) && queue.length ? 1 : 0
    for (const item of [...items].sort((a, b) => (a.order ?? 0) - (b.order ?? 0))) {
      const at = queue.findIndex((w, i) => i >= start && (w.order ?? 0) > (item.order ?? 0))
      queue.splice(at < 0 ? queue.length : at, 0, item)
    }
    this.queues.set(sessionId, queue)
    this.collapseKeyed(sessionId) // 452: a newer copy that arrived meanwhile replaces a returned one
    this.after(sessionId)
  }

  /** 327: everything not yet delivered to this pane: waiting, released to a wake, or handed to a hook unconfirmed. */
  pending(sessionId: string): number {
    const handed = [...(this.handing.get(sessionId)?.values() ?? [])].reduce((n, items) => n + items.length, 0)
    return (this.replacements.get(sessionId)?.length ?? this.queues.get(sessionId)?.length ?? 0) + (this.waking.get(sessionId)?.length ?? 0) + handed
  }

  /**
   * 277: a wake poll is being released to the idle agent: everything waiting goes with it, PROVISIONALLY. They stay
   * unresolved until settleWake: delivered (the agent's transcript or woken turn shows it), or back to the head of the
   * queue (no receipt — Claude drops a release that lands in a busy turn).
   */
  takeForWake(sessionId: string, by?: HookTaker): InboxItem[] {
    if (this.waking.has(sessionId) || this.busy.has(sessionId)) return []
    const queue = this.queues.get(sessionId)
    if (!queue?.length) return []
    const all = queue.splice(0)
    this.queues.delete(sessionId)
    // K1 r3 (review r1 item 4): a message bound to this conversation is never in a wake's answer (WAKE_NUDGE): it stays
    // queued, first, for the woken turn's own hook. One bound to another, or a poll that cannot say, withdraws it.
    const stay: Waiting[] = []
    const taken = all.filter((item) => {
      if (this.withdrawIfStale(item) || this.boundElsewhere(item, by)) return false
      if (item.conversation !== undefined) { stay.push(item); return false }
      return true
    })
    if (stay.length) this.queues.set(sessionId, stay)
    if (!taken.length) return []
    for (const item of stay) item.nudged = true // this wake starts the turn whose hook takes it
    this.waking.set(sessionId, taken)
    for (const item of taken) { item.dispatchStarted = true; try { item.onHandover?.() } catch { /* observers cannot lose a message */ } }
    return taken.map(({ id, text, createdAt, reason, source, sender, founder }, i) => ({ id, text, createdAt, reason, source, ...(founder ? { founder } : {}), queuePosition: i + 1, ...(sender?.standing ? { standing: sender.standing } : {}), ...(sender?.relay ? { relay: sender.relay } : {}) }))
  }

  /** 277: the wake's verdict. Not delivered: the messages go back FIRST in line, parked, and are tried again. */
  settleWake(sessionId: string, delivered: boolean): void {
    const items = this.waking.get(sessionId)
    if (!items) return
    this.waking.delete(sessionId)
    if (delivered) {
      for (const item of items) {
        item.decide?.({ parked: true, reason: item.reason, waiting: 0 })
        item.decide = undefined
        item.resolve(hookResult('wake'))
      }
      this.after(sessionId)
      return
    }
    // r2 F2: still for the agent's hook — a pane that runs the 277 hooks is never typed into.
    const queue = this.queues.get(sessionId) ?? []
    queue.unshift(...items.filter((item) => item.conversation === undefined || !this.settleSpent(item, 'woken once with no receipt: never handed again')))
    this.queues.set(sessionId, queue)
    this.collapseKeyed(sessionId) // 452: a newer copy that arrived meanwhile replaces a returned one
    for (const item of items) { if (!queue.includes(item)) continue; item.viaHook = true; this.park(sessionId, item, HOOK_REASON.missed) }
    this.after(sessionId)
  }

  /**
   * K1 r3: the wake for a message bound to `by.session`'s conversation, which `takeForWake` leaves queued. True once per
   * such message still wanted (none in flight): the poll is then answered with WAKE_NUDGE only, and the message waits
   * for that turn's own Stop or tool hook (`takeForHook`), which runs inside the conversation.
   */
  nudgeForWake(sessionId: string, by: HookTaker): boolean {
    if (by.session === undefined || this.waking.has(sessionId) || this.busy.has(sessionId)) return false
    let due = false
    for (const item of this.queues.get(sessionId) ?? []) {
      if (item.conversation !== by.session || item.nudged || !this.wanted(item)) continue
      item.nudged = true
      due = true
    }
    return due
  }

  /** The app is quitting: settle every waiting message, bounded by `graceMs`. */
  async failAll(reason: string, graceMs = 3_000): Promise<void> {
    for (const [id, q] of this.replacements) this.queues.set(id, [...q, ...(this.queues.get(id) ?? [])])
    this.replacements.clear()
    this.replacementLocks.clear()
    const drops = [...new Set([...this.queues.keys(), ...this.waking.keys(), ...this.handing.keys()])].map((id) => this.dropPane(id, reason, true))
    this.dispose()
    if (!drops.length) return
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([
      Promise.allSettled(drops),
      new Promise<void>((r) => { timer = setTimeout(r, graceMs) }),
    ])
    if (timer) clearTimeout(timer)
  }

  /** Deliver the head of the queue if (and only if) the pane is clear. Says what it did (287: Deliver now reports it). */
  private async pump(sessionId: string): Promise<PumpResult> {
    if (this.busy.has(sessionId) || this.saving.has(sessionId)) return { kind: 'busy' }
    const queue = this.queues.get(sessionId)
    const head = queue?.[0]
    if (!head) {
      this.saving.add(sessionId)
      try { await this.boundSerialHold(sessionId) } catch { /* retry the durable notice on the next sweep */ }
      finally { this.saving.delete(sessionId) }
      try { await this.settleUnsubmitted(sessionId) } catch { /* retried at the next sweep */ }
      return { kind: 'idle' }
    }
    if (head.journalStale) {
      this.saving.add(sessionId)
      try { await this.port.serial!.save(sessionId, this.serialItem(head)); head.journalStale = false } catch { /* the next sweep */ }
      finally { this.saving.delete(sessionId) }
      if (this.queues.get(sessionId)?.[0] !== head) { this.after(sessionId); return { kind: 'idle' } }
    }
    if (head.saved) {
      this.saving.add(sessionId)
      try { await head.saved } catch (error) {
        this.saving.delete(sessionId); this.shift(sessionId, head); head.reject(error as Error)
        head.decide?.({ parked: true, reason: 'could not save the waiting brief', waiting: 0 })
        return { kind: 'error', error: error as Error }
      }
      try {
        await this.boundSerialHold(sessionId)
        await this.port.serial?.ready?.(sessionId)
      } catch {
        this.park(sessionId, head, 'waiting to recover earlier Codex briefs')
        return { kind: 'held', hold: { hold: true, paused: true, reason: head.reason } }
      } finally { this.saving.delete(sessionId) }
      if (this.queues.get(sessionId)?.[0] !== head) { this.after(sessionId); return { kind: 'idle' } }
      try { await this.settleUnsubmitted(sessionId) } catch { /* retried at the next sweep */ }
      if (this.queues.get(sessionId)?.[0] !== head) { this.after(sessionId); return { kind: 'idle' } }
      // 722: another pump may have started this head during the awaits above (and its turn may already be over).
      if (this.busy.has(sessionId) || this.saving.has(sessionId)) return { kind: 'busy' }
      const claim = this.serialOutstanding.get(sessionId)
      const humanOverride = this.forced.has(sessionId) && head.noticeAt != null
        && this.now() - head.createdAt >= CODEX_BRIEF_HOLD_LIMIT_MS && !this.port.quickHold(sessionId, this.now()).hold
      const humanPending = this.port.serial?.humanPending?.(sessionId) && !humanOverride
      if (this.serialOutstanding.has(sessionId) && claim && this.forced.has(sessionId) && head.noticeAt != null && this.now() - claim.dispatchedAt! >= CODEX_BRIEF_HOLD_LIMIT_MS && !claim.unsubmitted && !humanPending) {
        // 722: held across the awaits, so a second pump cannot release (and then type) beside this one.
        this.saving.add(sessionId)
        try {
          await this.port.serial?.notice?.(sessionId, claim, 'no reply captured: the human released an unobserved Codex turn after the hold limit', true)
          await this.port.serial!.remove(claim.id)
          this.forgetClaim(sessionId, claim)
        } catch { /* the claim stays: the head parks below, and a later click tries again */ }
        finally { this.saving.delete(sessionId) }
        if (this.queues.get(sessionId)?.[0] !== head) { this.after(sessionId); return { kind: 'idle' } }
      }
      if (this.serialOutstanding.has(sessionId) || humanPending) {
        this.forced.delete(sessionId) // an earlier click cannot become a delayed timeout override
        this.park(sessionId, head, claim?.unsubmitted ? unsubmittedReason(claim, !!this.port.serial?.submitOwn) : this.port.serial?.humanPending?.(sessionId) ? 'waiting for the submitted human prompt to start' : 'waiting for the previous Codex brief to finish')
        return { kind: 'held', hold: { hold: true, paused: true, reason: head.reason } }
      }
    }
    if (this.withdrawIfStale(head)) {
      this.shift(sessionId, head)
      // 287 r2 F2: the next head's outcome is this pump's (a click must answer for what is still waiting, not "nothing").
      return this.pump(sessionId)
    }
    if (!this.port.exists(sessionId)) {
      void this.dropPane(sessionId, 'pane closed before the message could be delivered')
      return { kind: 'gone' }
    }
    if (head.retryAt !== undefined && this.now() < head.retryAt && !this.forced.has(sessionId)) return { kind: 'held', hold: { hold: true, reason: head.reason } }
    head.retryAt = undefined
    if (head.askFirst && !this.forced.has(sessionId)) {
      this.park(sessionId, head, ASK_FIRST_HOLD)
      return { kind: 'held', hold: { hold: true, paused: true, reason: ASK_FIRST_HOLD } }
    }
    const founderHold = (head.founder || head.sender?.user) ? this.port.founderHold?.(sessionId) : undefined
    if (founderHold) {
      this.forced.delete(sessionId)
      this.park(sessionId, head, founderHold)
      return { kind: 'held', hold: { hold: true, paused: true, reason: founderHold } }
    }
    // 277: an agent that runs Workspace's hooks takes its messages from a hook, never from its composer: mid-turn at its
    // next tool or end of turn, idle by a wake. A slash command (neverPark) is only ever typed.
    // While a wake is out, newer messages wait for the woken turn's hooks.
    let route: HookRoute | null = null
    if (this.waking.has(sessionId)) route = 'boundary'
    else if (!head.neverPark) route = this.port.hookRoute?.(sessionId) ?? null
    // 689: since when nothing has listened for this pane's mail (a hook, a wake or the typed path ends it).
    const unheard = route === 'nohook' || route === 'resumeNoHook' ? this.unheardAt(sessionId) : undefined
    if (!unheard) this.clearUnheard(sessionId)
    let typeWithoutHook = false
    let clickDraft = false // 595: the click found a likely human draft (the chip then offers its two ways on)
    if (route) {
      // The human's Deliver now: wake it through its poll at once (r2 F2).
      const forced = this.forced.delete(sessionId) && !this.waking.has(sessionId)
      if (forced && this.port.forceWake?.(sessionId)) return { kind: 'hook', woken: true, reason: HOOK_REASON.forced }
      let reason: string = HOOK_REASON[route]
      if (forced) {
        // 320: no poll to release through (it ended), so a hook cannot take it before the agent's next turn. The human's
        // click is consent to TYPE it — only into an idle agent's empty composer with nothing on screen to answer.
        const may = this.hookOnlyAt(sessionId, head) ? { ok: false as const, why: 'this message only ever goes through the agent\'s own hooks' }
          : this.port.clickMayType?.(sessionId) ?? { ok: false as const, why: 'this pane cannot be typed into' }
        if (may.ok) typeWithoutHook = true
        // 330: a resumed agent with no hook yet: its poll is still to come (or never armed), not "ended".
        else reason = `${route === 'resuming' || route === 'resumeNoHook' ? HOOK_REASON.noPollResume : HOOK_REASON.noPoll}, and ${may.why}: it goes at the agent's next tool, end of turn or wake (nothing is typed)`

        if (!may.ok && (may as { draft?: boolean }).draft === true) clickDraft = true
      }
      // 689: no wake hook has listened for a minute (a woken turn the human interrupted with Esc ends with no Stop, so
      // nothing re-arms the poll the wake used up; the agent, 23 Nov: 9 messages, hours). r2 (the agent's review, PM ruling):
      // Workspace never types or submits queued mail on its own. It re-arms ONCE per outage through the slot path's
      // re-check (stale slot reasons cleared, the wake asked again: a poll that came back meanwhile takes the mail); a
      // pane only typing could reach keeps its mail parked, and the Needs-you report below tells the human.
      // r3 (the agent's r2 review): that holds for mail that waited for a slot too. 641's fallback, which typed a slot
      // waiter's mail into an empty composer once the pane was admitted with no wake hook, is gone: only the human's
      // click types on a hook-routed pane.
      if (unheard && !unheard.rearmedAt && this.now() - unheard.since >= INBOX.noHookRearmMs) {
        unheard.rearmedAt = this.now()
        for (const item of queue!) if (item.reason === QUEUED_FOR_SLOT) item.reason = 'waiting for the agent to be ready'
        this.port.wake?.(sessionId)
      }
      if (!typeWithoutHook) {
        for (const item of queue!) {
          if (item.neverPark) continue // typed when it reaches the head: parking would withdraw it
          item.viaHook = true
          // A missed wake or an unanswered Deliver now keeps saying so while the message still waits for a boundary.
          const sticky = route === 'boundary' && !forced && (item.reason === HOOK_REASON.missed || item.reason === HOOK_REASON.missedHook || item.reason.startsWith(HOOK_REASON.noPoll) || item.reason.startsWith(HOOK_REASON.noPollResume))
          if (item.reason !== reason && !sticky) this.park(sessionId, item, reason)
        }
        if (unheard) this.alertUnheard(sessionId, unheard, queue!.length)
        if (route === 'wake') this.port.wake?.(sessionId)
        return { kind: 'hook', woken: false, reason: head.reason, ...(clickDraft ? { draft: true } : {}) }
      }
    }
    // 296: a hook-only head is never typed, not even on a click: it and everything behind it wait for the agent's hook.
    // 582: not on a Codex pane: it has no hook hand-over, so a hook-only message is typed there like any message.
    if (this.hookOnlyAt(sessionId, head) && !typeWithoutHook) {
      this.forced.delete(sessionId)
      for (const item of queue!) {
        if (item.neverPark) continue
        item.viaHook = true
        if (item.reason !== HOOK_REASON.hookOnly) this.park(sessionId, item, HOOK_REASON.hookOnly)
      }
      return { kind: 'hook', woken: false, reason: head.reason }
    }
    for (const item of queue!) item.viaHook = false
    const forced = typeWithoutHook || this.forced.has(sessionId)
    // A click delivers now — but if the composer may hold the human's draft,
    // the message is only inserted: never an Enter on top of their text.
    const submit = true
    if (forced) {
      const hold = this.port.quickHold(sessionId, this.now())
      // 230-r2 F4: a click cannot pass one of Claude's own screens — its Enter would answer it. The reason stays on the chip.
      if (hold.hold && (hold.dialog || hold.own)) { this.park(sessionId, head, hold.reason, hold.prompt); this.forced.delete(sessionId); return { kind: 'held', hold } }
      // 320 / 595 (founder, 7 Nov: "draft in composer … I keep having this problem"): a click never types beside a likely
      // human draft, not even without an Enter (that left Workspace's text mixed into his, for him to sort out by hand).
      // The chip offers the two ways on: send his draft first, or keep it and deliver after it (deliverNowChecked's choice).
      if (hold.hold && (hold.draft || hold.draftQuiet)) { this.park(sessionId, head, hold.reason); this.forced.delete(sessionId); return { kind: 'held', hold } }
    } else {
      const hold = this.port.quickHold(sessionId, this.now())
      if (hold.hold) {
        // r8 #2: a composer that was only touched (no likely draft) is released
        // once the pane has been quiet for the countdown; a likely draft, or the
        // human's "Keep parked", holds it until they act (#4). The last-moment
        // guard in the port still stops it if a key arrives while typing.
        this.park(sessionId, head, hold.reason, hold.prompt)
        if (head.neverPark) return { kind: 'idle' } // withdrawn, not parked
        // A paused hold (capacity wall) has no countdown: the idle rule below is for a touched composer, not for a
        // pane the harness deliberately stopped — an idle, silent pane is exactly what the pause produces (170 C1).
        const due = !hold.draft && !hold.paused && !this.kept.has(sessionId) ? this.redeliverAt(sessionId, head) : undefined
        if (due === undefined || this.now() < due) {
          if (unheard) this.alertUnheard(sessionId, unheard, this.queues.get(sessionId)?.length ?? 0)
          return { kind: 'held', hold }
        }
        head.reason = 'the pane has been idle: delivered after the wait'
      }
    }
    this.busy.add(sessionId)
    const headWasDispatched = head.dispatchStarted
    const headParkedSince = head.parkedSince
    head.dispatchStarted = true
    head.parkedSince = undefined
    const requestedAt = this.now()
    // 452: the click where no hook listens types the WHOLE queue as one message (combineWaiting). The others ride with the
    // head: out of the queue while it is typed (no hook can hand them over twice), back right behind it if it is not.
    const extra = typeWithoutHook && !head.saved ? this.clickBatch(sessionId, queue!) : []
    const combined = extra.length ? combineWaiting([head, ...extra], this.now()) : null
    if (combined && combined.left) queue!.splice(1, 0, ...extra.splice(combined.count - 1))
    head.decide?.({ parked: false, waiting: queue!.length - 1 })
    head.decide = undefined
    // r2 (review r1): a newer message with the same replaceKey may have been queued while these were out (nothing to
    // replace then); coming back, the newest keeps the place and the older settles withdrawn, never both.
    const cancelled = new Set<Waiting>()
    const putBack = (): void => { const remaining = extra.filter(item => !cancelled.has(item)); if (remaining.length) { const q = this.queues.get(sessionId) ?? []; q.splice(q[0] === head ? 1 : 0, 0, ...remaining); this.queues.set(sessionId, q); this.collapseKeyed(sessionId) } }
    const extraWasDispatched = extra.map(item => item.dispatchStarted)
    for (const item of extra) item.dispatchStarted = true
    let result: InboxDeliveryResult | undefined
    // 722: this delivery's own claim. completeSerialTurn may delete it during any await below: never re-read it with `!`.
    let claim: SerialInboxItem | undefined
    try {
      if (head.saved) {
        claim = { ...this.serialItem(head), dispatchedAt: this.now(), dispatchOpen: true }
        this.serialOutstanding.set(sessionId, claim)
        this.ensureSweep()
        await this.port.serial!.save(sessionId, claim)
      }
      // Keys pressed during this await still stop the delivery: the guard
      // compares against requestedAt, taken before it.
      for (const item of [head, ...extra]) if (item.beforeDeliver) await item.beforeDeliver().catch(() => {})
      if (combined) {
        // A frozen batch is safe only while EVERY member remains wanted. If readiness withdraws it,
        // rebuild from survivors using the same click timestamp: later human keys still stop the retry.
        let active = [head, ...extra]
        const wanted = (item: Waiting): boolean => {
          if (cancelled.has(item)) return false
          try { if (item.stillWanted?.() !== false) return true } catch { return true }
          cancelled.add(item)
          item.resolve(withdrawnResult('workspace'))
          return false
        }
        for (;;) {
          active = active.filter(wanted)
          if (!active.length) { result = withdrawnResult('workspace'); break }
          // Admission already applied the size cap. Rebuilding must retain every admitted survivor.
          const batch = !cancelled.size ? combined : active.length > 1 ? combineWaiting(active, requestedAt, Infinity) : null
          const first = active[0]
          result = await this.port.deliver(sessionId, batch?.text ?? first.text, {
            requestedAt, humanRequested: forced, submit,
            sender: batch ? { who: 'several senders, each named in the text', what: `${batch.count} waiting messages` } : first.sender,
            source: batch ? undefined : first.source,
            stillWanted: () => active.map(wanted).every(Boolean),
          })
          if (!result.withdrawn || result.typed || result.submitted || !active.some(item => cancelled.has(item))) break
        }
      } else {
        const dispatched = claim
        result = await this.port.deliver(sessionId, head.text, { requestedAt, humanRequested: forced, submit, sender: head.sender, source: head.source, ...(dispatched ? { onTyped: () => { this.typedClaims.add(dispatched) } } : {}), ...(head.stillWanted ? { stillWanted: () => { try { return head.stillWanted!() } catch { return true } } } : {}), ...(head.neverPark ? { command: true } : {}) })
      }
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err))
      // 722 r2: refused before a byte by an agent that is still there (starting, a dialog up): it stays first in line and
      // is tried again. No claim, so nothing waits for a turn that never started (532 item 7).
      if (head.saved && claim && neverTyped(error) && error.name !== 'AgentExitedError' && !head.neverPark && this.now() - (head.queuedAt ?? head.createdAt) < NOT_READY_LIMIT_MS && this.queues.get(sessionId)?.[0] === head) {
        await this.backToWaiting(sessionId, head, claim)
        this.busy.delete(sessionId)
        this.forced.delete(sessionId)
        head.dispatchStarted = headWasDispatched
        head.parkedSince = headParkedSince
        head.retryAt = this.now() + NOT_READY_RETRY_MS
        this.park(sessionId, head, `not typed yet (${error.message}): Workspace tries again when the pane is ready`)
        return { kind: 'held', hold: { hold: true, reason: head.reason } }
      }
      // 532 item 7: an agent that is gone takes no turn. Its claim goes with it, so the next brief never parks behind its
      // failed predecessor (ToneHill lead 304f4ffa, 29 Oct: a message parked 4 h behind a brief that failed at 09:53).
      if (head.saved && neverTyped(error) && this.serialOutstanding.get(sessionId)?.id === head.id) {
        this.serialOutstanding.delete(sessionId)
        await this.port.serial!.remove(head.id).catch(() => {})
      }
      // 689 r2 (the agent's review): a message for a hook-routed pane that the human's Deliver now could not start typing (the
      // readiness gate refused before a byte) is not lost: it stays parked, first in line, exactly once, and its sender
      // keeps waiting. The agent's next hook or another click takes it; nothing retries it by typing on its own.
      if (typeWithoutHook && !head.saved && neverTyped(error) && !cancelled.has(head) && this.queues.get(sessionId)?.[0] === head) {
        this.busy.delete(sessionId)
        this.forced.delete(sessionId)
        head.dispatchStarted = headWasDispatched
        extra.forEach((item, i) => { item.dispatchStarted = extraWasDispatched[i] })
        putBack()
        head.parkedSince = headParkedSince
        head.viaHook = true
        this.park(sessionId, head, `${HOOK_REASON.noPoll}, and typing it stopped before a byte (${error.message}): it goes at the agent's next tool, end of turn or wake, or click Deliver now again`)
        return { kind: 'held', hold: { hold: true, reason: head.reason } }
      }
      this.busy.delete(sessionId)
      this.shift(sessionId, head)
      head.reject(error)
      putBack()
      this.after(sessionId)
      return { kind: 'error', error }
    }
    this.busy.delete(sessionId)
    // release332: 571's slot hold and 595's turn hold both re-park; the slot reason wins, as on 571's line.
    // 722: only an attempt that wrote nothing goes back in line. A message that was typed is never typed again.
    if (!result.typed && !result.submitted && (result.heldForHuman || result.heldForSlot || result.heldForTurn)) {
      // The guard proves this attempt wrote nothing; preserve any earlier unconfirmed handover/attempt.
      // 595 `heldForTurn`: the port found the turn running just before typing: nothing typed, back first in line.
      if (claim) {
        this.saving.add(sessionId)
        try { await this.backToWaiting(sessionId, head, claim) }
        finally { this.saving.delete(sessionId) }
      }
      head.dispatchStarted = headWasDispatched
      extra.forEach((item, i) => { item.dispatchStarted = extraWasDispatched[i] })
      // The human started typing: it stays first in line, and a click is spent.
      this.forced.delete(sessionId)
      putBack()
      if (cancelled.has(head)) this.shift(sessionId, head)
      const waiting = this.queues.get(sessionId)?.[0]
      if (waiting) this.park(sessionId, waiting, result.heldForSlot ? QUEUED_FOR_SLOT : result.heldByComposer ? COMPOSER_VETO_REASON[result.heldByComposer] : result.heldForHuman ? 'the human started typing before it could be delivered' : CODEX_WORKING_HOLD)
      if (!result.heldForHuman && !result.heldForSlot) return { kind: 'held', hold: { hold: true, reason: CODEX_WORKING_HOLD, paused: true } }
      return { kind: 'done', result }
    }
    // 722: out of the queue BEFORE the first await below, so no failure and no concurrent pump can type it again.
    this.shift(sessionId, head)
    if (claim) {
      this.saving.add(sessionId) // the next message waits until what happened to this one is recorded
      try { await this.recordDispatch(sessionId, claim, result) }
      finally { this.saving.delete(sessionId) }
    }
    head.resolve(result)
    for (const item of extra) item.resolve(result)
    const rest = this.queues.get(sessionId)?.length ?? 0
    this.after(sessionId)
    return typeWithoutHook ? { kind: 'typed-on-click', result, rest } : { kind: 'done', result }
  }

  /** 722 r2: a dispatch that wrote nothing goes back to waiting, in memory and in the journal. A row left saying
   *  "dispatched" is never replayed after a restart, so a failed save is retried at once, then by later pumps, and the
   *  sender is told meanwhile. Never throws. */
  private async backToWaiting(sessionId: string, head: Waiting, claim: SerialInboxItem): Promise<void> {
    let why = ''
    head.journalStale = true
    for (let attempt = 0; attempt < 2 && head.journalStale; attempt++) {
      try { await this.port.serial!.save(sessionId, this.serialItem(head)); head.journalStale = false }
      catch (error) { why = error instanceof Error ? error.message : String(error) }
    }
    this.forgetClaim(sessionId, claim)
    if (!head.journalStale) return
    try { await this.serialNotice(sessionId, this.serialItem(head), `not typed yet, and Workspace could not save that it still waits (${why}): if Workspace restarts before it can, it is not sent; resend it then`) }
    catch { /* still queued here; a later pump saves it */ }
  }

  /** 722: journal what became of a dispatched Codex brief. Never throws: the message has already left the queue, so a
   *  failure here only changes what is recorded and said, never what is typed. */
  private async recordDispatch(sessionId: string, claim: SerialInboxItem, result: InboxDeliveryResult): Promise<void> {
    try {
      if (!result.typed && !result.submitted) {
        this.forgetClaim(sessionId, claim) // nothing typed: no turn to wait for
        await this.port.serial!.remove(claim.id)
        return
      }
      // A missing or completed claim: that turn already ran. Else it stays until the turn ends, recorded as typed.
      if (!this.claimLive(sessionId, claim)) return
      delete claim.dispatchOpen
      if (result.submitted) return void await this.saveClaim(sessionId, claim)
      claim.unsubmitted = true
      await this.saveClaim(sessionId, claim)
      // 532 item 8: Workspace sends its own typed brief itself when it can (settleUnsubmitted); its sender hears only if not.
      if (!this.port.serial!.submitOwn && this.claimLive(sessionId, claim)) await this.serialNotice(sessionId, claim, 'brief was typed but not submitted; submit or clear the composer before another delivery', true)
    } catch (error) {
      if (!result.typed || !this.claimLive(sessionId, claim)) return
      const why = error instanceof Error ? error.message : String(error)
      try { await this.serialNotice(sessionId, claim, `brief was typed, but Workspace could not record that (${why}): it is not typed again; check the pane's composer`) }
      catch { /* the claim still holds the queue, and the 15-minute notice reports it */ }
    }
  }

  private claimLive(sessionId: string, claim: SerialInboxItem): boolean {
    return this.serialOutstanding.get(sessionId) === claim && !this.completedClaims.has(claim)
  }

  private forgetClaim(sessionId: string, claim: SerialInboxItem): void {
    if (this.serialOutstanding.get(sessionId) === claim) this.serialOutstanding.delete(sessionId)
  }

  /** 722: a save that lands after the claim's turn completed would bring its journal row back: remove it again. */
  private async saveClaim(sessionId: string, claim: SerialInboxItem): Promise<void> {
    await this.port.serial!.save(sessionId, claim)
    if (this.completedClaims.has(claim)) await this.port.serial!.remove(claim.id)
  }

  /**
   * 452: what a click types with the head, where no hook listens: every other waiting message that may be typed, in order,
   * taken OUT of the queue (pump puts them back if the typing does not go through). Not a hook-only message (296: never
   * typed) and not a slash command (only ever typed alone): they keep waiting. A message its sender no longer wants
   * settles withdrawn here, as at any delivery.
   */
  private clickBatch(sessionId: string, queue: Waiting[]): Waiting[] {
    const batch: Waiting[] = []
    for (const item of queue.slice(1)) {
      if (this.hookOnlyAt(sessionId, item) || item.neverPark) continue
      if (this.withdrawIfStale(item)) { this.shift(sessionId, item); continue }
      batch.push(item)
    }
    for (const item of batch) queue.splice(queue.indexOf(item), 1)
    return batch
  }

  /** 582: is this message hook-only HERE? Everywhere except a Codex pane (see InboxPort.typesHookOnly). Decided when it
   *  is delivered, not when it was sent: a queue can move to a new session (limit recovery, a restored journal), and the
   *  flag keeps the sender's intent for a pane that does run the hooks. */
  private hookOnlyAt(sessionId: string, item: Waiting): boolean {
    // K1 r2: a message bound to a conversation is hook-only everywhere: typing cannot say which conversation reads it.
    if (item.conversation !== undefined) return true
    return !!item.hookOnly && !this.port.typesHookOnly?.(sessionId)
  }

  /** K1 r2: a message bound to one conversation (`conversation`) and a hook or wake poll of another session, or one that
   *  cannot say (`by` absent): settle it as withdrawn (the caller removes it), never hand it over. */
  private boundElsewhere(item: Waiting, by: HookTaker | undefined): boolean {
    if (item.conversation === undefined || (by?.session !== undefined && by.session === item.conversation)) return false
    item.decide?.({ parked: true, reason: 'withdrawn: the hook that would take it is another conversation\'s', waiting: 0 })
    item.decide = undefined
    item.resolve(withdrawnResult('workspace'))
    return true
  }

  /** K1 r3: a bound message whose one handover is spent: settled `withdrawn` (the caller drops it). Always true. */
  private settleSpent(item: Waiting, reason: string): true {
    item.decide?.({ parked: true, reason: `withdrawn: ${reason}`, waiting: 0 })
    item.decide = undefined
    item.resolve(withdrawnResult('workspace'))
    return true
  }

  /** Does the sender still want it? A broken check never drops a message. */
  private wanted(item: Waiting): boolean {
    try { return item.stillWanted?.() ?? true } catch { return true }
  }

  /** The sender says the message no longer applies: settle it as withdrawn (the caller removes it from the queue). */
  private withdrawIfStale(item: Waiting): boolean {
    if (this.wanted(item)) return false
    item.decide?.({ parked: true, reason: 'withdrawn by its sender', waiting: 0 })
    item.decide = undefined
    item.resolve(withdrawnResult('workspace'))
    return true
  }

  /**
   * 524 (FOLLOWUPS l.148): take a waiting message back before it reaches the agent, by its item or interaction id. Its
   * delivery resolves `withdrawn` (nothing typed); a journalled copy is removed by the delivery's own settle. Who may ask
   * is the caller's check (the API: only the sender). Refused once the message is with the agent: the head a delivery
   * is typing, or one handed to a hook or a wake that has no verdict yet (it may already be read).
   */
  withdraw(sessionId: string, match: { itemId?: string; interactionId?: string }, by: InboxWithdrawer): InboxWithdrawResult {
    const hit = (w: Waiting) => (!!match.itemId && w.id === match.itemId) || (!!match.interactionId && w.interactionId === match.interactionId)
    const handedOver = [...(this.handing.get(sessionId)?.values() ?? [])].flat().concat(this.waking.get(sessionId) ?? [])
    if (handedOver.some(hit)) return { ok: false, code: 'handed', error: 'already handed to the agent at a hook boundary; it may have read it' }
    const queue = this.queues.get(sessionId)
    const held = this.replacements.get(sessionId)
    const list = queue?.some(hit) ? queue : held?.some(hit) ? held : null
    const item = list?.find(hit)
    if (!list || !item) return { ok: false, code: 'not-found', error: 'no such message is waiting at this pane (delivered, withdrawn or dropped already)' }
    if (list === queue && queue[0] === item && (this.busy.has(sessionId) || this.saving.has(sessionId))) {
      return { ok: false, code: 'in-flight', error: 'it is being delivered right now' }
    }
    if (list === queue) this.shift(sessionId, item)
    else list.splice(list.indexOf(item), 1)
    item.decide?.({ parked: true, reason: `withdrawn by ${by === 'human' ? 'the human' : by === 'sender' ? 'its sender' : 'Workspace'}`, waiting: 0 })
    item.decide = undefined
    item.resolve(withdrawnResult(by))
    if (list === queue) this.after(sessionId)
    return { ok: true, itemId: item.id, ...(item.interactionId ? { interactionId: item.interactionId } : {}) }
  }

  private shift(sessionId: string, item: Waiting): void {
    const q = this.queues.get(sessionId)
    if (!q) return
    const i = q.indexOf(item)
    if (i >= 0) q.splice(i, 1)
    if (!q.length) {
      this.queues.delete(sessionId)
      this.forced.delete(sessionId)
      this.kept.delete(sessionId); this.afterDraft.delete(sessionId)
      this.rechecked.delete(sessionId)
      this.clearUnheard(sessionId)
    }
  }

  /** 689: this pane's unheard record, opened now if it has none. */
  private unheardAt(sessionId: string): Unheard {
    let u = this.unheard.get(sessionId)
    if (!u) { u = { since: this.now(), alerted: false }; this.unheard.set(sessionId, u) }
    return u
  }

  /** 689: something listens again, or no mail waits: close the record and take its Needs-you item down. */
  private clearUnheard(sessionId: string): void {
    const u = this.unheard.get(sessionId)
    if (!u) return
    this.unheard.delete(sessionId)
    if (u.alerted || u.asked) this.tellUnheard(sessionId, null)
  }

  /** 689: unheard for `noHookAlertMs`: ONE Needs-you item. Keep parked is the human's own choice. r2/r3 (the agent's
   *  reviews): it counts as sent only once the notice service says a window showed it; a missing pane or no window
   *  open is asked again at the next sweep. */
  private alertUnheard(sessionId: string, u: Unheard, waiting: number): void {
    if (this.kept.has(sessionId)) {
      if (u.alerted || u.asked) { u.alerted = false; u.asked = false; this.tellUnheard(sessionId, null) }
      return
    }
    if (u.alerted || !waiting || this.now() - u.since < INBOX.noHookAlertMs) return
    u.asked = true
    u.alerted = this.tellUnheard(sessionId, { waiting, since: u.since })
  }

  /** True only when the port raised (or, for `null`, cleared) the item. No port, a refusal or a throw: false. */
  private tellUnheard(sessionId: string, alert: { waiting: number; since: number } | null): boolean {
    try { return this.port.noHookAlert?.(sessionId, alert) === true } catch { return false /* never stops delivery */ }
  }

  private async serialNotice(sessionId: string, item: SerialInboxItem, reason: string, close = false): Promise<void> {
    const noted = { ...('resolve' in item ? this.serialItem(item as Waiting) : item), noticeAt: this.now() }
    if (this.port.serial?.notice) await this.port.serial.notice(sessionId, noted, reason, close)
    else {
      await (item as Waiting).onUndeliverable?.(reason)
      await this.port.serial!.save(sessionId, noted)
    }
    item.noticeAt = noted.noticeAt
    if (this.completedClaims.has(item)) await this.port.serial!.remove(item.id) // 722: see saveClaim
  }

  /**
   * 532 item 8: the outstanding Codex brief was typed but its submit not confirmed. A proved clear of the composer
   * releases it (its sender hears it was dropped, once). Otherwise Workspace knows what it typed: while no byte reached
   * the composer since, `submitOwn` presses Enter itself once the Codex turn has ended, and the queue moves on at that
   * turn's end like after any brief. Only a composer that changed, or an Enter Codex did not take, parks the queue for
   * the human (`ownStuck`), and its sender is told why, once. Holds `busy` while it may press a key.
   */
  private async settleUnsubmitted(sessionId: string): Promise<void> {
    const serial = this.port.serial
    const claim = this.serialOutstanding.get(sessionId)
    if (!serial || !claim?.unsubmitted || this.busy.has(sessionId) || this.saving.has(sessionId)) return
    if (serial.composerClearedAfter?.(sessionId, claim.dispatchedAt!)) {
      if (serial.submitOwn && !claim.ownStuck) await this.serialNotice(sessionId, claim, 'dropped: the Codex composer was cleared before the brief was sent; resend it if it is still needed', true)
      await serial.remove(claim.id)
      if (this.serialOutstanding.get(sessionId) === claim) this.serialOutstanding.delete(sessionId)
      return
    }
    if (!serial.submitOwn || claim.ownStuck) return
    this.busy.add(sessionId)
    let out: OwnBriefOutcome
    try { out = await serial.submitOwn(sessionId, claim) }
    catch (error) { out = { kind: 'failed', why: `Workspace could not send it (${error instanceof Error ? error.message : String(error)})` } }
    finally { this.busy.delete(sessionId) }
    if (this.serialOutstanding.get(sessionId) !== claim || out.kind === 'wait') return
    if (out.kind === 'submitted') {
      claim.unsubmitted = false
      await this.saveClaim(sessionId, claim)
      await serial.ownSent?.(sessionId, claim)
      return
    }
    claim.ownStuck = out.why
    await this.saveClaim(sessionId, claim)
    if (!this.claimLive(sessionId, claim)) return // 722: its turn ran meanwhile: it is not waiting in the composer
    await this.serialNotice(sessionId, claim, `brief was typed but not submitted, and ${out.why}: it waits in the composer for the human to submit or clear it`, true)
  }

  /** Bound silence, not safety: a notice never authorizes automatic typing over an unknown composer. */
  private async boundSerialHold(sessionId: string): Promise<void> {
    const claim = this.serialOutstanding.get(sessionId)
    if (claim && claim.noticeAt == null && this.now() - claim.dispatchedAt! >= CODEX_BRIEF_HOLD_LIMIT_MS) {
      await this.serialNotice(sessionId, claim, 'Codex turn completion could not be observed within 15 minutes; reply remains uncertain')
    }
    for (const item of this.queues.get(sessionId) ?? []) {
      if (!item.saved || item.noticeAt != null || this.now() - item.createdAt < CODEX_BRIEF_HOLD_LIMIT_MS) continue
      await item.saved
      await this.serialNotice(sessionId, item, 'brief is still waiting after 15 minutes; clear the composer, then click Deliver now to override the unobserved turn or pending human prompt (unsubmitted brief text must be submitted or cleared first)')
    }
  }

  private serialItem(item: Waiting): SerialInboxItem {
    return { id: item.id, text: item.text, createdAt: item.createdAt, source: item.source, sender: item.sender,
      replaceKey: item.replaceKey, interactionId: item.interactionId, noticeAt: item.noticeAt, hookOnly: item.hookOnly, neverPark: item.neverPark,
      ...(item.askFirst ? { askFirst: item.askFirst } : {}) }
  }

  /** Restore only untyped bytes. A dispatched claim is a fence until its own turn ends; never replay it. */
  restoreSerial(sessionId: string, item: SerialInboxItem, meta: Parameters<DraftInbox['submit']>[2] = {}): SubmitHandle | undefined {
    if (item.dispatchedAt != null && !item.dispatchOpen) { this.serialOutstanding.set(sessionId, item); this.ensureSweep(); return }
    // 722 r3: dispatched, outcome never recorded (it may have written nothing): kept, and only the human's click types it.
    if (item.dispatchOpen) {
      const { dispatchedAt: _at, dispatchOpen: _open, unsubmitted: _unsubmitted, ...kept } = item
      item = { ...kept, askFirst: true }
    }
    return this.submit(sessionId, item.text, { ...item, ...meta, restored: item })
  }

  async completeSerialTurn(sessionId: string, startedAt: number | undefined, endedAt: number, receipts?: Array<{ at: number; hash: string }>): Promise<void> {
    const claim = this.serialOutstanding.get(sessionId)
    if (claim?.dispatchedAt == null) return
    const hash = receipts?.length ? codexPromptHash(claim.text) : undefined
    const received = receipts?.some(r => r.at >= claim.dispatchedAt! && r.at <= endedAt && r.hash === hash)
    if (!received && (startedAt == null || startedAt < claim.dispatchedAt || endedAt < startedAt)) return
    // 722c: the claim exists from before the journal and pre-delivery awaits. Until the text is written, a turn that is
    // not this brief's (no matching receipt) cannot be its turn, and consuming it would delete an untyped message.
    if (!received && claim.dispatchOpen && !this.typedClaims.has(claim)) return
    this.completedClaims.add(claim)
    await this.port.serial!.remove(claim.id)
    if (this.serialOutstanding.get(sessionId) !== claim) return
    this.serialOutstanding.delete(sessionId)
    await this.pump(sessionId)
  }

  /** Admission is an event: re-read routing and holds now, and keep the fallback sweep armed. */
  rearm(sessionId: string): void {
    if (!this.queues.get(sessionId)?.length) return
    const hold = this.port.quickHold(sessionId, this.now())
    if (!hold.hold || hold.reason !== QUEUED_FOR_SLOT) {
      for (const item of this.queues.get(sessionId)!) if (item.reason === QUEUED_FOR_SLOT) item.reason = 'waiting for the agent to be ready'
    }
    this.ensureSweep()
    this.after(sessionId)
  }

  private after(sessionId: string): void {
    if (this.queues.get(sessionId)?.length) void this.pump(sessionId)
  }
}
