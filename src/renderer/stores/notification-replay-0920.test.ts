import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  delegatedAudit,
  notificationCenter,
  pickBarNotification,
  type WorkspaceNotification,
} from './notificationCenter'

/**
 * THE REPLAY: every agent notice this workspace routed on 20 Sep 2026, put back
 * through the notification center exactly as the renderer received it.
 *
 * The founder that day: "why are agents still notifying me directly regarding
 * some review results!?" and "I'm getting messages that shouldn't be for me".
 * The fixture is the real `agent-notification-route` log for that day (both
 * halves — it rotated at 14:39), reduced to the routing decision and ids.
 *
 * NO AGENT TEXT IS IN IT. A `title` survives only on the six ACTIONABLE
 * notices, and only because main composed those itself — "<agent> · <label>",
 * which is all the route log keeps once a notice has a presentation. Routine
 * titles are written by the agents ("… round 4 done — $8.76, R4_RESULT.md ready
 * for the founder") and are stripped: the replay never reads one, and a
 * notification corpus in the repo must not carry anyone's prose, figures or
 * filenames.
 *
 * What it pins down is the one rule this lane added: a notice is the founder's
 * only when it is not quiet AND carries no `waitingFor`. Everything else is
 * recorded for its recipient and for the audit trail, and reaches neither the
 * status bar's line nor the bell.
 */

interface RoutedRecord {
  at: string
  id: string
  /** Main's own headline; present only on the actionable notices (see above). */
  title?: string
  sourceEvent: string
  decision: string
  kind: 'routine' | 'question' | 'permission' | 'failure'
  recipient: 'human' | 'lead' | 'unknown'
  quiet: boolean
  paneId?: string
  sessionId?: string
  tabId?: string
}

const records = JSON.parse(readFileSync(resolve('src/renderer/stores/__fixtures__/routed-notices-0920.json'), 'utf8')) as RoutedRecord[]
const at = (r: RoutedRecord) => new Date(r.at.replace(' ', 'T')).getTime()
const END = Math.max(...records.map(at))

/**
 * Main's own shape for a routed notice, from toast.ts: `waitingFor` is set for
 * any non-routine notice whose recipient is not the human, and a sticky notice
 * (ttl 0 — everything that is not routine progress) becomes `pending` when it
 * is not quiet. Kept in one place so the replay cannot quietly drift from the
 * producer it is meant to imitate.
 */
function asNotification(r: RoutedRecord): WorkspaceNotification & { updateOnly?: boolean } {
  const waitingFor = r.kind !== 'routine' && r.recipient !== 'human' ? r.recipient : undefined
  const sticky = r.kind !== 'routine'
  return {
    id: r.id,
    severity: r.kind === 'failure' ? 'error' : r.kind === 'routine' ? 'info' : 'warn',
    title: r.title ?? `${r.kind} notice`,
    createdAt: at(r),
    pending: sticky && !r.quiet,
    quiet: r.quiet,
    waitingFor,
    attentionKey: r.paneId ? `pane:${r.paneId}` : r.id,
    intendedResponder: r.recipient === 'human'
      ? { kind: 'human', basis: 'native-permission', reason: 'Native request' }
      : r.recipient === 'lead'
      ? { kind: 'lead', sessionId: r.sessionId ?? 'lead-session' }
      : { kind: 'unknown' },
    agentNotice: { kind: r.kind, paneId: r.paneId, sessionId: r.sessionId },
    source: { tabId: r.tabId },
    updateOnly: r.decision === 'duplicate',
  }
}

/** ToastContainer's appendToast, reduced to the two branches that record. */
function replay(): void {
  for (const r of records) {
    const n = asNotification(r)
    if (n.updateOnly && n.attentionKey) notificationCenter.updateAttention(n.attentionKey, n)
    else notificationCenter.record(n)
  }
}

beforeEach(() => notificationCenter.reset())

describe('20 Sep replay — only human-addressed notices reach the founder', () => {
  it('has a corpus worth replaying', () => {
    expect(records.length).toBeGreaterThan(100)
    // The day's actionable traffic. Everything else is routine progress, which
    // has never been addressed to anyone and is quiet by policy.
    expect(records.filter(r => r.kind !== 'routine').map(r => `${r.kind}/${r.recipient}`))
      .toEqual([
        'question/human',      // 09:28 the agent — Agent · Needs your answer
        'failure/lead',        // 10:06 Waiting for lead · BirdBite BigLead
        'permission/human',    // 14:03 Hormesis Workpace PM · Needs approval
        'question/unknown',    // 16:36 BirdBite BigLead · Needs your answer
        'permission/human',    // 16:56 the agent — Agent · Needs approval
        'permission/human',    // 16:59 the same one again (duplicate)
      ])
  })

  it('leaves the founder exactly the three human-addressed items, and none of the delegated ones', () => {
    replay()
    const state = notificationCenter.getState()
    expect(state.pending.map(n => n.title)).toEqual([
      'Omar E. — Agent · Needs your answer',
      'Hormesis Workpace PM · Needs approval',
      'Ben D. — Agent · Needs approval',
    ])
    // Every one of them is addressed to the human; nothing delegated slipped in.
    expect(state.pending.every(n => n.intendedResponder?.kind === 'human' && !n.waitingFor)).toBe(true)
    // 16:59 is the same request as 16:56 — an update in place, not a second card.
    expect(state.pending.filter(n => n.title === 'Ben D. — Agent · Needs approval')).toHaveLength(1)
  })

  it('never promotes a lead-addressed or unresolved notice to the status bar', () => {
    replay()
    const state = notificationCenter.getState()
    // The bar's fallback line. Before the fix, `latest` took ANY notice
    // carrying `waitingFor` — quiet or not — so "Waiting for lead · BirdBite
    // BigLead" and BirdBite's own question to its lead both landed here.
    expect(state.latest?.waitingFor).toBeUndefined()
    for (const t of ['Waiting for lead · BirdBite BigLead', 'BirdBite BigLead · Needs your answer']) {
      expect(state.pending.map(n => n.title)).not.toContain(t)
      expect(state.latest?.title).not.toBe(t)
    }
    // And not through the bar's ranking either, at any point in the day.
    for (const r of records) {
      const bar = pickBarNotification(state, at(r))
      expect(bar?.waitingFor).toBeUndefined()
    }
  })

  it('records the delegated ones in the audit view instead, naming the unresolved one as unresolved', () => {
    replay()
    const state = notificationCenter.getState()
    const { items, unresolved } = delegatedAudit(state, END, Number.MAX_SAFE_INTEGER)
    expect(items.map(i => [i.notification.title, i.state])).toEqual([
      ['BirdBite BigLead · Needs your answer', 'unresolved'],
      ['Waiting for lead · BirdBite BigLead', 'lead'],
    ])
    // The founder's complaint was about an agent's question reaching him. It is
    // still recorded — as a request nobody could be found for, which is a fault
    // worth seeing, not a "Needs you".
    expect(unresolved).toBe(1)
  })

  it('keeps every notice in history, delegated or not', () => {
    replay()
    const history = notificationCenter.getState().history ?? []
    // 205 routed, one of them an in-place update rather than a new record.
    expect(history).toHaveLength(records.filter(r => r.decision !== 'duplicate').length)
    expect(history.filter(n => n.waitingFor)).toHaveLength(2)
  })

  it('an answered delegated request leaves the audit view', () => {
    replay()
    const lead = (notificationCenter.getState().waiting ?? []).find(n => n.waitingFor === 'lead')!
    notificationCenter.resolveWaiting(lead.attentionKey!)
    const { items } = delegatedAudit(notificationCenter.getState(), END, Number.MAX_SAFE_INTEGER)
    expect(items.map(i => i.state)).toEqual(['unresolved'])
  })
})
