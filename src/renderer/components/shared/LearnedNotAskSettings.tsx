import { useEffect, useState } from 'react'
import { LEARNED_EXPIRY_ACTIVE_DAYS, type LearnedRuleRow } from '../../../shared/needs-you-class'

/**
 * 489 s2 (c): the founder's learned "Not a question" rules, with Undo. Rules that act come first; rules that no longer
 * act (an explicit kind learned before 489, or lapsed after 14 days of use) fold away, still undoable. Not a `Field`:
 * its `<label>` would hand a click on a row's text to that row's Undo button.
 */
const day = (at: number) => new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
const when = (at: number) => new Date(at).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

export function learnedRuleStatus(r: LearnedRuleRow): string {
  if (r.inert) return 'no effect: these always reach you'
  if (!r.active) return 'lapsed'
  return `${r.activeDaysLeft} day${r.activeDaysLeft === 1 ? '' : 's'} of use left`
}

function Row({ rule, busy, onUndo }: { rule: LearnedRuleRow; busy: boolean; onUndo: () => void }) {
  return (
    <li className={`settings-learned-row${rule.active ? '' : ' is-inactive'}`}>
      <span className="settings-learned-name" title={rule.agent}>{rule.name}</span>
      <span className="settings-learned-kind">{rule.kindLabel}</span>
      <span className="settings-learned-meta">
        Since {day(rule.learnedAt)} · {learnedRuleStatus(rule)}
        {rule.hidden > 0 && rule.lastHiddenAt !== undefined ? ` · hid ${rule.hidden}, last ${when(rule.lastHiddenAt)}` : ''}
      </span>
      <button type="button" className="settings-learned-undo" disabled={busy} onClick={onUndo} aria-label={`Undo: ${rule.name}, ${rule.kindLabel}`}>
        Undo
      </button>
    </li>
  )
}

export function LearnedNotAskSettings() {
  const [rows, setRows] = useState<LearnedRuleRow[] | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState('')
  const read = async () => {
    try { setRows(await window.workspace.settings.learnedNotAsk()) } catch (e) { setError(String(e)) }
  }
  useEffect(() => { void read() }, [])
  const undo = async (r: LearnedRuleRow) => {
    setBusy(`${r.agent}|${r.kind}`); setError('')
    try { await window.workspace.settings.forgetLearnedNotAsk(r.agent, r.kind); await read() } catch (e) { setError(String(e)) } finally { setBusy(null) }
  }
  const acting = rows?.filter((r) => r.active) ?? []
  const idle = rows?.filter((r) => !r.active) ?? []
  const row = (r: LearnedRuleRow) => <Row key={`${r.agent}|${r.kind}`} rule={r} busy={busy === `${r.agent}|${r.kind}`} onUndo={() => void undo(r)} />
  return (
    <section className="py-3 border-t border-[rgb(var(--border))]" aria-label="Learned: not a question">
      <span className="settings-field-label">Learned: not a question</span>
      <p className="settings-hint mt-1">
        When you press Not a question on a question an agent ended its turn on, Workspace stops asking you that agent’s
        questions of that kind. Decision cards, escalations and prompts always reach you. A rule lapses after{' '}
        {LEARNED_EXPIRY_ACTIVE_DAYS} days you use Workspace; Undo removes it now.
      </p>
      {rows === null ? null : acting.length === 0 ? (
        <p className="settings-hint mt-2">No rule is hiding anything.</p>
      ) : (
        <ul className="settings-learned-list" aria-label="Rules in effect">{acting.map(row)}</ul>
      )}
      {idle.length > 0 && (
        <details className="settings-learned-idle">
          <summary className="settings-hint">{idle.length} rule{idle.length === 1 ? '' : 's'} with no effect</summary>
          <ul className="settings-learned-list" aria-label="Rules with no effect">{idle.map(row)}</ul>
        </details>
      )}
      {error && <p role="alert" className="settings-hint mt-2">Couldn’t update the rules. {error}</p>}
    </section>
  )
}
