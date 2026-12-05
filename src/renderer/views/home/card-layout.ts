/**
 * §17 addendum (founder on 169, `169-card-overflow.png`): the card is a fixed world box; its rows carry screen-px floors
 * (§11a, GAPS 15), so as the card shrinks on screen its rows grow in CSS px and, past a point, overflow the box. Rule:
 * the box never clips — rows collapse by priority instead: actions → a "···" menu, status → glyph only, the name → one
 * line (always). Pure arithmetic over the same numbers the CSS uses, so the map decides before layout.
 */
export interface CardBudget {
  /** Screen px per CSS px inside the card (`--tile-screen`). */
  tileScreen: number
  /** The lead row is present. */
  prominent: boolean
  /** The card is selected (the action row is only drawn then). */
  selected: boolean
  /** The content box in CSS px (the slot minus the foreignObject inset). */
  contentPx: number
  /** The status floor for the stop (12 at Mid / Near, 11 at Far). */
  floorPx?: number
  /** founder.137: Home task rows this card HOSTS (`home-task-rows.ts`). 0 → no Tasks section at any size. */
  glyphPx?: number
  reservedPx?: number
  /** Explicit metadata row in the polished card; zero means the compact title/status form. */
  headerPx?: number
  tasks?: number
  /** DESIGN-card-sizing (21 Sep): a subject was resolved for this agent — "what it is working on". */
  laneChip?: boolean
  subject?: boolean
}
/**
 * founder.137 + DESIGN-card-sizing, 21 Sep. `tasks` and `subject` are the SAME slot at two cardinalities: a card that
 * hosts work draws that work's rows there, and a card that is doing one job draws that job's line. Both are resolved
 * by `home-task-rows.ts`, so they can never name a task differently.
 *
 * `tasks.mode`: `'rows'` the section as the mock draws it · `'count'` its header alone (a count and its monograms) ·
 * `'chip'` a count-only chip, what a Mid card has room for · `'none'` absent, the count riding on the work badge.
 * The ladder never clips: a form is drawn whole or replaced by the next one down. The MODE is decided by the room
 * the class leaves, never the other way round — the card's size is `card-class.ts`'s, and nothing here may add to it.
 */
export interface CardRows {
  lead: 'row' | 'inline'; name: 'line'; status: 'line' | 'glyph' | 'glyph-small'; actions: 'row' | 'menu' | 'none'
  lane: 'row' | 'none'
  subject: 'line' | 'none'
  tasks: { mode: 'rows' | 'count' | 'chip' | 'none'; shown: number }
}
/** CSS px at Near: lead row, name row, content gap, action row (measured 26px including its border and padding), the 17px "···" menu row.
 *
 * `lead` is 22 because `.home-lead-project` IS 22 (`home-layout.css`, `height: 22px`). It read 16 until 22 Sep, and the
 * model therefore under-counted every lead card by 6 px — harmless only while the bottom of a card was empty, and the
 * first consumer to spend that space (founder.137's Tasks section) was the first to clip. the agent's ruling, 22 Sep:
 * the model must describe what is DRAWN, so the constant moves to the CSS and never the other way round — lowering the
 * CSS to 16 would be a design change to every lead row in the map, smuggled in as a bug fix.
 * THE TWO COPIES ARE PINNED TOGETHER BY A TEST (`card-layout.test.ts`, "the CSS and the model agree"). If you change
 * one, that test fails and tells you to change the other. The same literal in two places is how this got here. */
/* 281 (ALIGN-BRIEF #5, DESIGN §3 grid): the name and status rows are 18 (they hold an 18 px chip), the subject 16, and rows sit 4 apart
 * (`.home-tile-content { gap: 4px }`, card-align.css). The model and the CSS carry the same numbers, so a card's content height
 * is known before layout and the rows can be centred with top padding = bottom padding. */
export const CARD_PX = { lead: 22, name: 18, gap: 4, actions: 26, menu: 17, iconFloor: 10, statusGlyph: 12, statusFloor: 12, statusRow: 18,
  /** founder.137 §6's row grammar, kept as a row cost rather than a card height. `more` is the `+N more` row,
   *  `taskChip` the count-only form a Mid card has room for. */
  taskHead: 29, taskRow: 26, taskMore: 24, taskChip: 18, subject: 16, laneChip: 14 }
/** R-TYPE-ONE (founder, 24 Sep: "all text sizes for items should be the same … it's the card that makes the difference"):
 *  ONE name size and ONE status size for every item, in the card's own units (`working.css` draws exactly these; a test
 *  pins the two together). The name reads above the status (T2: name ≥ status + .5). Before 24 Sep the name was clamped to
 *  the SCREEN per class (worker 13, lead 15, up to 22 / 26 CSS px), so a card shrinking on screen grew its own text,
 *  cut its name and shed its status — case 37, "Hormesis Workpa…" + a dot. */
/*  201c (founder on judge 9d896b35, 25 Sep: "… and agents is too big"): the one size steps down 13 → 12 and 11.2 → 10.4
 *  (same 1 : .87 ratio, T2 12 ≥ 10.4 + .5, still > 11.2 at z ≥ 1), so containers read above their items
 *  (`CONTAINER_TITLE_PX` 18 / 15, header-content.ts). Card widths follow in card-width.ts. */
/*  332 (founder, 5 Oct: "Working reads BIGGER than the agent name"): ONE type scale, three tiers, the name the largest —
 *  name 12 (T1) > state 11 (T2, the 281 mock's status size; 281 ruling 2) ≥ meta 10.5 (T3: detail, since, counts, the
 *  provider letters). One text multiplier per zoom grows them all alike (card-zoom.ts `cardTextK`), so the order holds at every
 *  zoom; index.css `--card-type-*` draws exactly these. */
export const CARD_TYPE_PX = { name: 12, status: 11, meta: 10.5, label: 9.5 } as const
/** 332: the state word's weight (index.css `--card-weight-state`): one step under the name's 600, so the name leads by weight too. */
export const CARD_WEIGHT_STATE = 550
/** @deprecated one size for all items (R-TYPE-ONE); kept as an alias of `CARD_TYPE_PX.name` for the T2 floor checks. */
export const NAME_SCREEN_PX = { worker: CARD_TYPE_PX.name, lead: CARD_TYPE_PX.name } as const
/** The map budgets a card in its OWN units (scale 1): its text is part of the picture and the camera scales both, so the
 *  rows a card draws depend on its world size only, never on zoom (V1 / R-INFO: zooming out never drops a row). The
 *  functions below still take a scale so the ladder can be reasoned about at any size. */
export const CARD_OWN_SCALE = 1
const nameRowPx = (_ts: number) => Math.max(CARD_PX.name, CARD_TYPE_PX.name * 1.3)

export function statusRowPx(tileScreen: number, floorPx = CARD_PX.statusFloor): number {
  const ts = Math.max(tileScreen, 1e-3)
  const font = Math.max(11, floorPx / ts), glyph = Math.max(CARD_PX.statusGlyph, 14 / ts)
  return Math.max(glyph, font * 1.4, CARD_PX.statusRow)
}
/** The rows above the status block: the lead row (or, inline, nothing extra) and the name row. */
export function rowsAbovePx({ tileScreen, prominent, headerPx }: Pick<CardBudget, 'tileScreen' | 'prominent' | 'headerPx'>, lead: CardRows['lead'] = 'row'): number {
  const ts = Math.max(tileScreen, 1e-3)
  if (headerPx != null) return (headerPx ? headerPx + CARD_PX.gap : 0) + nameRowPx(ts) + CARD_PX.gap
  const nameRow = lead === 'inline' && prominent ? Math.max(nameRowPx(ts), 24, CARD_PX.iconFloor / ts) : nameRowPx(ts)
  return (prominent && lead === 'row' ? Math.max(CARD_PX.lead, CARD_PX.iconFloor / ts) + CARD_PX.gap : 0) + nameRow + CARD_PX.gap
}
/** The subject line's CSS px: one line, floored so it stays legible as the card shrinks, like every other row. */
export const subjectRowPx = (tileScreen: number) => Math.max(CARD_PX.subject, 12 / Math.max(tileScreen, 1e-3)) + CARD_PX.gap
/**
 * The Tasks section's CSS px. Its rows carry the same screen floor as every other row, so a 26 px row stays a 26 px
 * target (§7 / WCAG 2.5.8) instead of shrinking with the card — which is exactly why the section collapses to its
 * header rather than squeezing: the box never clips and a target is never made unhittable.
 */
export function tasksPx(tileScreen: number, mode: CardRows['tasks']['mode'], shown: number, more: boolean): number {
  if (mode === 'none') return 0
  const ts = Math.max(tileScreen, 1e-3)
  // 281: the chip is a counter on the STATUS row (ALIGN-BRIEF #4), so it costs no row of its own.
  if (mode === 'chip') return 0
  const head = Math.max(CARD_PX.taskHead, 26 / ts)
  if (mode === 'count') return head + 12
  // The recessed sheet includes a 7px foot below the final complete row.
  return 12 + head + shown * Math.max(CARD_PX.taskRow, 24 / ts) + (more ? Math.max(CARD_PX.taskMore, 20 / ts) : 0)
}
/** CSS px the rows take at this scale. */
/** The status row's CSS px as drawn at this step of the ladder. */
export function statusBlockPx(b: CardBudget, rows: CardRows): number {
  const ts = Math.max(b.tileScreen, 1e-3)
  return Math.max((b.glyphPx ?? 0) / ts, rows.status === 'line' ? statusRowPx(ts, b.floorPx) : rows.status === 'glyph' ? Math.max(CARD_PX.statusGlyph, 14 / ts) : Math.max(CARD_PX.iconFloor, 10 / ts))
}
/** 192: the status row's centre line, CSS px below the content top — where a worker's badges and relation mark ride
 *  (its trailing space; `card-interior.ts`). The same sums `rowsPx` charges, so the two cannot disagree. */
export function statusRowCentrePx(b: CardBudget, rows: CardRows): number {
  return rowsAbovePx(b, rows.lead) + (rows.subject === 'line' ? subjectRowPx(b.tileScreen) : 0) + statusBlockPx(b, rows) / 2
}
export function rowsPx(b: CardBudget, rows: CardRows): number {
  const ts = Math.max(b.tileScreen, 1e-3)
  const status = statusBlockPx(b, rows)
  const actions = rows.actions === 'row' ? CARD_PX.gap + Math.max(CARD_PX.actions, (10 / ts) * 1.5 + 5) : rows.actions === 'menu' ? CARD_PX.gap + Math.max(CARD_PX.menu, 10 / ts) : 0
  const subject = rows.subject === 'line' ? subjectRowPx(ts) : 0
  /* The section is a flex child of `.home-tile-content` (`gap: 3px`), so a PRESENT section costs its own seam on top of
     its height — exactly as `actions` does above and `subjectRowPx` does inside. Until 22 Sep this was the only section
     in the model that did not pay for the gap above it, and the 3 px went missing from every card that drew one. */
  const tasksBody = tasksPx(ts, rows.tasks.mode, rows.tasks.shown, rows.tasks.shown > 0 && rows.tasks.shown < (b.tasks ?? 0))
  const tasks = rows.tasks.mode === 'none' || rows.tasks.mode === 'chip' ? 0 : CARD_PX.gap + tasksBody
  return (b.reservedPx ?? 0) + rowsAbovePx(b, rows.lead) + subject + status + actions + tasks + (rows.lane === 'row' ? CARD_PX.gap + CARD_PX.laneChip : 0)
}
/** What the card draws at this scale so that nothing exceeds the box: the first step of the priority ladder that fits.
 *  actions → "···" → status text → glyph → lead row → inline → actions gone → glyph at the 10 px floor. */
export function cardRows(b: CardBudget): CardRows {
  const n = Math.max(0, b.tasks ?? 0)
  const none: CardRows['tasks'] = { mode: 'none', shown: 0 }
  // The 14 Sep spec capped the expanded section at 8 rows; past that it is a list, and the list lives in Work.
  const cap = Math.min(n, 8)
  /**
   * The Tasks forms this card could draw, richest first (the agent, 21 Sep): rows → count → chip → none. Never skips a
   * step and never clips — a form is drawn whole or replaced by the next one down.
   */
  const taskForms: CardRows['tasks'][] = [
    ...Array.from({ length: cap }, (_, i) => ({ mode: 'rows' as const, shown: cap - i })),
    ...(n ? [{ mode: 'count' as const, shown: 0 }, { mode: 'chip' as const, shown: 0 }] : []),
    none,
  ]
  /** The card's own rows, richest first — the §17 ladder, unchanged. */
  const base = [
    { lead: 'row', name: 'line', status: 'line', actions: b.selected ? 'row' : 'none' },
    { lead: 'row', name: 'line', status: 'line', actions: b.selected ? 'menu' : 'none' },
    { lead: 'row', name: 'line', status: 'glyph', actions: b.selected ? 'menu' : 'none' },
    { lead: 'inline', name: 'line', status: 'glyph', actions: b.selected ? 'menu' : 'none' },
    { lead: 'inline', name: 'line', status: 'glyph', actions: 'none' },
    { lead: 'inline', name: 'line', status: 'glyph-small', actions: 'none' },
  ] as const satisfies readonly Omit<CardRows, 'subject' | 'tasks' | 'lane'>[]

  /**
   * The two ladders are walked TOGETHER, and the order below is the priority ruling.
   *
   * The Tasks form gives way FIRST while it is still rows — a card should shed a task row before it sheds the state
   * line it has always shown. But a card must not shed the SECTION to keep the status TEXT: the founder asked to see
   * the work, and a chip costs 14 px against the status line's 17. So once the section is down to its count or chip,
   * the card's own ladder degrades around it and the count survives to the stop where nothing is left to say.
   *
   * Concretely: exhaust the row counts at full fidelity, then for each form from `count` down, walk the card's ladder.
   * The subject row is one step cheaper than the section and gives way just before it.
   */
  const ladder: CardRows[] = []
  const subject: CardRows['subject'] = b.subject ? 'line' : 'none'
  const push = (bs: Omit<CardRows, 'subject' | 'tasks' | 'lane'>, sub: CardRows['subject'], tasks: CardRows['tasks']) => {
    if (b.laneChip) ladder.push({ ...bs, subject: sub, tasks, lane: 'row' })
    ladder.push({ ...bs, subject: sub, tasks, lane: 'none' })
  }
  // 471: the durable lane row precedes expanded hosted-task summaries in the budget.
  // Hosted work can still ride the state counter; the agent's own subject remains intact.
  if (b.laneChip) for (const tasks of taskForms) {
    const rows: CardRows = { ...base[0], subject, tasks, lane: 'row' }
    if (rowsPx(b, rows) <= b.contentPx + .01) return rows
  }
  // 1. Every row count, at full card fidelity, with the subject.
  for (const tasks of taskForms.filter(t => t.mode === 'rows')) push(base[0], subject, tasks)
  // 2. Then each smaller Tasks form, degrading the card around it rather than dropping it.
  for (const tasks of taskForms.filter(t => t.mode !== 'rows'))
    for (const bs of base) { if (subject === 'line') push(bs, 'line', tasks); push(bs, 'none', tasks) }

  for (const rows of ladder) if (rowsPx(b, rows) <= b.contentPx + 0.01) return rows
  return { ...base[base.length - 1], subject: 'none', tasks: none, lane: 'none' }
}

/** The smallest scale at which the full action row still fits (for the note and the sweep). */
export function actionsRowFloor(b: Omit<CardBudget, 'tileScreen'>): number {
  let lo = 0.05, hi = 2
  if (cardRows({ ...b, tileScreen: hi }).actions !== 'row') return Infinity
  for (let i = 0; i < 40; i++) { const mid = (lo + hi) / 2; if (cardRows({ ...b, tileScreen: mid }).actions === 'row') hi = mid; else lo = mid }
  return +hi.toFixed(3)
}

/** Optional rows must be budgeted before Tasks spends the remaining interior. Costs include their flex seam. */
export function auxiliaryRows(b: CardBudget, wanted: { work: boolean; run: boolean; pending: boolean }) {
  const ts = Math.max(b.tileScreen, .001)
  const heights = { work: Math.max(26, 14 / ts + 6), run: 18, pending: Math.max(20, 14 / ts) }
  // 209: a SELECTED card keeps at least its "···" menu, so optional rows are budgeted around it. At the class height
  // (K13: the reserve below a card is no longer painted) a pending-move row otherwise took the room and the selected
  // card showed no actions at all.
  const minimum: CardRows = { lead: 'inline', name: 'line', status: 'glyph-small', actions: b.selected ? 'menu' : 'none', lane: 'none', subject: 'none', tasks: { mode: 'none', shown: 0 } }
  let remaining = Math.max(0, b.contentPx - rowsPx({ ...b, reservedPx: 0 }, minimum)), reservedPx = 0
  const shown = { work: false, run: false, pending: false }
  for (const key of ['pending', 'work', 'run'] as const) {
    const cost = heights[key] + CARD_PX.gap
    if (wanted[key] && cost <= remaining) { shown[key] = true; remaining -= cost; reservedPx += cost }
  }
  return { ...shown, heights, reservedPx }
}
