import type { BoardGlyph, BoardGroup, BoardRow, BoardTrainStage, LaneState, StatusBoardData } from '../../../shared/lanes'
import type { HomeIconId } from '../icons/home-icons'

/**
 * The status board v2 (lanes Addendum 2, VIEWER-CONTRACT.md): pure helpers behind the viewer — v1 → v2 fallbacks,
 * the glyph table, the header line, ages, flashes. No React, no DOM.
 */

/** A row's State-column glyph: the published one, else derived from the lane state (boards published before v2). */
export function rowGlyph(row: BoardRow): BoardGlyph {
  if (row.glyph) return row.glyph
  const byState: Record<LaneState, BoardGlyph> = { assigned: 'queued', working: 'building', delivered: 'review', reviewing: 'review', passed: 'passed', failed: 'fail', staged: 'staged', shipped: 'shipped', escalated: 'escalated', dropped: 'dropped' }
  if (row.judge === 'needed' || row.judge === 'open') return 'judge'
  return byState[row.state]
}
export function rowLabel(row: BoardRow): string {
  if (row.label) return row.label
  const g = rowGlyph(row)
  const round = row.round > 1 ? ` r${row.round}` : ''
  return { queued: 'queued', building: 'building', review: row.state === 'delivered' ? 'gate' : 'review', judge: row.judge === 'open' ? 'judge card' : 'needs card', fail: `fail${round}`, passed: 'passed', staged: 'staged', shipped: 'shipped', escalated: 'needs you', dropped: 'dropped', reviewed: 'reviewed', merged: 'merged' }[g]
}
export function rowTone(row: BoardRow): NonNullable<BoardRow['tone']> {
  if (row.tone) return row.tone
  if (row.stalled) return 'warn'
  const g = rowGlyph(row)
  return g === 'fail' || g === 'escalated' ? 'bad' : g === 'staged' || g === 'shipped' || g === 'merged' ? 'done' : g === 'dropped' ? 'muted' : 'ok'
}
export function rowProgress(row: BoardRow): { step: number; of: number } {
  if (row.progress) return row.progress
  const step: Record<LaneState, number> = { assigned: 0, working: 1, delivered: 2, reviewing: 2, passed: 3, failed: 2, staged: 4, shipped: 4, escalated: 2, dropped: 0 }
  return { step: step[row.state], of: 4 }
}

/** §32 glyph set (the HomeIcon ids): what each State glyph is drawn with. */
export const BOARD_GLYPH_ICON: Record<BoardGlyph, HomeIconId> = {
  queued: 'pending', building: 'running', review: 'awaiting-verify', judge: 'waits-human', fail: 'failed', passed: 'passed', staged: 'passed', shipped: 'delivered', escalated: 'held', dropped: 'pending',
  reviewed: 'passed', merged: 'delivered',
}

/** Groups: the published ones, else one per release from the rows (newest first, then "Unreleased"). */
export function boardGroups(data: StatusBoardData): BoardGroup[] {
  if (data.groups?.length) return data.groups
  const byRelease = new Map<number | null, BoardRow[]>()
  for (const r of data.rows) { const k = r.release ?? data.release ?? null; byRelease.set(k, [...(byRelease.get(k) ?? []), r]) }
  const keys = [...byRelease.keys()].sort((a, b) => (b ?? -1) - (a ?? -1))
  return keys.map(release => { const rows = byRelease.get(release)!; const open = rows.filter(r => !['shipped', 'dropped'].includes(r.state)).length; return { release, rowIds: rows.map(r => r.id), open, collapsed: open === 0 } })
}

/** `Installable 157 · next build 10:00 · 0 need you`; a missing build time hides its segment. */
export function headerLine(data: StatusBoardData, hhmm: (at: number) => string): string {
  const h = data.header
  const installable = h?.installable ?? null
  const needYou = h?.needYou ?? data.decisions.length
  const parts = [`Installable ${installable ?? '—'}`]
  if (h?.nextBuildAt) parts.push(`next build ${hhmm(h.nextBuildAt)}`)
  parts.push(`${needYou} need${needYou === 1 ? 's' : ''} you`)
  return parts.join(' · ')
}

export const TRAIN_ORDER: BoardTrainStage['stage'][] = ['lanes', 'review', 'staged', 'gate', 'dmg']
/** 435 S6: a project board of branch lanes: building → delivered → reviewed → merged. */
export const MERGE_ORDER: BoardTrainStage['stage'][] = ['lanes', 'delivered', 'reviewed', 'merged']
/** The strip's stages in order: the merge strip when the board published one, else the release train. */
export const trainOrder = (train: BoardTrainStage[]): BoardTrainStage['stage'][] => (train.some(s => s.stage === 'merged') ? MERGE_ORDER : TRAIN_ORDER)
export const TRAIN_LABEL: Record<BoardTrainStage['stage'], string> = { lanes: 'lanes', review: 'review', staged: 'staged', gate: 'gate', dmg: 'DMG', delivered: 'delivered', reviewed: 'reviewed', merged: 'merged' }
export const TRAIN_ICON: Record<BoardTrainStage['stage'], HomeIconId> = { lanes: 'graph', review: 'awaiting-verify', staged: 'passed', gate: 'passed', dmg: 'delivered', delivered: 'awaiting-verify', reviewed: 'passed', merged: 'delivered' }

/** Time in the current state; "live" while the row changed under a minute ago. */
export function rowAge(row: BoardRow, now: number): string {
  if (row.changedAt !== undefined && now - row.changedAt < 60_000) return 'live'
  const ms = Math.max(0, now - row.since)
  if (ms < 60_000) return 'now'
  if (ms < 3_600_000) return `${Math.floor(ms / 60_000)}m`
  if (ms < 86_400_000) return `${Math.floor(ms / 3_600_000)}h`
  return `${Math.floor(ms / 86_400_000)}d`
}

/** Rows whose `changedAt` moved forward since the previous version: they flash once. */
export function changedRows(previous: Map<string, number | undefined> | undefined, rows: BoardRow[]): Set<string> {
  const out = new Set<string>()
  if (!previous) return out
  for (const r of rows) { const was = previous.get(r.id); if (r.changedAt !== undefined && was !== undefined && r.changedAt > was) out.add(r.id) }
  return out
}

export const initials = (name: string): string => name.split(/[\s—·]+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('') || '?'

/** Everything a row's tooltip says: the id, the state in words, the round, who it waits on, the FAIL lines, the stall. */
export function rowTooltip(row: BoardRow): string {
  const wait: Record<NonNullable<BoardRow['waitingOn']>, string> = { owner: 'waits on the owner', reviewer: 'waits on the reviewer', integrator: 'waits on the integrator', human: 'waits on you', gate: 'gate running' }
  const lines = [`${row.id} — ${rowLabel(row)}${row.round > 1 ? ` (round ${row.round} of ${row.maxRounds})` : ''}${row.waitingOn ? ` · ${wait[row.waitingOn]}` : ''}`]
  if (row.suggestedTier !== undefined) lines.push(`T${row.tier ?? 1}${row.tierOverride ? ' (lead override)' : ''} · suggested T${row.suggestedTier} from diff paths`)
  if (row.stalled) lines.push(`stalled: ${row.stalled}`)
  if (row.required.length) lines.push(...row.required.map(l => `required: ${l}`))
  return lines.join('\n')
}
