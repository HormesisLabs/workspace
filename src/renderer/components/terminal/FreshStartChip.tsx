import { useEffect, useSyncExternalStore } from 'react'
import type { FreshStartRow } from '../../../shared/context-caps'
import { CloseIcon } from '../shared/Icons'
import './FreshStartChip.css'

/**
 * 725: "Fresh start suggested" on the pane itself, where the founder looks: why (what each reply re-reads), one click
 * for the whole hand-off, and this agent's own "do it by itself" choice. One poll serves every pane.
 */
export const FRESH_START_POLL_MS = 5_000
let rows: FreshStartRow[] = []
let signature = ''
let timer: ReturnType<typeof setInterval> | null = null
const listeners = new Set<() => void>()

async function load(): Promise<void> {
  const next = await window.workspace?.contextCaps?.freshStarts?.().catch(() => undefined)
  if (!next) return
  const key = JSON.stringify(next)
  if (key === signature) return
  signature = key; rows = next
  for (const l of listeners) l()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  if (!timer) { timer = setInterval(() => void load(), FRESH_START_POLL_MS); void load() }
  return () => {
    listeners.delete(listener)
    if (!listeners.size && timer) { clearInterval(timer); timer = null }
  }
}

/** N4 (359, founder: "this suggestion should be closable"): a suggestion has a ×. It hides the band and its Needs-you line for
 *  this conversation until a cost grows a step (main: `FreshStartHost.close`, `freshStartReopens`). A start on its way has none. */
export function FreshStartChipView({ row, onStart, onAuto, onClose }: { row: FreshStartRow; onStart(): void; onAuto(on: boolean): void; onClose?(): void }) {
  const canStart = row.phase === 'suggested' || row.phase === 'failed' || row.phase === 'unconfirmed'
  return (
    <div className="fresh-chip" data-phase={row.phase} data-testid="fresh-start-chip" title={`${row.why}. The agent writes a hand-off note, then continues in a new conversation in this pane; the old one is kept.`}>
      <span className="fresh-chip-text" role="status">{row.chip}</span>
      {canStart && <button type="button" className="fresh-chip-go" onClick={onStart}>{row.phase === 'unconfirmed' ? 'Retry' : 'Fresh start'}</button>}
      <button type="button" className="fresh-chip-auto" aria-pressed={row.auto} onClick={() => onAuto(!row.auto)} title="Fresh-start this agent by itself, at a boundary">Auto {row.auto ? 'on' : 'off'}</button>
      {row.phase === 'suggested' && onClose && <button type="button" className="fresh-chip-close" aria-label={`Close the fresh start suggestion for ${row.name}`} title="Close: not suggested again in this conversation until its cost grows another step" onClick={onClose}><CloseIcon size="xs" aria-hidden /></button>}
    </div>
  )
}

export function FreshStartChip({ paneId }: { paneId?: string }) {
  const all = useSyncExternalStore(subscribe, () => rows)
  const row = all.find((r) => r.paneId === paneId)
  useEffect(() => { if (paneId) void load() }, [paneId])
  if (!row) return null
  const api = window.workspace.contextCaps!
  return <FreshStartChipView row={row} onStart={() => void api.freshStart(row.paneId).then(load)} onAuto={(on) => void api.freshStartAuto(row.paneId, on).then(load)} onClose={() => void api.freshStartClose(row.paneId, row.conversationId ?? null).then(load)} />
}
