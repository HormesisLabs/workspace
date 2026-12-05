import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { ruleFor, ruleMatches, type AgentAllowReceipt, type AgentAllowRule } from '../../shared/agent-allow-rules'

/**
 * 441 r2: the founder's "Allow for this agent" rules, one JSON file in userData (`agent-allow-rules.json`, atomic
 * tmp+rename, 0600). Never one of Claude's own settings files. Keyed by the pane's stable id, so a rule outlives sleep/wake, a
 * resume and a restart; a pane that no longer exists (closed for good: not live, not archived, not reopenable) loses its
 * rules the next time they are read (`prune`). Every auto-allow leaves a receipt (rule use count, last use, and a ring
 * of the last RECEIPTS_MAX calls) for the list in the pane's menu and the agent's details.
 */
export const RECEIPTS_MAX = 500
const RULES_MAX = 1000

interface FileShape { version: 1; rules: AgentAllowRule[]; receipts: AgentAllowReceipt[] }

export interface AgentAllowRulesDeps {
  file: string
  now(): number
  id(): string
  /** The 306 store's directory: a rule never touches it. */
  secretDir?: string | null
  /** Does this pane still exist (live, asleep, archived or reopenable)? Absent: every pane does. */
  paneExists?(paneId: string): boolean
  /** A rule was added, used or removed (the renderer's list refreshes). */
  changed?(paneId: string): void
}

export class AgentAllowRules {
  private data: FileShape | null = null
  constructor(private d: AgentAllowRulesDeps) {}

  private load(): FileShape {
    if (this.data) return this.data
    try {
      const raw = JSON.parse(readFileSync(this.d.file, 'utf8')) as Partial<FileShape>
      this.data = { version: 1, rules: Array.isArray(raw.rules) ? raw.rules.filter(validRule) : [], receipts: Array.isArray(raw.receipts) ? raw.receipts : [] }
    } catch { this.data = { version: 1, rules: [], receipts: [] } }
    return this.data
  }

  private save(): void {
    const data = this.load()
    mkdirSync(dirname(this.d.file), { recursive: true })
    const tmp = `${this.d.file}.${process.pid}.tmp`
    writeFileSync(tmp, JSON.stringify(data, null, 1), { mode: 0o600 })
    renameSync(tmp, this.d.file)
  }

  /** Rules of panes that are gone for good are dropped (deleting a pane removes its rules; archiving keeps them). */
  prune(): void {
    const data = this.load()
    if (!this.d.paneExists) return
    const keep = data.rules.filter((r) => { try { return this.d.paneExists!(r.paneId) } catch { return true } })
    if (keep.length === data.rules.length) return
    const gone = new Set(data.rules.filter((r) => !keep.includes(r)).map((r) => r.paneId))
    data.rules = keep
    data.receipts = data.receipts.filter((x) => !gone.has(x.paneId))
    this.save()
    for (const p of gone) this.d.changed?.(p)
  }

  list(paneId: string): AgentAllowRule[] {
    this.prune()
    return this.load().rules.filter((r) => r.paneId === paneId).map((r) => ({ ...r }))
  }

  receipts(paneId: string, limit = 20): AgentAllowReceipt[] {
    return this.load().receipts.filter((r) => r.paneId === paneId).slice(-limit).reverse()
  }

  /** The founder's click. The same rule twice is one rule. */
  add(paneId: string, tool: string, input: unknown, suggestions: unknown): { ok: true; rule: AgentAllowRule } | { ok: false; why: string } {
    const made = ruleFor(paneId, tool, input, suggestions, { secretDir: this.d.secretDir, now: this.d.now(), id: this.d.id() })
    if (!made.ok) return made
    const data = this.load()
    const same = data.rules.find((r) => r.paneId === paneId && r.tool === made.rule.tool && r.match === made.rule.match && r.pattern === made.rule.pattern)
    if (same) return { ok: true, rule: { ...same } }
    data.rules.push(made.rule)
    while (data.rules.length > RULES_MAX) data.rules.shift()
    this.save()
    this.d.changed?.(paneId)
    return { ok: true, rule: { ...made.rule } }
  }

  /** The rule that allows this call from this pane now, if any. */
  match(paneId: string, tool: string, input: unknown): AgentAllowRule | null {
    this.prune()
    const r = this.load().rules.find((x) => x.paneId === paneId && ruleMatches(x, tool, input, { secretDir: this.d.secretDir }))
    return r ? { ...r } : null
  }

  /** An auto-allow happened: its receipt. */
  used(ruleId: string, action: string): void {
    const data = this.load()
    const r = data.rules.find((x) => x.id === ruleId)
    if (!r) return
    const at = this.d.now()
    r.uses += 1
    r.lastUsedAt = at
    data.receipts.push({ ruleId, paneId: r.paneId, tool: r.tool, action: action.slice(0, 500), at })
    while (data.receipts.length > RECEIPTS_MAX) data.receipts.shift()
    this.save()
    this.d.changed?.(r.paneId)
  }

  /** Remove (the founder's click in the list): the next such call asks again. */
  remove(ruleId: string): boolean {
    const data = this.load()
    const r = data.rules.find((x) => x.id === ruleId)
    if (!r) return false
    data.rules = data.rules.filter((x) => x.id !== ruleId)
    this.save()
    this.d.changed?.(r.paneId)
    return true
  }
}

function validRule(r: unknown): r is AgentAllowRule {
  const x = r as AgentAllowRule
  return !!x && typeof x.id === 'string' && typeof x.paneId === 'string' && typeof x.tool === 'string' && (x.match === 'prefix' || x.match === 'exact') && typeof x.pattern === 'string'
}
