import { Fragment } from 'react'
import { FAMILY_TITLES, HOME_ICONS, HOME_ICON_IDS, iconRowSentence, pressureTone, type HomeIconId, type IconCountItem, type IconFamily, type IconShape, type IconTone } from './home-icons'
import { ProviderMark, officialMarkFor, toProvider } from '../shared/ProviderMark'
import { useStartFlag } from '../../lib/work-start'
import './home-icons.css'

export type IconSize = 12 | 16 | 20

/** 706: an id outside the registry (a new kind from main, a stale bundle) must never throw inside render: one bad icon
 *  would take the whole Home map down. Draw a neutral dot, warn once per id. */
const FALLBACK_SPEC = { tone: 'muted' as IconTone, shapes: [{ t: 'circle', cx: 12, cy: 12, r: 3, fill: true }] as IconShape[] }
const warned = new Set<string>()
function specOf(id: string) {
  const spec = (HOME_ICONS as Record<string, (typeof HOME_ICONS)[HomeIconId] | undefined>)[id]
  if (spec) return spec
  if (!warned.has(id)) { warned.add(id); console.warn(`[HomeIcon] unknown icon id "${id}", drawing the fallback`) }
  return FALLBACK_SPEC
}

function Shapes({ shapes }: { shapes: IconShape[] }) {
  return <>{shapes.map((s, i) => {
    const paint = { fill: s.fill ? 'currentColor' : 'none', strokeDasharray: s.dash, opacity: s.faint ? 0.2 : undefined, stroke: s.fill && s.t !== 'path' ? 'none' : undefined }
    if (s.t === 'path') return <path key={i} d={s.d} {...paint} />
    if (s.t === 'circle') return <circle key={i} cx={s.cx} cy={s.cy} r={s.r} {...paint} />
    return <rect key={i} x={s.x} y={s.y} width={s.w} height={s.h} rx={s.rx} {...paint} />
  })}</>
}

/** One Home icon. Pass `label` when the icon stands alone (it becomes role=img + tooltip);
 *  omit it inside an IconCount/IconRow, whose container carries the sentence. */
export function HomeIcon({ id, size = 16, label, tone, className }: { id: HomeIconId; size?: IconSize; label?: string; tone?: IconTone; className?: string }) {
  const spec = specOf(id)
  return <svg className={`hi${className ? ` ${className}` : ''}`} data-icon={id} data-tone={tone ?? spec.tone} width={size} height={size} viewBox="0 0 24 24"
    strokeWidth={size === 12 ? 2 : 1.5} {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })}>
    {label && <title>{label}</title>}
    <Shapes shapes={spec.shapes} />
  </svg>
}

/** The same icon drawn inside an SVG scene (map badges), positioned in scene units. */
export function SvgHomeIcon({ id, x, y, size = 12, tone }: { id: HomeIconId; x: number; y: number; size?: number; tone?: IconTone }) {
  // Always sized, clamped like MapGlyph (hr-live-giant-stroke: an unsized <svg> in the world SVG fills the map).
  const s = Math.max(1, Math.min(32, size))
  return <svg className="hi" data-icon={id} data-tone={tone ?? specOf(id).tone} data-map-glyph="" x={x} y={y} width={s} height={s} viewBox="0 0 24 24" strokeWidth={2} aria-hidden overflow="visible">
    <Shapes shapes={specOf(id).shapes} />
  </svg>
}

/** Icon + tabular count, 2 px apart. Zero renders nothing. */
export function IconCount({ icon, n, size = 12, label }: IconCountItem & { size?: IconSize; label?: string }) {
  // 553 cut 2: the working count breathes only when it turns on after being off ≥ 60 s (lib/work-start.ts).
  const start = useStartFlag(icon === 'working' && n > 0)
  if (!(n > 0)) return null
  const sentence = label ?? HOME_ICONS[icon].aria(n)
  return <span className="hi-count" role="img" aria-label={sentence} title={sentence} data-icon={icon} data-start={start ? '' : undefined}>
    <HomeIcon id={icon} size={size} /><span className="hi-num" aria-hidden>{n}</span>
  </span>
}

/** A row of icon counts that reads as one sentence. Zeros are omitted; an empty row renders nothing. */
export function IconRow({ items, subject, size = 12, className, onPick }: { items: IconCountItem[]; subject?: string; size?: IconSize; className?: string
  /** hr-live-2 §6: a count is a control — click selects those N (⌘-click adds). Given, each count renders as a button. */
  onPick?: (icon: HomeIconId, n: number, e: React.MouseEvent) => void }) {
  const shown = items.filter(i => i.n > 0)
  const start = useStartFlag(shown.some(i => i.icon === 'working'))
  const startOf = (icon: HomeIconId) => (icon === 'working' && start ? '' : undefined)
  if (!shown.length) return null
  const sentence = iconRowSentence(shown, subject)
  if (onPick) return <span className={`hi-row hi-row-controls${className ? ` ${className}` : ''}`} role="group" aria-label={sentence} title={sentence}>
    {shown.map(i => <button key={i.icon} type="button" className="hi-count" data-icon={i.icon} data-start={startOf(i.icon)} data-home-control data-home-toggle aria-label={`Select ${i.n} ${HOME_ICONS[i.icon].label.toLowerCase()}${subject ? ` in ${subject}` : ''}`} onPointerDown={e => e.stopPropagation()} onClick={e => { e.stopPropagation(); onPick(i.icon, i.n, e) }}><HomeIcon id={i.icon} size={size} /><span className="hi-num" aria-hidden>{i.n}</span></button>)}
  </span>
  return <span className={`hi-row${className ? ` ${className}` : ''}`} role="img" aria-label={sentence} title={sentence}>
    {shown.map(i => <span key={i.icon} className="hi-count" data-icon={i.icon} data-start={startOf(i.icon)}><HomeIcon id={i.icon} size={size} /><span className="hi-num" aria-hidden>{i.n}</span></span>)}
  </span>
}

/** Provider monogram tile (§18.2): no brand logos — unless FEATURES.officialProviderMarks is on (280: both owners'
 *  written permission on file), when the card, the add-agent menu and the legend show the official mark instead. */
export function ProviderTile({ provider }: { provider: string }) {
  const p = provider.toLowerCase()
  if (toProvider(p) === 'antigravity') return <ProviderMark provider="antigravity" />
  const kind = toProvider(p.includes('codex') ? 'codex' : p.includes('claude') ? 'claude' : null)
  if (officialMarkFor(kind)) return <ProviderMark provider={kind} className="hi-provider-official" />
  const text = p.includes('codex') ? 'Cx' : p.includes('claude') ? 'Cl' : provider.slice(0, 2)
  const name = p.includes('codex') ? 'Codex' : p.includes('claude') ? 'Claude' : provider
  return <span className="hi-provider" role="img" aria-label={name} title={name}>{text}</span>
}

/** Quota gauge / terminal bars whose needle or bar count shows the level. */
export function PressureIcon({ kind, used, limit, size = 16 }: { kind: 'quota' | 'terminals'; used: number; limit: number; size?: IconSize }) {
  const f = limit > 0 ? Math.max(0, Math.min(1, used / limit)) : 0
  const tone = pressureTone(f)
  const label = kind === 'quota' ? `${Math.round(f * 100)}% of quota used` : `${used} of ${limit} terminals open`
  const angle = Math.PI * (1 - f) // 180° = empty, 0° = full
  return <svg className="hi" data-icon={kind} data-tone={tone} data-level={Math.round(f * 100)} width={size} height={size} viewBox="0 0 24 24" strokeWidth={1.5} role="img" aria-label={label}>
    <title>{label}</title>
    {kind === 'quota'
      ? <><path d="M3.5 17a9 9 0 1 1 17 0" fill="none" /><path d={`M12 15.5L${(12 + 7 * Math.cos(angle)).toFixed(2)} ${(15.5 - 7 * Math.sin(angle)).toFixed(2)}`} fill="none" /><circle cx={12} cy={15.5} r={1.4} fill="currentColor" stroke="none" /></>
      : <><rect x={3} y={4} width={18} height={16} rx={2} fill="none" />{[0, 1, 2].map(i => <rect key={i} x={7 + i * 4} y={15 - i * 2.5} width={2} height={2 + i * 2.5} rx={0.5} fill="currentColor" stroke="none" opacity={f > i / 3 ? 1 : 0.2} />)}</>}
  </svg>
}

/** The legend board (§18.2), for the "?" sheet's Shapes tab. One source: the registry. */
export function HomeLegend({ families }: { families?: IconFamily[] }) {
  const order = families ?? (Object.keys(FAMILY_TITLES) as IconFamily[])
  return <div className="hi-legend" role="list" aria-label="Shapes">
    {order.map(family => <section key={family} className="hi-legend-family" role="listitem" aria-label={FAMILY_TITLES[family]}>
      <h4>{FAMILY_TITLES[family]}</h4>
      <ul>{HOME_ICON_IDS.filter(id => HOME_ICONS[id].family === family && family !== 'pressure').map(id => <li key={id}><HomeIcon id={id} label={HOME_ICONS[id].label} /><span>{HOME_ICONS[id].label}</span></li>)}
        {family === 'pressure' && <Fragment>
          <li><PressureIcon kind="quota" used={42} limit={100} /><span>quota under 60%</span></li>
          <li><PressureIcon kind="quota" used={78} limit={100} /><span>quota 60–85%</span></li>
          <li><PressureIcon kind="quota" used={91} limit={100} /><span>quota over 85%</span></li>
          <li><PressureIcon kind="terminals" used={420} limit={511} /><span>terminals open</span></li>
        </Fragment>}
      </ul>
    </section>)}
    {/* QA-15: which CLI runs an agent is not a role — its own section, shown beside the roles. */}
    {order.includes('role') && <section className="hi-legend-family" role="listitem" aria-label="Provider">
      <h4>Provider</h4>
      <ul>
        <li><ProviderTile provider="claude" /><span>Claude</span></li>
        <li><ProviderTile provider="codex" /><span>Codex</span></li>
      </ul>
    </section>}
  </div>
}
