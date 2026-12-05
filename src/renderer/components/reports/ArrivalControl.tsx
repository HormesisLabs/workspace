import { useEffect, useState } from 'react'
import { effectiveRule, projectRuleKey, reportRuleKey, type ArrivalRule, type ReportRules, type ReportSeverity } from '../../../shared/reports'
import { reportsStore } from '../../stores/reports'

/**
 * The founder's three-way choice (lane 338 §4): Arrival card (optionally at or
 * above N) · Reports only · Hide. Used in the detail pane, the card's ⋯ menu
 * and Settings → Reports. Writes go to main; the pushed rules update every copy.
 */

export const RULE_LABEL: Record<ArrivalRule, string> = { card: 'Arrival card', 'reports-only': 'Reports only', hidden: 'Hide' }
export const RULE_HELP: Record<ArrivalRule, string> = {
  card: 'Show an arrival card (optionally only at or above a number)',
  'reports-only': 'Keep in Reports: the feed and the status-bar highlight, never slides in',
  hidden: 'Hide from highlights: the feed and history only',
}

export async function setReportRule(projectId: string, name: string | null, rule: ArrivalRule | null, threshold?: number | null): Promise<void> {
  const r = await window.workspace.reports?.setRule({ projectId, name, rule, threshold: threshold ?? null })
  if (r?.ok) reportsStore.setRules(r.rules)
}

export function ArrivalControl({ projectId, name, severity, rules, unit, period }: {
  projectId: string
  /** null = the project's rule. */
  name: string | null
  severity: ReportSeverity
  rules: ReportRules
  unit?: string
  period?: string
}) {
  const own = rules[name ? reportRuleKey(projectId, name) : projectRuleKey(projectId)]
  const shown = own ?? (name ? effectiveRule(rules, projectId, name, severity) : null)
  const [threshold, setThreshold] = useState<string>(own?.threshold !== undefined ? String(own.threshold) : '')
  useEffect(() => { setThreshold(own?.threshold !== undefined ? String(own.threshold) : '') }, [own?.threshold])
  const commitThreshold = () => {
    const n = threshold.trim() === '' ? null : Number(threshold)
    if (n !== null && !Number.isFinite(n)) return
    void setReportRule(projectId, name, 'card', n)
  }
  return (
    <div className="rp-tune">
      <div className="rp-seg" role="group" aria-label="Arrival">
        {(['card', 'reports-only', 'hidden'] as const).map((r) => (
          <button key={r} type="button" aria-pressed={shown?.rule === r} title={RULE_HELP[r]} onClick={() => void setReportRule(projectId, name, r, r === 'card' ? own?.threshold ?? null : null)}>{RULE_LABEL[r]}</button>
        ))}
        {own && <button type="button" aria-pressed={false} title="Use the default again" onClick={() => void setReportRule(projectId, name, null)}>Default</button>}
      </div>
      {name && shown?.rule === 'card' && severity !== 'bad' && severity !== 'warn' && (
        <label className="rp-tune-row">
          only when ≥
          <input className="rp-num" inputMode="decimal" value={threshold} placeholder="any" onChange={(e) => setThreshold(e.target.value)} onBlur={commitThreshold} onKeyDown={(e) => { if (e.key === 'Enter') commitThreshold() }} />
          {unit ?? ''}{period && period !== 'none' && period !== 'run' ? ` in a ${period}` : ''}
        </label>
      )}
      {!own && <span className="rp-tune-row">{name ? 'Default for this severity' : 'No project rule: each report uses its own or the default'}</span>}
    </div>
  )
}
