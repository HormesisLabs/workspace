import { useEffect, useMemo, useRef, useState } from 'react'
import { AREA_TAG, STATE_LABEL, laneStep, type ThreadLink, type ThreadRecord, type ThreadState } from '../../../shared/pulse'
import { openSurfaces } from '../surfaces/SurfacesHost'
import type { AskGroup } from '../../../shared/pulse-asks'
import { approveLabel, type JudgeCard } from '../../../shared/judge'
import { usePulseThreads } from '../../stores/pulse'
import { useNotificationState } from '../../stores/notificationCenter'
import { useWorkObligations } from '../../stores/workObligations'
import { useLanes } from '../../stores/lanes'
import { useDomainStore } from '../../stores/domainStore'
import { useTerminalStore } from '../../stores/terminalStore'
import { leaves } from '../../../shared/splitTree'
import { usePendingJudgeCards } from '../judge/DecisionsPill'
import { openDecisions } from '../judge/JudgeHost'
import { workPromptsOf, workRows, type WorkRow } from '../../views/home-work-model'
import { laneWorkRows } from '../../views/home/lane-rows'
import { approveJudgeCard, openWorkPaneInMap } from '../../views/HomeWorkRail'
import { needsYouAction } from '../workpanel/NeedsYouRow'
import {
  agoWords, aliveWords, awayLine, boardModel, etaWords, lateWords, unthreadedAgents, pulseAskGroups, threadKey, waitingThreadKeys,
  type BoardRowModel, type PulseAsk, type PulseFilter, type PulseGroupBy,
} from './pulse-model'
import './pulse.css'

/**
 * Project Pulse (lane 360, tmp/next191/360-project-pulse/DESIGN.md + gallery.html): one project's threads at a glance,
 * with its Waiting-on-you list beside them. ONE component for the pop-out card, the tab and a phone-width pane: the
 * layout follows its own width through container queries (pulse.css), never the window's.
 */

const GROUP_KEY = 'hw.pulse.groupBy'
const SEEN_KEY = (projectId: string) => `hw.pulse.seen.${projectId}`
const SNOOZE_KEY = 'hw.pulse.snoozed'
const SNOOZE_MS = 2 * 3_600_000
const read = (k: string): string | null => { try { return localStorage.getItem(k) } catch { return null } }
const write = (k: string, v: string): void => { try { localStorage.setItem(k, v) } catch { /* private window: per-session only */ } }

function useNow(ms = 30_000): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), ms); return () => clearInterval(t) }, [ms])
  return now
}

const openPane = (paneId: string) => { void openWorkPaneInMap({ id: `pulse:${paneId}`, source: 'activity', task: '', group: 'Working', state: '', glyph: 'working', owner: { paneId, sessionId: '', title: '' } } as WorkRow).catch(() => {}) }

export function PulseBoard({ projectId, mode = 'card', onOpenTab }: { projectId: string; mode?: 'card' | 'tab'; onOpenTab?: () => void }) {
  const now = useNow()
  const threads = usePulseThreads(projectId)
  const notifications = useNotificationState()
  const judgeCards = usePendingJudgeCards()
  const { obligations } = useWorkObligations()
  const lanes = useLanes()
  const project = useDomainStore((s) => s.domains.find((d) => d.id === projectId))
  // The project's live agent panes (asleep ones excluded), for the "not in a thread" line; a stable string key keeps the
  // board from re-rendering on unrelated tab changes.
  const agentKey = useTerminalStore((st) => Object.values(st.tabs).filter((t) => t.domainId === projectId)
    .flatMap((t) => leaves(t.tree).filter((l) => (l.paneKind === 'claude' || l.paneKind === 'codex') && !l.archived).map((l) => `${l.id}\u0001${l.userTitle ?? l.agentIdentity?.name ?? l.title ?? 'Agent'}`)).join('\u0002'))
  const agents = useMemo(() => agentKey ? agentKey.split('\u0002').map((x) => { const [paneId, name] = x.split('\u0001'); return { paneId: paneId!, name: name! } }) : [], [agentKey])
  const [groupBy, setGroupBy] = useState<PulseGroupBy>(() => { const g = read(GROUP_KEY); return g === 'state' || g === 'owner' ? g : 'area' })
  const [filter, setFilter] = useState<PulseFilter>(null)
  const [openId, setOpenId] = useState<string | null>(null)
  const [showQuiet, setShowQuiet] = useState(false)
  const [asksOpen, setAsksOpen] = useState(false)
  const [toast, setToast] = useState<string | null>(null)
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set())
  const [snoozed, setSnoozed] = useState<Record<string, number>>(() => { try { return JSON.parse(read(SNOOZE_KEY) ?? '{}') as Record<string, number> } catch { return {} } })
  // "While you were away": the last time this project's Pulse was open, read once on mount, then stamped now.
  const [seenAt] = useState<number | null>(() => { const v = Number(read(SEEN_KEY(projectId))); return Number.isFinite(v) && v > 0 ? v : null })
  const [awayDismissed, setAwayDismissed] = useState(false)
  useEffect(() => { write(SEEN_KEY(projectId), String(Date.now())); return () => write(SEEN_KEY(projectId), String(Date.now())) }, [projectId])
  const toastTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const say = (text: string) => { setToast(text); clearTimeout(toastTimer.current); toastTimer.current = setTimeout(() => setToast(null), 5_000) }
  useEffect(() => () => clearTimeout(toastTimer.current), [])

  const prompts = useMemo(() => workPromptsOf(notifications), [notifications])
  const rows = useMemo(() => [...workRows({ runs: [], agents: [], receipts: [], obligations, prompts, judgeCards, now }).rows, ...laneWorkRows(lanes, now)], [obligations, prompts, judgeCards, lanes, now])
  const allGroups = useMemo(() => pulseAskGroups(rows, prompts, threads, projectId), [rows, prompts, threads, projectId])
  // 360 r2 (F4): a thread's truth comes from EVERY unresolved ask; snooze only hides the card from this list.
  const waiting = useMemo(() => waitingThreadKeys(allGroups), [allGroups])
  const asks = allGroups.filter((g) => !(snoozed[g.head.id] && snoozed[g.head.id]! > now))
  const model = useMemo(() => boardModel(threads, waiting, groupBy, filter, now), [threads, waiting, groupBy, filter, now])
  const away = awayDismissed ? null : awayLine(threads, waiting, seenAt, now)
  const cards = useMemo(() => new Map(judgeCards.map((c) => [c.id, c])), [judgeCards])
  const open = openId ? threads.find((t) => t.id === openId) ?? null : null
  const name = project?.name ?? 'Project'

  const act = async (key: string, fn: () => Promise<unknown>, done: string) => {
    if (busy.has(key)) return
    setBusy((b) => new Set(b).add(key))
    try { await fn(); say(done) } catch (err) { say(err instanceof Error ? err.message : 'That did not go through') }
    finally { setBusy((b) => { const n = new Set(b); n.delete(key); return n }) }
  }
  const snooze = (id: string) => {
    const next = { ...Object.fromEntries(Object.entries(snoozed).filter(([, until]) => until > now)), [id]: now + SNOOZE_MS }
    setSnoozed(next); write(SNOOZE_KEY, JSON.stringify(next)); say('Snoozed for 2 h')
  }
  const setGroup = (g: PulseGroupBy) => { setGroupBy(g); write(GROUP_KEY, g) }
  const chip = (f: Exclude<PulseFilter, null>, label: string, n: number, tone: string) =>
    <button type="button" className="pulse-chip" data-tone={tone} aria-pressed={filter === f} onClick={() => setFilter(filter === f ? null : f)}>{tone && <i className="pulse-chip-dot" aria-hidden />}{label} <b>{n}</b></button>

  return <div className="pulse" data-mode={mode} data-open={open ? '' : undefined}>
    <header className="pulse-head">
      <div className="pulse-title">
        <span className="pulse-proj" aria-hidden>{(project?.icon && project.icon.length <= 2 ? project.icon : name.slice(0, 2)).toUpperCase()}</span>
        <h2>{name} <span>· Pulse</span></h2>
        <span className="pulse-live">live · {new Date(now).toTimeString().slice(0, 5)} · digest 09:00 / 17:30</span>
        <span className="pulse-sp" />
        {onOpenTab && <button type="button" className="pulse-btn pulse-wide" onClick={onOpenTab}>Open as tab</button>}
      </div>
      <div className="pulse-sum" role="group" aria-label="Filter threads">
        {chip('waiting', 'Waiting on you', model.counts.waiting, 'accent')}
        {chip('stalled', 'Stalled', model.counts.stalled, 'alert')}
        {chip('blocked', 'Blocked', model.counts.blocked, 'warn')}
        {chip('working', 'Working', model.counts.working, '')}
        {chip('done', 'Done today', model.counts.doneToday, 'ok')}
      </div>
      <div className="pulse-tools">
        <span>Group by</span>
        <div className="pulse-seg" role="group" aria-label="Group by">
          {(['area', 'state', 'owner'] as PulseGroupBy[]).map((g) => <button type="button" key={g} aria-pressed={groupBy === g} onClick={() => setGroup(g)}>{g[0]!.toUpperCase() + g.slice(1)}</button>)}
        </div>
        <span className="pulse-sp" />
        <span className="pulse-legend-inline">said = the agent's last report · alive = last progress Workspace saw</span>
      </div>
    </header>
    {away && <div className="pulse-away"><b>While you were away</b><span>{away}</span><button type="button" className="pulse-x" aria-label="Dismiss" onClick={() => setAwayDismissed(true)}>✕</button></div>}
    <div className="pulse-body">
      <section className="pulse-list" aria-label="Threads">
        {!threads.length && <div className="pulse-empty"><b>No threads yet.</b> Agents add them with <code>workspace.threads.update</code>; leads open one per stream of work.</div>}
        {model.groups.map((g) => <div key={g.key} role="group" aria-label={g.label}>
          <div className="pulse-grp">{g.label} <i>{g.rows.length}</i></div>
          {g.rows.map((r) => <ThreadRow key={r.thread.id} r={r} now={now} current={openId === r.thread.id} ask={asks.find((a) => a.thread && threadKey(a.thread) === threadKey(r.thread) && !a.head.red)} onOpen={() => setOpenId(r.thread.id)} />)}
        </div>)}
        {(model.quiet.length > 0 || model.olderDone > 0) && <>
          <button type="button" className="pulse-fold" aria-expanded={showQuiet} onClick={() => setShowQuiet(!showQuiet)}><i aria-hidden>›</i>Paused and done today · {model.quiet.length}{model.olderDone ? ` (${model.olderDone} older done)` : ''}</button>
          {showQuiet && model.quiet.map((r) => <ThreadRow key={r.thread.id} r={r} now={now} current={openId === r.thread.id} onOpen={() => setOpenId(r.thread.id)} />)}
        </>}
        {threads.length > 0 && !filter && (() => {
          const loose = unthreadedAgents(agents, threads)
          return loose.length > 0 && <div className="pulse-loose"><b>{loose.length} agent{loose.length === 1 ? '' : 's'} not in a thread</b><span>{loose.slice(0, 4).map((a) => a.name).join(' · ')}{loose.length > 4 ? ` · +${loose.length - 4}` : ''}</span></div>
        })()}
      </section>
      <aside className="pulse-asks" data-collapsed={asksOpen ? undefined : ''} aria-label="Waiting on you">
        <div className="pulse-asks-h"><h3>Waiting on you</h3><span className="pulse-n">{asks.length}</span><span className="pulse-f">most blocking first</span></div>
        {asks.length === 0 && <div className="pulse-asks-empty">Nothing in {name} waits on you.</div>}
        {asks.map((g) => <AskCard key={g.head.id} g={g} now={now} card={g.head.judgeCardId ? cards.get(g.head.judgeCardId) : undefined} busy={busy.has(g.head.id)} onOpenThread={(t) => setOpenId(t.id)}
          onAct={(what, fn, done) => void act(g.head.id + what, fn, done)} onSnooze={() => snooze(g.head.id)} />)}
        {asks.length > 2 && <button type="button" className="pulse-asks-more" onClick={() => setAsksOpen(true)}>{asks.length - 2} more</button>}
      </aside>
    </div>
    <div className="pulse-scrim" onClick={() => setOpenId(null)} aria-hidden />
    <aside className="pulse-drawer" aria-label="Thread detail" aria-hidden={!open}>
      {open && <ThreadDetail t={open} now={now} state={model.groups.flatMap((g) => g.rows).concat(model.quiet).find((r) => r.thread.id === open.id)?.state ?? open.state}
        onClose={() => setOpenId(null)}
        onAct={(key, fn, done) => void act(`${open.id}:${key}`, fn, done)} projectId={projectId} />}
    </aside>
    <div className="pulse-toast" role="status" data-on={toast ? '' : undefined}>{toast}</div>
  </div>
}

function ThreadRow({ r, now, current, ask, onOpen }: { r: BoardRowModel; now: number; current: boolean; ask?: AskGroup<PulseAsk>; onOpen: () => void }) {
  const t = r.thread
  const tone = t.stall && !r.quiet ? t.stall.tone : r.state === 'waiting-you' ? 'you' : undefined
  const alive = aliveWords(t, now)
  const late = lateWords(t, now)
  const laneRow = t.lanes[0]
  return <div className="pulse-row" role="button" tabIndex={0} data-tone={tone} data-quiet={r.quiet ? '' : undefined} aria-current={current || undefined}
    onClick={onOpen} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen() } }}>
    <i className="pulse-glyph" data-state={r.state} aria-hidden />
    <div className="pulse-main">
      <div className="pulse-t1"><span className="pulse-rtitle">{t.title}</span><span className="pulse-tag">{AREA_TAG[t.area]}</span>{t.stall && !r.quiet && <span className="pulse-stall" data-tone={t.stall.tone}>{t.stall.text}</span>}</div>
      {t.state === 'blocked' && t.blockedOn && <div className="pulse-next"><b>Blocked on:</b> {t.blockedOn}</div>}
      {t.next && <div className="pulse-next"><b>{r.state === 'done' ? 'Result:' : 'Next:'}</b> {t.next}</div>}
      {laneRow && (ls => <div className="pulse-lane" data-tone={ls.tone || undefined}><span className="pulse-lanebar" aria-hidden>{[1, 2, 3, 4].map((i) => <i key={i} data-on={i <= ls.step ? '' : undefined} />)}</span>lane {laneRow}{t.laneStates[laneRow] ? ` · ${t.laneStates[laneRow]}` : ''}{t.lanes.length > 1 ? ` +${t.lanes.length - 1}` : ''}</div>)(laneStep(t.laneStates[laneRow]))}
      {ask && <div className="pulse-askline">↳ {askTitle(ask.head)}</div>}
      <div className="pulse-meta"><span className="pulse-o"><i className="pulse-av" aria-hidden>{initials(t.owner.name)}</i>{t.owner.name}{t.helpers.length ? <span className="pulse-plus">+{t.helpers.length}</span> : null}</span><span data-tone={alive.tone}>{agoWords(t.saidAt, now).replace(/ ago$/, '')} · {alive.text}</span><span className="pulse-eta-m" title={t.eta}>{etaWords(t, now)}{late ? <b> · late</b> : null}</span></div>
    </div>
    <div className="pulse-owner"><i className="pulse-av" aria-hidden>{initials(t.owner.name)}</i><span className="pulse-n">{t.owner.name}</span>{t.helpers.length ? <span className="pulse-plus">+{t.helpers.length}</span> : null}</div>
    <div><span className="pulse-pill" data-state={r.state}>{STATE_LABEL[r.state]}</span></div>
    <div className="pulse-when">said {agoWords(t.saidAt, now)}<span className="pulse-f" data-tone={alive.tone}>{alive.text}</span></div>
    <div className="pulse-eta" title={t.eta ? `said: ${t.eta}` : undefined}>{etaWords(t, now) || '—'}{late && <span className="pulse-late">{late}</span>}</div>
  </div>
}

const initials = (n: string) => n.split(/[\s—·-]+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('') || '?'
function askTitle(a: PulseAsk): string {
  if (a.kind === 'judge' || a.kind === 'stall') return a.row.task
  return needsYouAction(a.row)?.text ?? a.row.task
}
const KIND_LABEL: Record<PulseAsk['kind'], string> = { judge: 'Decide', stall: 'Stuck', prompt: 'Asks', other: 'Needs you' }

function AskCard({ g, now, card, busy, onOpenThread, onAct, onSnooze }: {
  g: AskGroup<PulseAsk>; now: number; card?: JudgeCard; busy: boolean; onOpenThread: (t: ThreadRecord) => void
  onAct: (what: string, fn: () => Promise<unknown>, done: string) => void; onSnooze: () => void
}) {
  const a = g.head
  const [pick, setPick] = useState<string | null>(null)
  const [comment, setComment] = useState('')
  const stall = a.kind === 'stall' && a.threadKey ? a.threadKey.split('/') : null
  // 343 (every decision surface): a pick or approve/reject may carry a note, and the note alone is an answer.
  const decide = (choice: 'approve' | 'reject' | 'pick' | 'answer', label: string, p?: string) => onAct(choice, async () => {
    if (choice === 'approve' && !comment.trim()) { const r = await approveJudgeCard(card!.id); if (r === 'refused') throw new Error('The card opened: decide it there'); return }
    const r = await window.workspace.judge.decide({ id: card!.id, choice, ...(p ? { pick: p } : {}), ...(comment.trim() ? { comment: comment.trim() } : {}) })
    if (!r.ok) { openDecisions({ cardId: card!.id }); throw new Error('The card opened: decide it there') }
  }, `${label} · ${g.thread?.owner.name ?? 'the agent'} is told`)
  const extra = [g.merged.length ? `${g.merged.length + 1} asks merged` : '', g.more.length ? `+${g.more.length} on this thread` : ''].filter(Boolean)
  return <div className="pulse-ask" data-red={a.red ? '' : undefined}>
    <div className="pulse-ask-h"><span className="pulse-k">{KIND_LABEL[a.kind]}</span>{g.thread && <button type="button" className="pulse-thr" onClick={() => onOpenThread(g.thread!)}>{g.thread.title}</button>}<span className="pulse-age">{agoWords(a.at, now).replace(/ ago$/, '')}</span></div>
    <div className="pulse-ask-t">{askTitle(a)}</div>
    {a.row.details && a.kind !== 'stall' && <div className="pulse-ask-d">{a.row.details}</div>}
    {(extra.length > 0 || a.row.owner?.title) && <div className="pulse-ask-m">{a.row.owner?.title && <span>{a.row.owner.title}</span>}{extra.map((x) => <span key={x}>{x}</span>)}</div>}
    {card && card.choices.pick.length > 0 && <div className="pulse-opts">
      {card.choices.pick.map((o) => <button type="button" key={o} className="pulse-opt" aria-pressed={pick === o} disabled={busy || !!card.choices.disabled?.[o]} title={card.choices.disabled?.[o]} onClick={() => setPick(pick === o ? null : o)}>{o}</button>)}
    </div>}
    {card && <input className="pulse-cmt" placeholder={card.commentRequired ? 'Your answer (required)' : 'Add a comment, or answer in words'} aria-label="Comment" value={comment} onChange={(e) => setComment(e.target.value)} />}
    <div className="pulse-ask-b">
      {card && card.choices.pick.length > 0 && <button type="button" className="pulse-b" data-pri="" disabled={busy || pick === null || (card.commentRequired && !comment.trim())} onClick={() => decide('pick', `Picked “${pick}”`, pick!)}>Send pick</button>}
      {card && card.choices.approve && <button type="button" className="pulse-b" data-pri={card.choices.pick.length ? undefined : ''} disabled={busy || (card.commentRequired && !comment.trim())} onClick={() => decide('approve', 'Approved')}>{approveLabel(card)}</button>}
      {card && card.choices.reject && <button type="button" className="pulse-b" disabled={busy || (card.commentRequired && !comment.trim())} onClick={() => decide('reject', 'Rejected')}>Reject</button>}
      {card && pick === null && comment.trim() !== '' && <button type="button" className="pulse-b" disabled={busy} onClick={() => decide('answer', 'Answered in words')}>Send answer</button>}
      {card && <button type="button" className="pulse-b" data-ghost="" onClick={() => openDecisions({ cardId: card.id })}>Open card</button>}
      {stall && <>
        {g.thread?.stall?.kind === 'hung-turn' && <button type="button" className="pulse-b" data-pri="" disabled={busy} onClick={() => onAct('interrupt', async () => { const r = await window.workspace.pulse.interrupt(stall[0]!, stall[1]!); if (!r.ok) throw new Error(r.error ?? 'Not interrupted') }, 'Interrupted · the resume line is on its way')}>Interrupt and resume</button>}
        {g.thread && <button type="button" className="pulse-b" onClick={() => openPane(g.thread!.owner.paneId)}>Open pane</button>}
        <button type="button" className="pulse-b" data-ghost="" disabled={busy} onClick={() => onAct('ack', async () => { const r = await window.workspace.pulse.ack(stall[0]!, stall[1]!); if (!r.ok) throw new Error(r.error ?? 'Not taken') }, 'Taken for 2 h')}>Take it</button>
      </>}
      {/* 433: a secret request opens the masked dialog (openWorkPaneInMap routes it there), never the pane. */}
      {!card && !stall && <button type="button" className="pulse-b" data-pri="" onClick={() => void openWorkPaneInMap(a.row).catch(() => {})}>{a.row.secret ? 'Enter secret…' : a.row.source === 'prompt' ? 'Open to answer' : 'Go to agent'}</button>}
      {a.row.notAsk && <button type="button" className="pulse-b" data-ghost="" disabled={busy} onClick={() => onAct('not-ask', async () => { await window.workspace?.toastAction?.({ toastId: a.row.notAsk!.toastId, action: a.row.notAsk!.action }) }, 'Noted: not a question')}>Not a question</button>}
      <button type="button" className="pulse-b" data-ghost="" title="Snooze 2 h" aria-label="Snooze 2 h" onClick={onSnooze}>⋯</button>
    </div>
  </div>
}

/** A thread link: a URL in the browser, a project file in the preview panel, a surface in its pop-out. */
function openLink(l: ThreadLink, projectId: string): void {
  if (l.url) { void window.workspace.openExternalUrl(l.url); return }
  if (l.file) { void window.workspace.tabs.openPreviewInRegion({ path: l.file, domainId: projectId }).catch(() => {}); return }
  if (l.surface) void window.workspace.surfaces.get(l.surface).then(({ surface }) => { if (surface?.provenance.paneId) openSurfaces({ paneId: surface.provenance.paneId, surfaceId: surface.id }) }).catch(() => {})
}

const SRC: Record<string, [string, string]> = { agent: ['🗣', 'agent reported'], hw: ['⚙', 'Workspace detected'], lane: ['▶', 'lane'], you: ['✓', 'you'] }

function ThreadDetail({ t, now, state, projectId, onClose, onAct }: { t: ThreadRecord; now: number; state: ThreadState; projectId: string; onClose: () => void; onAct: (key: string, fn: () => Promise<unknown>, done: string) => void }) {
  const late = lateWords(t, now)
  const alive = aliveWords(t, now)
  const ok = (r: { ok: boolean; error?: string }) => { if (!r.ok) throw new Error(r.error ?? 'Not done') }
  return <>
    <div className="pulse-dr-h">
      <div className="pulse-t1"><i className="pulse-glyph" data-state={state} aria-hidden /><span className="pulse-rtitle" data-wrap="">{t.title}</span></div>
      <div className="pulse-dr-badges"><span className="pulse-pill" data-state={state}>{STATE_LABEL[state]}</span><span className="pulse-tag">{AREA_TAG[t.area]}</span>{t.stall && <span className="pulse-stall" data-tone={t.stall.tone}>{t.stall.text}</span>}</div>
      <button type="button" className="pulse-x pulse-dr-x" aria-label="Close" onClick={onClose}>✕</button>
    </div>
    <div className="pulse-dr-b">
      <dl className="pulse-facts">
        <dt>Owner</dt><dd>{t.owner.name}{t.helpers.length ? <span className="pulse-f"> + {t.helpers.map((h) => h.name).join(', ')}</span> : null}</dd>
        {t.state === 'blocked' && t.blockedOn && <><dt>Blocked on</dt><dd>{t.blockedOn}</dd></>}
        {t.next && <><dt>{t.state === 'done' ? 'Result' : 'Next'}</dt><dd>{t.next}</dd></>}
        {t.note && <><dt>Note</dt><dd>{t.note}</dd></>}
        <dt>ETA</dt><dd>{etaWords(t, now) || '—'}{late && <span className="pulse-late-inline"> · {late}</span>}{t.eta && etaWords(t, now) !== t.eta && <span className="pulse-f"> (said “{t.eta}”)</span>}</dd>
        {t.lanes.length > 0 && <><dt>Lanes</dt><dd>{t.lanes.join(', ')}</dd></>}
        <dt>Said</dt><dd>{agoWords(t.saidAt, now)} by {t.saidBy}</dd>
        {t.links.length > 0 && <><dt>Links</dt><dd className="pulse-links">{t.links.map((l, i) => <button type="button" key={i} className="pulse-link" onClick={() => openLink(l, t.projectId)} title={l.url ?? l.file ?? l.surface}>{l.label}</button>)}</dd></>}
      </dl>
      <h4>Liveness (Workspace measures this)</h4>
      <div className="pulse-live-grid">
        <div data-tone={t.ownerState === 'gone' || t.stall?.kind === 'hung-turn' ? 'red' : undefined}>Owner<b>{t.ownerState ?? 'unknown'}</b></div>
        <div data-tone={alive.tone === 'dead' ? 'red' : alive.tone === 'old' ? 'amber' : undefined}>Last progress<b>{t.seenAt ? agoWords(t.seenAt, now) : '—'}</b></div>
        <div data-tone={t.parked >= 3 ? 'amber' : undefined}>Parked<b>{t.parked ? `${t.parked} message${t.parked === 1 ? '' : 's'}` : 'none'}</b></div>
        <div>Since<b>{STATE_LABEL[t.state]} {agoWords(t.stateSince, now)}</b></div>
      </div>
      <h4>Timeline</h4>
      <ul className="pulse-tl">{t.events.slice(0, 40).map((e, i) => <li key={`${e.at}:${i}`}><time>{timeOf(e.at, now)}</time><span className="pulse-src" data-src={e.source} data-tone={e.tone} title={SRC[e.source]?.[1]}>{SRC[e.source]?.[0]}</span><span>{e.text}</span></li>)}</ul>
    </div>
    <div className="pulse-dr-f">
      <button type="button" className="pulse-b" data-pri="" onClick={() => openPane(t.owner.paneId)}>Open pane</button>
      {t.state !== 'done' && <button type="button" className="pulse-b" onClick={() => onAct('nudge', async () => ok(await window.workspace.pulse.nudge(projectId, t.id)), `Asked ${t.owner.name} for an update`)}>Ask for an update</button>}
      {t.stall?.kind === 'hung-turn' && <button type="button" className="pulse-b" onClick={() => onAct('interrupt', async () => ok(await window.workspace.pulse.interrupt(projectId, t.id)), 'Interrupted · the resume line is on its way')}>Interrupt and resume</button>}
      {t.stall && <button type="button" className="pulse-b" data-ghost="" onClick={() => onAct('ack', async () => ok(await window.workspace.pulse.ack(projectId, t.id)), 'Taken for 2 h')}>Take it</button>}
      {t.state !== 'done' && <button type="button" className="pulse-b" data-ghost="" onClick={() => onAct('state', async () => ok(await window.workspace.pulse.setState(projectId, t.id, t.state === 'paused' ? 'working' : 'paused')), t.state === 'paused' ? 'Resumed' : 'Paused')}>{t.state === 'paused' ? 'Resume' : 'Pause'}</button>}
      {t.state !== 'done' && <button type="button" className="pulse-b" data-ghost="" onClick={() => onAct('done', async () => ok(await window.workspace.pulse.setState(projectId, t.id, 'done')), 'Marked done')}>Mark done</button>}
    </div>
  </>
}

function timeOf(at: number, now: number): string {
  const d = new Date(at), today = new Date(now)
  const hhmm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  return d.toDateString() === today.toDateString() ? hhmm : `${d.toLocaleDateString(undefined, { weekday: 'short' })} ${hhmm}`
}
