import { ResizableSidebarSection } from '../components/sidebar/ResizableSidebarSection'
import { NotificationMode } from './HomeNotificationMode'
import { openDecisions, openJudgeCard } from '../components/judge/JudgeHost'
import { WorkPanel } from '../components/workpanel/WorkPanel'
import { readWorkSort, type WorkSort } from '../components/workpanel/work-panel-model'
import type { NeedsYouAction } from '../components/workpanel/NeedsYouRow'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { applyWorkCloses, applyWorkReports, readWorkCloses, reportCloses, serializeWorkCloses, WORK_CLOSES_KEY, WORK_GROUPS, type WorkClose, type WorkGroup, type WorkLastMessage, type WorkRow } from './home-work-model'
import { useHome, paneDisplayName, dockBesideMap } from '../lib/open-home'
import { requestTerminalFocus } from '../lib/terminal-focus'
import { focusInboxChip } from '../stores/inboxStore'
import { useTerminalStore, type TerminalTab } from '../stores/terminalStore'
import { isAgentKind, leaves } from '../utils/splitTree'
import { stageComponent } from '../components/surfaces/ComponentStage'
import { openAskerFor, paneInSnapshot } from './home/open-asker'
import { toast } from '../lib/toast'
import { declineSecret, enterSecret } from '../lib/secret-ask'
import { itemClears } from './home/human-actions'
import { runItemClear } from './home/run-item-clear'
import { MONITOR_INCIDENT_LABEL } from '../../shared/monitor-incident'
export const WORK_RAIL_KEY = 'hw.home.work-rail.v1'
export interface WorkRailPreferences { version: 1; width: number; collapsed: boolean; drawerOpen: boolean; closedGroups: WorkGroup[]; sort: WorkSort }
export function readWorkRail(raw: string | null): WorkRailPreferences {
  const defaults: WorkRailPreferences = { version: 1, width: 288, collapsed: false, drawerOpen: false, closedGroups: ['Done today'], sort: 'newest' }
  try {
    if (!raw || raw.length > 4096) return defaults
    const data = JSON.parse(raw)
    if (data?.version !== 1) return defaults
    return { version: 1, width: Number.isFinite(data.width) ? Math.min(440, Math.max(224, data.width)) : defaults.width,
      collapsed: typeof data.collapsed === 'boolean' ? data.collapsed : false, drawerOpen: data.drawerOpen === true,
      closedGroups: Array.isArray(data.closedGroups) ? WORK_GROUPS.filter(g => data.closedGroups.includes(g)) : defaults.closedGroups, sort: readWorkSort(data.sort) }
  } catch { return defaults }
}
export function useWorkRailPreferences() {
  const [value, setValue] = useState(() => { try { return readWorkRail(localStorage.getItem(WORK_RAIL_KEY)) } catch { return readWorkRail(null) } })
  const current = useRef(value); current.current = value
  const update = (patch: Partial<WorkRailPreferences>, persist = true) => {
    const next = readWorkRail(JSON.stringify({ ...current.current, ...patch })); current.current = next; setValue(next)
    if (persist) try { localStorage.setItem(WORK_RAIL_KEY, JSON.stringify(next)) } catch { /* retain session preference */ }
  }
  return { value, update }
}
type LastMessageApi = (sessionId: string) => Promise<(WorkLastMessage & { found?: boolean }) | null | undefined>
/**
 * Recipient last messages for open handoffs, polled like obligations. Reads
 * `window.workspace.agentLastMessage` (the IPC twin of GET /api/agents/last-message)
 * when the host provides it; without it handoffs still close on reply or graph finish.
 */
export function useWorkReports(rows: WorkRow[], pollMs = 5000): Record<string, WorkLastMessage> {
  const [reports, setReports] = useState<Record<string, WorkLastMessage>>({})
  const targets = [...new Map(rows.filter(r => r.source === 'delivery' && r.group !== 'Done today' && r.glyph !== 'pending' && r.owner?.paneId && r.owner.sessionId)
    .map(r => [r.owner!.paneId!, r.owner!.sessionId])).entries()].sort()
  const key = JSON.stringify(targets)
  useEffect(() => {
    const read = (window.workspace as unknown as { agentLastMessage?: LastMessageApi } | undefined)?.agentLastMessage
    if (typeof read !== 'function' || !targets.length) return
    let disposed = false, timer: ReturnType<typeof setTimeout>
    const poll = async () => {
      const results = await Promise.all(targets.map(async ([paneId, sessionId]) => {
        try { const m = await read(sessionId); return m && m.found !== false ? [paneId, { text: m.text ?? null, timestamp: m.timestamp ?? null, turnEnded: m.turnEnded ?? null, turnStartedAt: m.turnStartedAt ?? null }] as const : undefined } catch { return undefined }
      }))
      if (disposed) return
      const next = Object.fromEntries(results.filter(Boolean) as Array<readonly [string, WorkLastMessage]>)
      setReports(prev => JSON.stringify(prev) === JSON.stringify(next) ? prev : next)
      timer = setTimeout(poll, pollMs)
    }
    void poll()
    return () => { disposed = true; clearTimeout(timer) }
  }, [key, pollMs])
  return reports
}
/** DELIVERED / NOT DELIVERED closes, recorded in localStorage the first time a
 *  report shows them: last messages move on with the next turn and are gone after
 *  a restart, the close must not. The first recorded close for a receipt wins. */
export function useWorkCloses(now: number): [Record<string, WorkClose>, (next: Record<string, WorkClose>) => void] {
  const [closes, setCloses] = useState(() => { try { return readWorkCloses(localStorage.getItem(WORK_CLOSES_KEY), now) } catch { return {} } })
  const current = useRef(closes); current.current = closes
  const record = (next: Record<string, WorkClose>) => {
    if (Object.keys(next).every(id => current.current[id])) return
    let stored: Record<string, WorkClose> = {}
    try { stored = readWorkCloses(localStorage.getItem(WORK_CLOSES_KEY), now) } catch { /* session only */ }
    const merged = readWorkCloses(serializeWorkCloses({ ...next, ...stored, ...current.current }), now)
    try { localStorage.setItem(WORK_CLOSES_KEY, serializeWorkCloses(merged)) } catch { /* retain session closes */ }
    current.current = merged; setCloses(merged)
  }
  return [closes, record]
}
/** Double-click: open the row's agent pane — the same path Home's agent tiles use. */
export async function openWorkPane(row: WorkRow): Promise<void> {
  // 433: a secret request is answered in the masked dialog, never in the asker's pane.
  if (row.secret) return enterSecret(row.secret)
  // A Look-at row lands on its component, not on the agent that opened it.
  let paneId = row.component?.paneId ?? row.owner?.paneId
  if (!paneId) return
  const snapshot = await window.workspace.tabs.snapshot()
  const found = paneInSnapshot(snapshot.tabs as Record<string, TerminalTab>, paneId)
  let tab = found?.tab
  // 375: the agent is asleep or its pane was closed (a graph run's cleanup, a prune): wake or resume it, else say why.
  if (!found || found.archived && !row.component?.paneId) {
    if (row.component?.paneId) { toast({ severity: 'warn', title: 'This view was closed', detail: row.task, ttlMs: 8000 }); return }
    const landed = await openAskerFor(row, paneId)
    if (!landed) return
    tab = landed.tab; paneId = landed.paneId
  }
  if (!tab) return
  useHome.getState().hide()
  await window.workspace.tabs.setActivePane(tab.id, paneId)
  await useTerminalStore.getState().setActiveTab(tab.domainId, tab.id)
  window.dispatchEvent(new CustomEvent('workspace-navigate', { detail: { domainId: tab.domainId, tabId: tab.id } }))
  // WS-027 r8 #3: a parked message's row lands on its chip, not just the pane.
  if (row.inboxSessionId) setTimeout(() => focusInboxChip(row.inboxSessionId!), 50)
}
/**
 * 221 B: Open from Home keeps the founder ON THE MAP. The agent's terminal opens
 * in Home's dock beside it (the map's own terminal surface) and the keyboard lands
 * in the terminal so the prompt can be answered at once. ⌘Esc (or ×) closes the dock
 * and hands the keyboard back to the map. 359 N1: outside Home too (Home opens first); only a Look-at component or a
 * pane that is not an agent still goes to its tab.
 *
 * 283 (founder, 1 Oct): the card is SELECTED IN PLACE (the inspection request the map's
 * selection follows): no camera move and no focus spotlight dimming the rest of the map.
 * Moving the camera is for explicit navigation (Show on map, Find, Fit, ⇧2, the frame API).
 */
export async function openWorkPaneInMap(row: WorkRow): Promise<void> {
  // 433: a secret request is answered in the masked dialog, never in the asker's pane.
  if (row.secret) return enterSecret(row.secret)
  // 222b: a Look-at row opens its component on the map's stage (large, Esc back to the map).
  if (row.component && stageComponent(row.component)) return
  let paneId = row.owner?.paneId
  if (!paneId) return
  // 359 N1: outside Home too, an agent opens beside the map (Home shown first; Back returns to the tab view). A Look-at
  // row's component, or a pane that is not an agent, still goes to its tab.
  const homeOpen = useHome.getState().open
  if (!homeOpen && row.component) return openWorkPane(row)
  const snapshot = await window.workspace.tabs.snapshot()
  const found = paneInSnapshot(snapshot.tabs as Record<string, TerminalTab>, paneId)
  if (!homeOpen && found && !isAgentKind(leaves(found.tab.tree).find(l => l.id === paneId)?.paneKind)) return openWorkPane(row)
  let tab = found?.tab
  // 375: asleep or closed: wake or resume it (or open its transcript and name who answers), never a silent no-op.
  if (!found || found.archived) {
    const landed = await openAskerFor(row, paneId)
    if (!landed) return
    tab = landed.tab; paneId = landed.paneId
  }
  if (!tab) return
  dockBesideMap({ tabId: tab.id, paneId, title: paneDisplayName(tab, paneId) }, { reveal: true, undoable: !homeOpen })
  requestTerminalFocus(paneId)
  if (row.inboxSessionId) setTimeout(() => focusInboxChip(row.inboxSessionId!), 50)
}
/** 213 B: the human closes a hand-off on its sender's behalf. It becomes Done today on the next ledger read. */
function MarkDone({receiptId}:{receiptId:string}) {
  const [state,setState]=useState<'idle'|'busy'|'done'|string>('idle')
  const api=(window.workspace as typeof window.workspace & {markInteractionDone?:(id:string)=>Promise<{ok:boolean;error?:string}>}).markInteractionDone
  if(typeof api!=='function')return null
  if(state==='done')return <span className="home-work-note" role="status">Marked done</span>
  return <><button disabled={state==='busy'} title="This hand-off is finished: list it as Done today" onClick={()=>{setState('busy');void api(receiptId).then(r=>setState(r.ok?'done':r.error??'Could not mark done'),()=>setState('Could not mark done'))}}>Mark done</button>{state!=='idle'&&state!=='busy'&&<span className="home-work-note" role="alert">{state}</span>}</>
}
function WorkDetails({row,onMessages,onActivity}:{row:WorkRow;onMessages:(row:WorkRow)=>void;onActivity:(row:WorkRow)=>void}) {
  const [open,setOpen]=useState(false)
  if(row.judgeCardId)return null
  if(row.source==='activity')return <div className="home-work-details"><button onClick={()=>onActivity(row)}>Expand details</button></div>
  if(row.receiptId)return <div className="home-work-details"><button onClick={()=>onMessages(row)}>View messages</button>{row.source==='delivery'&&row.group!=='Done today'&&<MarkDone receiptId={row.receiptId}/>}</div>
  return <div className="home-work-details"><button aria-expanded={open} onClick={()=>setOpen(!open)}>{open?'Collapse details':'Expand details'}</button>{open&&<div><p>{row.state}</p>{row.reason&&<p>{row.reason}</p>}<pre>{row.details||row.task}</pre>{row.owner?.paneId&&<NotificationMode agentKey={`pane:${row.owner.paneId}`}/>}</div>}</div>
}
/** Judge cards with an Approve in flight or already sent from a Work row: a
 *  second click must not send a second decide, nor open the viewer on a card
 *  that is no longer pending. Module state: the row can re-mount while the
 *  card's notification takes a moment to resolve. */
const judgeApprovals = new Map<string, 'pending' | 'done'>()
export function __resetJudgeApprovalsForTest(): void { judgeApprovals.clear() }
/** A judge card's Approve from the Work row: the same call the viewer makes.
 *  Anything the card refuses (no approve choice, already decided) opens the viewer. */
export async function approveJudgeCard(cardId: string): Promise<'sent' | 'refused' | 'skipped'> {
  if (judgeApprovals.has(cardId)) return 'skipped'
  judgeApprovals.set(cardId, 'pending')
  try {
    const r = await window.workspace.judge.decide({ id: cardId, choice: 'approve' })
    if (r.ok) { judgeApprovals.set(cardId, 'done'); return 'sent' }
  } catch { /* fall through to the viewer */ }
  judgeApprovals.delete(cardId)
  openJudgeCard(cardId)
  return 'refused'
}
export function HomeWorkRail({ embedded = false, rows: inputRows, now, preferences, update, narrow, selectedPaneId, selectedRunId, selectedTaskRowIds, onSelect, onOpen = row => void openWorkPaneInMap(row).catch(() => {}), onShow, canShow, unconfirmedRequests = 0, unavailable, onHistory, scopeLabel, scopePaneId, onClearScope, onMessages, onActivity, onNeedsYou, board }: {
  embedded?: boolean; rows: WorkRow[]; now: number; preferences: WorkRailPreferences; update: (patch: Partial<WorkRailPreferences>, persist?: boolean) => void
  narrow: boolean; selectedPaneId?: string; selectedRunId?: string; selectedTaskRowIds?: readonly string[]; onSelect: (row: WorkRow) => void; onShow: (row: WorkRow) => void
  /** Double-click or Open: open the agent pane (or the judge viewer). Defaults to Home's dock, on the map (221 B). */
  onOpen?: (row: WorkRow) => void
  /** Needs-you primary action. Defaults: approve the judge card, else open the pane at its prompt. */
  onNeedsYou?: (row: WorkRow, action: NeedsYouAction) => void
  scopeLabel?: string; scopePaneId?: string; onClearScope?: () => void; onMessages: (row:WorkRow)=>void; onActivity: (row:WorkRow)=>void; canShow: (row: WorkRow) => boolean; unconfirmedRequests?: number; unavailable?: string; onHistory: () => void
  /** A lead's status board for the scope (opens its surface). */
  board?: { paneId: string; leadName: string; unseen: number; onOpen: () => void }
}) {
  const [closes, record] = useWorkCloses(now)
  const [busyRows, setBusyRows] = useState<ReadonlySet<string>>(new Set())
  const [rowErrors, setRowErrors] = useState<ReadonlyMap<string, string>>(new Map())
  // Recorded closes first, so a closed handoff is never polled or reopened.
  const reports = useWorkReports(applyWorkCloses(inputRows, closes, now))
  const fresh = reportCloses(applyWorkCloses(inputRows, closes, now), reports)
  useEffect(() => { if (Object.keys(fresh).length) record(fresh) }, [JSON.stringify(fresh)])
  const rows = useMemo(() => applyWorkReports(inputRows, reports, now, closes), [inputRows, reports, now, closes])
  const drag = useRef<{ x: number; width: number; pointer: number } | undefined>(undefined)
  const open = narrow ? preferences.drawerOpen : !preferences.collapsed
  const toggleOpen = () => update(narrow ? { drawerOpen: !open } : { collapsed: open })
  useEffect(()=>{
    const cancel=(e:KeyboardEvent)=>{if(e.key==='Escape'&&drag.current){update({width:drag.current.width},false);drag.current=undefined}}
    window.addEventListener('keydown',cancel);return()=>window.removeEventListener('keydown',cancel)
  },[update])
  // A judge card opens where the decision is made: its viewer, not the pane.
  // 433: a secret request opens the masked dialog, whatever `onOpen` the host passed.
  const openRow = (row: WorkRow) => row.secret ? enterSecret(row.secret) : row.judgeCardId ? openDecisions({ cardId: row.judgeCardId }) : onOpen(row)
  const needsYou = onNeedsYou ?? ((row: WorkRow, action: NeedsYouAction) => {
    // 478: the asking agent, not the card's dialog; the item stays in Needs you.
    if (action === 'go-to-agent') return onOpen({ ...row, secret: undefined, judgeCardId: undefined, component: undefined })
    if (row.secret) return action === 'decline-secret' ? declineSecret(row.secret) : enterSecret(row.secret)
    if (action === 'approve' && row.judgeCardId && row.judgeApprovable) {
      if (busyRows.has(row.id)) return
      setBusyRows(prev => new Set(prev).add(row.id))
      void approveJudgeCard(row.judgeCardId).then(result => { if (result === 'refused') setBusyRows(prev => { const next = new Set(prev); next.delete(row.id); return next }) })
    } else if (action === 'not-ask' && row.notAsk) {
      // 341 (5): main learns (agent × kind) and closes the item; the row leaves with it.
      if (busyRows.has(row.id)) return
      setBusyRows(prev => new Set(prev).add(row.id))
      void window.workspace?.toastAction?.({ toastId: row.notAsk.toastId, action: row.notAsk.action })?.catch?.(() => undefined)
    } else if (action === 'mark-answered' && row.markAnswered) {
      // 375 r5: main closes that one item and journals that the founder did; the row leaves with it. A failed call
      // frees the button again and says so (the item stays).
      if (busyRows.has(row.id)) return
      setBusyRows(prev => new Set(prev).add(row.id))
      const failed = (err?: unknown) => {
        setBusyRows(prev => { const next = new Set(prev); next.delete(row.id); return next })
        toast({ severity: 'warn', title: 'Not marked answered', detail: `The item is still open${err instanceof Error ? `: ${err.message}` : ''}. Try again.`, ttlMs: 8000 })
      }
      const call = window.workspace?.toastAction?.({ toastId: row.markAnswered.toastId, action: row.markAnswered.action })
      if (!call) failed(); else void Promise.resolve(call).catch(failed)
    } else if (action.startsWith('limit-recovery:') || action.startsWith('fresh-start:') || action.startsWith('terms-accept:') || action === 'monitor-pause' || action === 'monitor-snooze' || action === 'monitor-dismiss' || action === 'dismiss') {
      // 438: main pauses / snoozes / dismisses and takes the item away; the row leaves with it. r2: main answers when it
      // is really done; anything else (refused, thrown, no answer) frees the buttons again and says why on the row.
      const verb = action === 'dismiss' ? 'Dismiss' : MONITOR_INCIDENT_LABEL[action.slice('monitor-'.length) as 'pause' | 'snooze' | 'dismiss']
      const target = action.startsWith('limit-recovery:') ? itemClears(row)[Number(action.slice('limit-recovery:'.length))]
        : action.startsWith('fresh-start:') ? itemClears(row)[Number(action.slice('fresh-start:'.length))]
        : action.startsWith('terms-accept:') ? itemClears(row)[Number(action.slice('terms-accept:'.length))]
        // N1: the row's own Dismiss or Discard (one clearing act, by what it does, not by its word).
        : action === 'dismiss' ? itemClears(row).find(c => c.doing === 'dismiss' || c.doing === 'discard') : itemClears(row).find(c => c.label === verb)
      if (!target || busyRows.has(row.id)) return
      setBusyRows(prev => new Set(prev).add(row.id))
      setRowErrors(prev => { if (!prev.has(row.id)) return prev; const next = new Map(prev); next.delete(row.id); return next })
      void runItemClear(target).then(r => {
        // 725: the grouped fresh-start item stays (updated in place) after one agent's button: its others are pressable again.
        if (r.ok) { if (action.startsWith('fresh-start:')) setBusyRows(prev => { const next = new Set(prev); next.delete(row.id); return next }); return }
        setBusyRows(prev => { const next = new Set(prev); next.delete(row.id); return next })
        setRowErrors(prev => new Map(prev).set(row.id, r.error))
      })
    } else openRow(row)
  })
  // 631: one renderDetails for the rail's life, its buttons calling the latest handlers, so a Work row whose data did not
  // change is not redrawn (WorkPanel's row memo compares it by identity).
  const details = useRef({ onMessages, onActivity }); details.current = { onMessages, onActivity }
  const renderDetails = useCallback((row: WorkRow) => <WorkDetails row={row} onMessages={r => details.current.onMessages(r)} onActivity={r => details.current.onActivity(r)}/>, [])
  const panel = <WorkPanel rows={rows} now={now} open={open} onToggleOpen={toggleOpen} closedGroups={preferences.closedGroups}
    onToggleGroup={group=>update({closedGroups:preferences.closedGroups.includes(group)?preferences.closedGroups.filter(g=>g!==group):[...preferences.closedGroups,group]})}
    sort={preferences.sort} onSort={sort=>update({sort})} selectedPaneId={selectedPaneId} selectedRunId={selectedRunId} selectedTaskRowIds={selectedTaskRowIds}
    onSelect={onSelect} onOpen={openRow} onShow={onShow} canShow={canShow} onNeedsYou={needsYou} busyRows={busyRows} rowErrors={rowErrors}
    renderDetails={renderDetails}
    scopeLabel={scopeLabel} scopePaneId={scopePaneId} onClearScope={onClearScope} unavailable={unavailable} unconfirmedRequests={unconfirmedRequests} onHistory={onHistory}
    hostProps={{ 'data-embedded': embedded, 'data-narrow': narrow }} onEscape={()=>{ if(narrow) update({drawerOpen:false}) }} board={board}>
    {!narrow&&!embedded&&<div className="home-work-resize" role="separator" tabIndex={0} aria-label="Resize Work rail" aria-orientation="vertical" aria-valuemin={224} aria-valuemax={440} aria-valuenow={Math.round(preferences.width)} onPointerDown={e=>{if(e.button!==0)return;e.preventDefault();e.currentTarget.setPointerCapture(e.pointerId);drag.current={x:e.clientX,width:preferences.width,pointer:e.pointerId}}} onPointerMove={e=>{const d=drag.current;if(d&&d.pointer===e.pointerId)update({width:d.width+e.clientX-d.x},false)}} onPointerUp={e=>{if(!drag.current||drag.current.pointer!==e.pointerId)return;drag.current=undefined;update({});if(e.currentTarget.hasPointerCapture(e.pointerId))e.currentTarget.releasePointerCapture(e.pointerId)}} onPointerCancel={()=>{if(drag.current)update({width:drag.current.width},false);drag.current=undefined}} onKeyDown={e=>{if(e.key==='ArrowLeft'||e.key==='ArrowRight'){e.preventDefault();e.stopPropagation();update({width:preferences.width+(e.key==='ArrowRight'?16:-16)})}}}/>}
  </WorkPanel>
  return embedded ? <ResizableSidebarSection label="Work" collapsed={!open} onCollapsedChange={v => { if (v === open) toggleOpen() }} defaultHeight="28vh">{panel}</ResizableSidebarSection> : panel
}
