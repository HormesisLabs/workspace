import { useEffect, useMemo, useRef, useState } from 'react'
import type { BoardRow, BoardTrainStage, LaneState, StatusBoardData } from '../../../shared/lanes'
import { useAgentPaneRows } from '../../stores/agentPaneStates'
import { HomeIcon } from '../icons/HomeIcon'
import { ProviderMark } from '../shared/ProviderMark'
import { useProviderOf } from '../../lib/provider-of'
import type { HomeIconId } from '../icons/home-icons'
import { BOARD_GLYPH_ICON, boardGroups, changedRows, headerLine, initials, rowAge, rowGlyph, rowLabel, rowProgress, rowTone, rowTooltip, TRAIN_ICON, TRAIN_LABEL, trainOrder } from './board-model'

/**
 * The lead's status board v2 (lanes Addendum 2; VIEWER-CONTRACT.md): the `status` viewer for `data.kind === 'lane-board'`.
 * One line for the human (`Installable 157 · next build 10:00 · 0 need you`) with the release-train strip; rows grouped
 * by release, each a glyph + short label, owner → reviewer, a thin progress bar, the age ("live" while fresh); stalled
 * rows amber; a change flashes the row once. Fixed columns (Item 1fr · State 96 · Icon 28 · Owner 140), never a
 * horizontal scroll; rows render after fonts load so the first open never jumps. A click opens the lane's files, never
 * the agent. Boards published before v2 render the same way from derived glyphs.
 */
export const LANE_STATE_ICON: Record<LaneState, HomeIconId> = {
  assigned: 'pending', working: 'running', delivered: 'awaiting-verify', reviewing: 'awaiting-verify', passed: 'passed',
  failed: 'failed', staged: 'passed', shipped: 'passed', escalated: 'held', dropped: 'pending',
}
export const LANE_STATE_LABEL: Record<LaneState, string> = {
  assigned: 'assigned', working: 'working', delivered: 'delivered, gate running', reviewing: 'in review', passed: 'passed',
  failed: 'failed, owner fixing', staged: 'staged', shipped: 'shipped', escalated: 'escalated to you', dropped: 'dropped',
}
export const boardAge = (at: number, now: number): string => rowAge({ since: at } as BoardRow, now)

const hhmm = (at: number) => { const d = new Date(at); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` }
const openPreview = (path: string) => window.dispatchEvent(new CustomEvent('workspace-open-preview', { detail: { path } }))

/** Rows only after the fonts are in, so the grid never re-measures on first paint (Addendum 2 §1). */
function useFontsReady(): boolean {
  const [ready, setReady] = useState(() => typeof document === 'undefined' || !('fonts' in document) || (document.fonts as FontFaceSet).status === 'loaded')
  useEffect(() => {
    if (ready) return
    let done = false
    const go = () => { if (!done) { done = true; setReady(true) } }
    ;(document.fonts as FontFaceSet).ready.then(go, go)
    const t = window.setTimeout(go, 300)
    return () => window.clearTimeout(t)
  }, [ready])
  return ready
}

export function StatusBoard({ data, now = Date.now() }: { data: StatusBoardData; now?: number }) {
  const fontsReady = useFontsReady()
  const panes = useAgentPaneRows()
  const nameOf = (who: { paneId: string; name: string }) => panes.find(p => p.paneId === who.paneId)?.title || who.name
  const providerOf = useProviderOf()
  // 196: every named party wears its provider mark, from its pane.
  const mark = (who?: { paneId: string } | null) => { const p = who ? providerOf(who.paneId) : null; return p ? <ProviderMark provider={p} className="pm-gap" /> : null }
  const groups = useMemo(() => boardGroups(data), [data])
  const rowsById = useMemo(() => new Map(data.rows.map(r => [r.id, r])), [data.rows])
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set(groups.filter(g => g.collapsed).map(g => String(g.release))))
  // Flash: rows whose changedAt moved forward since the last version of this surface.
  const seen = useRef<Map<string, number | undefined> | undefined>(undefined)
  const [flash, setFlash] = useState<Set<string>>(new Set())
  useEffect(() => {
    const changed = changedRows(seen.current, data.rows)
    seen.current = new Map(data.rows.map(r => [r.id, r.changedAt]))
    if (!changed.size) return
    setFlash(changed)
    const t = window.setTimeout(() => setFlash(new Set()), 1400)
    return () => window.clearTimeout(t)
  }, [data.updatedAt, data.rows])

  const toggle = (key: string) => setCollapsed(s => { const n = new Set(s); if (n.has(key)) n.delete(key); else n.add(key); return n })
  const files = (r: BoardRow) => [['patch', r.patch], ['report', r.report], ['review', r.review]].filter((x): x is [string, string] => !!x[1])
  const open = (r: BoardRow) => { const f = files(r); if (f.length) openPreview(f[f.length - 1][1]) }

  return (
    <div className="lane-board" data-lanes={data.rows.length} data-v2={data.header ? '' : undefined} data-fonts={fontsReady ? 'ready' : 'loading'}>
      <header className="lane-board-line" aria-label="Release status">
        <span className="lane-board-title"><HomeIcon id="lead" size={12} label="lead" />{mark(data.lead)}{data.lead?.name ?? 'Lead'}</span>
        <span className="lane-board-summary" data-need={data.header?.needYou ?? data.decisions.length}>{headerLine(data, hhmm)}</span>
        <time className="lane-board-stamp" dateTime={new Date(data.updatedAt).toISOString()} title={`updated ${new Date(data.updatedAt).toLocaleString()}`}>{boardAge(data.updatedAt, now)}</time>
      </header>
      {data.header && <TrainStrip train={data.header.train} release={data.header.release} />}
      {data.decisions.length > 0 && (
        <section className="lane-board-decisions" aria-label="Decisions for you">
          <ul>{data.decisions.map((d) => <li key={`${d.laneId}:${d.kind}`} data-kind={d.kind}><HomeIcon id={d.kind === 'escalated' ? 'held' : d.kind === 'judge' ? 'waits-human' : 'unconfirmed'} size={12} label={d.kind} /><span title={d.text}>{d.text}</span><time title={new Date(d.since).toLocaleString()}>{boardAge(d.since, now)}</time></li>)}</ul>
        </section>
      )}
      {fontsReady && groups.map(g => {
        const key = String(g.release), rows = g.rowIds.map(id => rowsById.get(id)).filter((r): r is BoardRow => !!r), isCollapsed = collapsed.has(key)
        return (
          <section key={key} className="lane-board-group" data-release={g.release ?? 'none'} aria-label={g.release === null ? 'Unreleased' : `Release ${g.release}`}>
            <button type="button" className="lane-board-group-head" aria-expanded={!isCollapsed} onClick={() => toggle(key)}>
              <HomeIcon id={isCollapsed ? 'expand' : 'collapse'} size={12} />
              <strong>{g.release === null ? 'Unreleased' : g.release}</strong>
              <span className="lane-board-group-count" title={`${g.open} open of ${rows.length}`}><b>{g.open}</b> / {rows.length}</span>
            </button>
            {!isCollapsed && <div className="lane-board-rows" role="table" aria-label={g.release === null ? 'Unreleased lanes' : `Release ${g.release} lanes`}>
              <div className="lane-board-row lane-board-cols" role="row" aria-hidden><span>Item</span><span>State</span><span /><span>Owner → reviewer</span><span>Age</span></div>
              {rows.map(r => {
                const glyph = rowGlyph(r), tone = rowTone(r), progress = rowProgress(r), tip = rowTooltip(r), f = files(r)
                return (
                  <div key={r.id} role="row" className="lane-board-row" data-glyph={glyph} data-tone={tone} data-stalled={r.stalled ? '' : undefined} data-flash={flash.has(r.id) ? '' : undefined} data-judge={r.judge && r.judge !== 'none' ? r.judge : undefined}>
                    <button type="button" className="lane-board-item" title={tip} onClick={() => open(r)} disabled={!f.length} aria-label={`${r.title}: ${rowLabel(r)}${f.length ? ' — open the lane' : ''}`}>
                      <span className="lane-board-item-title">{r.title}</span>
                      <span className="lane-board-progress" aria-hidden><i style={{ width: `${(progress.step / progress.of) * 100}%` }} /></span>
                    </button>
                    <span className="lane-board-state" title={tip}><HomeIcon id={BOARD_GLYPH_ICON[glyph]} size={12} tone={tone === 'bad' ? 'err' : tone === 'warn' ? 'warn' : tone === 'done' ? 'ok' : undefined} /><span>{rowLabel(r)} · T{r.tier ?? 1}</span></span>
                    <span className="lane-board-icon">{r.stalled ? <HomeIcon id="unconfirmed" size={12} label={`stalled: ${r.stalled}`} tone="warn" /> : r.gate === 'red' ? <HomeIcon id="failed" size={12} label="gate red" tone="err" /> : r.waitingOn === 'human' ? <HomeIcon id="waits-human" size={12} label="waits on you" tone="alert" /> : null}</span>
                    <span className="lane-board-who">
                      {mark(r.owner)}
                      <span className="lane-board-avatar" title={`owner: ${nameOf(r.owner)}`} data-waiting={r.waitingOn === 'owner' || undefined}>{initials(nameOf(r.owner))}</span>
                      <span aria-hidden>→</span>
                      {mark(r.reviewer)}
                      <span className="lane-board-avatar" title={`reviewer: ${nameOf(r.reviewer)}`} data-waiting={r.waitingOn === 'reviewer' || r.waitingOn === 'gate' || undefined}>{initials(nameOf(r.reviewer))}</span>
                      {f.length > 0 && <span className="lane-board-files">{f.map(([k, p]) => <button key={k} type="button" title={`Open ${k}: ${p}`} aria-label={`Open ${k}`} onClick={e => { e.stopPropagation(); openPreview(p) }}><HomeIcon id={k === 'review' ? 'awaiting-verify' : 'surface'} size={12} /></button>)}</span>}
                    </span>
                    <time className="lane-board-age" dateTime={new Date(r.since).toISOString()} title={`in this state since ${new Date(r.since).toLocaleString()}`} data-live={rowAge(r, now) === 'live' || undefined}>{rowAge(r, now)}</time>
                  </div>
                )
              })}
            </div>}
          </section>
        )
      })}
      {data.rows.length === 0 && <p className="judge-muted">No lanes yet.</p>}
      {data.note && <p className="lane-board-note" title={data.note} aria-label="Lead's note"><HomeIcon id="lead" size={12} />{data.note}</p>}
    </div>
  )
}

/** The release-train mimic: lanes → review → staged → gate → DMG, each with its count and state. Unknown is drawn, not invented.
 *  435 S6: a project board of branch lanes draws the merge step instead: lanes → delivered → reviewed → merged. */
function TrainStrip({ train, release }: { train: BoardTrainStage[]; release: number | null }) {
  const byStage = new Map(train.map(s => [s.stage, s]))
  return (
    <ol className="lane-board-train" aria-label={`Release train${release !== null ? ` ${release}` : ''}`}>
      {trainOrder(train).map((stage, i) => {
        const s = byStage.get(stage) ?? { stage, count: null, state: 'unknown' as const }
        return <li key={stage} data-stage={stage} data-state={s.state} title={`${TRAIN_LABEL[stage]}: ${s.state}${s.count !== null ? ` · ${s.count}` : ''}`}>
          {i > 0 && <span className="lane-board-pipe" aria-hidden />}
          <span className="lane-board-stage"><HomeIcon id={TRAIN_ICON[stage]} size={12} />{s.count !== null && <b>{s.count}</b>}</span>
        </li>
      })}
    </ol>
  )
}
