/**
 * The Tasks section inside a host card (founder.137, `tmp/next137/tasks-in-lead/mock.html` sections b, c, f, g).
 *
 * The founder on 14 Sep: "tasks … should somehow obviously be tasks vs agents and somehow appear in the lead agent's
 * card instead, but properly delimited". So: a delimited recessed sheet at the foot of the card, and a row grammar that
 * cannot be mistaken for an agent — a SQUARE glyph where an agent's is a disc, an assignee monogram instead of a
 * provider badge, and no tile, border or shadow. A row is a row.
 *
 * WHAT IS DRAWN IS DECIDED BY THE ROW BUDGET, NOT BY THIS FILE. `card-layout.ts` says `rows` / `count` / `none` from
 * the room the card's class leaves; this renders that answer. Nothing here measures or asks for height, so a task
 * arriving, leaving or being selected can never move a rect (the `task-rows-identical` invariant).
 */
import { useId, type CSSProperties, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode } from 'react'
import { CARD_PX } from './card-layout'
import type { HomeAgent } from '../home-map-model'
import {
  TASKS_HEAD_ROW, TASK_STATE_WORD, monograms, taskAge, taskSummary,
  type HomeTaskRow, type TaskGlyph as TaskGlyphName, type TaskState,
} from '../home-task-rows'

/**
 * The task glyph. Every state is a ROUNDED SQUARE; `StateGlyph`'s agent shapes are discs, half-discs and diamonds. The
 * shapes mirror each other (disc → inner square, half-disc → half, diamond → `!`, check → check) so the two languages
 * read as the same vocabulary in two categories rather than as two unrelated sets.
 */
export function TaskGlyph({ state, label }: { state: TaskGlyphName; label?: string }) {
  const box = { x: 1, y: 1, width: 10, height: 10, rx: 2.6 }
  const inner: Record<TaskGlyphName, ReactNode> = {
    working: <><rect {...box} fill="none" className="home-task-s-accent" strokeWidth={1.4} /><rect x={3.6} y={3.6} width={4.8} height={4.8} rx={1} className="home-task-f-accent" /></>,
    review: <><rect {...box} fill="none" className="home-task-s-fg" strokeWidth={1.4} /><rect x={2.7} y={2.7} width={3.3} height={6.6} rx={0.6} className="home-task-f-fg" /></>,
    'needs-you': <><rect {...box} className="home-task-f-warn" /><path d="M6 3.3V6.5" className="home-task-s-bg" strokeWidth={1.6} strokeLinecap="round" /><circle cx={6} cy={8.6} r={0.95} className="home-task-f-bg" /></>,
    waiting: <><rect {...box} fill="none" className="home-task-s-faint" strokeWidth={1.3} strokeDasharray="2.2 1.6" /><circle cx={6} cy={6} r={1.3} className="home-task-f-faint" /></>,
    done: <><rect {...box} className="home-task-f-ok" /><path d="M3.5 6.2L5.2 7.9L8.6 4.3" fill="none" className="home-task-s-bg" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" /></>,
  }
  return <svg className="home-task-glyph" viewBox="0 0 12 12" role="img" aria-label={label ?? state}>{inner[state]}</svg>
}

/** Assignee monograms, capped, with the remainder as `+N`. Decorative: the row's aria-label names them in words. */
function Monograms({ paneIds, agents, max }: { paneIds: readonly string[]; agents: readonly HomeAgent[]; max: number }) {
  const { initials, extra } = monograms(paneIds, agents, max)
  if (!initials.length) return <span className="home-task-av home-task-av-empty" aria-hidden />
  return <span className="home-task-avs" aria-hidden>
    {initials.map((i, n) => <span className="home-task-av" key={n}>{i}</span>)}
    {extra > 0 && <span className="home-task-av home-task-av-more">+{extra}</span>}
  </span>
}

/** A run row's meter: one pip per stage (§3.2). Decorative — the row's state and title already say it in words. */
function Meter({ pips }: { pips: readonly TaskGlyphName[] }) {
  return <span className="home-task-meter" aria-hidden>{pips.slice(0, 8).map((p, i) => <i key={i} data-s={p} />)}</span>
}

export interface TaskRowCallbacks {
  /** Select the task. The card never resizes and never expands (§4). */
  onSelect?: (row: HomeTaskRow) => void
  /** Open the task in the Work rail, focused on its first member (⌘/Ctrl+Enter or double-click). */
  onOpenInWork?: (row: HomeTaskRow) => void
  /** Hover / focus details, rendered in the screen overlay layer — never in a `foreignObject` (§4). */
  onHover?: (row: HomeTaskRow | undefined, at?: { x: number; y: number }) => void
}

function TaskRowItem({ row, agents, now, narrow, selected, reason, ...cb }: TaskRowCallbacks & {
  row: HomeTaskRow; agents: readonly HomeAgent[]; now: number; narrow: boolean; selected: boolean; reason?: boolean
}) {
  const names = row.assignees.length
    ? monograms(row.assignees, agents, row.assignees.length).initials.length
      ? row.assignees.map(p => agents.find(a => a.paneId === p)?.displayName || agents.find(a => a.paneId === p)?.title || p).join(', ')
      : 'no assignee'
    : 'no assignee'
  const age = taskAge(row.at, now)
  // §7: state is a shape AND a word, never a colour; the age is spoken, not just shown in a 28 px column. E1 (357): a lane
  // whose debtor is not working says what it does (`row.word`), never "running".
  const word = row.word ?? TASK_STATE_WORD[row.state]
  const label = `Task: ${row.title}, ${word}, assigned to ${names}${age ? `, ${age}` : ''}`
  const keys = (e: KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); (e.metaKey || e.ctrlKey ? cb.onOpenInWork : cb.onSelect)?.(row) }
  }
  return <li
    className="home-task-row" role="button" tabIndex={selected ? 0 : -1} aria-pressed={selected} aria-label={label} title={undefined}
    data-task={row.id} data-state={row.glyph} data-dir={row.direction} data-home-control
    onPointerDown={e => e.stopPropagation()}
    onClick={e => { e.stopPropagation(); cb.onSelect?.(row) }}
    onDoubleClick={e => { e.stopPropagation(); cb.onOpenInWork?.(row) }}
    onKeyDown={keys}
    onPointerEnter={e => cb.onHover?.(row, { x: e.clientX, y: e.clientY })}
    onPointerLeave={() => cb.onHover?.(undefined)}
    onFocus={() => cb.onHover?.(row)}
    onBlur={() => cb.onHover?.(undefined)}
  >
    <TaskGlyph state={row.glyph} label={word} />
    <span className="home-task-title"><span className="home-task-text">{row.title}</span>{row.pips && <Meter pips={row.pips} />}</span>
    {reason && row.reason ? <span className="home-task-reason">{row.reason}</span> : <Monograms paneIds={row.assignees} agents={agents} max={narrow ? 1 : 3} />}
    {!narrow && <time className="home-task-age">{age}</time>}
  </li>
}

export interface LeadTasksProps extends TaskRowCallbacks {
  /** Every row this card hosts, in Home order. The budget decides how many are drawn. */
  rows: readonly HomeTaskRow[]
  /** `card-layout.ts`'s answer. `none` renders nothing at all. */
  mode: 'rows' | 'count' | 'chip' | 'none'
  shown: number
  tileScreen?: number
  agents: readonly HomeAgent[]
  now: number
  /** A worker-width host: the age column moves into the hover card and one monogram shows (§3.1). */
  narrow?: boolean
  /** The selected task's id, when the selection is a task. */
  selectedId?: string
  /** Unassigned card: the monogram slot carries the reason tag instead (§3.3). */
  reasons?: boolean
  /**
   * The remainder's affordance. Given, `+N more` asks for the room to draw them — the founder's manual resize factor,
   * which is the ONE mechanism that owns a card's size (DESIGN-card-sizing Q3/Q4). Absent, `+N more` opens the list in
   * the overlay layer instead, which changes no geometry at all.
   */
  onRequestMoreRoom?: (wanted: number) => void
  /** 213 E: open the WHOLE list in Work, filtered to this card's tasks. The header count and `+N more` both call it
   *  (§32.6: a count that doesn't open is a bug), and each says so in its tooltip. */
  onShowAll?: (rows: readonly HomeTaskRow[]) => void
  /** The card's name, for the tooltips ("Open the agent's 41 tasks in Work"). */
  hostName?: string
  /** 272b: where the count, the chip and `+N more` take you. `work` (213 E) opens the Work rail filtered to this card;
   *  `drawer` opens the map's Tasks drawer with this card's tasks first, on the map the founder is looking at. */
  opensIn?: 'work' | 'drawer'
  /** 316 r2: the chip's "task/tasks" word. A full status row drops it before the chip itself would drop (the count is
   *  one of a card's essentials; the word is not). */
  unit?: boolean
}

/** The section, exactly as wide as its card and never wider; height is the budget's, never this component's. */
export function LeadTasks({ rows, mode, shown, tileScreen = 1, agents, now, narrow = false, selectedId, reasons, onRequestMoreRoom, onShowAll, hostName, opensIn = 'work', unit = true, ...cb }: LeadTasksProps) {
  const headId = useId()
  if (mode === 'none' || !rows.length) return null
  const ts = Math.max(tileScreen, .001)
  const style = { '--task-head': `${Math.max(CARD_PX.taskHead, 26 / ts) - 1}px`, '--task-row': `${Math.max(CARD_PX.taskRow, 24 / ts)}px`, '--task-more': `${Math.max(CARD_PX.taskMore, 20 / ts)}px`, '--task-chip': `${Math.max(CARD_PX.taskChip, 12 / ts)}px` } as CSSProperties
  const summary = taskSummary(rows)
  const open = rows.length - summary.done
  const allTip = opensIn === 'drawer'
    ? `Show ${hostName ? `${hostName}'s ` : 'all '}${rows.length} ${rows.length === 1 ? 'task' : 'tasks'}`
    : `Open ${hostName ? `${hostName}'s ` : 'all '}${rows.length} ${rows.length === 1 ? 'task' : 'tasks'} in Work`
  // 213 E: the header (and the chip) OPEN the list — press, or Enter/Space — instead of being a number that does nothing.
  const opens = onShowAll ? {
    role: 'button', tabIndex: 0, title: allTip, 'data-home-control': true, 'data-opens-work': opensIn === 'work' || undefined, 'data-opens-tasks': opensIn === 'drawer' || undefined,
    onPointerDown: (e: PointerEvent) => e.stopPropagation(),
    onClick: (e: MouseEvent) => { e.stopPropagation(); onShowAll(rows) },
    onKeyDown: (e: KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); onShowAll(rows) } },
  } : {}
  // The chip: a Mid card's whole answer. The most urgent glyph and a number — readable, and never a clipped header.
  if (mode === 'chip') return <div style={style} className="home-tasks-chip" data-state={summary.state && rows[0].glyph} {...opens}
    aria-label={`${rows.length} ${rows.length === 1 ? 'task' : 'tasks'}${summary.needsYou ? `, ${summary.needsYou} blocked on you` : ''}`}>
    {/* 272b: the chip says what it counts ("12 tasks"), so a lone number on a lead is never a riddle. */}
    <TaskGlyph state={rows[0].glyph} label={rows[0].word ?? TASK_STATE_WORD[rows[0].state]} /><span>{open || rows.length}</span>{opensIn === 'drawer' && unit && <span className="home-tasks-chip-unit">{(open || rows.length) === 1 ? 'task' : 'tasks'}</span>}
  </div>
  const drawn = rows.slice(0, shown)
  const hidden = rows.length - drawn.length
  const hiddenTally = tally(rows.slice(drawn.length))
  return <section style={style} className="home-tasks" data-mode={mode} data-narrow={narrow || undefined} aria-label={`Tasks, ${rows.length}`}>
    <header className="home-tasks-head" data-row={TASKS_HEAD_ROW} id={headId} {...opens} aria-label={onShowAll ? allTip : undefined}>
      <span className="home-map-label">Tasks</span>
      {/* 213 B: the number is OPEN work; what closed today is listed and named, never counted as open. */}
      <span className="home-tasks-count">{open}</span>
      {summary.done > 0 && <span className="home-tasks-done">· {summary.done} done</span>}
      {/* Collapsed, the header IS the section: the most urgent state, how many need you, and who you wait on. */}
      {mode === 'count' && <span className="home-tasks-sum">
        {summary.needsYou > 0 && <span className="home-tasks-needs" aria-label={`${summary.needsYou} blocked on you`}><TaskGlyph state="needs-you" label="blocked on you" />{summary.needsYou}</span>}
        {summary.waitingOn > 0 && <span>Waiting on {summary.waitingOn}</span>}
        <Monograms paneIds={[...new Set(rows.flatMap(r => r.assignees))]} agents={agents} max={3} />
      </span>}
    </header>
    {mode === 'rows' && <ul className="home-tasks-list" role="list">
      {drawn.map(row => <TaskRowItem key={row.id} row={row} agents={agents} now={now} narrow={narrow} selected={row.id === selectedId} reason={reasons} {...cb} />)}
    </ul>}
    {mode === 'rows' && hidden > 0 && <button
      type="button" className="home-tasks-more" data-home-control
      aria-label={`Show the ${hidden} remaining ${hidden === 1 ? 'task' : 'tasks'}`}
      title={onRequestMoreRoom ? undefined : `${allTip}, filtered to this card`}
      onPointerDown={e => e.stopPropagation()}
      onClick={e => { e.stopPropagation(); onRequestMoreRoom ? onRequestMoreRoom(Math.min(rows.length, 8)) : onShowAll?.(rows) }}
    >
      <span className="home-tasks-more-label">+{hidden} more</span>
      <span className="home-tasks-more-sum">{hiddenTally}</span>
    </button>}
  </section>
}

/** "1 queued · 1 done" — what is under `+N more`, so the remainder is never silent (§2.4). */
function tally(rows: readonly HomeTaskRow[]): string {
  const counts = new Map<TaskState, number>()
  for (const r of rows) counts.set(r.state, (counts.get(r.state) ?? 0) + 1)
  return [...counts].map(([state, n]) => `${n} ${TASK_STATE_WORD[state].replace(' on you', '').replace(' today', '')}`).join(' · ')
}
