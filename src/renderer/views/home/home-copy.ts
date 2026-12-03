/**
 * Home words (GUIDELINES §16) and the counts that replace prose (§18.4).
 * Visible labels use icon rows; the sentences here are for tooltips and aria only.
 */
import type { IconCountItem } from '../../components/icons/home-icons'
import type { ActivityCounts } from '../home-overview-model'
import { kbd } from '../../lib/platform'

/** Group/project activity as an icon row: working · idle · no updates yet. */
export function activityIconItems(c: ActivityCounts): IconCountItem[] {
  return [...(c.needs ? [{ icon: 'needs-you' as const, n: c.needs }] : []), { icon: 'working', n: c.active }, ...(c.monitoring ? [{ icon: 'monitoring' as const, n: c.monitoring }] : []), ...(c.starting ? [{ icon: 'starting' as const, n: c.starting }] : []), ...(c.waiting ? [{ icon: 'waiting' as const, n: c.waiting }] : []), { icon: 'idle', n: c.idle }, { icon: 'no-updates', n: c.unknown }]
}
/** "Backend: 1 working, 33 idle" (aria and tooltip). */
export function activitySentence(c: ActivityCounts, subject?: string): string {
  const parts = [c.needs && `${c.needs} need you`, c.active && `${c.active} working`, c.monitoring && `${c.monitoring} monitoring`, c.starting && `${c.starting} starting`, c.waiting && `${c.waiting} waiting`, c.idle && `${c.idle} idle`, c.unknown && `${c.unknown} with no updates yet`].filter(Boolean).join(', ')
  const body = parts || 'no agents'
  return subject ? `${subject}: ${body}` : body
}

/** Agent state words (§16.2 glossary). Missing facts are left out, never shown as values. */
export const STATE_WORD: Record<string, string> = {
  working: 'Working', awaiting: 'Needs you', blocked: 'Needs you', passed: 'Done', failed: 'Failed', pending: 'Not started',
  'awaiting-verify': 'In review', idle: 'Idle', monitoring: 'Monitoring', starting: 'Starting', unknown: 'No updates yet', hung: 'Not responding', gone: 'No updates yet',
}
export const stateWord = (state: string) => STATE_WORD[state] ?? state

/** 701 (671 follow-up 3): what a card says instead of "Needs you" when the agent's own report says it is at its usage limit or at
 *  a sign-in prompt (`reportBlockOf`, shared). A question or a permission keeps the state's word. */
export const reportBlockedWord = (b: import('../../../shared/agent-visible-status').ReportBlock | undefined): string | undefined =>
  b === 'limit' ? 'At its limit' : b === 'auth' ? 'Sign-in needed' : undefined

/**
 * Banned on Home (Addendum 11 and the §16.2 "never" column). The grep gate test
 * scans Home canvas sources for these as visible string literals.
 */
export const JARGON_BAN: RegExp[] = [
  // Addendum 11 ban list and the §16.2 "never" column, as visible string literals or JSX text.
  /\bactivity unconfirmed\b/i, /\bActivity not (yet )?reported\b/, /\bresponder not recorded\b/i, /\bnot recorded\b/,
  /['"`>]Accepted\b/, /\bCoordinates\b/, /\bCoordinator\b/, /\bVerifies\b/, /[>·] ?emerging\b|\bemerging ?[·<]/, /\bProject traffic\b/,
  /\bNeeds permission\b/, /\bNeeds your\b/, /\bAwaiting\b/, /\bAssigned ·/, /\bLeadership\b/, /['"`>]Ungrouped['"`<]/, /['"`>]Unassigned['"`<]/,
  /\bNo project recorded\b/, /\boutstanding\b/, /\bmore not shown\b/, /\bnot shown\b/, /\bShow idle\b/, /\bFull terminal\b/, /↗/, /\bin view\b/,
  /\bqueued for delivery\b/, /\bDelivery unconfirmed\b/, /\bReported (NOT )?DELIVERED\b/, /\bExplicit resume\b/, /\bNeeds resume\b/,
  /\$\{[^}]+\} (active|idle|unconfirmed)\b/, /\btask\$\{/, /\d+ (active|idle|working|unconfirmed)\b/,
]

/** Work-state glyph → icon id, for consumers that draw Work rows (the Work panel, cards). */
export const WORK_STATE_ICON = {
  pending: 'pending', working: 'running', review: 'awaiting-verify', accepted: 'passed', 'needs-you': 'waits-human',
  waiting: 'waits-agent', failed: 'failed', idle: 'idle', unknown: 'no-updates',
} as const

/** 319 (option B): the asleep drawer's words. Visible: the count, the drawer's title, filter, group and Archived headings;
 *  the rest is tooltip and aria. "Asleep" is the founder's word (270); "Archived" is the 24 h tier (the sidebar's word).
 *  A3 (358): the chip also folds LIVE agents that are idle and untouched for the fold window (fold-rule `liveStaysVisible`).
 *  Those are "idle", the status bar's word for the same agents, never "asleep": the S1 smoke saw "94 asleep in DEMO ·
 *  Workspace" beside the status bar's "95 idle" for the same fleet. `idle` = how many of the `n` folded are live. */
const foldedWords = (n: number, archived = 0, idle = 0, join = ', ') =>
  [idle > 0 && `${idle} idle`, (n - idle > 0 || !idle) && `${n - idle} asleep`, archived > 0 && `${archived} archived`].filter(Boolean).join(join)
export const ASLEEP_COPY = {
  /** "35 asleep in BirdBite" / "35 asleep, 4 archived in BirdBite" / "94 idle in DEMO" / "90 idle, 4 asleep in DEMO": the
   *  chip's number is all of them. */
  chipAria: (n: number, project: string, archived = 0, groups = 0, idle = 0) => `${foldedWords(n, archived, idle)} in ${project}${groups ? `, ${groups} ${groups === 1 ? 'group' : 'groups'} off the map` : ''}`,
  chipTitle: (n: number, project: string, archived = 0, groups = 0, idle = 0) => `${foldedWords(n, archived, idle, ' and ')} in ${project}, off the map${groups ? ` (${groups} whole ${groups === 1 ? 'group' : 'groups'}: a group with nobody awake takes no room)` : ''}.${idle ? ' Idle: running, quiet, and nobody touched them recently.' : ''} Click to list them: a click previews one, a double-click opens it${!idle ? ' (waking it in its place)' : n - idle > 0 || archived ? ' (an asleep one wakes in its place)' : ''}.`,
  /** 368: beside the count, when whole groups are off the map: "· 2 groups". */
  chipGroups: (groups: number) => `· ${groups} ${groups === 1 ? 'group' : 'groups'}`,
  drawerTitle: (n: number, project: string, archived = 0, idle = 0) => `${project} · ${foldedWords(n, archived, idle, ' · ')}`,
  drawerHint: 'double-click opens',
  filter: 'Find an asleep agent',
  /** A3 (358): the filter when the drawer also lists live idle agents, which are not asleep. */
  filterAny: 'Find an agent',
  showGroup: 'Show on map',
  hideGroup: 'Hide from map',
  rowTitle: (name: string) => `${name} is asleep; its conversation is saved. Click to preview it; double-click to open it, which wakes it in its place on the map.`,
  /** A3: a live agent folded for being idle is not asleep: opening it wakes nothing. */
  idleRowTitle: (name: string) => `${name} is idle: running, quiet, and nobody touched it recently. Click to preview it; double-click to open it.`,
  archivedHeading: (n: number) => `Archived · ${n}`,
  archivedTitle: `Asleep past the archive setting (Settings › Workspace) with nothing open. Each one resumes when you open it (double-click), pick it in ${kbd('⌘K')}, or message it.`,
  archivedRowTitle: (name: string) => `${name} is archived: asleep past the archive setting, nothing open. Click to preview it; double-click to resume it.`,
  noMatch: (q: string) => `No asleep agent matches "${q}"`,
  none: 'Nobody here is asleep',
}

/** 477: Find on map. The count names what is on screen: "23 · ↵" until the first ↵, then "1 of 23 · ↵" for the match shown. */
export const FIND_COPY = {
  count: (n: number) => `${n} · ↵`,
  at: (i: number, n: number) => `${i} of ${n} · ↵`,
  none: 'No match',
  /** Appended to a full slot's chip and a collapsed group's name: the matches they hold. */
  found: (n: number) => `${n} found`,
  withFound: (text: string, n?: number) => n ? `${text} · ${n} found` : text,
  edge: (arrow: string, n: number) => `${arrow} ${n}`,
  edgeAria: (n: number, where: string) => `${n} ${n === 1 ? 'match' : 'matches'} ${where}: go to the nearest`,
  results: 'Matches on the map',
  heldIn: (where: string) => `in ${where}`,
  /** A match in a project's "+N" chip (a group with no place yet): not on the map until the next Arrange. */
  notPlaced: 'not on the map yet',
  /** A match inside a group the user collapsed: its header carries the count; ↵ goes to the header. */
  inCollapsed: 'in a collapsed group',
}

/** 331: a group's fixed slot. Visible: the reserved row of a group with nobody awake, and a full slot's chip. */
export const SLOT_COPY = {
  reserve: (n: number) => `${n} asleep · wakes here`,
  reserveTitle: (n: number, group: string) => `Everyone in ${group} is asleep (${n}). The group keeps its place: an agent that wakes appears here, and nothing else on the map moves.`,
  more: (n: number, needs: number) => needs ? `+${n} · ${needs} need${needs === 1 ? 's' : ''} you` : `+${n} more`,
  moreAria: (n: number, group: string, needs: number) => `${n} more in ${group}${needs ? `, ${needs} needing you` : ''}: list them`,
  moreTitle: (n: number, group: string) => `${group} shows as many agents as its place holds; ${n} more ${n === 1 ? 'is' : 'are'} awake. Click to list them: a click previews one, a double-click opens it. Arrange gives the group room for all of them.`,
  // 368: a full slot in a project arranged under 368 pages in place ("+3 more" → "2/3"); a live group with no place yet.
  page: (n: number, needs: number, page: number, pages: number) => page ? `${page + 1}/${pages}` : needs ? `+${n} · ${needs} need${needs === 1 ? 's' : ''} you` : `+${n} more`,
  pageAria: (group: string, page: number, pages: number, n: number, needs: number) => `${group}: ${n} more${needs ? `, ${needs} needing you` : ''}${pages > 1 ? `, page ${page} of ${pages}` : ''}. Show the next ones`,
  pageTitle: (group: string, n: number) => `${group} keeps its size: nothing on the map moves when agents arrive. ${n} more ${n === 1 ? 'is' : 'are'} awake; click to show the next ones here. Arrange gives the group room for all of them.`,
  unplaced: (agents: number, groups: number) => `+${agents} · ${groups} new ${groups === 1 ? 'group' : 'groups'}`,
  unplacedAria: (agents: number, groups: number, project: string) => `${agents} ${agents === 1 ? 'agent' : 'agents'} in ${groups} new ${groups === 1 ? 'group' : 'groups'} of ${project}, not on the map yet: list them`,
  unplacedTitle: (groups: number, project: string) => `${groups === 1 ? 'A new group has' : `${groups} new groups have`} no room inside ${project}, and nothing moves on its own. Click to list the agents; Arrange gives ${groups === 1 ? 'the group its' : 'each group its'} place.`,
  drawerTitle: (n: number, group: string) => `${group} · ${n} more`,
  showAll: 'Show all on map',
  hiddenTitle: (n: number, group: string) => `${group} keeps ${n} ${n === 1 ? 'agent' : 'agents'} off the map. Click to list them; Show all on map brings them back.`,
  filter: 'Find an agent',
  none: 'Nobody else here',
  stripHead: (n: number) => `${n} new groups`,
  stripTitle: 'Groups that have no place of their own yet. The project keeps its size for them; Arrange gives each one its place.',
  stripCounts: (awake: number, asleep: number, needs: number) => [needs ? `${needs} need${needs === 1 ? 's' : ''} you` : awake ? `${awake} awake` : '', asleep ? `☾ ${asleep}` : ''].filter(Boolean).join(' · '),
  stripRowAria: (group: string, awake: number, asleep: number, needs: number) => `${group}: ${awake} awake${asleep ? `, ${asleep} asleep` : ''}${needs ? `, ${needs} needing you` : ''}. List them`,
  introTitle: 'Keep the map still',
  introBody: 'Arrange once and every group gets a fixed place. Agents arriving or leaving then change what is inside a group, never its size, so nothing moves on its own. Groups with nobody awake take no room: find them under the project’s ☾ chip. Undo takes it back.',
  introGo: 'Arrange now',
  introLater: 'Not now',
}

/** 701 r1: the word on a card. A report that is a limit or a sign-in replaces only a bare "Waiting" (a blocked agent with no row of its
 *  own). A card whose pane or descendant runs hold a real Needs-you row (a question, a permission, an approval) keeps "Needs you":
 *  the human still has something to answer there, whatever the agent's own report says. */
export const cardStateWord = (base: string, block: import('../../../shared/agent-visible-status').ReportBlock | undefined): string =>
  base === 'Waiting' ? reportBlockedWord(block) ?? base : base
