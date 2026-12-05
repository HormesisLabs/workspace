import { useOnboardingGuide } from '../../lib/onboarding-guide'
import { memo, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { fitWords, OUTCOME_WORDS, rowTextAllowed, rowTitle, safeRowText } from '../../views/home/work-row-words'
import { HomeIcon } from '../icons/HomeIcon'
import { ChevronRightIcon, SortIcon } from '../shared/Icons'
import { SortMenu } from '../sidebar/SortMenu'
import { ProjectIdentity } from '../shared/ProjectIdentity'
import { ProviderMark, toProvider, type Provider } from '../shared/ProviderMark'
import { useProviderOf } from '../../lib/provider-of'
import { useDomainStore } from '../../stores/domainStore'
import { WORK_GROUPS, workRowRelated, type WorkGroup, type WorkRow } from '../../views/home-work-model'
import { NeedsYouRow, type NeedsYouAction } from './NeedsYouRow'
import { PANE_CLOSED_NO_RESULT, WORK_GLYPH, WORK_SORTS, WORK_SORT_HINTS, WORK_SORT_LABELS, askerGoneDetail, needsYouButtons, sortWorkRows, workAge, workAgentName, workStateWord, type WorkSort } from './work-panel-model'
import type { Domain } from '../../../shared/types'
import './work-panel.css'

/**
 * The Work panel (mock board 1, GUIDELINES §3.7): the sidebar's list of open
 * work, grouped Needs you / Working / In review / Waiting / Done today.
 *
 * Presentation only. `HomeWorkRail` owns the data (rows, closes, last-message
 * reports, preferences) and hands the finished rows here, so the panel can be
 * rendered in a test with plain rows.
 *
 * Row grammar (§3.3, §16.4): square work glyph · title · age, then one meta
 * line `project · group · sender → owner · state`. Row actions show for the
 * hovered, focused or selected row only: Needs-you rows get their primary
 * action (Approve for a judge card, Open to answer for a native prompt) and
 * Open; every other row gets Open and Show on map. Rows are 2 lines and never
 * change height with state (§3.7); the actions line is the third.
 */

const OPEN_GROUPS = WORK_GROUPS.filter(g => g !== 'Done today')

/** 417 r4: a copy of the row for the components that draw it: every string, one level into its objects (owner,
 *  sender, answerTo, …), through `safeRowText`, except keys, ids and the words logic reads (group, glyph, source…). */
const KEEP = /(?:^|[a-z])(?:Id|Key|At)$|^(?:id|at|judgeThumb|toastId|action|receipt|paneId|sessionId|projectId|redeliverAt)$/
/** Words the row's own logic reads: kept on the row itself only (an owner's `group` is a label and is cleaned). */
const KEEP_ON_ROW = /^(?:group|glyph|source|kind|provider)$/
function cleanLabels<T>(value: T, depth = 0): T {
  if (typeof value === 'string') return safeRowText(value) as T
  if (!value || typeof value !== 'object' || Array.isArray(value) || depth > 1) return value
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, KEEP.test(k) || (depth === 0 && KEEP_ON_ROW.test(k)) ? v : cleanLabels(v, depth + 1)])) as T
}

/** 417: a row's title takes two lines, then is cut at a WORD boundary with a marked "…" (a CSS line clamp cuts inside a
 *  word). Measured on a hidden twin, so React's own text node is never touched; the whole text is in the row's tooltip. */
function TwoLineTitle({ text }: { text: string }) {
  const ref = useRef<HTMLElement>(null)
  const [fit, setFit] = useState({ text, shown: text })
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    let width = -1
    const measure = () => {
      const w = el.clientWidth, two = parseFloat(getComputedStyle(el).lineHeight) * 2 + 1
      if (!w || w === width || !Number.isFinite(two) || !el.parentElement) return
      width = w
      const twin = el.cloneNode(false) as HTMLElement
      twin.style.cssText = `position:absolute;visibility:hidden;pointer-events:none;max-height:none;width:${w}px`
      el.parentElement.appendChild(twin)
      const shown = fitWords(text, s => { twin.textContent = s; return twin.scrollHeight <= two })
      twin.remove()
      setFit(f => (f.text === text && f.shown === shown ? f : { text, shown }))
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [text])
  return <strong ref={ref}>{fit.text === text ? fit.shown : text}</strong>
}
export const WORK_PAGE = 50

export interface WorkPanelProps {
  rows: WorkRow[]
  now: number
  open: boolean
  onToggleOpen: () => void
  closedGroups: readonly WorkGroup[]
  onToggleGroup: (group: WorkGroup) => void
  sort: WorkSort
  onSort: (sort: WorkSort) => void
  selectedPaneId?: string
  selectedRunId?: string
  /** founder.137 §2.5: the selected Home task row's member ids. Every member reads as related, including ones
   *  in a folded group — membership, never a re-derivation, so Home and Work cannot disagree. */
  selectedTaskRowIds?: readonly string[]
  onSelect: (row: WorkRow) => void
  onOpen: (row: WorkRow) => void
  onShow: (row: WorkRow) => void
  canShow: (row: WorkRow) => boolean
  /** Needs-you primary action (Approve a judge card; focus a prompt). */
  onNeedsYou: (row: WorkRow, action: NeedsYouAction) => void
  /** Rows whose primary action is in flight or already taken: the button is disabled. */
  busyRows?: ReadonlySet<string>
  /** 438 r2: rows whose clearing action did not happen: the one line each shows ("Couldn't pause: <reason>"). */
  rowErrors?: ReadonlyMap<string, string>
  /** Extra per-row details (messages, activity, judge…), rendered in the actions line. */
  renderDetails?: (row: WorkRow) => ReactNode
  /** Replace the Needs-you row body (hr-icons' NeedsYouItem when it lands). */
  renderNeedsYou?: (row: WorkRow) => ReactNode
  scopeLabel?: string
  /** 196: the scope's agent pane, when the scope is an agent: its provider mark sits beside `scopeLabel`. */
  scopePaneId?: string
  onClearScope?: () => void
  unavailable?: string
  unconfirmedRequests?: number
  onHistory?: () => void
  /** Rows to show per group before "Show more" (tests lower it). */
  page?: number
  /** Element attributes for the host `<aside>` (embedded / narrow flags). */
  hostProps?: Record<string, unknown>
  /** Rendered after the list (the rail's resize handle). */
  children?: ReactNode
  /** Escape with no drag: the host decides (close the drawer, drop focus). */
  onEscape?: () => void
  /** A lead's status board for this scope (docs/PLAN-LANES.md addendum): opens its surface pop-out. */
  board?: { paneId: string; leadName: string; unseen: number; onOpen: () => void }
}

/** 631: the callbacks a row calls, read at the moment it is clicked (always the panel's latest). */
interface WorkRowActions { onOpen: (row: WorkRow) => void; onSelect: (row: WorkRow) => void; onShow: (row: WorkRow) => void; onNeedsYou: (row: WorkRow, action: NeedsYouAction) => void; focus: (id: string) => void }
interface WorkRowItemProps {
  row: WorkRow
  /** The row's data (WorkRow is plain data): an equal row from a new poll is the same row. */
  sig: string
  /** The clock is read through the age the row shows (minute steps), so a 2 s poll does not redraw every row. */
  now: number; age: string
  related: boolean; project: Domain | undefined
  senderProvider: Provider | null; ownerProvider: Provider | null
  canShow: boolean; busy: boolean; error: string | undefined
  renderDetails?: (row: WorkRow) => ReactNode; renderNeedsYou?: (row: WorkRow) => ReactNode
  actions: { readonly current: WorkRowActions }
}
const mark = (provider: Provider | null) => provider ? <ProviderMark provider={provider} className="pm-gap" /> : null
/** 631 (release332, typing slow while agents message): every Work rail render redrew every row (cleanLabels, safeRowText
 *  and the allow tests per field, two project lookups and two provider marks each), on every agent poll, inbox poll and
 *  message. A row now redraws only when what it draws changed. */
const sameRowView = (a: WorkRowItemProps, b: WorkRowItemProps) => a.sig === b.sig && a.age === b.age && a.related === b.related && a.project === b.project
  && a.senderProvider === b.senderProvider && a.ownerProvider === b.ownerProvider && a.canShow === b.canShow && a.busy === b.busy && a.error === b.error
  && a.renderDetails === b.renderDetails && a.renderNeedsYou === b.renderNeedsYou && a.actions === b.actions
const WorkRowItem = memo(function WorkRowItem({ row, now, age, related, project, senderProvider, ownerProvider, canShow, busy, error, renderDetails, renderNeedsYou, actions }: WorkRowItemProps) {
  const needsYou = row.group === 'Needs you'
  // 417 (PM FINAL RULING, r5): the title 417 takes from a brief is drawn exactly as `handoffWhat` built it from
  // a raw sentence that passed `rowTextAllowed`, and is checked again here; anything else falls back to the
  // pre-417 title, and (r6) only if that one passes the allow test too: otherwise a fixed title (`rowTitle`).
  // The outcome line draws ONE fixed word (OUTCOME_WORDS) or nothing. In the tooltip (r6) the old title and
  // the reason show only if they pass the allow test; the model's state sentence shows only for a row still
  // open, and only if it passes, else its fixed state word: an ended row's state can quote its closing line.
  // Labels pass `safeRowText`; the callbacks still get the row itself.
  const what = rowTextAllowed(row.what) ? row.what : undefined, outcome = row.outcome && OUTCOME_WORDS.has(row.outcome) ? row.outcome : undefined
  const say = { title: rowTitle(what, row.task, row.source), task: rowTextAllowed(row.task) ? safeRowText(row.task) : '', outcome,
    state: row.group === 'Done today' ? '' : rowTextAllowed(row.state) ? safeRowText(row.state) : workStateWord(row),
    reason: rowTextAllowed(row.reason) ? safeRowText(row.reason) : '', gone: safeRowText(askerGoneDetail(row) ?? '') }
  // The Needs-you part draws through its own components: they get a copy with every label clean.
  const drawn = { ...cleanLabels(row), ...(what ? { what: say.title } : { what: undefined }), ...(outcome ? { outcome: say.outcome } : { outcome: undefined }) } as WorkRow
  const projectName = safeRowText(project?.name) || undefined
  return <article className="home-work-row work-panel-row" data-related={related} data-work={row.glyph} data-needs-you={needsYou || undefined} data-decision={row.judgeCardId ? '' : undefined}>
    <button data-work-row={row.id} className="work-panel-row-body" onFocus={() => actions.current.focus(row.id)} onClick={() => { const a = actions.current; a.focus(row.id); if (row.judgeCardId) a.onOpen(row); else a.onSelect(row) }} onDoubleClick={() => { if (!row.judgeCardId) actions.current.onOpen(row) }} aria-pressed={related}
      title={row.judgeCardId ? `${say.task || 'Decision'}\nClick to decide` : `${say.title}\n${say.outcome ?? workStateWord(row)}${say.task && say.task !== say.title ? `\n${say.task}` : ''}${say.state ? `\n${say.state}` : ''}${say.reason && !say.outcome ? `\n${say.reason}` : ''}${row.taskId ? `\nTask ${row.taskId}` : ''}${say.gone ? `\n${say.gone}` : ''}\nDouble-click to open`}>
      {needsYou && renderNeedsYou ? renderNeedsYou(drawn) : needsYou ? <NeedsYouRow row={drawn} now={now} project={projectName} />
        : <>
          <span className="work-panel-glyph"><HomeIcon id={WORK_GLYPH[row.glyph]} size={12} /></span>
          <span className="work-panel-title home-work-task" data-what><TwoLineTitle text={say.title} /></span>
          <time className="work-panel-age" title={row.at ? new Date(row.at).toLocaleString() : undefined}>{age}</time>
          <span className="work-panel-meta home-work-owner">
            <ProjectIdentity project={project} showName={false} size="xs" />
            {(() => { const from = safeRowText(workAgentName(row.sender)), to = safeRowText(workAgentName(row.owner)); return <>
              {from && <><span className="home-work-sender">{mark(senderProvider)}{from}</span><b aria-label="to">→</b></>}
              {to && <span>{row.source === 'graph' && row.provider ? <ProviderMark provider={toProvider(row.provider)} className="pm-gap" /> : mark(ownerProvider)}{to}</span>}
              {/* 417: the state word; a hand-off whose pane only closed says so on the line below, with the room it needs. */}
              {workStateWord(row) !== PANE_CLOSED_NO_RESULT && <span className="home-work-state" data-state-word>{workStateWord(row)}{row.runName && !what && !row.task.endsWith(row.runName) && <span className="home-work-run" title={safeRowText(row.runName)}>{safeRowText(row.runName)}</span>}</span>}
            </> })()}
          </span>
          {/* 417: how it ended, as one fixed word (Delivered, Done, Passed, Failed, Not delivered…), on a line of its own. */}
          {(closing => closing && <span className="work-panel-outcome" data-outcome={say.outcome ? '' : undefined} data-no-result={say.outcome ? undefined : ''} title={closing}>{closing}</span>)(say.outcome ?? (workStateWord(row) === PANE_CLOSED_NO_RESULT ? PANE_CLOSED_NO_RESULT : undefined))}
        </>}
    </button>
    <div className="home-work-actions work-panel-actions">
      {needsYou && <NeedsYouActions row={drawn} busy={busy} onAct={a => actions.current.onNeedsYou(row, a)} />}
      {renderDetails?.(row)}
      {/* 433: a secret request has no pane to open: its own buttons are the dialog and Decline. */}
      {/* 438: a monitor's row, or an item with no pane to answer in, has nothing to open: its own buttons clear it. */}
      {/* K1 (PM, card v1): Workspace's notice about an agent has ONE Open, its primary above: never two buttons that do the same. */}
      {/* N1 polish: a Needs-you row whose own buttons already open the pane (Open to answer, Open pane) has no second Open:
          both called the same handler. */}
      {!row.judgeCardId && !row.secret && !row.agentGone && !row.aboutAgent && !((row.monitor || row.dismiss) && !row.owner?.paneId) && !(needsYou && opensItself(drawn)) && <button className="work-panel-btn" onClick={() => actions.current.onOpen(row)} disabled={!row.owner?.paneId} title={row.owner?.paneId ? 'Open (double-click the row)' : 'No pane recorded for this item'}>Open</button>}
      {!needsYou && <button className="home-work-show work-panel-btn" onClick={() => actions.current.onShow(row)} disabled={!canShow} title={canShow ? 'Select it on the map' : 'Not on the map: its owner has no card here. Open it instead.'}>Show on map</button>}
    </div>
    {needsYou && error && (e => <p className="work-panel-row-error" role="alert" title={e}>{e}</p>)(safeRowText(error))}
  </article>
}, sameRowView)

export function WorkPanel(p: WorkPanelProps) {
  const showEmptyNeedsYou = useOnboardingGuide(s => s.needsYou)
  const domains = useDomainStore(s => s.domains)
  const ref = useRef<HTMLElement>(null)
  const page = p.page ?? WORK_PAGE
  const [limits, setLimits] = useState<Partial<Record<WorkGroup, number>>>({})
  const [focused, setFocused] = useState<string>()
  const providerOf = useProviderOf()
  // 196: a row's agent (sender, owner, scope) wears its provider mark, from its pane.
  const markOf = (a?: { paneId?: string; sessionId?: string }) => a && (a.paneId || a.sessionId) ? providerOf(a.paneId ?? a.sessionId) : null
  const endMark = (a?: { paneId?: string; sessionId?: string }) => mark(markOf(a))
  // 631: the rows' callbacks, through one ref that always holds the latest (a memoised row keeps its first props).
  const actions = useRef<WorkRowActions>(null!)
  actions.current = { onOpen: p.onOpen, onSelect: p.onSelect, onShow: p.onShow, onNeedsYou: p.onNeedsYou, focus: setFocused }
  const [sortMenu, setSortMenu] = useState<{ x: number; y: number }>()
  const displayed = sortWorkRows(p.rows, p.sort)
  const openCount = p.rows.filter(r => r.group !== 'Done today').length
  const groups: WorkGroup[] = [...OPEN_GROUPS.filter(g => displayed.some(r => r.group === g) || (g === 'Needs you' && showEmptyNeedsYou)), 'Done today']
  const visible = groups.flatMap(group => p.closedGroups.includes(group) ? [] : displayed.filter(r => r.group === group).slice(0, limits[group] ?? page))
  useEffect(() => { if (!p.open) setSortMenu(undefined) }, [p.open])

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') { setFocused(undefined); p.onEscape?.(); return }
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && (e.target as Element).closest('[data-work-row]')) {
      e.preventDefault()
      const index = visible.findIndex(r => r.id === focused)
      const next = visible[Math.max(0, Math.min(visible.length - 1, index + (e.key === 'ArrowDown' ? 1 : -1)))]
      if (next) { setFocused(next.id); ref.current?.querySelector<HTMLButtonElement>(`[data-work-row="${CSS.escape(next.id)}"]`)?.focus() }
    }
  }

  return <aside ref={ref} className="home-work-rail work-panel" data-open={p.open} aria-label="Work rail" onKeyDown={onKeyDown} {...p.hostProps}>
    <header className="work-panel-head">
      <button className="home-work-toggle work-panel-toggle" onClick={p.onToggleOpen} aria-expanded={p.open} aria-label={p.open ? 'Collapse Work rail' : 'Open Work rail'} title="Open handoffs, graph nodes, obligations and prompts">
        <ChevronRightIcon size="xs" className={`work-panel-head-chev${p.open ? ' rotate-90' : ''}`} /><strong>Work</strong>
      </button>
      {p.open && p.board && <button className="work-panel-board" onClick={p.board.onOpen} title={`Status board · ${p.board.leadName}${p.board.unseen ? ` · ${p.board.unseen} unseen` : ''}`} aria-label={`Open the status board of ${p.board.leadName}`} data-unseen={p.board.unseen || undefined}><HomeIcon id="lead" size={12} />{p.board.unseen > 0 && <b>{p.board.unseen}</b>}</button>}
      {p.open && <button className="home-work-sort work-panel-sort" aria-haspopup="menu" aria-expanded={!!sortMenu} onClick={e => { const r = e.currentTarget.getBoundingClientRect(); setSortMenu(sortMenu ? undefined : { x: r.left, y: r.bottom + 2 }) }} title={`Sort: ${WORK_SORT_LABELS[p.sort]} · ${WORK_SORT_HINTS[p.sort]}`} aria-label={`Sort: ${WORK_SORT_LABELS[p.sort]}`}>
        <SortIcon size="xs" />
      </button>}
      {/* §15: the open count sits in the tree's count column, like Archive's. */}
      <span className="work-panel-count sidebar-section-count" aria-label={`${openCount} open`}>{openCount}</span>
      {sortMenu && <SortMenu x={sortMenu.x} y={sortMenu.y} ariaLabel="Sort work" modes={WORK_SORTS} labels={WORK_SORT_LABELS} hints={WORK_SORT_HINTS} mode={p.sort} onPick={p.onSort} onClose={() => setSortMenu(undefined)} />}
    </header>
    {p.open && <div className="home-work-scroll work-panel-scroll">
      {p.scopeLabel && <p className="home-work-scope">Work for {p.scopePaneId && endMark({ paneId: p.scopePaneId })}{p.scopeLabel} <button onClick={p.onClearScope}>Show all</button></p>}
      {p.unavailable && <p role="status">{p.unavailable}</p>}
      {!openCount && !p.unavailable && <p className="home-work-empty" role="status">Nothing open.</p>}
      {groups.map(group => {
        const items = displayed.filter(r => r.group === group), closed = p.closedGroups.includes(group), limit = limits[group] ?? page
        return <section key={group} aria-label={group} data-group={group} className="work-panel-group">
          <button className="home-work-group work-panel-group-row" aria-expanded={!closed} onClick={() => p.onToggleGroup(group)}>
            <span className="work-panel-chev"><ChevronRightIcon size="xs" className={closed ? '' : 'rotate-90'} /></span>
            <strong>{group}</strong><span className="work-panel-group-count" data-attention={group === 'Needs you' && items.length > 0 || undefined}>{items.length}</span>
            {/* §2.5: a folded group still reports what the selection reaches inside it. */}
            {closed && (n => n > 0 ? <span className="work-panel-group-related">{n} related</span> : null)(items.filter(r => workRowRelated(r, p.selectedPaneId, p.selectedRunId, p.selectedTaskRowIds)).length)}
          </button>
          {!closed && items.slice(0, limit).map(row => {
            // 631: the row draws from these; it re-renders only when one of them, or the row's own data, changed.
            const project = domains.find(d => d.id === (row.projectId ?? row.owner?.projectId))
            return <WorkRowItem key={row.id} row={row} sig={JSON.stringify(row)} now={p.now} age={workAge(row.at, p.now)}
              related={workRowRelated(row, p.selectedPaneId, p.selectedRunId, p.selectedTaskRowIds)} project={project}
              senderProvider={markOf(row.sender)} ownerProvider={markOf(row.owner)} canShow={row.group !== 'Needs you' && p.canShow(row)}
              busy={p.busyRows?.has(row.id) ?? false} error={p.rowErrors?.get(row.id)} renderDetails={p.renderDetails} renderNeedsYou={p.renderNeedsYou} actions={actions} />
          })}
          {!closed && items.length > limit && <button className="home-work-show work-panel-more" onClick={() => setLimits({ ...limits, [group]: limit + page })}>Show {Math.min(page, items.length - limit)} more · {items.length - limit} remaining</button>}
        </section>
      })}
      {(p.unconfirmedRequests ?? 0) > 0 && <button className="home-work-history" onClick={p.onHistory}>{p.unconfirmedRequests} older requests · no reply<span>Message history · past the open-handoff horizon</span></button>}
    </div>}
    {p.open && p.children}
  </aside>
}

/** The Needs-you row's inline actions: the primary verb, then Open (§16.4).
 *  Approve only when the card offers it; every other decision goes to the
 *  viewer (Decide…); native prompts are answered in the pane. */
const ACTION_CLASS: Partial<Record<NeedsYouAction, string>> = { decide: 'work-panel-decide', 'enter-secret': 'work-panel-enter-secret', 'mark-answered': 'work-panel-mark-answered', 'not-ask': 'work-panel-not-ask' }
/** N1 polish: one of the row's own buttons already opens its pane (`answer`). */
const opensItself = (row: WorkRow): boolean => needsYouButtons(row).some(b => b.act === 'answer')
function NeedsYouActions({ row, busy, onAct }: { row: WorkRow; busy: boolean; onAct: (a: NeedsYouAction) => void }) {
  // 438: the buttons are `needsYouButtons(row)` (work-panel-model.ts), the list a guard test holds every row kind to.
  // 'answer' only navigates, so it is never held by an action in flight.
  const CLASS = ACTION_CLASS
  return <>{needsYouButtons(row).map(b => <button key={b.act} className={['work-panel-btn', b.primary && 'primary', CLASS[b.act]].filter(Boolean).join(' ')}
    disabled={b.act !== 'answer' && busy} data-needs-you-act={b.act} onClick={() => onAct(b.act)} title={b.title}>
    {b.act === 'decide' && <HomeIcon id="waits-human" size={12} />}{b.label}</button>)}</>
}
