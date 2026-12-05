/**
 * The Home visual language (GUIDELINES §18.2): one registry of icon ids, each with
 * its shape, its colour tone and the words it stands for. Text on the canvas is
 * for names only; these words are the tooltip and aria text, never the label.
 *
 * Shapes are drawn on a 24 grid with a 1.5 px stroke to match Lucide (ISC). Ids
 * that exist in Lucide reuse its geometry; the state circles and work squares are
 * custom glyphs on the same grid. Colour always reinforces a distinct shape.
 */

export type IconTone = 'accent' | 'alert' | 'incoming' | 'ok' | 'err' | 'warn' | 'faint' | 'muted' | 'fg'
export type IconFamily = 'state' | 'role' | 'dependency' | 'work' | 'container' | 'relation' | 'link' | 'run' | 'control' | 'pressure'

/** One SVG primitive. `fill` marks the few filled state marks; everything else is stroke only. */
export type IconShape =
  | { t: 'path'; d: string; fill?: boolean; dash?: string; faint?: boolean }
  | { t: 'circle'; cx: number; cy: number; r: number; fill?: boolean; dash?: string; faint?: boolean }
  | { t: 'rect'; x: number; y: number; w: number; h: number; rx?: number; fill?: boolean; dash?: string; faint?: boolean }

export interface IconSpec {
  family: IconFamily
  tone: IconTone
  /** The meaning, as used in tooltips and the legend ("working", "waits on you"). */
  label: string
  /** The count sentence: "3 working", "1 waits on you". */
  aria: (n: number) => string
  shapes: IconShape[]
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`
const counted = (word: string) => (n: number) => `${n} ${word}`

const crown = 'M11.562 3.266a.5.5 0 0 1 .876 0L15.39 8.87a1 1 0 0 0 1.516.294L21.183 5.5a.5.5 0 0 1 .798.519l-2.834 10.246a1 1 0 0 1-.956.734H5.81a1 1 0 0 1-.957-.734L2.02 6.02a.5.5 0 0 1 .798-.519l4.276 3.664a1 1 0 0 0 1.516-.294z'
const eye = 'M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0'
const hourglass: IconShape[] = [
  { t: 'path', d: 'M5 22h14' }, { t: 'path', d: 'M5 2h14' },
  { t: 'path', d: 'M17 22v-4.172a2 2 0 0 0-.586-1.414L12 12l-4.414 4.414A2 2 0 0 0 7 17.828V22' },
  { t: 'path', d: 'M7 2v4.172a2 2 0 0 0 .586 1.414L12 12l4.414-4.414A2 2 0 0 0 17 6.172V2' },
]
const octagonArrow: IconShape[] = [
  { t: 'path', d: 'M2.586 16.726A2 2 0 0 1 2 15.312V8.688a2 2 0 0 1 .586-1.414l4.688-4.688A2 2 0 0 1 8.688 2h6.624a2 2 0 0 1 1.414.586l4.688 4.688A2 2 0 0 1 22 8.688v6.624a2 2 0 0 1-.586 1.414l-4.688 4.688a2 2 0 0 1-1.414.586H8.688a2 2 0 0 1-1.414-.586z' },
  { t: 'path', d: 'M8 12h8' }, { t: 'path', d: 'm13 9 3 3-3 3' },
]
const clock: IconShape[] = [{ t: 'circle', cx: 12, cy: 12, r: 10 }, { t: 'path', d: 'M12 6v6l4 2' }]
const square: IconShape = { t: 'rect', x: 4, y: 4, w: 16, h: 16, rx: 2.5 }
/** 357 (founder, 4 Dec, a map crop: a red "!" beside the hand chip, and a third hand on the card: "look and alignment issues in
 *  the icons in different parts"): THE hand (Lucide `hand`). Needs you is this one shape wherever it is drawn: the registry's
 *  `needs-you` and `waits-human`, the map card's state glyph (HomeActivityMap `StateGlyph`), the status bar. */
export const HAND_PATHS = ['M18 11V6a2 2 0 0 0-2-2a2 2 0 0 0-2 2', 'M14 10V4a2 2 0 0 0-2-2a2 2 0 0 0-2 2v2', 'M10 10.5V6a2 2 0 0 0-2-2a2 2 0 0 0-2 2v8', 'M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15'] as const
const hand: IconShape[] = HAND_PATHS.map(d => ({ t: 'path' as const, d }))
/** Lucide `moon` scaled to r 7.5 about (12, 12): the crescent the asleep state wears (the map's StateGlyph draws the same). */
export const MOON = 'M12 4.5a5 5 0 0 0 7.5 7.5 7.5 7.5 0 1 1-7.5-7.5Z'

export const HOME_ICONS = {
  // Agent state · circles
  working: { family: 'state', tone: 'accent', label: 'working', aria: counted('working'), shapes: [{ t: 'circle', cx: 12, cy: 12, r: 7, fill: true }] },
  waiting: { family: 'state', tone: 'alert', label: 'waiting', aria: counted('waiting'), shapes: hourglass },
  // 416 (Reviewer r1 P2-2): a member with an open item he can answer, counted in a group header apart from every live state; the
  // sidebar's "!" in outline (the hourglass is `waiting`: on someone else).
  'needs-you': { family: 'state', tone: 'alert', label: 'need you', aria: n => `${n} need you`, shapes: hand },
  idle: { family: 'state', tone: 'faint', label: 'idle', aria: counted('idle'), shapes: [{ t: 'circle', cx: 12, cy: 12, r: 7 }] },
  monitoring: { family: 'state', tone: 'accent', label: 'monitoring', aria: counted('monitoring'), shapes: [{ t: 'circle', cx: 12, cy: 12, r: 8 }, { t: 'path', d: 'M12 12l5-4.5' }, { t: 'circle', cx: 12, cy: 12, r: 1.8, fill: true }] },
  interrupted: { family: 'state', tone: 'err', label: 'interrupted', aria: counted('interrupted'), shapes: [{ t: 'path', d: 'M5.3 16.7A8 8 0 0 1 16.7 5.3' }, { t: 'path', d: 'M18.7 7.3A8 8 0 0 1 7.3 18.7' }] },
  starting: { family: 'state', tone: 'accent', label: 'starting', aria: counted('starting'), shapes: [{ t: 'circle', cx: 12, cy: 12, r: 8, faint: true }, { t: 'path', d: 'M12 4a8 8 0 0 1 8 8' }] },
  queued: { family: 'state', tone: 'faint', label: 'queued', aria: counted('queued'), shapes: [{ t: 'circle', cx: 12, cy: 12, r: 7, dash: '3 2.6' }] },
  archived: { family: 'state', tone: 'faint', label: 'archived', aria: counted('archived'), shapes: [{ t: 'rect', x: 3, y: 3, w: 18, h: 18, rx: 3 }, { t: 'circle', cx: 12, cy: 12, r: 4.5 }] },
  // 270 (founder, 1 Oct: "make it clearer who's asleep and who's not via icons"): an agent with no running terminal whose
  // conversation is saved (archived, or suspended until shown). Lucide `moon` on the state circles' radius, filled so it
  // reads as a moon at 12 px and never as the idle ring.
  asleep: { family: 'state', tone: 'muted', label: 'asleep', aria: counted('asleep'), shapes: [{ t: 'path', d: MOON, fill: true }] },
  /** No state reported yet (§16.2 "No updates yet"): a sparse dotted ring, distinct from the dashed queued ring. */
  'no-updates': { family: 'state', tone: 'faint', label: 'no updates yet', aria: n => `${n} with no updates yet`, shapes: [{ t: 'circle', cx: 12, cy: 12, r: 7, dash: '0.1 3.6' }] },

  // Role
  lead: { family: 'role', tone: 'fg', label: 'lead', aria: n => plural(n, 'lead', 'leads'), shapes: [{ t: 'path', d: crown }, { t: 'path', d: 'M5 21h14' }] },
  worker: { family: 'role', tone: 'muted', label: 'worker', aria: n => plural(n, 'worker', 'workers'), shapes: [{ t: 'path', d: 'M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z' }] },
  reviewer: { family: 'role', tone: 'muted', label: 'reviewer', aria: n => plural(n, 'reviewer', 'reviewers'), shapes: [{ t: 'path', d: eye }, { t: 'path', d: 'm9 12 2 2 4-4' }] },
  // 335 r4 (founder 6 Oct: pairs "should have some sort of special icon that they're paired"): a chain link, on a pair's
  // card beside its partner. An icon only: the tooltip says who the partner is ("Paired with <name>").
  paired: { family: 'role', tone: 'muted', label: 'paired', aria: n => plural(n, 'paired agent', 'paired agents'), shapes: [{ t: 'path', d: 'M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71' }, { t: 'path', d: 'M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71' }] },
  // 667b (founder on card 2ac89e38: "It should be very noticeable somehow"): the project's Secretary, the agent you ask.
  // Lucide `concierge-bell`: a desk bell, on the Secretary's card before its name.
  secretary: { family: 'role', tone: 'fg', label: 'secretary', aria: n => plural(n, 'secretary', 'secretaries'), shapes: [{ t: 'path', d: 'M3 20a1 1 0 0 1-1-1v-1a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v1a1 1 0 0 1-1 1Z' }, { t: 'path', d: 'M20 16a8 8 0 1 0-16 0' }, { t: 'path', d: 'M12 4v4' }, { t: 'path', d: 'M10 4h4' }] },
  perma: { family: 'role', tone: 'muted', label: 'always on', aria: counted('always on'), shapes: [{ t: 'path', d: 'M12 12c-2-2.67-4-4-6-4a4 4 0 1 0 0 8c2 0 4-1.33 6-4Zm0 0c2 2.67 4 4 6 4a4 4 0 0 0 0-8c-2 0-4 1.33-6 4Z' }] },
  monitor: { family: 'role', tone: 'muted', label: 'monitor', aria: n => plural(n, 'monitor', 'monitors'), shapes: [{ t: 'path', d: 'M19.07 4.93A10 10 0 0 0 6.99 3.34' }, { t: 'path', d: 'M2.29 9.62A10 10 0 1 0 21.31 8.35' }, { t: 'path', d: 'M16.24 7.76A6 6 0 1 0 8.23 16.67' }, { t: 'path', d: 'M17.99 11.66A6 6 0 0 1 15.77 16.67' }, { t: 'circle', cx: 12, cy: 12, r: 2 }, { t: 'path', d: 'm13.41 10.59 5.66-5.66' }] },

  // Dependency
  'waits-human': { family: 'dependency', tone: 'alert', label: 'waits on you', aria: n => `${n} ${n === 1 ? 'thing needs' : 'things need'} you`, shapes: hand },
  'waits-agent': { family: 'dependency', tone: 'incoming', label: 'waits on agents', aria: n => `waiting for ${n} ${n === 1 ? 'agent item' : 'agent items'}`, shapes: hourglass },
  'blocks-others': { family: 'dependency', tone: 'muted', label: 'blocks others', aria: n => `blocks ${n}`, shapes: octagonArrow },
  /** WS-027 r8: a message parked at the agent's pane, waiting on the human — an envelope in an open hand. Counted as a number, no prose. */
  'message-waiting': { family: 'dependency', tone: 'alert', label: 'message waiting', aria: n => `${n} ${n === 1 ? 'message' : 'messages'} waiting for you`, shapes: [
    { t: 'path', d: 'M9 3h11a1.5 1.5 0 0 1 1.5 1.5v6A1.5 1.5 0 0 1 20 12H9a1.5 1.5 0 0 1-1.5-1.5v-6A1.5 1.5 0 0 1 9 3z' }, { t: 'path', d: 'm7.5 5 7 4.5 7-4.5' },
    { t: 'path', d: 'M3 14.5h2.5l3 2h4a1.25 1.25 0 0 1 0 2.5H9' }, { t: 'path', d: 'M12.5 19h5.5l3-3' }, { t: 'path', d: 'M3 21h3l3.5 1h6' }] },

  // Work item · squares (graph steps and tasks)
  pending: { family: 'work', tone: 'faint', label: 'not started', aria: counted('not started'), shapes: [{ ...square, dash: '3 2.4' }] },
  running: { family: 'work', tone: 'accent', label: 'running', aria: counted('running'), shapes: [square, { t: 'rect', x: 8.5, y: 8.5, w: 7, h: 7, rx: 1, fill: true }] },
  'awaiting-verify': { family: 'work', tone: 'fg', label: 'in review', aria: counted('in review'), shapes: [square, { t: 'path', d: 'M4 12h16v5.5a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 4 17.5z', fill: true }, { t: 'circle', cx: 12, cy: 8, r: 1.4, fill: true }] },
  passed: { family: 'work', tone: 'ok', label: 'done', aria: counted('done'), shapes: [square, { t: 'path', d: 'm8.5 12 2.5 2.5 4.5-5' }] },
  failed: { family: 'work', tone: 'err', label: 'failed', aria: counted('failed'), shapes: [square, { t: 'path', d: 'm9 9 6 6' }, { t: 'path', d: 'm15 9-6 6' }] },
  held: { family: 'work', tone: 'alert', label: 'held for you', aria: counted('held for you'), shapes: [square, { t: 'path', d: 'M10 9v6' }, { t: 'path', d: 'M14 9v6' }] },

  // Container
  project: { family: 'container', tone: 'muted', label: 'project', aria: n => plural(n, 'project', 'projects'), shapes: [{ t: 'path', d: 'M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z' }] },
  group: { family: 'container', tone: 'muted', label: 'group', aria: n => plural(n, 'group', 'groups'), shapes: [{ t: 'path', d: 'M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83z' }, { t: 'path', d: 'M2 12a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 12' }, { t: 'path', d: 'M2 17a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 17' }] },
  graph: { family: 'container', tone: 'muted', label: 'graph run', aria: n => plural(n, 'run', 'runs'), shapes: [{ t: 'circle', cx: 5.5, cy: 6, r: 2.5 }, { t: 'circle', cx: 18.5, cy: 6, r: 2.5 }, { t: 'circle', cx: 12, cy: 18, r: 2.5 }, { t: 'path', d: 'M8 6h8' }, { t: 'path', d: 'm6.8 8.2 3.9 7.6' }, { t: 'path', d: 'm17.2 8.2-3.9 7.6' }] },

  // Relation (§8.6)
  'sends-to': { family: 'relation', tone: 'incoming', label: 'sends to', aria: n => `sent ${plural(n, 'message', 'messages')}`, shapes: [{ t: 'path', d: 'M7 7h10v10' }, { t: 'path', d: 'M7 17 17 7' }] },
  'receives-from': { family: 'relation', tone: 'incoming', label: 'receives from', aria: n => `received ${plural(n, 'message', 'messages')}`, shapes: [{ t: 'path', d: 'M17 7 7 17' }, { t: 'path', d: 'M17 17H7V7' }] },
  reviews: { family: 'relation', tone: 'incoming', label: 'checks', aria: counted('checks'), shapes: [{ t: 'path', d: eye }, { t: 'path', d: 'm9 12 2 2 4-4' }] },
  blocks: { family: 'relation', tone: 'incoming', label: 'blocks', aria: counted('blocks'), shapes: octagonArrow },
  'blocked-by': { family: 'relation', tone: 'incoming', label: 'depends on', aria: counted('depends on'), shapes: hourglass },
  coordinates: { family: 'relation', tone: 'incoming', label: 'runs', aria: counted('runs'), shapes: [{ t: 'path', d: 'M3.3 3.6a.4.4 0 0 1 .6-.2l2.4 2.1a.7.7 0 0 0 1-.2l1.9-3.6a.4.4 0 0 1 .6 0l1.9 3.6a.7.7 0 0 0 1 .2l2.4-2.1a.4.4 0 0 1 .6.2l-1.7 6.1a.7.7 0 0 1-.6.5H5a.7.7 0 0 1-.6-.5z' }, { t: 'path', d: 'M11 20h10' }, { t: 'path', d: 'm18 17 3 3-3 3' }] },

  // Link state
  delivered: { family: 'link', tone: 'ok', label: 'delivered', aria: counted('delivered'), shapes: [{ t: 'path', d: 'M20 6 9 17l-5-5' }] },
  'link-pending': { family: 'link', tone: 'faint', label: 'sent', aria: counted('sent'), shapes: clock },
  unconfirmed: { family: 'link', tone: 'warn', label: 'not opened yet', aria: counted('not opened yet'), shapes: [{ t: 'path', d: 'm21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3' }, { t: 'path', d: 'M12 9v4' }, { t: 'path', d: 'M12 17h.01' }] },

  // Run
  schedule: { family: 'run', tone: 'muted', label: 'scheduled', aria: counted('scheduled'), shapes: clock },
  timer: { family: 'run', tone: 'muted', label: 'elapsed', aria: n => `${n} min`, shapes: [{ t: 'path', d: 'M10 2h4' }, { t: 'path', d: 'm12 14 3-3' }, { t: 'circle', cx: 12, cy: 14, r: 8 }] },
  surface: { family: 'run', tone: 'muted', label: 'open result', aria: counted('results'), shapes: [{ t: 'rect', x: 2, y: 4, w: 20, h: 16, rx: 2 }, { t: 'path', d: 'M2 8h20' }, { t: 'path', d: 'M9 15h6' }, { t: 'path', d: 'm13 13 2 2-2 2' }] },

  // Controls
  move: { family: 'control', tone: 'muted', label: 'move', aria: counted('move'), shapes: [9, 15].flatMap(cx => [5, 12, 19].map(cy => ({ t: 'circle' as const, cx, cy, r: 1, fill: true }))) },
  resize: { family: 'control', tone: 'muted', label: 'resize', aria: counted('resize'), shapes: [{ t: 'path', d: 'M21 15v6h-6' }, { t: 'path', d: 'M21 9 9 21' }] },
  collapse: { family: 'control', tone: 'muted', label: 'collapse', aria: counted('collapse'), shapes: [{ t: 'path', d: 'm6 9 6 6 6-6' }] },
  expand: { family: 'control', tone: 'muted', label: 'expand', aria: counted('expand'), shapes: [{ t: 'path', d: 'm9 18 6-6-6-6' }] },
  scope: { family: 'control', tone: 'muted', label: 'arrange scope', aria: counted('scope'), shapes: [{ t: 'path', d: 'M3 7V5a2 2 0 0 1 2-2h2' }, { t: 'path', d: 'M17 3h2a2 2 0 0 1 2 2v2' }, { t: 'path', d: 'M21 17v2a2 2 0 0 1-2 2h-2' }, { t: 'path', d: 'M7 21H5a2 2 0 0 1-2-2v-2' }, { t: 'circle', cx: 12, cy: 12, r: 3 }, { t: 'path', d: 'M12 7v2' }, { t: 'path', d: 'M12 15v2' }, { t: 'path', d: 'M7 12h2' }, { t: 'path', d: 'M15 12h2' }] },
  fit: { family: 'control', tone: 'muted', label: 'zoom to fit', aria: counted('fit'), shapes: [{ t: 'path', d: 'M3 7V5a2 2 0 0 1 2-2h2' }, { t: 'path', d: 'M17 3h2a2 2 0 0 1 2 2v2' }, { t: 'path', d: 'M21 17v2a2 2 0 0 1-2 2h-2' }, { t: 'path', d: 'M7 21H5a2 2 0 0 1-2-2v-2' }] },
  inspector: { family: 'control', tone: 'muted', label: 'inspector', aria: counted('inspector'), shapes: [{ t: 'rect', x: 3, y: 4, w: 18, h: 16, rx: 2 }, { t: 'path', d: 'M15 4v16' }, { t: 'path', d: 'M17.5 9h1' }, { t: 'path', d: 'M17.5 12h1' }] },
  more: { family: 'control', tone: 'muted', label: 'more', aria: counted('more'), shapes: [5, 12, 19].map(cx => ({ t: 'circle' as const, cx, cy: 12, r: 1, fill: true })) },

  // Pressure (the needle and bars are drawn by PressureIcon from a value)
  quota: { family: 'pressure', tone: 'ok', label: 'quota used', aria: n => `${n}% of quota used`, shapes: [{ t: 'path', d: 'M3.5 17a9 9 0 1 1 17 0' }] },
  terminals: { family: 'pressure', tone: 'ok', label: 'terminals open', aria: n => `${n} terminals open`, shapes: [{ t: 'rect', x: 3, y: 4, w: 18, h: 16, rx: 2 }] },
} satisfies Record<string, IconSpec>

export type HomeIconId = keyof typeof HOME_ICONS
export const HOME_ICON_IDS = Object.keys(HOME_ICONS) as HomeIconId[]

export const FAMILY_TITLES: Record<IconFamily, string> = {
  state: 'Agent state', role: 'Role', dependency: 'Dependencies', work: 'Work items', container: 'Containers',
  relation: 'Relations', link: 'Message state', run: 'Run', control: 'Controls', pressure: 'Pressure',
}

/** Pressure tone by share used (§18.2): ok < 60%, warn 60–85%, alert above. */
export function pressureTone(fraction: number): IconTone {
  return fraction > 0.85 ? 'alert' : fraction >= 0.6 ? 'warn' : 'ok'
}

/** A count pair for an icon row. */
export interface IconCountItem { icon: HomeIconId; n: number }

/** The sentence an icon row reads as ("Backend: 3 working, 33 idle, 1 thing needs you"). Zero counts are omitted. */
export function iconRowSentence(items: IconCountItem[], subject?: string): string {
  const parts = items.filter(i => i.n > 0).map(i => HOME_ICONS[i.icon].aria(i.n))
  const body = parts.join(', ')
  return subject ? (body ? `${subject}: ${body}` : subject) : body
}
