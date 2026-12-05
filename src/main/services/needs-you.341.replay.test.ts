import { describe, expect, it } from 'vitest'
import { readFileSync, writeFileSync } from 'fs'
import { resolve } from 'path'
import { classifyNeedsYou, permaNeedsYou, wouldBeAsk, NON_ASK_DESTINATION, type NeedsYouVerdict } from '../../shared/needs-you-class'
import { CodexRunJoin } from './codex-invocation-evidence'
import type { AgentNotice } from '../../shared/agent-notification-policy'

/**
 * 341: the founder's real 5 Oct, replayed. `__fixtures__/needs-you-0510.json` is every agent-notification-route record of
 * that day in main.log (read only; tmp/next191/341-needs-you-hygiene/replay/extract.py), with the producer evidence
 * the log holds: the [escalate] incident behind a toast, an AskUserQuestion episode on the pane, and for each Codex
 * PermissionRequest card the pane's native hook sequence (PRE / PermissionRequest / POST) in the 45 s before it.
 * A founder ALERT is a record with decision `alert` and `quiet: false` (a card that flashed). Under 341 a record is an
 * alert only when it is a declared kind of ask AND (for a Codex permission) its command had not already run.
 * REPLAY_341_OUT=<file> writes the table.
 */

type Hook = { paneId: string; event: string; nativeToolUseId: string | null; observationId: string | null; requestId: string | null; providerSessionId: string; approvalThreadId: string | null; rootTurnId: string; actionKey: string; observedAt: number }
type Route = { id: string; at: number; title: string; originalTitle: string; sourceEvent: string; decision: string; recipient: string; quiet: boolean; kind: AgentNotice['kind']; paneId: string | null; sessionId: string | null; incidentId?: string; askUserQuestion?: boolean; codexHooks?: Hook[] }
const FIXTURE: { day: string; routes: Route[] } = JSON.parse(readFileSync(resolve(__dirname, '__fixtures__/needs-you-0510.json'), 'utf8'))

/** The notice as its producer builds it after 341, from what the route record and the log say it was. */
export function noticeOf(r: Route): AgentNotice {
  const n: AgentNotice = { kind: r.kind, ...(r.sourceEvent !== 'unspecified-agent-event' ? { sourceEvent: r.sourceEvent } : {}),
    ...(r.paneId ? { paneId: r.paneId } : {}), ...(r.sessionId ? { sessionId: r.sessionId } : {}), ...(r.incidentId ? { incidentId: r.incidentId } : {}) }
  const inc = r.incidentId ?? ''
  if (inc.startsWith('perma:')) return { ...n, sourceEvent: 'perma-agent', humanRequest: { basis: 'explicit-escalation', reason: r.originalTitle }, needsYou: permaNeedsYou(inc) }
  if (inc.startsWith('judge:')) return { ...n, sourceEvent: 'judge-card', humanRequest: { basis: 'explicit-escalation', reason: r.originalTitle } }
  if (r.sourceEvent === 'codex-hook:PermissionRequest') return { ...n, kind: 'permission', humanRequest: { basis: 'native-permission', reason: 'Native Codex permission request' } }
  if (r.sourceEvent === 'claude-hook:notification' && r.kind === 'question' && r.askUserQuestion) return { ...n, humanRequest: { basis: 'native-permission', reason: 'The agent asked you a question' } }
  if (/-hook:stop$/.test(r.sourceEvent) && r.kind === 'question') {
    const kind = /go-ahead/i.test(r.originalTitle) ? 'go-ahead' : /refusal/i.test(r.originalTitle) ? 'refusal' : 'question'
    return { ...n, turnWait: { kind, rule: 'replay', summary: r.originalTitle, ask: r.originalTitle, tail: r.id } as AgentNotice['turnWait'],
      ...(r.recipient === 'human' ? { humanRequest: { basis: 'founder-route' as const, reason: 'routed to the founder' } } : {}) }
  }
  return n
}

/** A Codex permission card survives only if its request was still pending when the 30 s hold fired. */
export function codexCardSurvives(r: Route): { survives: boolean; why: string } {
  const hooks = [...(r.codexHooks ?? [])].sort((a, b) => a.observedAt - b.observedAt)
  const join = new CodexRunJoin(), pending = new Set<string>()
  const act = (h: Hook) => ({ session: h.approvalThreadId ?? h.providerSessionId, turn: h.rootTurnId, actionKey: h.actionKey, at: h.observedAt })
  for (const h of hooks) {
    if (h.event === 'PreToolUse' && h.nativeToolUseId) join.pre(h.paneId, h.nativeToolUseId, act(h))
    if (h.event === 'PermissionRequest' && h.observationId) { join.permission(h.paneId, h.observationId, act(h)); pending.add(`call:${h.observationId}`) }
    if (h.event === 'PostToolUse' && h.nativeToolUseId) {
      pending.delete(`call:${h.nativeToolUseId}`)
      const settled = join.post(h.paneId, h.nativeToolUseId, act(h), [...pending])
      if (settled) pending.delete(`call:${settled}`)
    }
  }
  // The card's own request: the PermissionRequest the 30 s hold started for (observed 29–31 s before the card).
  const own = hooks.filter(h => h.event === 'PermissionRequest' && r.at - h.observedAt >= 29_000 && r.at - h.observedAt <= 31_500).pop()
  if (!own?.observationId) return { survives: true, why: 'its request is not in the log window: kept (fail safe)' }
  // 341: an auto-reviewer ALLOW of this request settles it; nothing is left for the founder to approve.
  const allow = hooks.find(h => h.event === 'ReviewAllow' && h.observationId === own.observationId && h.observedAt <= r.at)
  if (allow) return { survives: false, why: `the auto-reviewer allowed it ${((allow.observedAt - own.observedAt) / 1000).toFixed(1)} s after the request (279 r3 raised it because it had not run yet)` }
  if (pending.has(`call:${own.observationId}`)) return { survives: true, why: 'still pending at 30 s with no review and no run: a real prompt' }
  const ran = hooks.find(h => h.event === 'PostToolUse' && h.actionKey === own.actionKey && h.observedAt >= own.observedAt)
  return { survives: false, why: `its command ran ${ran ? `${((ran.observedAt - own.observedAt) / 1000).toFixed(1)} s after the request, ${((r.at - ran.observedAt) / 1000).toFixed(1)} s before the card` : 'before the card'}` }
}

// `unknown`: the log does not hold the card's own request, so the replay cannot say what it asked (kept: fail safe).
type Row = { r: Route; old: boolean; verdict: NeedsYouVerdict | null; now: boolean; why: string; unknown?: boolean }
function replay(): Row[] {
  return FIXTURE.routes.map((r) => {
    const n = noticeOf(r)
    const old = r.decision === 'alert' && !r.quiet
    const verdict = classifyNeedsYou(n, { judge: (r.incidentId ?? '').startsWith('judge:') })
    if (verdict && !verdict.ask && wouldBeAsk(n)) return { r, old, verdict, now: false, why: `${verdict.cls} → ${NON_ASK_DESTINATION[verdict.cls]}` }
    if (old && verdict?.ask && verdict.kind === 'permission' && r.sourceEvent === 'codex-hook:PermissionRequest') {
      const c = codexCardSurvives(r)
      return { r, old, verdict, now: c.survives, why: c.why, ...(/not in the log window/.test(c.why) ? { unknown: true } : {}) }
    }
    return { r, old, verdict, now: old, why: old ? 'a declared ask, routed to you as before' : r.quiet ? 'quiet before and after' : r.decision }
  })
}

const hhmm = (at: number) => new Date(at).toTimeString().slice(0, 8)
const label = (v: NeedsYouVerdict | null, unknown?: boolean) => unknown ? 'unknown (request not in the log)' : !v ? '-' : v.ask ? `ask: ${v.kind}${v.need ? ` (${v.need})` : ''}` : v.cls

describe('341 replay: the founder\'s 5 Oct notifications under declared kinds', () => {
  const rows = replay()
  const before = rows.filter(x => x.old), after = rows.filter(x => x.now)

  it('every founder alert that remains is a declared ask, or a Codex card the log cannot place (kept, and named unknown)', () => {
    expect(after.length).toBeGreaterThan(0)
    for (const x of after.filter(x => !x.unknown)) expect(x.verdict?.ask, `${x.r.title} (${x.r.sourceEvent})`).toBe(true)
    for (const x of after.filter(x => x.unknown)) expect(x.r.sourceEvent).toBe('codex-hook:PermissionRequest')
    expect(after.filter(x => x.unknown).length).toBeLessThanOrEqual(2)
  })

  it('nothing new alerts: 341 only removes alerts', () => {
    for (const x of after) expect(x.old, x.r.title).toBe(true)
  })

  it('the screenshot: the perma sale-watch receipt and the daily-report liveness cards are not asks (nor any later one)', () => {
    const perma = rows.filter(x => (x.r.incidentId ?? '').startsWith('perma:'))
    expect(perma.length).toBeGreaterThanOrEqual(3)
    const classes = perma.map(x => x.verdict && !x.verdict.ask && x.verdict.cls)
    for (const c of classes) expect(['health', 'liveness']).toContain(c)
    expect(classes).toContain('health'); expect(classes).toContain('liveness')
    for (const x of perma) expect(x.now).toBe(false)
  })

  it('unspecified-agent-event never alerts: each one was a judge card or a perma notice, now stamped', () => {
    for (const x of rows.filter(x => x.r.sourceEvent === 'unspecified-agent-event')) {
      expect(x.r.incidentId, x.r.title).toMatch(/^(judge|perma):/)
      if (x.now) expect(x.verdict).toMatchObject({ ask: true, kind: 'judge' })
    }
  })

  it('Codex: a permission card whose command had already run never reaches the founder', () => {
    const codex = rows.filter(x => x.r.sourceEvent === 'codex-hook:PermissionRequest' && x.old)
    expect(codex.length).toBeGreaterThan(0)
    const dropped = codex.filter(x => !x.now)
    expect(dropped.length).toBeGreaterThanOrEqual(5)
    for (const x of dropped) expect(x.why).toMatch(/ran .* before the card|auto-reviewer allowed it/)
    for (const x of codex.filter(x => x.now)) expect(x.why).toMatch(/real prompt|not in the log window/)
  })

  it('Codex: a turn end is never an ask', () => {
    for (const x of rows.filter(x => x.r.sourceEvent === 'codex-hook:stop')) expect(x.now).toBe(false)
  })

  it('writes the replay table', () => {
    const out = process.env.REPLAY_341_OUT
    const lines = [
      `# 341 replay · ${FIXTURE.day} · ${rows.length} agent notices from main.log`,
      '',
      `Founder alerts (cards that flashed): **${before.length} before → ${after.length} after** (${after.length - after.filter(x => x.unknown).length} declared asks, ${after.filter(x => x.unknown).length} unknown: a Codex card whose own request is not in the log, kept as a fail safe).`,
      '',
      '| time | agent · headline | source | before | 341 class | after | why |',
      '|---|---|---|---|---|---|---|',
      ...rows.filter(x => x.old || x.verdict?.ask || (x.verdict && !x.verdict.ask && wouldBeAsk(noticeOf(x.r))))
        .map(x => `| ${hhmm(x.r.at)} | ${x.r.title.replace(/\|/g, '/')} | ${x.r.sourceEvent}${x.r.incidentId ? ` (${x.r.incidentId.replace(/^(\w+:).*?([^:]+:[^:]+)$/, '$1…$2')})` : ''} | ${x.old ? 'ALERT' : x.r.quiet ? 'quiet' : x.r.decision} | ${label(x.verdict, x.unknown)} | ${x.now ? '**ALERT**' : '-'} | ${x.why} |`),
    ]
    if (out) writeFileSync(out, lines.join('\n') + '\n')
    expect(lines.length).toBeGreaterThan(6)
  })
})
