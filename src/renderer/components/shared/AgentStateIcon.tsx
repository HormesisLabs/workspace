import { HomeIcon } from '../icons/HomeIcon'
import type { HomeIconId, IconTone } from '../icons/home-icons'

/**
 * 357 (founder, 4 Dec, on a crop of the status bar: "we need status icons here otherwise they're just different colored
 * circles impossible to read"): THE table from an agent state to its glyph, for every place that used a coloured dot
 * for a state: the status bar's tallies, the list a tally opens, and an account's agents.
 *
 * Shape carries the state; colour is the second cue (GUIDELINES core rule 8, home-icons.ts: "Colour always reinforces a
 * distinct shape"). No two states share a shape (AgentStateIcon.357.test.tsx). Each glyph is the one the map, the cards
 * and the sidebar already draw for that state (the Home registry, components/icons/home-icons.ts), so the bar and the
 * map speak one language:
 *   blocked    the hand: Needs you, as on the map's cards, chips and counts (home-icons HAND_PATHS)
 *   awaiting   "?" in a ring: it asked a question. New: the bar splits Needs you in two, and the "!" ring it could have
 *              worn read as an error on the map (his second crop), so "!" is no longer a Needs-you mark anywhere here
 *   working    the fleet chip's triangle, already in this bar (the map draws a filled dot; a dot is what he could not read)
 *   monitoring the ring with a clock hand (founder's pick, card fc90687e)
 *   starting   the quarter arc
 *   held       the hourglass: "waiting", on an ask that is not his (waits-agent, as the sidebar row)
 *   queued     the dashed ring
 *   idle       the hollow ring
 *   unknown    the dotted ring ("no updates yet")
 *   hung       the warning triangle (the registry's; the sidebar shares unknown's ring for it)
 *   asleep     the moon
 *   gone       a ring with a slash: new. The sidebar's "not running" is a red ring, which without its
 *              colour is the idle ring.
 */
export type AgentStateIconKey = 'blocked' | 'awaiting' | 'working' | 'monitoring' | 'starting' | 'held' | 'queued' | 'idle' | 'unknown' | 'hung' | 'asleep' | 'gone'

type Spec = { tone: IconTone } & ({ icon: HomeIconId } | { own: 'streaming' | 'exited' | 'asked' })

export const AGENT_STATE_ICONS: Record<AgentStateIconKey, Spec> = {
  // Amber, the bar's "on you" colour for both (one colour for his queue); the shapes tell a hard stop from a question.
  blocked: { icon: 'waits-human', tone: 'warn' },
  awaiting: { own: 'asked', tone: 'warn' },
  working: { own: 'streaming', tone: 'accent' },
  monitoring: { icon: 'monitoring', tone: 'accent' },
  starting: { icon: 'starting', tone: 'accent' },
  held: { icon: 'waits-agent', tone: 'muted' },
  queued: { icon: 'queued', tone: 'faint' },
  idle: { icon: 'idle', tone: 'faint' },
  unknown: { icon: 'no-updates', tone: 'faint' },
  hung: { icon: 'unconfirmed', tone: 'muted' },
  asleep: { icon: 'asleep', tone: 'muted' },
  gone: { own: 'exited', tone: 'err' },
}

/** 485 A v2: the fleet chip's ▶, drawn (as text it was 7 px of ink beside an 11 px hourglass). The same triangle, filled. */
export const StreamingGlyph = ({ size = 12, tone }: { size?: number; tone?: IconTone }) =>
  <svg className="hi" data-icon="streaming" data-tone={tone} width={size} height={size} viewBox="0 0 24 24" aria-hidden><path d="M7 4.5v15l12-7.5z" fill="currentColor" /></svg>

/** No process: a ring with a slash, on the registry's 24 grid and stroke. */
const ExitedGlyph = ({ size, tone }: { size: number; tone: IconTone }) =>
  <svg className="hi" data-icon="exited" data-tone={tone} width={size} height={size} viewBox="0 0 24 24" strokeWidth={size === 12 ? 2 : 1.5} aria-hidden><circle cx={12} cy={12} r={8} /><path d="M6.4 6.4l11.2 11.2" /></svg>

/** It asked a question: "?" in the registry's 8-unit ring. */
const AskedGlyph = ({ size, tone }: { size: number; tone: IconTone }) =>
  <svg className="hi" data-icon="asked" data-tone={tone} width={size} height={size} viewBox="0 0 24 24" strokeWidth={size === 12 ? 2 : 1.5} aria-hidden><circle cx={12} cy={12} r={8} /><path d="M9.6 9.6a2.5 2.5 0 1 1 3.6 2.3c-.8.4-1.2 1-1.2 1.8" /><path d="M12 16.6h.01" /></svg>

/** One state's glyph, decorative: the element around it carries the words (a tally's label, a row's hover). */
export function AgentStateIcon({ state, size = 12 }: { state: AgentStateIconKey; size?: 12 | 16 }) {
  const spec = AGENT_STATE_ICONS[state]
  if ('icon' in spec) return <HomeIcon id={spec.icon} size={size} tone={spec.tone} />
  return spec.own === 'streaming' ? <StreamingGlyph size={size} tone={spec.tone} /> : spec.own === 'asked' ? <AskedGlyph size={size} tone={spec.tone} /> : <ExitedGlyph size={size} tone={spec.tone} />
}
