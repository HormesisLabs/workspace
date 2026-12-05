import { AttentionMetrics, attentionMetrics } from './attention-metrics'
import { declaredNeed } from '../../shared/needs-you-class'
import { appendFileSync, existsSync, mkdirSync } from 'fs'
import { join } from 'path'
import { app } from 'electron'
import { ATTENTION_CLASSES, decideAttention, describeRule, matchRule, parseRuleInput, pruneRules, type AttentionDecision, type AttentionItem, type AttentionItemClass, type AttentionPolicy, type AttentionRule } from '../../shared/attention-policy'
import { getLogger } from './logger'
import { getAttentionPolicySync, setAttentionPolicy } from './settings'
import type { ToastPayload } from './toast'
import { registerToastActionPrefix } from './toast-actions'
import { LINK_YES_ACTION } from './link/cards'

/**
 * Attention policy, live side (docs/PLAN-ATTENTION.md s1). `pushToast` calls
 * `applyAttentionPolicy` once per notification, after the agent-notice policy
 * (who it is for) and before emission (how it reaches the human):
 *   now          → unchanged (native when unfocused, sticky when the producer said so)
 *   next-sitting → in-app only (no native): queued in Needs you
 *   digest       → held in the digest buffer; one card at the next digest time
 *   board        → quiet (history only; the boards already show it)
 *   mute         → dropped, counted
 * Every emitted item carries `attention.{class, channel, rule, why, mode}`.
 * Every decision is a JSON line in `userData/attention/audit.jsonl`; rule hits
 * are counted for Settings → Attention. Interim route buttons on `now` and
 * `next-sitting` items write rules (s2 brings the full route menu).
 */

const logger = getLogger('attention')
const LANE_INCIDENT = /^lane:/
const RELEASE_TITLE = /\b(release|founder\.\d+|dmg|update available|ready to install|v\d+\.\d+)/i
const DIGEST_CAP = 500

export interface AttentionApplied {
  /** The payload to emit, or null when the item is held (digest) or dropped (board records quietly, mute drops). */
  payload: Omit<ToastPayload, 'id' | 'createdAt'> | null
  item: AttentionItem
  decision: AttentionDecision
}

/** Producer stamp first; else derived from what the payload already says. */
export function classifyToast(p: Omit<ToastPayload, 'id' | 'createdAt'>): AttentionItem {
  const n = p.agentNotice
  const source = { projectId: p.source?.domainId ?? null, paneId: n?.paneId ?? null, laneId: n?.incidentId && LANE_INCIDENT.test(n.incidentId) ? n.incidentId.split(':')[1] ?? null : null }
  const sev = p.severity === 'error' ? 'error' : p.severity === 'warn' ? 'warn' : 'info'
  let cls: AttentionItemClass
  if (n?.permissionCoordinator?.stage === 'waiting' || n?.questionCoordinator?.stage === 'waiting') cls = 'routine'
  else if (p.attentionClass) cls = p.attentionClass
  else if (p.judge) cls = 'judge'
  else if (n?.sourceEvent === 'agent-dialog') cls = 'permission'
  // A question is never a permission: an AskUserQuestion carries the
  // native-permission basis too, and answering one is not approving anything
  // (see attention-host's classOf). Nothing else about this order changes.
  else if (n?.kind !== 'question' && (n?.humanRequest?.basis === 'native-permission' || n?.kind === 'permission')) cls = 'permission'
  else if (n?.humanRequest?.basis === 'explicit-escalation') cls = 'escalation' // a lane's 3-round escalation is an escalation (laneId kept on the source)
  else if (n?.incidentId && LANE_INCIDENT.test(n.incidentId)) cls = 'lane'
  else if (n?.kind === 'question') cls = 'question'
  else if (n?.kind === 'failure') cls = 'failure'
  else if (/^Workspace Health:/.test(p.title)) cls = 'health'
  else if (p.presentation?.kind === 'attention' && /parked/i.test(p.title)) cls = 'parked'
  else if (RELEASE_TITLE.test(p.title) && !n) cls = 'release'
  else cls = n ? 'routine' : sev === 'error' ? 'failure' : 'routine'
  // No agent behind it, no producer stamp, short-lived: the human's own click ("Copied", "Saved") — not attention.
  const local = sev === 'info' && !n && !p.attentionClass && cls === 'routine' && (p.ttlMs ?? 5000) > 0 && !p.judge
  const nativeQuestion = n?.kind === 'question' && (n.humanRequest?.basis === 'native-permission' || n.humanRequest?.basis === 'direct-user')
  const need = n && declaredNeed(n)
  const humanAction = p.quiet || p.waitingFor ? undefined
    : p.judge ? { rule: 'human:judge', urgent: false }
    : cls === 'permission' && (n?.humanRequest?.basis === 'native-permission' || n?.legacyCodexPermission || n?.sourceEvent === 'agent-dialog') ? { rule: 'human:native-permission', urgent: true }
    : n?.questionCoordinator?.stage === 'handed-to-human' && n.questionCoordinator.handedBy === 'owner' ? { rule: 'human:owner-handover', urgent: false }
    : n?.sourceEvent === 'monitor-fail' && n.monitor ? { rule: 'human:monitor-review', urgent: true }
    : n?.turnWait?.rule === 'permission-denied' && n.turnWait.founderOnly ? { rule: 'human:founder-only-refusal', urgent: true }
    : n?.sourceEvent === 'component-for-human' ? { rule: 'human:review-component', urgent: false }
    : nativeQuestion ? { rule: 'human:interactive-question', urgent: true }
    : n?.kind === 'question' && n.humanRequest?.basis === 'founder-route' && n.humanRequest.reason && n.turnWait?.asksNothing !== true && n.turnWait?.rule !== 'permission-denied' ? { rule: 'human:founder-directed-question', urgent: true }
    : cls === 'escalation' && need && n?.humanRequest?.reason ? { rule: `human:declared-${need}`, urgent: !['decision', 'review'].includes(need) }
    // 516: an automatic act on his agents (the budget sweep) that he alone can undo; declared by the producer, with the button.
    : p.offersUndo && p.actions?.some((a) => a.label === 'Undo') ? { rule: 'human:undo-automatic', urgent: true }
    // 555 (a): an account's agents stopped at its limit that automatic moves cannot move (one notice per account).
    : p.capacityStop && cls === 'capacity' ? { rule: 'human:capacity-stop', urgent: false }
    // 725: the one grouped item suggesting a fresh conversation for his own long-running agents.
    : p.freshStart && cls === 'capacity' ? { rule: 'human:fresh-start', urgent: false }
    // 529 a r5: the Workspace link's own cards (link/cards.ts), never an agent's toast: consent only with its yes button.
    : !n && p.linkHuman === 'consent' && p.actions?.some((a) => a.action.startsWith(LINK_YES_ACTION)) ? { rule: 'human:link-consent', urgent: true }
    : !n && p.linkHuman === 'code' && !p.actions?.length ? { rule: 'human:link-code', urgent: true }
    : undefined
  return { class: cls, source, severity: sev, humanAction, published: cls === 'release' && /published|ready to install|ready$/i.test(p.title), ...(p.appUpdate && cls === 'release' ? { appUpdate: true } : {}), red: (cls === 'health' || cls === 'capacity') && sev === 'error', decision: cls === 'capacity' && !!p.judge, local }
}

interface DigestEntry { at: number; item: AttentionItem; title: string; detail?: string }

export class AttentionPolicyHost {
  private digest: DigestEntry[] = []
  private muted = 0
  private metrics: AttentionMetrics
  private lastDigestKey = ''

  constructor(private readonly d: { policy(): AttentionPolicy; save(patch: { rules?: AttentionRule[] }): Promise<unknown>; audit(line: string): void; now(): number; emitDigest(card: Omit<ToastPayload, 'id' | 'createdAt'>): void; metrics?: AttentionMetrics }) { this.metrics = d.metrics ?? new AttentionMetrics(d.now) }

  policy(): AttentionPolicy { return this.d.policy() }

  apply(payload: Omit<ToastPayload, 'id' | 'createdAt'>, itemOverride?: AttentionItem): AttentionApplied {
    const item = itemOverride ?? classifyToast(payload)
    const policy = this.d.policy()
    if (item.local) return { payload: { ...payload, nativeFallback: false }, item, decision: { channel: 'now', rule: 'ui-confirmation', why: 'a confirmation of your own action', mode: policy.mode, offHours: false } }
    const now = this.d.now()
    let decision = decideAttention(item, policy, now)
    if (item.humanAction && decision.channel === 'digest') decision = { ...decision, channel: 'next-sitting', why: decision.why + '; the unresolved action remains available for the next sitting' }
    this.metrics.record({ kind: 'routed', key: payload.attentionKey ?? '', source: payload.agentNotice?.sourceEvent ?? item.class, channel: decision.channel, rule: decision.rule, admission: item.humanAction?.rule ?? 'none' })
    const rule = matchRule(item, policy.rules, now)
    if (rule && decision.rule === rule.id) { rule.hits++; void this.d.save({ rules: policy.rules }).catch(() => {}) }
    this.d.audit(JSON.stringify({ at: new Date(now).toISOString(), class: item.class, source: item.source, channel: decision.channel, rule: decision.rule, mode: decision.mode, offHours: decision.offHours, key: payload.attentionKey ?? null, producer: payload.agentNotice?.sourceEvent ?? item.class, admission: item.humanAction?.rule ?? 'none' }))
    const attention = { ...(payload.attention ?? { rule: decision.rule, why: decision.why }), class: item.class, admission: item.humanAction?.rule ?? 'none', channel: decision.channel, mode: decision.mode, rule: payload.attention?.rule ? `${payload.attention.rule} · ${decision.rule}` : decision.rule, why: payload.attention?.why ? `${payload.attention.why}; ${decision.why}` : decision.why }
    // 341 (4): the why is on `attention.why` only; the detail stays the ask itself.
    const detail = payload.detail
    const actions = [...(payload.actions ?? [])]
    if ((decision.channel === 'now' || decision.channel === 'next-sitting') && item.class !== 'permission' && !actions.some((a) => a.action.startsWith('attention:rule:'))) {
      const proj = item.source.projectId ?? '-'
      actions.push({ label: `${item.class}s → digest`, action: `attention:rule:${item.class}:digest:${proj}:-:always` })
      if (item.source.paneId) actions.push({ label: 'This agent → board', action: `attention:rule:${item.class}:board:-:${item.source.paneId}:always` })
      actions.push({ label: 'Mute today', action: `attention:rule:${item.class}:mute:${proj}:-:today` })
    }
    switch (decision.channel) {
      case 'now': return { payload: { ...payload, detail, actions, attention }, item, decision }
      case 'next-sitting': return { payload: { ...payload, detail, actions, attention, nativeFallback: false }, item, decision }
      case 'board': return { payload: { ...payload, detail, attention, quiet: true, nativeFallback: false }, item, decision }
      case 'digest':
        this.digest.push({ at: now, item, title: payload.title, detail: payload.detail })
        if (this.digest.length > DIGEST_CAP) this.digest = this.digest.slice(-DIGEST_CAP)
        return { payload: null, item, decision }
      case 'mute':
        this.muted++
        return { payload: null, item, decision }
    }
  }

  /** The digest card, at a digest time (or on demand). Returns null when there is nothing to say. */
  digestCard(now = this.d.now()): Omit<ToastPayload, 'id' | 'createdAt'> | null {
    const entries = this.digest
    if (!entries.length && !this.muted) return null
    const by = (cls: AttentionItemClass) => entries.filter((e) => e.item.class === cls)
    const shipped = by('release').map((e) => e.title)
    const lines = [
      shipped.length ? `Shipped: ${shipped.slice(0, 5).join(' · ')}${shipped.length > 5 ? ` +${shipped.length - 5}` : ''}` : null,
      by('health').length ? `Health: ${by('health').length} notice${by('health').length === 1 ? '' : 's'}` : null,
      by('capacity').length ? `Capacity: ${by('capacity').length} notice${by('capacity').length === 1 ? '' : 's'} (levels, rotations)` : null,
      by('lane').length ? `Lanes: ${by('lane').length} event${by('lane').length === 1 ? '' : 's'}` : null,
      ...ATTENTION_CLASSES.filter((c) => !['release', 'health', 'capacity', 'lane'].includes(c) && by(c).length).map((c) => `${c}: ${by(c).length}`),
      this.muted ? `Muted: ${this.muted}` : null,
    ].filter((x): x is string => !!x)
    const card = { severity: 'info' as const, title: `Digest ${new Date(now).toTimeString().slice(0, 5)} · ${entries.length} item${entries.length === 1 ? '' : 's'}`, detail: lines.join(' · '), ttlMs: 0, attentionClass: 'routine' as const, attention: { class: 'routine' as const, channel: 'now' as const, rule: 'digest', why: 'your digest: everything routed to it since the last one', mode: this.d.policy().mode } }
    this.digest = []
    this.muted = 0
    return card
  }

  /** Called every minute: emits the digest at each configured local time, once. */
  tick(now = this.d.now()): void {
    const d = new Date(now)
    const hhmm = d.toTimeString().slice(0, 5)
    const key = `${d.toDateString()} ${hhmm}`
    if (!this.d.policy().digestTimes.includes(hhmm) || this.lastDigestKey === key) return
    this.lastDigestKey = key
    const card = this.digestCard(now)
    if (card) this.d.emitDigest(card)
  }

  async addRule(raw: unknown, by: string): Promise<{ ok: true; rule: AttentionRule } | { ok: false; error: string }> {
    const parsed = parseRuleInput(raw, this.d.now(), by)
    if (!parsed) return { ok: false, error: `rule: { class: ${ATTENTION_CLASSES.join('|')}, channel: now|next-sitting|digest|board|mute, projectId?, paneId?, laneId?, for?: '2h'|'today'|'always'|epochMs }` }
    const rule: AttentionRule = { ...parsed, id: `r-${this.d.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`, createdAt: this.d.now(), hits: 0 }
    const rules = pruneRules([...this.d.policy().rules, rule], this.d.now())
    await this.d.save({ rules })
    logger.info(`rule ${rule.id} by ${by}: ${describeRule(rule)}`)
    return { ok: true, rule }
  }

  async removeRule(id: string): Promise<boolean> {
    const rules = this.d.policy().rules
    if (!rules.some((r) => r.id === id)) return false
    await this.d.save({ rules: rules.filter((r) => r.id !== id) })
    return true
  }

  /** "Why did this reach me": the decision the same item would get now (the audit line has the one it got). */
  why(item: AttentionItem): AttentionDecision { return decideAttention(item, this.d.policy(), this.d.now()) }

  stats(): { channels: Record<string, number>; digestPending: number; muted: number } {
    return { channels: this.metrics.stats().channels, digestPending: this.digest.length, muted: this.muted }
  }
}

function auditPath(): string {
  const dir = join(app.getPath('userData'), 'attention')
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  return join(dir, 'audit.jsonl')
}

let host: AttentionPolicyHost | null = null
let timer: ReturnType<typeof setInterval> | null = null
let emit: ((card: Omit<ToastPayload, 'id' | 'createdAt'>) => void) | null = null

export function attentionPolicyHost(): AttentionPolicyHost {
  return (host ??= new AttentionPolicyHost({
    metrics: attentionMetrics(),
    policy: getAttentionPolicySync,
    save: (patch) => setAttentionPolicy(patch),
    audit: (line) => { try { appendFileSync(auditPath(), `${line}\n`) } catch (err) { logger.warn(`audit not written: ${err}`) } },
    now: () => Date.now(),
    emitDigest: (card) => emit?.(card),
  }))
}

/** Emission is injected by toast.ts (avoids the import cycle: toast → policy → toast). */
export function startAttentionPolicy(emitter: (card: Omit<ToastPayload, 'id' | 'createdAt'>) => void): void {
  emit = emitter
  if (timer) return
  const h = attentionPolicyHost()
  timer = setInterval(() => { try { h.tick() } catch (err) { logger.warn(`digest tick failed: ${err}`) } }, 60_000)
  timer.unref?.()
  registerToastActionPrefix('attention:rule:', async (action) => {
    // attention:rule:<class>:<channel>:<projectId|->:<paneId|->:<for>
    const [, , cls, channel, project, pane, forWhen] = action.split(':')
    const r = await h.addRule({ class: cls, channel, projectId: project !== '-' ? project : undefined, paneId: pane !== '-' ? pane : undefined, for: forWhen }, 'human:toast')
    if (!r.ok) logger.warn(`toast rule refused: ${r.error}`)
  })
  logger.info(`attention policy on: mode ${h.policy().mode}, ${h.policy().rules.length} rule(s), digest at ${h.policy().digestTimes.join(' / ')}`)
}

export function stopAttentionPolicy(): void {
  if (timer) clearInterval(timer)
  timer = null
}
