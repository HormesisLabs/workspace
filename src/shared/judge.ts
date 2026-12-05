/**
 * Judge cards (J1): an agent brings a taste decision to the founder.
 *
 * Tests and code review can't judge taste; only the founder can. A judge card
 * is an INTERACTIVE SURFACE addressed to the human: artifacts to look at, a
 * question, and a small set of choices. The decision is stored first, then
 * delivered to the posting agent as a structured `[judge]` line.
 *
 * Shared between main (store, API, delivery), the renderer (Needs-you card,
 * viewer, Decisions list) and the MCP server (tool schemas). Everything here
 * is pure so the contract is unit-testable without Electron.
 */

/** What the agent asks the human to look at. Paths are absolute; `url` is
 *  local-only (127.0.0.1 / localhost / file:) — artifacts never leave the
 *  machine. */
/** 226: a command approval — the EXACT action an agent wants to run, shown as the card's body. Workspace-only: the
 *  API refuses it (postJudgeCard accepts it only with `answerChannel: 'permission-hook'`), so an agent can never
 *  dress a card up as a command approval. `command: null` = it could not be named, and Approve is blocked. */
/** 226: the command a permission prompt asks to run, shown whole. `total` (226-r2) is set only when `command` is just its start
 *  (longer than JUDGE_LIMITS.commandChars): the card then says so, and Approve is blocked (approveBlocked). */
export type JudgeCommandArtifact = { kind: 'command'; command: string | null; tool: string; cwd: string | null; intent: string | null; label?: string; total?: number }
export type JudgeArtifactInput =
  | { kind: 'image'; path: string; label?: string }
  /** Two images (before/after slider), or two views side by side where either side is a DOCUMENT or an image (P-V5:
   *  ticket | draft, Release view | Hold view, a chart | its report). `beforeChoice` / `afterChoice` link a side to the choice that takes it
   *  (a pick label, 'approve' or 'reject'), so the decision can show on that side; a side whose label IS a pick
   *  option links by itself. */
  | ({ kind: 'pair'; before: string; after: string; label?: string } & JudgePairSides)
  | { kind: 'file'; path: string; label?: string }
  /** 563: a video that plays on the card (controls, sound, never autoplay). `poster` (an image) is the frame shown before it
   *  plays and the card's thumbnail; without one the first frame shows. A `file` with a video extension becomes this. */
  | { kind: 'video'; path: string; label?: string; poster?: string }
  | { kind: 'markdown'; path: string; label?: string }
  /** Inline markdown: the text itself, no file. Snapshotted like a file, with
   *  nothing to fence (workspace-originated cards use this: a request written
   *  by Workspace, not a path an agent can point anywhere). */
  | { kind: 'markdown'; text: string; path?: undefined; label?: string }
  | { kind: 'url'; url: string; label?: string }
  /** Two Claude accounts side by side (login-isolation card): the human's own
   *  facts — email, plan, quota left, agents — never a hash. Nothing on disk. */
  | { kind: 'accounts'; from: JudgeAccountTile | null; to: JudgeAccountTile; fact: string; label?: string }
  | JudgeCommandArtifact

/** Optional per-side labels and choice links of a pair. */
export interface JudgePairSides {
  beforeLabel?: string
  afterLabel?: string
  beforeChoice?: string
  afterChoice?: string
}

/** Formats a document pair side may be: rendered as markdown (.md) or as plain text (.txt). */
const DOCUMENT_EXTS = new Set(['.md', '.markdown', '.txt'])
export function isDocumentPath(path: string): boolean {
  const dot = path.lastIndexOf('.')
  return dot >= 0 && DOCUMENT_EXTS.has(path.slice(dot).toLowerCase())
}

/** 563: videos a card plays inline (Electron's Chromium decodes H.264/HEVC in mp4/mov/m4v, and VP8/VP9/AV1 in webm). */
const VIDEO_EXTS = new Set(['.mp4', '.mov', '.m4v', '.webm'])
export function isVideoPath(path: string): boolean {
  const dot = path.lastIndexOf('.')
  return dot >= 0 && VIDEO_EXTS.has(path.slice(dot).toLowerCase())
}

/** One account as the human knows it. `email`/`plan` come from the identity
 *  file for display only (never logged or persisted by Workspace); quota is the
 *  freshest provider reading, null = unknown (never a guess). */
export interface JudgeAccountTile {
  id: string
  label: string
  email: string | null
  plan: string | null
  /** 0–100 of the WEEK left, from the provider's weekly window. */
  weekLeftPercent: number | null
  /** Unix epoch ms when the weekly window resets. */
  resetsAt: number | null
  /** The reading is older than the provider's freshness window. */
  stale: boolean
  /** Agents running on this account right now. */
  agents: number
  signedInJustNow: boolean
  /** Signed in on no directory at the moment (the previous account after a re-login). */
  signedInNowhere: boolean
}

/** A snapshotted artifact: what the founder actually judged. `snapshot`
 *  paths live under userData/judge/<cardId>/ and are never edited after the
 *  post, so later edits to the source can't change what was judged. */
export type JudgeArtifact =
  | { kind: 'image'; label?: string; source: string; snapshot: string }
  /** `format` absent = two images, the slider (every card posted before P-V5); 'document' = side by side, each side
   *  a document or an image; 'video' (563) = two videos side by side with one shared play/pause. */
  | ({ kind: 'pair'; label?: string; format?: 'image' | 'document' | 'video'; before: { source: string; snapshot: string }; after: { source: string; snapshot: string } } & JudgePairSides)
  | { kind: 'file'; label?: string; source: string; snapshot: string }
  | { kind: 'video'; label?: string; source: string; snapshot: string; poster?: { source: string; snapshot: string } }
  | { kind: 'markdown'; label?: string; source: string; snapshot: string }
  | { kind: 'url'; label?: string; url: string }
  | { kind: 'accounts'; label?: string; from: JudgeAccountTile | null; to: JudgeAccountTile; fact: string }
  | JudgeCommandArtifact

/** 343 (founder, 6 Oct): 'answer' is a text-only answer, open on every card: the text is the decision (`comment`). */
export type JudgeChoiceKind = 'approve' | 'reject' | 'pick' | 'answer'

export interface JudgeChoices {
  approve: boolean
  reject: boolean
  /** Options for a pick (A/B/…); empty = no pick choice. */
  pick: string[]
  /** 359 (founder, 7 Oct: "they'll show me 5 images and ask option a b c, hard to track which is which"): per pick label,
   *  the option's own picture (an index into the card's artifacts, always an image) and a short note. Absent = plain
   *  labels (every card posted before 359). An option missing here, or with no `artifact`, has no picture. */
  pickInfo?: Record<string, JudgePickInfo>
  /** Pick options the human cannot take right now, with the reason shown on the
   *  button (e.g. an account with 0 % left). A decision naming one is refused. */
  disabled?: Record<string, string>
  /** The option ↵ picks on a pick-only card (the recommended outcome). */
  defaultPick?: string
}

/** 359: what one pick option carries besides its label. */
export interface JudgePickInfo {
  /** Index into the card's `artifacts` (an image): the picture that IS this option. */
  artifact?: number
  note?: string
}

/** 359: a pick option as an agent may post it, instead of a plain label. `artifact` is the index of an image in `artifacts`
 *  (from 0) or an inline image ({ kind: 'image', path }); `null` says on purpose that this option has no picture (e.g.
 *  "Keep the current one"). `recommended` marks the option ↵ takes (the same as `defaultPick`). */
export interface JudgePickOptionInput {
  label: string
  artifact?: number | { kind?: 'image'; path: string; label?: string } | null
  note?: string
  recommended?: boolean
}

export type JudgeState = 'pending' | 'approved' | 'rejected' | 'picked' | 'answered' | 'superseded' | 'expired'

/** GET /api/judge/:id status for gates: a pick counts as approved. */
export type JudgeGateStatus = 'approved' | 'rejected' | 'answered' | 'pending' | 'superseded' | 'expired'

export interface JudgeDecision {
  choice: JudgeChoiceKind
  /** Which option, when `choice` is 'pick'. */
  pick?: string
  comment?: string
  decidedAt: string
  /** Where the decision was made. */
  source: 'viewer' | 'api'
}

export interface JudgeGit {
  branch: string | null
  head: string | null
  dirty: boolean
}

/** Recorded automatically from the calling pane at post time. Nothing here is
 *  parsed from task text; unknown stays null. */
export interface JudgeProvenance {
  paneId: string | null
  sessionId: string | null
  tabId: string | null
  agentName: string | null
  provider: 'claude' | 'codex' | 'antigravity' | null
  group: string | null
  projectId: string | null
  projectName: string | null
  runId: string | null
  nodeId: string | null
  cwd: string | null
  git: JudgeGit | null
}

/** The same provenance record backs agent surfaces. */
export type AgentProvenance = JudgeProvenance

export type JudgeAuditEvent =
  | 'posted' | 'viewed' | 'decided' | 'delivered' | 'parked' | 'acknowledged' | 'superseded' | 'expired'
  | 'handed-to-lead' | 'returned-to-founder' | 'orphaned'

export interface JudgeAudit {
  at: string
  event: JudgeAuditEvent
  detail?: string
}

/** How far the decision got back to the posting agent. `none` = not attempted
 *  yet; `inbox` = handed to the pane's draft-safe inbox (WS-027), which types
 *  it only into an untouched composer and otherwise waits for the human's
 *  click or the agent's next hook boundary; `parked` = the inbox could not
 *  take it (pane gone, app quit) and the tick retries; `typed` = submitted
 *  into the pane; `hook` = handed over as hook context; `acknowledged` = the
 *  agent called ack (terminal). */
export type JudgeDeliveryState = 'none' | 'inbox' | 'parked' | 'typed' | 'hook' | 'acknowledged'

export interface JudgeDelivery {
  state: JudgeDeliveryState
  at?: string
  detail?: string
}

/** Producer hint for the attention router (170 hotfix): an aggregated capacity card is a digest item unless the wall is near. */
export type JudgeAttention = 'now' | 'digest'

export interface JudgeCard {
  id: string
  /** Stable key across versions: posting again with the same key supersedes. */
  key: string | null
  version: number
  supersedes: string | null
  supersededBy: string | null
  title: string
  question: string
  artifacts: JudgeArtifact[]
  choices: JudgeChoices
  commentRequired: boolean
  blocking: boolean
  /** How the Needs-you notice reaches the human: `digest` rolls it into the digest (default for a judge card: next sitting); `now` interrupts. */
  attention?: JudgeAttention
  expiresAt: string | null
  createdAt: string
  provenance: JudgeProvenance
  state: JudgeState
  decision: JudgeDecision | null
  delivery: JudgeDelivery
  viewedAt: string | null
  audit: JudgeAudit[]
  /** How the decision reaches the agent. Absent = the `[judge]` line through
   *  the pane's inbox. `permission-hook` (193): the pane is sitting on a native
   *  permission dialog, so NOTHING is typed into it — the decision goes back
   *  through the waiting PermissionRequest hook. Set only by Workspace itself,
   *  never read from a request body. */
  answerChannel?: 'permission-hook'
  /** 713: a permission card whose pane went (closed, archived) before the founder decided. Its prompt is dead, so nothing
   *  can be granted or answered, and it never expires; it stays in his Needs you until HE dismisses it. */
  orphaned?: { at: string; reason: string }
  /** 389: the posting agent was archived or closed while this card was pending, so its lead holds it: the founder no
   *  longer sees it (`judgeAwaitsFounder`), the lead answers it in text or re-raises it. Cleared when it returns. */
  heldBy?: { paneId: string; name: string; at: string }
}

/** 713: why nothing can be decided on an orphaned permission card. */
export const ORPHANED_CARD_REFUSAL = 'This permission request ended with its agent: it can no longer be granted. Dismiss it from Needs you.'
/** 713: the founder's Dismiss on an orphaned card (a sender-checked toast action, judge-service). */
export const JUDGE_DISMISS_GONE_ACTION = 'judge-dismiss-gone:'

/** 389: a pending card the FOUNDER is asked to decide (one held by a lead is pending, but not his). */
export const judgeAwaitsFounder = (card: Pick<JudgeCard, 'state' | 'heldBy'>): boolean => card.state === 'pending' && !card.heldBy

export interface JudgeRequestInput {
  title: string
  question?: string
  artifacts: JudgeArtifactInput[]
  choices?: Partial<{ approve: boolean; reject: boolean; pick: Array<string | JudgePickOptionInput>; defaultPick: string }> | Array<'approve' | 'reject' | string | JudgePickOptionInput | { pick: Array<string | JudgePickOptionInput> }>
  commentRequired?: boolean
  key?: string
  supersedes?: string
  expiresAt?: string
  blocking?: boolean
  projectId?: string | null
}

export const JUDGE_LIMITS = {
  title: 200,
  question: 2000,
  artifacts: 12,
  pickOptions: 8,
  /** 359: options that each show a picture: at most this many (they are compared side by side). */
  pictureOptions: 4,
  pickLabel: 120,
  /** 359: a pick option's note, shown under its picture. */
  pickNote: 200,
  pickReason: 120,
  comment: 4000,
  /** Per-file snapshot cap; screenshots and markdown are far smaller. */
  artifactBytes: 64 * 1024 * 1024,
  /** 563: per-file snapshot cap for a video (a reel cut is tens of MB; a minute of 4K is past this on purpose). */
  videoBytes: 200 * 1024 * 1024,
  /** Inline markdown artifacts ({kind:'markdown', text}). */
  inlineChars: 16_000,
  /** 226-r2: a command artifact holds a command up to this long WHOLE; past it the card shows the start, says so, and
   *  cannot be approved. Never a silent cut. */
  commandChars: 64_000,
} as const

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.svg'])

export function isImagePath(path: string): boolean {
  const dot = path.lastIndexOf('.')
  return dot >= 0 && IMAGE_EXTS.has(path.slice(dot).toLowerCase())
}

/** 563: the snapshot cap for one file: a video's, or everything else's. */
export function judgeArtifactCap(path: string): number {
  return isVideoPath(path) ? JUDGE_LIMITS.videoBytes : JUDGE_LIMITS.artifactBytes
}

/** The picture a card shows as its thumbnail (Needs-you notice, Work row, Decisions list): the first image, the AFTER of an
 *  image or document pair, or (563) a video's poster. Never a video file: an <img> cannot draw one. */
export function judgeThumbnail(card: { artifacts: readonly JudgeArtifact[] }): string | undefined {
  for (const a of card.artifacts) {
    if (a.kind === 'image') return a.snapshot
    if (a.kind === 'pair' && a.format !== 'video') return a.after.snapshot
    if (a.kind === 'video' && a.poster) return a.poster.snapshot
  }
  return undefined
}

/** A local-only URL: loopback hosts or file:. Anything else is refused so a
 *  card can never point the founder (or an image loader) at the network. */
export function isLocalUrl(url: string): boolean {
  try {
    const u = new URL(url)
    if (u.protocol === 'file:') return true
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false
    const host = u.hostname.replace(/^\[|\]$/g, '')
    return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host.endsWith('.localhost')
  } catch {
    return false
  }
}

export type JudgeValidation =
  | { ok: true; value: { title: string; question: string; artifacts: JudgeArtifactInput[]; choices: JudgeChoices; commentRequired: boolean; key: string | null; supersedes: string | null; expiresAt: string | null; blocking: boolean; attention: JudgeAttention | null } }
  | { ok: false; error: string }

/** Validate and normalise a request. Pure: file existence is the store's job. */
export function normalizeJudgeRequest(raw: unknown): JudgeValidation {
  if (!raw || typeof raw !== 'object') return { ok: false, error: 'request body must be an object' }
  const r = raw as Record<string, unknown>
  const title = typeof r.title === 'string' ? r.title.trim().slice(0, JUDGE_LIMITS.title) : ''
  if (!title) return { ok: false, error: 'title is required' }
  const question = typeof r.question === 'string' && r.question.trim() ? r.question.trim().slice(0, JUDGE_LIMITS.question) : title
  const artifactsRaw = Array.isArray(r.artifacts) ? r.artifacts : []
  if (artifactsRaw.length === 0) return { ok: false, error: 'at least one artifact is required (image, pair, video, file, markdown or url)' }
  if (artifactsRaw.length > JUDGE_LIMITS.artifacts) return { ok: false, error: `at most ${JUDGE_LIMITS.artifacts} artifacts` }
  const artifacts: JudgeArtifactInput[] = []
  for (const a of artifactsRaw) {
    const parsed = normalizeArtifact(a)
    if (!parsed.ok) return parsed
    artifacts.push(parsed.value)
  }
  const choices = normalizeChoices(r.choices)
  if (!choices.ok) return choices
  const bound = bindPickPictures(choices.value, choices.bindings, artifacts)
  if (!bound.ok) return bound
  for (const a of artifacts) {
    if (a.kind !== 'pair') continue
    for (const k of ['beforeChoice', 'afterChoice'] as const) {
      const c = a[k]
      if (c !== undefined && !judgeChoiceIds(choices.value).includes(c)) return { ok: false, error: `pair ${k} "${c}" is not a choice on this card (${judgeChoiceIds(choices.value).join(', ')})` }
    }
  }
  const key = typeof r.key === 'string' && r.key.trim() ? r.key.trim().slice(0, 120) : null
  const supersedes = typeof r.supersedes === 'string' && r.supersedes.trim() ? r.supersedes.trim() : null
  let expiresAt: string | null = null
  if (r.expiresAt != null) {
    const ms = Date.parse(String(r.expiresAt))
    if (!Number.isFinite(ms)) return { ok: false, error: 'expiresAt must be an ISO date' }
    expiresAt = new Date(ms).toISOString()
  }
  const commentRequired = r.commentRequired === true
  const blocking = r.blocking === true
  if (r.attention !== undefined && r.attention !== null && r.attention !== 'now' && r.attention !== 'digest') return { ok: false, error: "attention must be 'now' or 'digest'" }
  const attention = r.attention === 'now' || r.attention === 'digest' ? r.attention : null
  return { ok: true, value: { title, question, artifacts, choices: choices.value, commentRequired, key, supersedes, expiresAt, blocking, attention } }
}

function str(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v.trim() : null
}

function normalizeArtifact(a: unknown): { ok: true; value: JudgeArtifactInput } | { ok: false; error: string } {
  if (!a || typeof a !== 'object') return { ok: false, error: 'artifact must be an object' }
  const o = a as Record<string, unknown>
  const label = str(o.label)?.slice(0, 80) ?? undefined
  const kind = typeof o.kind === 'string' ? o.kind : inferKind(o)
  switch (kind) {
    case 'image': {
      const path = str(o.path)
      if (!path) return { ok: false, error: 'image artifact needs a path' }
      if (!isImagePath(path)) return { ok: false, error: `image artifact must be png/jpg/gif/webp/bmp/svg: ${path}` }
      return { ok: true, value: { kind: 'image', path, label } }
    }
    case 'pair': {
      const before = str(o.before), after = str(o.after)
      if (!before || !after) return { ok: false, error: 'pair artifact needs before and after paths' }
      // 563: two videos play side by side; a video never pairs with a picture or a document (one shared play/pause).
      const videos = Number(isVideoPath(before)) + Number(isVideoPath(after))
      if (videos === 1) return { ok: false, error: 'a pair with a video needs a video on both sides (mp4/mov/m4v/webm); show a picture beside it as its own artifact' }
      const viewable = (p: string) => isImagePath(p) || isDocumentPath(p) || videos === 2
      if (!viewable(before) || !viewable(after)) return { ok: false, error: 'pair artifact sides must each be an image (png/jpg/gif/webp/bmp/svg) or a document (md/markdown/txt), or both videos (mp4/mov/m4v/webm)' }
      const sides: JudgePairSides = {}
      for (const k of ['beforeLabel', 'afterLabel'] as const) { const v = str(o[k]); if (v) sides[k] = v.slice(0, 80) }
      for (const k of ['beforeChoice', 'afterChoice'] as const) { const v = str(o[k]); if (v) sides[k] = v.slice(0, JUDGE_LIMITS.pickLabel) }
      return { ok: true, value: { kind: 'pair', before, after, label, ...sides } }
    }
    case 'file': {
      const path = str(o.path)
      if (!path) return { ok: false, error: 'file artifact needs a path' }
      // 563: a video plays on the card instead of waiting behind "Open in Preview".
      if (isVideoPath(path)) return normalizeArtifact({ ...o, kind: 'video' })
      return { ok: true, value: { kind: 'file', path, label } }
    }
    case 'video': {
      const path = str(o.path)
      if (!path) return { ok: false, error: 'video artifact needs a path' }
      if (!isVideoPath(path)) return { ok: false, error: `video artifact must be mp4/mov/m4v/webm: ${path}` }
      const poster = str(o.poster)
      if (poster && !isImagePath(poster)) return { ok: false, error: `video poster must be an image (png/jpg/gif/webp/bmp/svg): ${poster}` }
      return { ok: true, value: { kind: 'video', path, label, ...(poster ? { poster } : {}) } }
    }
    case 'markdown': {
      const path = str(o.path)
      if (path) return { ok: true, value: { kind: 'markdown', path, label } }
      const text = typeof o.text === 'string' ? o.text : null
      if (!text?.trim()) return { ok: false, error: 'markdown artifact needs a path or text' }
      if (text.length > JUDGE_LIMITS.inlineChars) return { ok: false, error: `inline markdown too long (${text.length} chars, cap ${JUDGE_LIMITS.inlineChars})` }
      return { ok: true, value: { kind: 'markdown', text, label } }
    }
    case 'url': {
      const url = str(o.url)
      if (!url) return { ok: false, error: 'url artifact needs a url' }
      if (!isLocalUrl(url)) return { ok: false, error: `url artifact must be local (localhost, 127.0.0.1 or file:): ${url}` }
      return { ok: true, value: { kind: 'url', url, label } }
    }
    case 'accounts': {
      const to = normalizeAccountTile(o.to)
      if (!to) return { ok: false, error: 'accounts artifact needs `to` ({ id, label, … })' }
      const from = o.from == null ? null : normalizeAccountTile(o.from)
      if (o.from != null && !from) return { ok: false, error: 'accounts artifact: `from` must be an account tile or null' }
      const fact = str(o.fact)?.slice(0, 300) ?? ''
      return { ok: true, value: { kind: 'accounts', from, to, fact, label } }
    }
    case 'command': {
      const tool = str(o.tool)?.slice(0, 200)
      if (!tool) return { ok: false, error: 'command artifact needs `tool`' }
      // 226-r2: never a silent cut — past the cap the artifact keeps the command's true length (`total`), which blocks Approve.
      const whole = str(o.command)
      const command = whole?.slice(0, JUDGE_LIMITS.commandChars) ?? null
      const total = command ? Math.max(whole!.length, typeof o.total === 'number' && Number.isFinite(o.total) ? Math.floor(o.total) : 0) : 0
      return { ok: true, value: { kind: 'command', command, tool, cwd: str(o.cwd)?.slice(0, 1024) ?? null, intent: str(o.intent)?.slice(0, 600) ?? null, label, ...(command && total > command.length ? { total } : {}) } }
    }
    default:
      return { ok: false, error: `unknown artifact kind: ${String(kind)}` }
  }
}

/** 226: the command a card asks to run, when it is a command approval. */
export function judgeCommand(card: { artifacts?: readonly JudgeArtifact[] | readonly JudgeArtifactInput[] }): JudgeCommandArtifact | null {
  const list: readonly (JudgeArtifact | JudgeArtifactInput)[] = card.artifacts ?? []
  return (list.find(a => a.kind === 'command') as JudgeCommandArtifact | undefined) ?? null
}
/** 226: why Approve is not allowed on this card, or null. The founder never approves blind: a command approval whose
 *  command could not be named can be rejected, or answered in the agent's pane — never approved from a card.
 *  The one rule main (decide), the viewer (button, ↵) and the Work rail all read. */
export function approveBlocked(card: { artifacts?: readonly JudgeArtifact[] | readonly JudgeArtifactInput[]; orphaned?: unknown }): string | null {
  if (card.orphaned) return ORPHANED_CARD_REFUSAL
  const c = judgeCommand(card)
  if (!c) return null
  if (!c.command) return 'The command could not be named — open the agent to see what it wants to run'
  const cut = commandCut(c)
  // 226-r2: the founder never approves a tail he was not shown.
  return cut ? `Only the first ${cut.shown.toLocaleString('en-US')} of ${cut.total.toLocaleString('en-US')} characters of this command are shown. Open the agent to see the whole command.` : null
}
/** 226-r2: how much of a command artifact the card shows, when that is not all of it (else null). */
export function commandCut(c: JudgeCommandArtifact): { shown: number; total: number } | null {
  return c.command && c.total != null && c.total > c.command.length ? { shown: c.command.length, total: c.total } : null
}

/** One account tile, every field bounded; unknown quota stays null. */
export function normalizeAccountTile(raw: unknown): JudgeAccountTile | null {
  if (!raw || typeof raw !== 'object') return null
  const o = raw as Record<string, unknown>
  const id = str(o.id), label = str(o.label)
  if (!id || !label) return null
  const pct = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(100, Math.round(v))) : null)
  const ms = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null)
  return {
    id: id.slice(0, 80), label: label.slice(0, 80),
    email: str(o.email)?.slice(0, 120) ?? null, plan: str(o.plan)?.slice(0, 60) ?? null,
    weekLeftPercent: pct(o.weekLeftPercent), resetsAt: ms(o.resetsAt), stale: o.stale === true,
    agents: typeof o.agents === 'number' && Number.isFinite(o.agents) ? Math.max(0, Math.floor(o.agents)) : 0,
    signedInJustNow: o.signedInJustNow === true, signedInNowhere: o.signedInNowhere === true,
  }
}

function inferKind(o: Record<string, unknown>): string {
  if (typeof o.before === 'string' && typeof o.after === 'string') return 'pair'
  if (typeof o.url === 'string') return 'url'
  const path = typeof o.path === 'string' ? o.path : ''
  if (isImagePath(path)) return 'image'
  if (isVideoPath(path)) return 'video'
  if (/\.(md|markdown)$/i.test(path)) return 'markdown'
  return 'file'
}

/** 359: what a pick option said about its picture, before the artifacts are resolved. `artifact` absent = it said nothing. */
interface PickBinding { label: string; artifact?: number | JudgeArtifactInput | null; note?: string; recommended: boolean }
type PickItem = string | PickBinding

/** One pick option: a label, or (359) `{ label, artifact?, note?, recommended? }`. */
function pickItem(v: unknown): { ok: true; value: PickItem } | { ok: false; error: string } {
  if (typeof v === 'string' || typeof v === 'number') return { ok: true, value: String(v) }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return { ok: false, error: `pick option must be a label or { label, artifact?, note? }: ${JSON.stringify(v)}` }
  const o = v as Record<string, unknown>
  const label = str(o.label)
  if (!label) return { ok: false, error: `pick option needs a label: ${JSON.stringify(v)}` }
  const out: PickBinding = { label, recommended: o.recommended === true }
  if (o.note !== undefined) { const note = str(o.note); if (note) out.note = note.slice(0, JUDGE_LIMITS.pickNote) }
  if (o.artifact === null) out.artifact = null
  else if (typeof o.artifact === 'number') {
    if (!Number.isInteger(o.artifact) || o.artifact < 0) return { ok: false, error: `pick option "${label}": artifact must be an artifact's index (0, 1, …) or an inline { kind: "image", path }` }
    out.artifact = o.artifact
  } else if (o.artifact !== undefined) {
    if (!o.artifact || typeof o.artifact !== 'object') return { ok: false, error: `pick option "${label}": artifact must be an artifact's index (0, 1, …) or an inline { kind: "image", path }` }
    const inline = normalizeArtifact({ label, ...(o.artifact as Record<string, unknown>) })
    if (!inline.ok) return { ok: false, error: `pick option "${label}": ${inline.error}` }
    if (inline.value.kind !== 'image') return { ok: false, error: `pick option "${label}": its artifact must be an image (png/jpg/gif/webp/bmp/svg)` }
    out.artifact = inline.value
  }
  return { ok: true, value: out }
}

/** Pick options in any documented form: `["A","B"]` or `{ options: ["A","B"] }`, each a label or (359) an option object. */
function pickOptions(v: unknown): { ok: true; value: PickItem[] } | { ok: false; error: string } | null {
  const list = Array.isArray(v) ? v : v && typeof v === 'object' && Array.isArray((v as { options?: unknown }).options) ? (v as { options: unknown[] }).options : null
  if (!list) return null
  const out: PickItem[] = []
  for (const item of list) {
    const p = pickItem(item)
    if (!p.ok) return p
    out.push(p.value)
  }
  return { ok: true, value: out }
}

const LETTERS = 'ABCDEFGH'
/** 359: the letter an option's tile carries (A, B, C, …), by its place on the card. */
export function pickLetter(index: number): string {
  return LETTERS[index] ?? String(index + 1)
}

/**
 * 359: ties each pick option to the picture that IS it, so a card can never again show five pictures and ask "A, B or C?".
 *  - An option binds by `artifact` (an index into `artifacts`, or an inline image, appended to `artifacts` here).
 *  - A plain label binds by itself to the one image labelled exactly like it (the pair rule: a side labelled like an option).
 *  - Every referenced picture must exist and be an image; two options never share one.
 *  - With 2+ options and 2+ images, every option must name its picture (or say `artifact: null`); otherwise the card is
 *    refused with how to bind them. Images no option takes are the card's Context.
 * Mutates `choices` (adds `pickInfo`, maybe `defaultPick`) and `artifacts` (inline pictures).
 */
function bindPickPictures(choices: JudgeChoices, bindings: Map<string, PickBinding>, artifacts: JudgeArtifactInput[]): { ok: true } | { ok: false; error: string } {
  if (!choices.pick.length) {
    if (bindings.size) return { ok: false, error: 'pick option objects need pick options' }
    return { ok: true }
  }
  const info: Record<string, JudgePickInfo> = {}
  const said = new Set<string>()
  const recommended: string[] = []
  for (const label of choices.pick) {
    const b = bindings.get(label)
    if (!b) continue
    if (b.recommended) recommended.push(label)
    if (b.note) info[label] = { ...info[label], note: b.note }
    if (b.artifact === undefined) continue
    said.add(label)
    if (b.artifact === null) continue
    let index: number
    if (typeof b.artifact === 'number') {
      index = b.artifact
      const a = artifacts[index]
      if (!a) return { ok: false, error: `pick option "${label}": artifact ${index} does not exist (this card has ${artifacts.length} artifact${artifacts.length === 1 ? '' : 's'}, numbered from 0)` }
      if (a.kind !== 'image') return { ok: false, error: `pick option "${label}": artifact ${index} is a ${a.kind}, not an image; an option's picture must be an image` }
    } else {
      artifacts.push(b.artifact)
      if (artifacts.length > JUDGE_LIMITS.artifacts) return { ok: false, error: `at most ${JUDGE_LIMITS.artifacts} artifacts, counting the options' inline pictures` }
      index = artifacts.length - 1
    }
    info[label] = { ...info[label], artifact: index }
  }
  // A plain label binds to the one image labelled like it (case and spacing aside), when no option took that image.
  const norm = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase()
  const taken = new Set(Object.values(info).map(i => i.artifact).filter((i): i is number => i !== undefined))
  for (const label of choices.pick) {
    if (said.has(label)) continue
    const matches = artifacts.flatMap((a, i) => (a.kind === 'image' && a.label && norm(a.label) === norm(label) && !taken.has(i) ? [i] : []))
    if (matches.length !== 1) continue
    info[label] = { ...info[label], artifact: matches[0] }
    taken.add(matches[0]); said.add(label)
  }
  const owners = new Map<number, string>()
  for (const label of choices.pick) {
    const i = info[label]?.artifact
    if (i === undefined) continue
    const other = owners.get(i)
    if (other !== undefined) return { ok: false, error: `pick options "${other}" and "${label}" both name artifact ${i}; each option shows its own picture` }
    owners.set(i, label)
  }
  const images = artifacts.filter(a => a.kind === 'image').length
  const unbound = choices.pick.filter(l => !said.has(l))
  if (choices.pick.length >= 2 && images >= 2 && unbound.length) {
    const example = choices.pick.slice(0, 2).map((l, i) => `{ label: ${JSON.stringify(l)}, artifact: ${i} }`).join(', ')
    return { ok: false, error: `this card shows ${images} pictures and ${choices.pick.length} options, but ${unbound.map(l => JSON.stringify(l)).join(', ')} ${unbound.length === 1 ? 'does' : 'do'} not say which picture is ${unbound.length === 1 ? 'it' : 'theirs'}, so the human can't tell which is which. Bind every option to its picture: choices: { pick: [${example}, …] } (artifact = the picture's index in artifacts, from 0, or an inline { kind: "image", path }). An option with no picture takes artifact: null; a picture no option takes is shown as Context. Name each option for what it IS ("Two columns"), not "Option A".` }
  }
  const withPicture = choices.pick.filter(l => info[l]?.artifact !== undefined).length
  if (withPicture > 0 && choices.pick.length > JUDGE_LIMITS.pictureOptions) return { ok: false, error: `a card whose options show pictures offers at most ${JUDGE_LIMITS.pictureOptions} options (they are compared side by side); this one has ${choices.pick.length}. Split it, or drop the weakest` }
  if (recommended.length > 1) return { ok: false, error: `only one option can be recommended (${recommended.map(l => JSON.stringify(l)).join(', ')})` }
  if (recommended.length === 1) {
    if (choices.defaultPick !== undefined && choices.defaultPick !== recommended[0]) return { ok: false, error: `defaultPick "${choices.defaultPick}" and the recommended option "${recommended[0]}" differ` }
    if (choices.disabled?.[recommended[0]]) return { ok: false, error: `the recommended option "${recommended[0]}" is disabled` }
    choices.defaultPick = recommended[0]
  }
  if (Object.keys(info).length) choices.pickInfo = info
  return { ok: true }
}

/** 359: a card whose options show their own pictures: the options' tiles in pick order, and the card's other media
 *  (Context): every artifact index no option takes. Null when no option has a picture (the card renders as before). */
export function judgeOptionPictures(card: Pick<JudgeCard, 'choices' | 'artifacts'>): { options: Array<{ label: string; letter: string; artifact: number | null; note?: string }>; context: number[] } | null {
  const info = card.choices.pickInfo
  if (!info) return null
  const valid = (i: number | undefined): i is number => i !== undefined && card.artifacts[i]?.kind === 'image'
  if (!card.choices.pick.some(l => valid(info[l]?.artifact))) return null
  const options = card.choices.pick.map((label, i) => {
    const a = info[label]?.artifact
    return { label, letter: pickLetter(i), artifact: valid(a) ? a : null, ...(info[label]?.note ? { note: info[label].note } : {}) }
  })
  const taken = new Set(options.map(o => o.artifact))
  return { options, context: card.artifacts.flatMap((_, i) => (taken.has(i) ? [] : [i])) }
}

/**
 * Choices, in every form agents use:
 *  - object: `{ approve?, reject?, pick?: ["A","B"] | { options: ["A","B"] } }`;
 *  - array: `["approve", "reject", { pick: ["A","B"] }]`, `[{ pick: { options: ["A","B"] } }]`;
 *  - shorthand array of labels: `["A","B"]` = a pick between A and B (any string other
 *    than approve / reject is a pick option).
 */
function normalizeChoices(raw: unknown): { ok: true; value: JudgeChoices; bindings: Map<string, PickBinding> } | { ok: false; error: string } {
  const out: JudgeChoices = { approve: true, reject: true, pick: [] }
  // 359: the option objects, by label; `out.pick` stays the plain labels every reader uses.
  const items: PickItem[] = []
  // GUIDELINES §33 (170): a judge card exists only when a choice is required. No choices = a notice, which is not a card.
  if (raw == null) return { ok: false, error: 'choices: required — a judge card is a decision (approve/reject, or pick options). Something the human only needs to know is a notice (workspace.toast, an inbox line, Health), not a card' }
  if (Array.isArray(raw)) {
    out.approve = false; out.reject = false
    for (const c of raw) {
      if (c === 'approve') out.approve = true
      else if (c === 'reject') out.reject = true
      else if (typeof c === 'string' || typeof c === 'number') items.push(String(c))
      else if (c && typeof c === 'object' && 'pick' in c && pickOptions((c as { pick?: unknown }).pick)) {
        const opts = pickOptions((c as { pick: unknown }).pick)!
        if (!opts.ok) return opts
        items.push(...opts.value)
      } else if (c && typeof c === 'object' && 'label' in c) {
        const opt = pickItem(c)
        if (!opt.ok) return opt
        items.push(opt.value)
      } else return { ok: false, error: `unknown choice: ${JSON.stringify(c)} — use "approve", "reject", a label, { label, artifact }, or { pick: ["A","B"] }` }
    }
  } else if (typeof raw === 'object') {
    const o = raw as Record<string, unknown>
    // 234: a card that offers picks is pick-only unless it asks for Approve / Reject too — the defaults put three ways to
    // say one thing on the rotation card (and two of them on ↵). Without picks they default on, as before.
    const offersPicks = o.pick !== undefined
    out.approve = o.approve !== undefined ? o.approve === true : !offersPicks
    out.reject = o.reject !== undefined ? o.reject === true : !offersPicks
    if (o.pick !== undefined) {
      const opts = pickOptions(o.pick)
      if (!opts) return { ok: false, error: 'pick must be ["A","B"], [{ label: "A", artifact: 0 }, …] or { options: ["A","B"] }' }
      if (!opts.ok) return opts
      items.push(...opts.value)
    }
    if (o.disabled !== undefined) {
      if (!o.disabled || typeof o.disabled !== 'object' || Array.isArray(o.disabled)) return { ok: false, error: 'disabled must be { "<pick label>": "<reason>" }' }
      const disabled: Record<string, string> = {}
      for (const [k, v] of Object.entries(o.disabled as Record<string, unknown>)) if (typeof v === 'string' && v.trim()) disabled[k.trim().slice(0, JUDGE_LIMITS.pickLabel)] = v.trim().slice(0, JUDGE_LIMITS.pickReason)
      if (Object.keys(disabled).length) out.disabled = disabled
    }
    if (typeof o.defaultPick === 'string' && o.defaultPick.trim()) out.defaultPick = o.defaultPick.trim().slice(0, JUDGE_LIMITS.pickLabel)
  } else return { ok: false, error: 'choices must be an object or array' }
  const bindings = new Map<string, PickBinding>()
  for (const item of items) {
    const label = (typeof item === 'string' ? item : item.label).trim().slice(0, JUDGE_LIMITS.pickLabel)
    if (!label) continue
    if (typeof item !== 'string') {
      if (bindings.has(label)) return { ok: false, error: `pick option "${label}" is given twice` }
      bindings.set(label, { ...item, label })
    }
    out.pick.push(label)
  }
  out.pick = [...new Set(out.pick)]
  if (out.pick.length === 1) return { ok: false, error: 'pick needs at least two options' }
  if (out.pick.length > JUDGE_LIMITS.pickOptions) return { ok: false, error: `pick allows at most ${JUDGE_LIMITS.pickOptions} options` }
  if (!out.approve && !out.reject && out.pick.length === 0) return { ok: false, error: 'at least one choice is required' }
  if (out.disabled) {
    for (const k of Object.keys(out.disabled)) if (!out.pick.includes(k)) return { ok: false, error: `disabled names "${k}", which is not a pick option` }
    if (out.pick.length && out.pick.every(p => out.disabled![p])) return { ok: false, error: 'every pick option is disabled; the card would be undecidable' }
  }
  if (out.defaultPick !== undefined) {
    if (!out.pick.includes(out.defaultPick)) return { ok: false, error: `defaultPick "${out.defaultPick}" is not a pick option` }
    if (out.disabled?.[out.defaultPick]) return { ok: false, error: `defaultPick "${out.defaultPick}" is disabled` }
  }
  return { ok: true, value: out, bindings }
}

/** The ids a pair side can link to: 'approve', 'reject', then each pick label. */
export function judgeChoiceIds(choices: JudgeChoices): string[] {
  return [...(choices.approve ? ['approve'] : []), ...(choices.reject ? ['reject'] : []), ...choices.pick]
}

/** The choice id a decision took ('approve', 'reject' or the pick label). */
export function judgeDecisionChoiceId(d: Pick<JudgeDecision, 'choice' | 'pick'>): string {
  return d.choice === 'pick' ? d.pick ?? '' : d.choice
}

/** Which side of a pair the choice id takes: an explicit link first, else a side whose label is that pick option. */
export function pairSideFor(pair: JudgePairSides, choiceId: string, choices: Pick<JudgeChoices, 'pick'>): 'before' | 'after' | null {
  if (pair.beforeChoice === choiceId) return 'before'
  if (pair.afterChoice === choiceId) return 'after'
  if (!choices.pick.includes(choiceId)) return null
  if (pair.beforeChoice === undefined && pair.beforeLabel === choiceId) return 'before'
  if (pair.afterChoice === undefined && pair.afterLabel === choiceId) return 'after'
  return null
}

/** 441: a permission card (its command artifact, only ever posted by the PermissionRequest hook path) allows that one
 *  call: Workspace's hook decision carries no rule, so the same command asks again next time. Its Approve says so, on
 *  the card and on every row that offers it, until "always allow" is decided (F2). */
export const ONE_TIME_ALLOW_LABEL = 'Allow (this time)'
export function approveLabel(card: { artifacts?: readonly JudgeArtifact[] }): string {
  return card.artifacts?.some(a => a.kind === 'command') ? ONE_TIME_ALLOW_LABEL : 'Approve'
}
/** A notice choice that is the card's Approve, whichever label it carries. */
export const isApproveLabel = (label: string): boolean => label === 'Approve' || label === ONE_TIME_ALLOW_LABEL

/** Human-readable choice labels for cards and rows, in decision order. */
/** 226: the choices a card's Needs-you notice offers — never an Approve the card cannot take (approveBlocked). */
export function judgeNoticeChoices(card: Pick<JudgeCard, 'choices'> & { artifacts?: readonly JudgeArtifact[] }): string[] {
  const labels = judgeChoiceLabels(card.choices)
  if (approveBlocked(card)) return labels.filter(l => l !== 'Approve')
  const approve = approveLabel(card)
  return labels.map(l => l === 'Approve' ? approve : l)
}
export function judgeChoiceLabels(choices: JudgeChoices): string[] {
  const out: string[] = []
  if (choices.approve) out.push('Approve')
  if (choices.reject) out.push('Reject')
  for (const p of choices.pick) out.push(p)
  return out
}

/** A newer version voids every earlier one for gates, whatever it decided:
 *  an approval of v1 must not pass a deploy of v2. */
export function judgeGateStatus(card: Pick<JudgeCard, 'state' | 'supersededBy'>): JudgeGateStatus {
  if (card.supersededBy) return 'superseded'
  switch (card.state) {
    case 'approved': case 'picked': return 'approved'
    case 'rejected': return 'rejected'
    // a text answer is a decision, never an approval: a gate does not pass on it
    case 'answered': return 'answered'
    case 'superseded': return 'superseded'
    case 'expired': return 'expired'
    default: return 'pending'
  }
}

/** Whether a decision input is valid for this card. */
export function validateJudgeDecision(card: JudgeCard, input: { choice?: unknown; pick?: unknown; comment?: unknown }): { ok: true; decision: Omit<JudgeDecision, 'decidedAt' | 'source'> } | { ok: false; error: string } {
  if (card.state !== 'pending') return { ok: false, error: `card is ${card.state}; only a pending card can be decided` }
  const choice = input.choice
  const comment = typeof input.comment === 'string' ? input.comment.trim().slice(0, JUDGE_LIMITS.comment) : ''
  if (choice === 'approve') {
    if (!card.choices.approve) return { ok: false, error: 'approve is not a choice on this card' }
    const blocked = approveBlocked(card)
    if (blocked) return { ok: false, error: blocked }
    return { ok: true, decision: { choice: 'approve', comment: comment || undefined } }
  }
  if (choice === 'reject') {
    if (!card.choices.reject) return { ok: false, error: 'reject is not a choice on this card' }
    if (card.commentRequired && !comment) return { ok: false, error: 'a comment is required to reject' }
    return { ok: true, decision: { choice: 'reject', comment: comment || undefined } }
  }
  if (choice === 'pick') {
    const pick = typeof input.pick === 'string' ? input.pick : ''
    if (!card.choices.pick.includes(pick)) return { ok: false, error: `pick must be one of ${card.choices.pick.join(', ') || '(none)'}` }
    const why = card.choices.disabled?.[pick]
    if (why) return { ok: false, error: `"${pick}" cannot be picked: ${why}` }
    return { ok: true, decision: { choice: 'pick', pick, comment: comment || undefined } }
  }
  // 343: a text-only answer is open on every card; the text is the answer.
  if (choice === 'answer') {
    if (!comment) return { ok: false, error: 'an answer needs text (comment)' }
    return { ok: true, decision: { choice: 'answer', comment } }
  }
  return { ok: false, error: 'choice must be approve, reject, pick or answer' }
}

/** 489 (b): why a card was withdrawn (expired with a `withdrawn: …` audit entry, judge-store `withdrawJudgeCards`), or
 *  undefined for a card that was decided, superseded or simply ran out of time. */
export function judgeWithdrawnReason(card: Pick<JudgeCard, 'state'> & { audit?: JudgeCard['audit'] }): string | undefined {
  if (card.state !== 'expired') return undefined
  const detail = card.audit?.findLast((a) => a.event === 'expired')?.detail
  return detail?.startsWith('withdrawn: ') ? detail.slice('withdrawn: '.length) : undefined
}

/** The structured line the posting agent receives. One line, greppable, with
 *  the ack call spelled out so no agent has to remember the contract. */
export function formatJudgeLine(card: Pick<JudgeCard, 'id' | 'key' | 'version' | 'title' | 'decision' | 'state'> & { audit?: JudgeCard['audit'] }): string {
  const d = card.decision
  const withdrawn = judgeWithdrawnReason(card)
  const decision = card.state === 'superseded' ? 'superseded' : withdrawn ? 'withdrawn' : card.state === 'expired' ? 'expired' : d ? d.choice : 'pending'
  const parts = [`[judge] card=${card.id}`]
  if (card.key) parts.push(`key=${card.key}`)
  parts.push(`v=${card.version}`, `decision=${decision}`)
  if (withdrawn) parts.push(`reason=${JSON.stringify(withdrawn)}`)
  if (d?.choice === 'pick') parts.push(`pick=${JSON.stringify(d.pick ?? '')}`)
  if (d?.comment) parts.push(`comment=${JSON.stringify(d.comment)}`)
  parts.push(`title=${JSON.stringify(card.title)}`)
  // 489 (b): only a decision was made by the human; an expired or withdrawn card says it was not.
  const how = withdrawn ? 'withdrawn without a decision' : card.state === 'expired' ? 'expired without a decision' : card.state === 'superseded' ? 'replaced by a newer version' : 'decided by the human in the Workspace judge viewer'
  parts.push(`— ${how}; verify with workspace.judge.get and acknowledge with workspace.judge.ack({cardId: "${card.id}"})`)
  return parts.join(' ')
}

/** A card the founder can still act on. */
export function judgeIsOpen(card: Pick<JudgeCard, 'state'>): boolean {
  return card.state === 'pending'
}

/** Origin key of a card's Needs-you notice: mirrors `notificationContext`'s
 *  agentKey (pane → session → run) with the project as the last resort, so a
 *  replayed notice and a resolve match the live post. */
export const JUDGE_ORIGIN_FALLBACK = 'judge:no-origin'
export function judgeOriginKey(p: Pick<JudgeProvenance, 'paneId' | 'sessionId' | 'runId' | 'projectId'>): string {
  return p.paneId ? `pane:${p.paneId}` : p.sessionId ? `session:${p.sessionId}` : p.runId ? `run:${p.runId}` : p.projectId ?? JUDGE_ORIGIN_FALLBACK
}
export function judgeIncidentId(cardId: string): string {
  return `judge:${cardId}`
}
/** The attentionKey pushToast derives for a judge notice (origin + incident). */
export function judgeAttentionKey(card: Pick<JudgeCard, 'id' | 'provenance'>): string {
  return JSON.stringify([judgeOriginKey(card.provenance), judgeIncidentId(card.id)])
}
