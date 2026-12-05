import { approvalAction, canonicalJson, founderClass } from './approval-class'

/**
 * 441 r2 — "Allow for this agent" (founder's pick on card d26222ec: "This time + for this agent").
 *
 * The founder's second button on a permission card stores a rule for that PANE (its stable paneId, so it outlives
 * sleep/wake, a resume and a restart: MEASURE.md (b) showed Claude's own session grants do not). On every
 * PermissionRequest hook from that pane's own top-level Claude a matching rule allows at once, and the hook also hands
 * Claude the rule for its session (MEASURE.md (a): it then stops asking in that session).
 *
 * WHAT A RULE IS: the tool, plus a pattern taken from Claude's own `permission_suggestions` for the prompt (Bash/
 * PowerShell `addRules` with a `ruleContent`, e.g. `npm test *`), else the exact call. A prefix pattern matches one
 * SIMPLE command only (no `;`, `&&`, pipes, redirects, substitutions or newlines): `npm test; rm -rf ~` is never
 * `npm test *`. Other tools match their exact input only (Claude's suggestion there is a session MODE, far broader).
 *
 * NEVER A RULE (`ruleRefusal`), when created and again at every match: anything founder-class (shared/approval-class:
 * destructive, outbound, money/credentials/secrets, settings), the 306 secret store and its tools, Workspace's
 * founder-only tools, a question (AskUserQuestion), a call that names nothing. Rules live in Workspace's userData,
 * never in a `.claude` settings file.
 */

export const ALLOW_FOR_AGENT_LABEL = 'Allow for this agent'

/** Claude's permission rule shape (`addRules` entries), handed to Claude for its session. */
export interface ClaudeRule { toolName: string; ruleContent?: string }

export interface AgentAllowRule {
  id: string
  /** The pane's stable id (leaf id), never its PTY session. */
  paneId: string
  tool: string
  /** `prefix`: a simple command starting with `pattern`; `exact`: the call's exact action (shell) or input (others). */
  match: 'prefix' | 'exact'
  pattern: string
  /** What Claude is told for its session on an auto-allow (null: allow only, nothing for Claude to remember). */
  claudeRule: ClaudeRule | null
  /** As the list shows it: `Bash: npm test …` */
  label: string
  createdAt: number
  uses: number
  lastUsedAt: number | null
}

export interface AgentAllowReceipt { ruleId: string; paneId: string; tool: string; action: string; at: number }

const SHELL_TOOLS = new Set(['Bash', 'PowerShell'])
const QUESTION_TOOLS = new Set(['AskUserQuestion'])
/** 306 secrets, and the Workspace tools only the founder's own surfaces use (founderTools: Railway, Health cleanup,
 *  accounts). An agent never gets a standing allow for these. */
const FOUNDER_ONLY_TOOLS = /^mcp__hormesis-workspace__workspace_(?:secrets_|railway_|health_act|accounts_)/
/** Anything that makes one command more than one, or feeds it from elsewhere. */
const NOT_SIMPLE = /[;&|`$<>(){}\n\r\\]/

const commandOf = (input: unknown): string | null => {
  const c = (input as { command?: unknown } | null)?.command
  return typeof c === 'string' && c.trim() ? c.trim() : null
}

/** Why this call can never have a standing allow (null: it may). `secretDir`: the 306 store's directory. */
export function ruleRefusal(tool: string, input: unknown, opts: { secretDir?: string | null } = {}): string | null {
  if (QUESTION_TOOLS.has(tool)) return 'a question for you, not a permission'
  if (FOUNDER_ONLY_TOOLS.test(tool)) return 'a founder-only Workspace tool'
  const action = approvalAction(tool, input).trim()
  if (!action || action === tool) return 'the call names nothing to allow'
  const cls = founderClass(tool, input)
  if (cls) return cls.why
  if (opts.secretDir && action.includes(opts.secretDir)) return 'it touches the secret store'
  if (/hormesis-workspace\/secrets\b/.test(action)) return 'it touches the secret store'
  return null
}

/** The rule the founder's click makes for this prompt, or why none can be made. */
export function ruleFor(paneId: string, tool: string, input: unknown, suggestions: unknown, opts: { secretDir?: string | null; now: number; id: string }): { ok: true; rule: AgentAllowRule } | { ok: false; why: string } {
  const refused = ruleRefusal(tool, input, opts)
  if (refused) return { ok: false, why: refused }
  const base = { id: opts.id, paneId, tool, createdAt: opts.now, uses: 0, lastUsedAt: null }
  if (SHELL_TOOLS.has(tool)) {
    const command = commandOf(input)!
    const suggested = shellSuggestion(tool, suggestions)
    // Claude's own pattern, when it is a prefix of THIS command and itself a plain, allowable command.
    if (suggested) {
      const p = prefixOf(suggested)
      if (p && !NOT_SIMPLE.test(p) && (command === p || command.startsWith(`${p} `)) && !ruleRefusal(tool, { command: p }, opts)) {
        return { ok: true, rule: { ...base, match: 'prefix', pattern: p, claudeRule: { toolName: tool, ruleContent: suggested }, label: `${tool}: ${p} …` } }
      }
    }
    return { ok: true, rule: { ...base, match: 'exact', pattern: command, claudeRule: { toolName: tool, ruleContent: command }, label: `${tool}: ${command}` } }
  }
  return { ok: true, rule: { ...base, match: 'exact', pattern: canonicalJson(input ?? {}), claudeRule: null, label: approvalAction(tool, input) } }
}

/** Does this stored rule allow this call now? Founder-class is checked again on the call itself. */
export function ruleMatches(rule: AgentAllowRule, tool: string, input: unknown, opts: { secretDir?: string | null } = {}): boolean {
  if (rule.tool !== tool || ruleRefusal(tool, input, opts)) return false
  if (!SHELL_TOOLS.has(tool)) return rule.match === 'exact' && canonicalJson(input ?? {}) === rule.pattern
  const command = commandOf(input)
  if (!command) return false
  if (rule.match === 'exact') return command === rule.pattern
  return !NOT_SIMPLE.test(command) && (command === rule.pattern || command.startsWith(`${rule.pattern} `))
}

/** Claude's `addRules` allow suggestion for this shell tool: its ruleContent. */
function shellSuggestion(tool: string, suggestions: unknown): string | null {
  if (!Array.isArray(suggestions)) return null
  for (const s of suggestions as Array<{ type?: unknown; behavior?: unknown; rules?: unknown }>) {
    if (s?.type !== 'addRules' || s.behavior !== 'allow' || !Array.isArray(s.rules)) continue
    for (const r of s.rules as Array<{ toolName?: unknown; ruleContent?: unknown }>) {
      if (r?.toolName === tool && typeof r.ruleContent === 'string' && r.ruleContent.trim()) return r.ruleContent.trim()
    }
  }
  return null
}

/** `npm test *` / `npm test:*` → `npm test`; an exact ruleContent → itself. */
function prefixOf(ruleContent: string): string | null {
  const p = ruleContent.replace(/(?::\*|\s+\*)$/, '').trim()
  return p || null
}

/** The decision a matching rule hands the hook: allow, and the rule for Claude's session (MEASURE.md (a)). */
export function autoAllowDecision(rule: AgentAllowRule): { behavior: 'allow'; updatedPermissions?: unknown[] } {
  return rule.claudeRule
    ? { behavior: 'allow', updatedPermissions: [{ type: 'addRules', rules: [rule.claudeRule], behavior: 'allow', destination: 'session' }] }
    : { behavior: 'allow' }
}
