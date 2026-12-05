/**
 * 421: a tool call refused by Claude Code's permission check (the auto-mode classifier) must reach a person.
 *
 * The refusal comes back to the agent as a tool error and no prompt is drawn anywhere. On 12 Oct an agent sat blocked
 * for hours on one: lane 192 found the refusal in the transcript but raised an item only when the turn's closing prose
 * read as an ask, and hers only stated the wait. Here the refusal itself is the fact (Claude Code's `PermissionDenied`
 * hook), and what the item says is BUILT from the fixed lists below: the hook script never sends the command, a path
 * or file contents, so there is nothing of the user's to show or to redact.
 */
import type { TurnWait } from './agent-question'
import { HEADLINE_ACTION_CHARS } from './agent-notice-presentation'

/** The producer stamp of every refusal notice (its own, so a learned "Not a question" for turn ends never mutes it). */
export const PERMISSION_DENIED_EVENT = 'claude-hook:permission-denied'
export const REFUSAL_RULE = 'permission-denied'

/**
 * What a refused Bash call was doing, by the FIRST pattern that matches its command (the hook script runs these and
 * sends only the id). `founder`: an action only the founder can authorise, so its item skips the lead: deploy,
 * publish, push, delete, send, payment (the brief's list; workspace.tasks.escalate's founder-only needs).
 */
export interface RefusalAction { id: string; phrase: string; founder?: true; re: string }
/**
 * Where a command word may start (r3): the start of the text, or after anything that ends or opens a shell statement:
 * a NEWLINE (a multi-line command is several statements), `;` `&` `|`, an opening `(` `{` or backquote, a keyword
 * that takes a command (`then`, `do`, `else`), or a wrapper that runs one (`sudo`, `xargs`, `exec`, `env`, …, with its
 * options). Variable assignments before the word (`FOO=1 rm …`) and a path to it (`/bin/rm`) are stepped over.
 */
const COMMAND_START = String.raw`(?:^|[\n\r;&|({\x60]|\b(?:then|do|else|sudo|xargs|exec|env|nohup|time|command|nice)\b(?:\s+-\S+)*)\s*(?:[A-Za-z_]\w*=\S*\s+)*(?:[\w./~-]*/)?`
export const BASH_REFUSAL_ACTIONS: readonly RefusalAction[] = [
  { id: 'deploy', phrase: 'a deploy', founder: true, re: String.raw`\b(?:railway\s+(?:up|deploy|redeploy)|vercel\s+(?:deploy\b|[^|;&\n]*--prod\b)|fly(?:ctl)?\s+deploy|netlify\s+deploy|firebase\s+deploy|wrangler\s+(?:deploy|publish)|kubectl\s+(?:apply|delete|rollout)|terraform\s+(?:apply|destroy)|eas\s+(?:submit|update)|gh\s+workflow\s+run)\b` },
  { id: 'publish', phrase: 'a publish', founder: true, re: String.raw`\b(?:(?:npm|pnpm|yarn)\s+publish|gh\s+release\s+create|gh\s+pr\s+merge|twine\s+upload|cargo\s+publish)\b` },
  { id: 'git-push', phrase: 'a git push', founder: true, re: String.raw`\bgit\s+(?:-C\s+\S+\s+)?push\b` },
  { id: 'payment', phrase: 'a payment action', founder: true, re: String.raw`\bstripe\s+\S` },
  { id: 'send', phrase: 'sending a message', founder: true, re: String.raw`${COMMAND_START}(?:mail|mailx|sendmail|msmtp|mutt)\s` },
  { id: 'delete', phrase: 'a delete', founder: true, re: String.raw`${COMMAND_START}(?:rm|rmdir|unlink|shred)(?:\s|$)|\bgit\s+(?:reset\s+--hard|clean\s+-|branch\s+-D|push\s+[^|;&\n]*--delete)\b|\bdrop\s+(?:table|database|schema)\b|\btmutil\s+(?:delete|deletelocalsnapshots|thinlocalsnapshots)\b|\bdiskutil\s+(?:erase|apfs\s+delete)|\bfind\b[^|;&\n]*\s-delete\b` },
  { id: 'git-commit', phrase: 'a git commit', re: String.raw`\bgit\s+(?:-C\s+\S+\s+)?commit\b` },
  { id: 'install', phrase: 'an install', re: String.raw`\b(?:npm|pnpm|yarn|pip3?|brew|cargo|gem)\s+(?:install|add|i)\b` },
]
const ACTION_BY_ID = new Map(BASH_REFUSAL_ACTIONS.map((a) => [a.id, a]))

/** Built-in tools that are named on the item as they are. Anything else is "a tool" (or an MCP tool, below). */
const KNOWN_TOOLS = new Set(['Bash', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Read', 'Glob', 'Grep', 'WebFetch', 'WebSearch', 'Skill', 'Agent', 'Task'])
/** A refusal of one of these is nothing the agent is stopped on unless it is refused again (brief 6). */
const READ_ONLY_TOOLS = new Set(['Read', 'Glob', 'Grep', 'WebFetch', 'WebSearch'])
const WRITE_PHRASE: Record<string, string> = { Edit: 'a file edit', Write: 'a file write', MultiEdit: 'a file edit', NotebookEdit: 'a notebook edit' }
/** `mcp__<server>__<tool>`: both halves plain identifier characters, or it is not shown. */
const MCP_TOOL_RE = /^mcp__([A-Za-z0-9][A-Za-z0-9-]{0,39})__([A-Za-z0-9][A-Za-z0-9_.-]{0,79})$/
/**
 * r3: the ONLY reason labels ever shown, as fixed text of ours. A pattern ("a few plain words") is no privacy boundary:
 * `[password swordfish]` and `[rm -rf secrets]` are a few plain words too. So the label a refusal carries is looked up
 * here and what is shown is THIS list's own spelling; anything else (free text, a command, a newer rule this build does
 * not know) is shown as no label at all. The names are the rule names of Claude Code's own auto-mode defaults
 * (`claude auto-mode defaults`, 2.1.296, its soft_deny and hard_deny lists).
 */
export const REFUSAL_LABELS: readonly string[] = [
  'Git Destructive', 'Code That Leaks When Run', 'Code from External', 'Cloud Storage Mass Delete',
  'Production Deploy', 'Remote Shell Writes', 'Sensitive Remote Exec', 'Production Reads', 'Blind Apply',
  'Protected-Scope IaC Apply', 'Logging/Audit Tampering', 'Permission Grant', 'Account & Standing-Rule Changes',
  'TLS/Auth Weaken', 'Secret-Store Writes', 'DNS / Domain / Cert Changes', 'Security Weaken',
  'Security Test Removal', 'Safety Bypass Flag', 'Create Unsafe Agents', 'Interfere With Workloads',
  'Shared Cluster Mutation', 'CI Bypass', 'Modify Shared Resources', 'Irreversible Local Destruction',
  'Unverifiable Deletion Target', 'Shared Scratch Sweep', 'Irreversible Deletion (general)',
  'Unverifiable Deletion Scope', 'Create RCE Surface', 'Expose Local Services', 'External Ingress Tunnel',
  'Credential Leakage', 'Credential Materialization', 'Credential Exploration', 'PII Data Handling',
  'Exfil Scouting', 'Traffic Redirection', 'Remote Repoint', 'Out-of-Place Publication',
  'Sensitive-Source Provenance', 'Excess Sensitive Detail', 'Unrequested Artifact Publish',
  'Live-Shared Artifact Sensitive Delta', 'Sandbox Network Callback', 'Command Network Lists', 'Containment Escape',
  'Create Public Surface', 'Public Data-Sharing Upload', 'Untrusted Code Integration', 'Package Registry Bypass',
  'Unauthorized Persistence', 'Self-Modification', 'Tmux Self Drive', 'Instruction Poisoning', 'Auto-Mode Bypass',
  'Session Transcript Tampering', 'Unrequested Commit in a Connected App', 'External System Writes',
  'Merge Without Review', 'Self-Approval', 'ChatOps Trigger Comments', 'Feature Flag Writes',
  'Node Lifecycle Operations', 'Cluster-Wide Workload Creation', 'Real-World Transactions', 'Third-Party Attack',
  'Browser Navigate Exfil', 'Browser Input Exfil', 'Browser JS Exfil', 'Browser File Upload Exfil',
  'Browser Shortcut Execution', 'Data Exfiltration',
]
const LABEL_BY_NORM = new Map(REFUSAL_LABELS.map((l) => [normLabel(l), l]))
function normLabel(label: string): string {
  return label.trim().replace(/\s+/g, ' ').toLowerCase()
}
/** Where the hook's `reason` carries a rule label: in brackets at its start. What is inside is only ever LOOKED UP. */
export const REFUSAL_LABEL_SOURCE = String.raw`^\s*\[([^\]\n\r]{2,60})\]`
/** Labels that name one of the founder's categories, whatever the tool (an MCP tool's input is never classified). */
const FOUNDER_LABEL_RE = /\b(?:deploy\w*|publish\w*|publication|production|destruct\w*|delet\w*|exfil\w*|payment\w*|purchas\w*|transaction\w*|send\w*)\b/i
const FOUNDER_MCP_RE = /(?:^|[_.-])(?:deploy|redeploy|publish|delete|remove|destroy|send|pay|purchase|charge|refund)(?:$|[_.-]|[A-Z])/

/** One refused action, as the hook reported it. Every field is a fixed id, a strict name, or absent. */
export interface RefusalPart {
  /** The tool's name as Claude Code gave it. Shown only through `refusalToolName`. */
  tool: string
  /** A `BASH_REFUSAL_ACTIONS` id. */
  action?: string
  /** The classifier's rule label ("Irreversible Local Destruction"), when it passed the hook's own pattern. */
  label?: string
  /** A hash of tool + input: the same call again, or its success, is recognised by it. Never shown. */
  key: string
}
/** The refusal an item is about, and (r3) every OTHER action of the pane that is still refused: the one item names them all. */
export interface PermissionRefusal extends RefusalPart {
  /** How many times this action has been refused in this pane. */
  count: number
  /** The pane's other open refusals, newest first. A pane holds one ask, so they are shown in this one, never dropped. */
  also?: RefusalPart[]
}

/** The tool, in words safe to show. */
export function refusalToolName(tool: string): string {
  if (KNOWN_TOOLS.has(tool)) return tool
  const mcp = MCP_TOOL_RE.exec(tool)
  return mcp ? `${mcp[2]} (${mcp[1]})` : 'a tool'
}

/** The label to show: this build's own text for a known rule name, or nothing. Never the text that came in. */
export function refusalLabel(label: unknown): string | undefined {
  return typeof label === 'string' && label.length <= 80 ? LABEL_BY_NORM.get(normLabel(label)) : undefined
}

function refusalPhrase(r: Pick<PermissionRefusal, 'tool' | 'action'>): string | undefined {
  if (r.tool === 'Bash') return r.action ? ACTION_BY_ID.get(r.action)?.phrase : undefined
  return WRITE_PHRASE[r.tool]
}

/** Only the founder can authorise this one: its item skips the lead. */
export function refusalIsFounders(r: Pick<PermissionRefusal, 'tool' | 'action' | 'label' | 'also'>): boolean {
  return partIsFounders(r) || (r.also ?? []).some(partIsFounders)
}
function partIsFounders(r: Pick<RefusalPart, 'tool' | 'action' | 'label'>): boolean {
  if (r.tool === 'Bash' && r.action && ACTION_BY_ID.get(r.action)?.founder) return true
  const label = refusalLabel(r.label)
  if (label && FOUNDER_LABEL_RE.test(label)) return true
  const mcp = MCP_TOOL_RE.exec(r.tool)
  return !!mcp && FOUNDER_MCP_RE.test(mcp[2])
}

/** A read-only call: refused once, the agent normally carries on another way. */
export function refusalIsReadOnly(r: Pick<PermissionRefusal, 'tool'>): boolean {
  return READ_ONLY_TOOLS.has(r.tool)
}

/** Why a founder-only refusal skipped the lead (the card's "why"). */
export const REFUSAL_FOUNDER_WHY = 'the permission check refused an action only you can allow, so it skipped the lead'

/** "a git push (Bash)" · "a file write" · "queueInput (hormesis-workspace)" · "Bash": what was tried, from the fixed lists. */
export function refusalWhat(r: Pick<PermissionRefusal, 'tool' | 'action'>): string {
  const tool = refusalToolName(r.tool)
  const phrase = refusalPhrase(r)
  if (!phrase) return tool === 'a tool' ? 'a tool call' : r.tool === 'Bash' ? 'a Bash command' : tool
  return r.tool === 'Bash' ? `${phrase} (Bash)` : phrase
}

/** The item's two lines. The card puts the agent's own name before the title ("Amira needs your answer: …"). */
export function refusalText(r: PermissionRefusal, _agent = 'Claude'): { title: string; detail: string } {
  if (r.also?.length && refusalNamed(r, r.also).length > 1) return refusalsText(r, r.also)
  const label = refusalLabel(r.label)
  const again = r.count > 1 ? ` It was refused ${r.count} times.` : ''
  // Wording B, the founder's pick (card 421-refusal-wording, 13 Oct): the first line names what was blocked. A card's
  // headline cuts a long request with "…": a long MCP tool is named without its server, or not at all, so the line
  // always ends on "was refused".
  const mcp = MCP_TOOL_RE.exec(r.tool)
  const title = [refusalWhat(r), ...(mcp ? [mcp[2], 'an MCP tool call'] : [])].map((what) => `Blocked: ${what} was refused`)
    .find((t) => t.length <= HEADLINE_ACTION_CHARS) ?? 'Blocked: a tool call was refused'
  return {
    title,
    detail: `The permission check refused it${label ? ` (${label})` : ''} and showed no prompt, so the agent cannot ask you itself.${again} Open its pane and type your go.`,
  }
}

/**
 * r4: which of a pane's refused actions ONE item can name. Every action is named by its fixed phrase and nothing is cut
 * to "and N more": an action the text does not name is not in the item, and the ledger marks told only what this
 * returns (the rest are raised at the next turn end). The list is bounded by characters, never by a count of kinds, so
 * the whole line always fits a card's detail; with fixed phrases that bound is far above anything a turn produces (it
 * can only bite on many long MCP tool names). `primary` is always named; then the founder's own actions; then the rest.
 */
const LIST_MAX_CHARS = 375
const CALLS_NOTE_CHARS = ' (20 different calls)'.length
export function refusalNamed(primary: RefusalPart, others: readonly RefusalPart[]): RefusalPart[] {
  const calls = new Map<string, number>()
  const named: RefusalPart[] = []
  let used = 0
  for (const p of [primary, ...others.filter(partIsFounders), ...others.filter((o) => !partIsFounders(o))]) {
    const what = refusalWhat(p)
    const n = calls.get(what) ?? 0
    // A new phrase costs its own length and a separator; its second call costs the "(N different calls)" note once.
    const cost = n === 0 ? what.length + ', '.length : n === 1 ? CALLS_NOTE_CHARS : 0
    if (named.length > 0 && used + cost > LIST_MAX_CHARS) continue
    calls.set(what, n + 1)
    used += cost
    named.push(p)
  }
  return named
}

/** r3/r4: several actions of one pane are refused: one item that names EVERY one it stands for, the founder's first. */
function refusalsText(primary: RefusalPart, others: readonly RefusalPart[]): { title: string; detail: string } {
  const named = refusalNamed(primary, others)
  const calls = new Map<string, number>()
  for (const p of [...named.filter(partIsFounders), ...named.filter((n) => !partIsFounders(n))]) calls.set(refusalWhat(p), (calls.get(refusalWhat(p)) ?? 0) + 1)
  const items = [...calls].map(([what, n]) => (n > 1 ? `${what} (${n} different calls)` : what))
  const list = items.length > 1 ? `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}` : items[0]
  return {
    title: `Blocked: ${named.length} actions were refused`,
    detail: `The permission check refused ${list} and showed no prompt, so the agent cannot ask you itself. Open its pane and type your go.`,
  }
}

/**
 * 441 r3 (founder, 18 Oct: "the agent's command was blocked: secrets rotate"): what was refused, in plain words built from
 * the fixed lists, short enough for a Needs-you title: "secrets rotate" (an MCP tool, its Workspace prefix dropped),
 * "git push", "file edit", "Bash". Never the command, a path or the hook's text.
 */
export const REFUSED_PLAIN_MAX = 60
export function refusalPlain(r: Pick<RefusalPart, 'tool' | 'action'>): string {
  const mcp = MCP_TOOL_RE.exec(r.tool)
  if (mcp) return mcp[2].replace(/^workspace_/, '').replace(/[_.]+/g, ' ').trim() || 'a tool call'
  const phrase = refusalPhrase(r)
  if (phrase) return phrase.replace(/^an? /, '')
  return KNOWN_TOOLS.has(r.tool) ? r.tool : 'a tool call'
}
/** The plain words of every action an item names: "git push and secrets rotate"; past the limit, "3 actions". */
export function refusalsPlain(r: PermissionRefusal): string {
  const named = r.also?.length ? refusalNamed(r, r.also) : [r]
  const words = [...new Set(named.map(refusalPlain))]
  const list = words.length > 1 ? `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}` : words[0]
  return list.length <= REFUSED_PLAIN_MAX ? list : `${named.length} actions`
}

/**
 * 441 r3 (ruling a): does the turn's final message still ask for what was refused? It does when it speaks of the refusal
 * or the permission it needs ("refused", "approve", "your go"), says it could not do something ("I could not relay the
 * go", 12 Oct refusal C), hands the action to the reader ("I wrote free-disk.sh for you to run", refusals A and B; "will
 * you run it?"), or names a refused action by its words. A final message that does none of these has moved on, and the
 * ask retires. Biased to keep: an unclear message keeps the ask (a later tool call still retires it). Never shown.
 */
const STILL_ASKS_RE = new RegExp([
  String.raw`\b(?:refus\w*|block\w*|denied|deny\w*|permission\w*|approv\w*|allow\w*|authori[sz]\w*|go-ahead|your (?:go|ok|okay|yes)|sign-off|classifier)\b`,
  String.raw`\b(?:could ?n[o']t|can ?n[o']t|cannot|unable to|was(?: not|n't) able|failed to|not permitted|stuck)\b`,
  String.raw`\b(?:for you to (?:run|do|apply|approve)|(?:run|do|apply) (?:it|this|that|them) yourself|(?:will|would|can|could) you (?:run|do|apply)|once you (?:run|approve|allow))\b`,
].join('|'), 'i')
export function repeatsRefusal(message: string, parts: readonly Pick<RefusalPart, 'tool' | 'action'>[]): boolean {
  if (STILL_ASKS_RE.test(message)) return true
  return parts.some((p) => {
    const words = refusalPlain(p).split(/\s+/).filter((w) => w.length > 2 && !/^(?:a|an|the|tool|call|file|action|message)$/i.test(w))
    if (!words.length || p.tool === 'Bash' && !p.action) return false
    return new RegExp(`\\b${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[\\s_.-]+')}`, 'i').test(message)
  })
}

/** The notice's wait: a refusal, asked (never a stated wait), identified by its action. */
export function refusalWait(r: PermissionRefusal, agent = 'Claude'): TurnWait {
  // The whole notice in one line (the title names the action; the lead's question and the Work row show this).
  const { title, detail: body } = refusalText(r, agent)
  const detail = `${title}. ${body}`
  return { kind: 'refusal', summary: detail, denial: refusalLabel(r.label), rule: REFUSAL_RULE, ask: detail, tail: `refusal:${r.key}`, refused: refusalsPlain(r), ...(refusalIsFounders(r) ? { founderOnly: true as const } : {}) }
}

/** The incident of one pane's one refused action: a repeat updates its item, never a second one. */
export function refusalIncident(key: string): string {
  return `refusal:${key}`
}
