import type { AgentNotice } from './agent-notification-policy'

/**
 * Human-facing shape of an actionable agent notice (main-owned, never read from
 * authored request JSON). The headline names the ORIGINATING agent and what it
 * asked for; a recorded lead appears only in the details. Missing metadata stays
 * visibly unspecified: nothing here is parsed from task text, cwd or titles.
 *
 * Renderer contract (ToastPayload.presentation / WorkspaceNotification.presentation):
 * - `headline` is also the payload title; `label` is the state chip text.
 * - `action` is the full requested command/action as the request supplied it.
 * - `showAgent` is the origin pane for the "Show agent" action, dispatched as
 *   `workspace-navigate` `{ domainId, tabId, paneId, origin: 'notification' }`.
 */
export const SHOW_AGENT_ACTION = 'show-agent'
export const LEAD_COULD_NOT_APPROVE = "Your agent's lead couldn't approve this"
export const HEADLINE_ACTION_CHARS = 60
const ACTION_CHARS = 500

export interface NotificationPresentation {
  kind: 'approval' | 'answer' | 'attention'
  headline: string
  /** The headline without the request: "the agent needs approval". The status bar sets the request beside it, in mono. */
  summary: string
  label: 'Needs approval' | 'Needs your answer' | 'Needs attention'
  agent: { name?: string; role?: string; project?: string; provider?: string }
  /** Requested command/action from the request itself; absent when it carried none. */
  action?: string
  /** The command's first meaningful line, "…" when more follows: what a one-line surface shows (full `action` on hover). */
  actionPreview?: string
  /** 410: what an answer / attention notice asks, WHOLE and never cut here (the headline cuts it at
   *  `HEADLINE_ACTION_CHARS`), so a row can show the question itself and not the headline around it: where it is drawn
   *  decides the ellipsis. Absent when the notice carried no text. */
  request?: string
  /** Recorded lead, for details only. */
  coordinator?: string
  /** Plain-language reason shown with the request; absent when nothing is recorded. */
  explanation?: string
  showAgent?: { paneId: string; tabId?: string; domainId?: string }
}

const clean = (value?: string | null) => (value ?? '').replace(/\s+/g, ' ').trim()
function shorten(text: string, max: number): string {
  if (text.length <= max) return text
  const cut = text.slice(0, max - 1)
  const space = cut.lastIndexOf(' ')
  return `${(space > max / 2 ? cut.slice(0, space) : cut).trimEnd()}…`
}
// Producer boilerplate that names no action, including the Codex hook's
// PermissionRequest fallback when tool_input has no description or command.
const GENERIC = /^(?:(?:codex|claude)(?: agent)? (?:needs (?:approval|your permission|your attention|you)|is waiting for approval|asked you something)|permission (?:required|needed)|response needed|review the native permission prompt in this agent)\.?$/i
// Claude's native Notification names only the tool: "Claude needs your permission to use Bash".
const NATIVE_MESSAGE = /^(?:claude|codex) needs your permission to (.+?)\.?$/i
// The route log's own line for an agent notice is `<agent> · <label>`, and a
// producer can author that string straight back as a title through
// `workspace.toast` / the MCP notify tool. As a REQUEST it says nothing, and one
// of its labels is the single phrase an owned card promises never to show. Only
// a separated (or whole-title) label is stripped, so a request that merely ends
// in "needs attention" keeps its words.
const STATUS_SUFFIX = /(?:\s*[\u00b7|:\u2013\u2014-]\s*|^)needs\s+(?:your\s+(?:answer|permission)|approval|attention|you)\s*[.!]?$/i
const alnum = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, '')
// A role that says nothing about the agent: the allocator's default ("the agent — Agent", role "Agent") or the provider.
const GENERIC_ROLE = /^(?:(?:claude|codex)(?: agent)?|agent)$/i

/**
 * The first line of a command that says what it does: blank and `#` comment lines skipped, " …" when lines follow.
 * A one-line loop stays whole — the surface truncates it from the end and puts the full text on hover.
 */
export function commandPreview(command: string): string {
  const lines = command.split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith('#'))
  if (!lines.length) return ''
  return lines.length > 1 ? `${lines[0]} …` : lines[0]
}

/**
 * Who asked, said once (201, founder on 52.png). The project is NOT here: every surface that shows the headline
 * already shows it as the prefix (status bar, toast provenance row; the OS title composes it). A generic role goes,
 * including the allocator's " — Agent" suffix on the name; a real role goes when the name already carries it.
 */
function whoAsked(name: string | undefined, role: string | undefined, provider: string | undefined, project: string | undefined): { who: string; person?: string; role?: string } {
  const genericRole = !role || GENERIC_ROLE.test(role)
  const suffix = / — ([^—]+)$/.exec(name ?? '')
  const person = name && suffix && GENERIC_ROLE.test(suffix[1].trim()) ? name.slice(0, suffix.index).trim() || name : name
  const shownRole = !genericRole && !(person && alnum(person).includes(alnum(role!))) ? role : undefined
  const base = person ?? `Unnamed ${provider ? `${provider[0].toUpperCase()}${provider.slice(1)} ` : ''}agent`
  // As before 201: "project not recorded" only when nothing else would sit in the parentheses.
  const notes = shownRole ? [shownRole] : project ? [] : ['project not recorded']
  return { who: notes.length ? `${base} (${notes.join(' · ')})` : base, person, role: genericRole ? undefined : role }
}
/**
 * 282: the name of an agent whose pane could not be resolved: its conversation or PTY session, else its
 * graph node. Never "An agent": the founder must be able to tell two of these apart and find the agent.
 */
export function unresolvedAgentName(notice: Pick<AgentNotice, 'conversationId' | 'sessionId' | 'nodeId' | 'runId'>): string | undefined {
  const session = clean(notice.conversationId) || clean(notice.sessionId)
  if (session) return `Session ${session.slice(0, 8)}`
  return notice.nodeId ? `Node ${notice.nodeId}${notice.runId ? ` (run ${notice.runId.slice(0, 8)})` : ''}` : undefined
}

/** 689: the producer stamp of Workspace's "messages waiting, and this agent can't be woken" item (wake-hook-notice.ts). */
export const NO_WAKE_HOOK_EVENT = 'no-wake-hook'
/** C1 (357): the producer stamp of Workspace's "an agent started it and it never got its brief" item
 *  (never-briefed-wiring.ts), and the source of the spawner's line. */
export const NEVER_BRIEFED_EVENT = 'never-briefed'

/** What an approval card says when nothing names the request: an action, not a complaint. */
export const APPROVAL_UNNAMED = 'Open the agent to see what it wants to run'

/**
 * Would this permission card name no command? Then main looks the pending call
 * up in the pane's transcript (196). `{}` = nothing named; `{ tool }` = Claude's
 * "…to use <tool>", which names the tool but never its input; undefined = the
 * request already says what it wants, and is shown as it came.
 */
export function unnamedPermissionRequest(title?: string, detail?: string): { tool?: string } | undefined {
  const d = clean(detail), t = clean(title)
  const native = NATIVE_MESSAGE.exec(d)?.[1]
  if (native) { const tool = /^use (\S+)$/i.exec(native)?.[1]; return tool ? { tool } : undefined }
  return (!d || GENERIC.test(d)) && (!t || GENERIC.test(t)) ? {} : undefined
}

/**
 * What an owned card may quote from an authored title: the title without its
 * trailing status label, and nothing at all when what is left only names the
 * asking agent (the headline already does). Empty means "use the detail".
 */
function requestFromTitle(title: string, name?: string): string {
  const stripped = clean(title.replace(STATUS_SUFFIX, ''))
  if (stripped === title) return title
  if (!stripped) return ''
  const left = alnum(stripped), agent = name ? alnum(name) : ''
  return agent && (left.startsWith(agent) || agent.startsWith(left)) ? '' : stripped
}

export function presentAgentNotice(input: {
  notice: AgentNotice
  title: string
  detail?: string
  agent: { name?: string; role?: string; provider?: string }
  project?: string
  coordinator?: string
  /** Waiting for the lead: the lead has not failed to approve anything yet. */
  waitingForLead?: boolean
  /** Question routing: "waiting on <owner> · asked 12m ago", or the owner's reason when they handed it over. */
  waitingOn?: string
  source?: { tabId?: string; domainId?: string }
}): { title: string; detail?: string; presentation: NotificationPresentation } | undefined {
  const { notice } = input
  if (notice.kind === 'routine') return undefined
  const approval = notice.kind === 'permission'
  const name = clean(input.agent.name) || undefined
  const provider = clean(input.agent.provider) || undefined
  // Other kinds keep their producer title when no agent identity is recorded.
  if (!name && !approval) return undefined
  const role = clean(input.agent.role) || undefined
  const project = clean(input.project) || undefined
  const coordinator = clean(input.coordinator) || undefined
  const said = whoAsked(name, role, provider, project)
  const who = said.who
  const agent = { name: said.person, role: said.role, project, provider }
  const title = clean(input.title), detail = clean(input.detail)
  const showAgent = notice.paneId ? { paneId: notice.paneId, tabId: input.source?.tabId, domainId: input.source?.domainId } : undefined

  // 689: Workspace's own "this agent can't be woken" item is one plain sentence (PM wording, 23 Nov), never "needs your
  // answer: …": the title is what follows the agent's name ("has 9 messages waiting and can't be woken"). C1 (357, PM
  // ruling 3 Dec: follow 689): so is its "has had no brief for 12 min".
  if ((notice.sourceEvent === NO_WAKE_HOOK_EVENT || notice.sourceEvent === NEVER_BRIEFED_EVENT) && title) {
    const headline = `${who} ${title}`
    return { title: headline, detail: input.detail,
      presentation: { kind: 'attention', headline, summary: headline, label: 'Needs attention', agent, showAgent } }
  }

  if (notice.sourceEvent === 'limit-stop' && notice.limitStop) {
    const label = `${notice.limitStop.model ?? 'Usage'} limit reached`
    const headline = `${who}: ${label}`
    return { title: headline, detail: input.detail,
      presentation: { kind: 'attention', headline, summary: headline, label: 'Needs attention', agent, showAgent } }
  }

  if (approval) {
    const native = NATIVE_MESSAGE.exec(detail)?.[1]
    const raw = native ? undefined : detail && !GENERIC.test(detail) ? input.detail : title && !GENERIC.test(title) ? input.title : undefined
    const found = native ?? (detail && !GENERIC.test(detail) ? detail : title && !GENERIC.test(title) ? title : '')
    const action = found ? shorten(found, ACTION_CHARS) : undefined
    const actionPreview = action ? (raw ? commandPreview(raw) : action) || action : undefined
    const explanation = coordinator ? (input.waitingForLead ? `Waiting for your agent's lead (${coordinator})` : `${LEAD_COULD_NOT_APPROVE} (lead: ${coordinator})`) : undefined
    const summary = `${who} needs approval`
    const headline = `${summary}${action ? `: ${shorten(action, HEADLINE_ACTION_CHARS)}` : ''}`
    const parts = [
      // 727 r2 (review F4): the detail keeps the WHOLE request (a git add past character 2,000 kept its last file only
      // here); `action`, `actionPreview` and the headline stay short for one-line surfaces. The card body clamps it.
      // r3 (review r2 F2): as the agent sent it (`raw`): quoted spaces and the newlines between commands are part of what
      // is approved. Only a request read from a native message, which has no raw text, is the cleaned one.
      found ? `Requested: ${raw ?? found}` : APPROVAL_UNNAMED,
      native ? 'Open the agent to see the exact command' : undefined,
      explanation,
    ]
    return { title: headline, detail: parts.filter(Boolean).join(' · '),
      presentation: { kind: 'approval', headline, summary, label: 'Needs approval', agent, action, actionPreview, coordinator, explanation, showAgent } }
  }
  const named = title && !GENERIC.test(title) ? title : ''
  const answer = notice.kind === 'question'
  // An owned question is not the human's to answer, and the card must not say
  // it is: the label names the owner and the headline drops "needs your".
  const waitingOn = clean(input.waitingOn) || undefined
  // An AUTHORED question carries its own title, so the owned headline can quote
  // one back at the founder — `<agent> · Needs your answer` — printing the agent
  // twice and the forbidden phrase once. On the owned path only, the status label
  // goes and a title left naming nothing but the agent gives way to the detail.
  // An unowned card, an approval and a non-authored title are byte-for-byte 180.
  const request = (answer && waitingOn ? requestFromTitle(named, name) : named) || detail
  const summary = `${who} ${answer ? 'needs your answer' : 'needs attention'}`
  const headline = `${summary}${request ? `: ${shorten(request, HEADLINE_ACTION_CHARS)}` : ''}`
  const rest = [detail && (detail !== request || request.length > HEADLINE_ACTION_CHARS) ? detail : undefined,
    waitingOn ?? (coordinator ? `Lead: ${coordinator}` : undefined)].filter(Boolean).join(' · ')
  if (answer && waitingOn) {
    const ownedSummary = `${who} asked its owner`
    const owned = `${ownedSummary}${request ? `: ${shorten(request, HEADLINE_ACTION_CHARS)}` : ''}`
    return { title: owned, detail: rest || undefined,
      presentation: { kind: 'attention', headline: owned, summary: ownedSummary, label: 'Needs attention', agent, coordinator, explanation: waitingOn, showAgent } }
  }
  return { title: headline, detail: rest || undefined,
    presentation: { kind: answer ? 'answer' : 'attention', headline, summary, label: answer ? 'Needs your answer' : 'Needs attention', agent, coordinator, showAgent, ...(request ? { request } : {}) } }
}
