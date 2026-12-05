import { useMemo, useState } from 'react'
import type { Surface, SurfaceContent as Content, ViewerDef } from '../../../shared/surfaces'
import { judgeFileUrl } from '../judge/judge-model'
import { openJudgeCard } from '../judge/JudgeHost'
import { MarkdownFile, MarkdownText, Pair, ZoomImage, useLocalText } from './Media'
import { SURFACE_IFRAME_SANDBOX } from '../../../shared/surface-html'
import { liveTiles, planSurfaceRender, renderMdTemplate, sortRows } from './surfaces-model'
import { isLaneBoard } from '../../../shared/lanes'
import { StatusBoard } from './StatusBoard'

/**
 * Renders one surface's content through its viewer: markdown inline, HTML in
 * a sandboxed iframe (no network, opaque origin), images and pairs through
 * the judge media pieces, tables with sort, live data as tiles, plugin
 * templates filled from `data`. A judge surface hands off to the judge viewer.
 */
export function SurfaceContent({ surface, viewer, content, version }: { surface: Surface; viewer?: ViewerDef; content?: Content; version?: number }) {
  const plan = useMemo(() => planSurfaceRender(surface, viewer, content, version), [surface, viewer, content, version])
  switch (plan.mode) {
    case 'judge':
      return <div className="surface-judge"><p>A taste decision for you.</p><button className="surface-btn surface-btn-accent" onClick={() => openJudgeCard(plan.cardId)}>Open the judge card</button></div>
    case 'md-template':
      return <MdTemplateSurface templatePath={plan.templatePath} data={plan.data} />
    case 'markdown-file':
      return <MarkdownFile path={plan.path} />
    case 'markdown-text':
      return <MarkdownText text={plan.text} />
    case 'frame':
      // Served by main from its own origin with its own CSP header — the
      // policy binds in the packaged app too (an srcdoc frame would inherit
      // the app's `script-src 'self'` and lose every script). Opaque origin.
      return <iframe className="surface-frame" title="Surface" sandbox={SURFACE_IFRAME_SANDBOX} src={plan.url} />
    case 'image':
      return <ZoomImage src={judgeFileUrl(plan.path)} label={plan.label} />
    case 'pair':
      return <Pair before={plan.before} after={plan.after} label={surface.title} />
    case 'table':
      return <TableSurface columns={plan.columns} rows={plan.rows} />
    case 'live':
      // A lead's generated status board (docs/PLAN-LANES.md addendum) has its own renderer.
      if (isLaneBoard(plan.data)) return <StatusBoard data={plan.data} />
      return <LiveSurface data={plan.data} />
    case 'file':
      return <div className="judge-file"><span>{plan.path.split('/').pop()}</span><button onClick={() => window.dispatchEvent(new CustomEvent('workspace-open-preview', { detail: { path: plan.path } }))}>Open in Preview</button></div>
    case 'empty':
      return <p className="judge-muted">This surface has no content yet.</p>
  }
}

function MdTemplateSurface({ templatePath, data }: { templatePath: string; data: unknown }) {
  const tpl = useLocalText(templatePath)
  if (tpl.error) return <p className="judge-error">Viewer template: {tpl.error}</p>
  if (tpl.text === null) return <p className="judge-muted">Loading viewer…</p>
  return <MarkdownText text={renderMdTemplate(tpl.text, data)} />
}

export function TableSurface({ columns, rows }: { columns: string[]; rows: unknown[][] }) {
  const [sort, setSort] = useState<{ col: number; dir: 'asc' | 'desc' } | null>(null)
  const sorted = useMemo(() => (sort ? sortRows(rows, sort.col, sort.dir) : rows), [rows, sort])
  return (
    <div className="surface-table-wrap">
      <table className="surface-table">
        <thead><tr>{columns.map((c, i) => <th key={i} aria-sort={sort?.col === i ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}><button onClick={() => setSort(sort?.col === i && sort.dir === 'asc' ? { col: i, dir: 'desc' } : { col: i, dir: 'asc' })}>{c}{sort?.col === i ? (sort.dir === 'asc' ? ' ↑' : ' ↓') : ''}</button></th>)}</tr></thead>
        <tbody>{sorted.map((r, ri) => <tr key={ri}>{columns.map((_c, ci) => <td key={ci}>{cell(r[ci])}</td>)}</tr>)}</tbody>
      </table>
      {rows.length === 0 && <p className="judge-muted">No rows</p>}
    </div>
  )
}

const cell = (v: unknown) => (v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v))

export function LiveSurface({ data }: { data: unknown }) {
  const { tiles, rest } = useMemo(() => liveTiles(data), [data])
  return (
    <div className="surface-live">
      {tiles.length > 0 && <div className="surface-tiles">{tiles.map((t) => <div key={t.key} className="surface-tile"><span>{t.key}</span><strong>{t.value}</strong></div>)}</div>}
      {rest && <pre className="surface-json">{rest}</pre>}
    </div>
  )
}
