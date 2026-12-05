/**
 * Dependency badges (GUIDELINES §3.8, §18.3): two fixed slots on an object's top-right corner.
 * - Slot A (right): waits on you. A filled alert pill: hand + count.
 * - Slot B (left of A, 4 px gap): waits on agents. An outlined slate pill: hourglass + count.
 *   B takes A's place when A is empty, so the corner is always filled from the right.
 * Zero items draw nothing. A 300 ms hover opens the list pop-out. Click or Enter on the hand pill opens
 * the decisions it counts in one step (hr-live-2 §14): one judge card → that card, several → the decision
 * deck. A hand pill with no judge cards, and the hourglass pill, open the list.
 */
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { HomeIcon, SvgHomeIcon } from '../../components/icons/HomeIcon'
import { CARD_TYPE_PX } from './card-layout'
import { textPx } from './card-row-fit'
import { openDecisions } from '../../components/judge/JudgeHost'
import { ageLabel, agentWaitSummary, humanActionSummary, type AgentWait, type AgentWaitKind, type HumanAction } from './human-actions'
import type { HomeIconId } from '../../components/icons/home-icons'
import { NeedsYouItem, type JudgeItemData } from './NeedsYouItem'
import { ProviderMark, withProviderMark } from '../../components/shared/ProviderMark'
import { useProviderOf } from '../../lib/provider-of'
import './badges.css'

/** Pill metrics on screen (founder, 152 §1): 14 px tall, radius 7, 10 px glyph and number, 3 px gap, 5 px side padding. */
export const BADGE_H = 14
export const BADGE_GLYPH = 10
/** I5 (fix-C, 25 Sep): the icon's 24-unit box paints its shapes in the central 20 units, so a 10 px box drew an 8.33 px
 *  glyph. The box is sized so the INK is `BADGE_GLYPH`, centred on the same 10 px slot, so the pill keeps its width. */
export const BADGE_ICON_BOX = BADGE_GLYPH * 24 / 20
const BADGE_PAD = 5, BADGE_GAP = 3, DIGIT_W = 6
const GAP = 4
const HOVER_MS = 300
const pillWidth = (n: number) => BADGE_PAD + BADGE_GLYPH + BADGE_GAP + String(n > 99 ? '99+' : n).length * DIGIT_W + BADGE_PAD
/** 332 · the ONE card chip (index.css `--chip-*`, `--card-icon`): a 12-px icon box, 3 px, the count in the meta tier (10.5 × the
 *  card's text multiplier `k`, 600 tabular), 5 px padding. On a card the ⧗/✋ pills are this chip, so they match the work and
 *  tasks chips beside them (before: a 10-px glyph slot and a fixed 10-px count that did not grow with the card's text). */
export const CARD_CHIP = { pad: 5, icon: 12, gap: 3, count: CARD_TYPE_PX.meta } as const
const cardPillWidth = (n: number, k: number) => CARD_CHIP.pad + CARD_CHIP.icon + CARD_CHIP.gap + textPx(n > 99 ? '99+' : String(n), CARD_CHIP.count * k, true) + CARD_CHIP.pad

type Which = 'human' | 'agent'
export interface BadgeHandlers {
  /** Primary action: the pane at the prompt, or the run for a held step. */
  onHumanAction?: (item: HumanAction) => void
  /** Open: the agent, or the judge viewer for a decision. */
  onOpenHuman?: (item: HumanAction) => void
  /** 478: open the agent that raised the item (decisions, secrets, components), deciding nothing. */
  onGoToAgent?: (item: HumanAction) => void
  /** 713: wake or reopen the gone asker of an item. */
  onWake?: (item: HumanAction) => void
  /** "BirdBite · Backend" for an item. */
  metaOf?: (item: HumanAction) => string
  judgeOf?: (item: HumanAction) => JudgeItemData | undefined
  onAgentWait?: (item: AgentWait) => void
  /** Hovering a wait row: highlight the link to the other agent (undefined clears). */
  onHighlightWait?: (item: AgentWait | undefined) => void
  onOpenAll?: () => void
}

/** A text field (or contenteditable) the person is typing in. */
const isEditable = (t: EventTarget | null): boolean => t instanceof HTMLElement && (t instanceof HTMLTextAreaElement || (t instanceof HTMLInputElement && !['button', 'checkbox', 'radio', 'submit'].includes(t.type)) || t.isContentEditable)

/** Slot positions, right to left from the anchor. Pure, for tests and the HTML variant. */
export function badgeSlots(human: number, agent: number, cardK?: number, gap = GAP): Array<{ which: Which; n: number; right: number; width: number }> {
  const slots: Array<{ which: Which; n: number; right: number; width: number }> = []
  let right = 0
  for (const [which, n] of [['human', human], ['agent', agent]] as const) {
    if (n <= 0) continue
    const width = cardK ? cardPillWidth(n, cardK) : pillWidth(n)
    slots.push({ which, n, right, width })
    right += width + gap
  }
  return slots
}

function useBadgeList() {
  const [open, setOpen] = useState<{ which: Which; rect: DOMRect; viaKeyboard: boolean } | undefined>()
  const timer = useRef<number | undefined>(undefined)
  const origin = useRef<Element | null>(null)
  const clear = () => { if (timer.current) window.clearTimeout(timer.current); timer.current = undefined }
  useEffect(() => clear, [])
  const show = (which: Which, el: Element, viaKeyboard = false) => { clear(); origin.current = el; setOpen({ which, rect: el.getBoundingClientRect(), viaKeyboard }) }
  const hoverIn = (which: Which, el: Element) => { clear(); timer.current = window.setTimeout(() => show(which, el), HOVER_MS) }
  const hoverOut = () => clear()
  const close = useCallback((restoreFocus = false) => { clear(); setOpen(undefined); if (restoreFocus) (origin.current as HTMLElement | SVGElement | null)?.focus?.() }, [])
  return { open, show, hoverIn, hoverOut, close }
}

/** Header pills (HTML inside a world-scaled foreignObject) counter the camera so they read BADGE_H px on
 *  screen: CSS `zoom` = 1 / zoom, capped so a pill never outgrows its 32-px header row (28 world px) when
 *  zoomed far out, and shrinking below 1 when zoomed in so they never grow with the world. A far project
 *  header's own `headerScale` sets its font size and row height, not a transform, so it must NOT be
 *  countered here (152 §1: doing so shrank far-header pills to 4 px). `headerScale` stays for a caller
 *  whose content really is transformed. */
export function headerPillScale(zoom: number, headerScale = 1): number {
  return Math.min(28 / BADGE_H, 1 / (Math.max(zoom, 0.01) * headerScale))
}

/** §14: a hand pill with judge cards opens them (card or deck) anchored to the pill. False when it has none. */
export function openBadgeDecisions(human: HumanAction[], el: Element): boolean {
  const cardIds = [...new Set(human.map(h => h.judgeCardId).filter((id): id is string => !!id))]
  if (!cardIds.length) return false
  const b = el.getBoundingClientRect()
  const rect = { x: b.left, y: b.top, width: b.width, height: b.height }
  openDecisions({ cardIds }, { anchor: rect, avoid: rect, opener: el })
  return true
}

const activate = (fn: () => void) => (e: ReactKeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); fn() } }

/** Card badges ride the right end of the card's ICON ROW (191, `card-interior.ts`): the slot's right edge is the
 *  card interior's right edge and the pills are centred on the row's centre line — inside the card, never across its
 *  edge or the selection ring. (Until 190 this comment described the 152 top-edge slot, which callers no longer use.)
 *  BADGE_INSET is the slot's own right padding; callers add it back so the painted pill ends at the interior edge. */
export const BADGE_INSET = 4

/** Screen-px width the badge slot takes at the card's top-right, so the title can keep clear of it. */
export function badgeSlotWidth(human: number, agent: number, cardK?: number, gap?: number): number {
  const slots = badgeSlots(human, agent, cardK, gap)
  if (!slots.length) return 0
  const last = slots[slots.length - 1]
  return last.right + last.width + BADGE_INSET
}
/** 281 (ALIGN-BRIEF #4): ONE chip height on a card — the dependency pills, the work badge, the tasks chip, the provider tag and
 *  Wake all draw 18 px tall on the status row's centre line (DESIGN §3 tray: chips 18 h). Headers keep BADGE_H. */
export const CARD_CHIP_H = 18
/** World-px height the badge slot covers on a card, for callers reserving space. */
export const BADGE_ABOVE = BADGE_H / 2

/** Badges drawn inside the map's SVG. `x, y` is the slot's right end on the icon row's centre line, in scene units.
 *  The pills end `BADGE_INSET` screen px left of `x`,
 *  and are screen-constant: `screen` is 1 / (camera zoom × the owner's own compression scale), so
 *  neither the camera nor an LOD squeeze changes their 14 px height (§3.8). `data-home-toggle` keeps
 *  the map's click capture from selecting the owner when a badge is pressed. */
export function SvgDependencyBadges({ x, y, human, waits, scope, screen = 1, height = BADGE_H, cardK, gap, now, ...handlers }: {
  x: number; y: number; human: HumanAction[]; waits: AgentWait[]; scope: string; screen?: number; height?: number; now: number
  /** 332: drawn as the card chip (`CARD_CHIP`) with its count at the card's status text multiplier. */
  cardK?: number
  /** 332: on a card the two pills are two row elements, so they sit the row's gap token apart (316's one gap; 4, or 3 on a full row). */
  gap?: number
} & BadgeHandlers) {
  const list = useBadgeList()
  const slots = badgeSlots(human.length, waits.length, cardK, gap)
  if (!slots.length) return null
  return <>
    <g className="home-dep-badges" transform={`translate(${x} ${y}) scale(${screen}) translate(${-BADGE_INSET} 0)`} data-home-control data-home-toggle>
      {slots.map(s => {
        const label = s.which === 'human' ? humanActionSummary(human) : agentWaitSummary(waits, now)
        const text = s.n > 99 ? '99+' : String(s.n)
        return <g key={s.which} className="home-dep-badge" data-which={s.which} transform={`translate(${-s.right - s.width} 0)`} role="button" tabIndex={0}
          aria-label={`${scope}, ${label}. ${s.which === 'human' && human.some(h => h.judgeCardId) ? 'Press Enter to decide.' : 'Press Enter to list them.'}`} aria-haspopup="dialog" aria-expanded={list.open?.which === s.which}
          onPointerDown={e => e.stopPropagation()}
          onPointerEnter={e => list.hoverIn(s.which, e.currentTarget)} onPointerLeave={list.hoverOut}
          onClick={e => { e.stopPropagation(); if (s.which === 'human' && openBadgeDecisions(human, e.currentTarget)) return list.close(); list.show(s.which, e.currentTarget) }}
          onKeyDown={activate(() => { const el = document.activeElement ?? document.body; if (s.which === 'human' && openBadgeDecisions(human, el)) return list.close(); list.show(s.which, el, true) })}>
          <title>{label}</title>
          <rect x={0} y={-height / 2} width={s.width} height={height} rx={height === BADGE_H ? BADGE_H / 2 : 5} />
          {cardK
            ? <><SvgHomeIcon id={s.which === 'human' ? 'waits-human' : 'waits-agent'} x={CARD_CHIP.pad} y={-CARD_CHIP.icon / 2} size={CARD_CHIP.icon} tone={s.which === 'human' ? 'accent' : 'muted'} />
              <text x={CARD_CHIP.pad + CARD_CHIP.icon + CARD_CHIP.gap} y={0} dominantBaseline="central" fontSize={CARD_CHIP.count * cardK} fontWeight={600} className="home-dep-badge-count">{text}</text></>
            : <><SvgHomeIcon id={s.which === 'human' ? 'waits-human' : 'waits-agent'} x={BADGE_PAD - (BADGE_ICON_BOX - BADGE_GLYPH) / 2} y={-BADGE_ICON_BOX / 2} size={BADGE_ICON_BOX} tone={s.which === 'human' ? 'accent' : 'muted'} />
              <text x={BADGE_PAD + BADGE_GLYPH + BADGE_GAP} y={0} dominantBaseline="central" fontSize={10} fontWeight={600} className="home-dep-badge-count">{text}</text></>}
        </g>
      })}
    </g>
    {list.open && createPortal(<BadgeListPopover which={list.open.which} rect={list.open.rect} focusFirst={list.open.viaKeyboard} scope={scope} human={human} waits={waits} now={now} onClose={list.close} {...handlers} />, document.body)}
  </>
}

/** The same badges as HTML, for headers, sidebar rows and the overview. Rendered in reading order (B then A). */
export function DependencyBadges({ human, waits, scope, now, className, ...handlers }: { human: HumanAction[]; waits: AgentWait[]; scope: string; now: number; className?: string } & BadgeHandlers) {
  const list = useBadgeList()
  const slots = badgeSlots(human.length, waits.length)
  if (!slots.length) return null
  return <span className={`home-dep-badges-inline${className ? ` ${className}` : ''}`} data-home-control data-home-toggle onPointerDown={e => e.stopPropagation()}>
    {[...slots].reverse().map(s => {
      const label = s.which === 'human' ? humanActionSummary(human) : agentWaitSummary(waits, now)
      return <button key={s.which} type="button" className="home-dep-pill" data-which={s.which} aria-label={`${scope}, ${label}. ${s.which === 'human' && human.some(h => h.judgeCardId) ? 'Press Enter to decide.' : 'Press Enter to list them.'}`} title={label}
        aria-haspopup="dialog" aria-expanded={list.open?.which === s.which}
        onPointerEnter={e => list.hoverIn(s.which, e.currentTarget)} onPointerLeave={list.hoverOut}
        onClick={e => { e.stopPropagation(); if (s.which === 'human' && openBadgeDecisions(human, e.currentTarget)) return list.close(); list.show(s.which, e.currentTarget, e.detail === 0) }}>
        <HomeIcon id={s.which === 'human' ? 'waits-human' : 'waits-agent'} size={12} className="home-dep-pill-glyph" tone={s.which === 'human' ? 'accent' : 'muted'} /><span>{s.n > 99 ? '99+' : s.n}</span>
      </button>
    })}
    {list.open && createPortal(<BadgeListPopover which={list.open.which} rect={list.open.rect} focusFirst={list.open.viaKeyboard} scope={scope} human={human} waits={waits} now={now} onClose={list.close} {...handlers} />, document.body)}
  </span>
}

// 706: Record<AgentWaitKind, …> so a new wait kind is a compile error here ('lane' was missing: HomeIcon crashed Home).
export const WAIT_KIND_ICON: Record<AgentWaitKind, HomeIconId> = { handoff: 'sends-to', review: 'reviews', step: 'blocked-by', message: 'receives-from', lane: 'reviews' }
export const WAIT_KIND_WORD: Record<AgentWaitKind, string> = { handoff: 'hand-off', review: 'review', step: 'step', message: 'message', lane: 'lane' }

export function BadgeListPopover({ which, rect, focusFirst, scope, human, waits, now, onClose, onHumanAction, onOpenHuman, onGoToAgent, onWake, metaOf, judgeOf, onAgentWait, onHighlightWait, onOpenAll }: {
  which: Which; rect: DOMRect; focusFirst: boolean; scope: string; human: HumanAction[]; waits: AgentWait[]; now: number; onClose: (restoreFocus?: boolean) => void
} & BadgeHandlers) {
  const ref = useRef<HTMLDivElement>(null)
  const title = useId()
  const providerOf = useProviderOf()
  const [pos, setPos] = useState({ left: rect.right, top: rect.bottom + 6 })
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const w = el.offsetWidth, h = el.offsetHeight
    setPos({ left: Math.max(8, Math.min(rect.right - w, window.innerWidth - w - 8)), top: rect.bottom + 6 + h > window.innerHeight - 8 ? Math.max(8, rect.top - h - 6) : rect.bottom + 6 })
    if (focusFirst) el.querySelector<HTMLElement>('[data-row-action]')?.focus()
  }, [rect, focusFirst])
  useEffect(() => {
    const down = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) onClose() }
    // 343: a box being typed in owns its keys: Esc there closes the box (NeedsYouItem), not the pop-out under the text.
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape' && !isEditable(e.target)) { e.stopPropagation(); onClose(true) } }
    window.addEventListener('pointerdown', down, true)
    const wheel = (e: WheelEvent) => { if (!ref.current?.contains(e.target as Node)) onClose() }
    window.addEventListener('keydown', key, true)
    window.addEventListener('wheel', wheel, { capture: true, passive: true })
    return () => { window.removeEventListener('pointerdown', down, true); window.removeEventListener('keydown', key, true); window.removeEventListener('wheel', wheel, true); onHighlightWait?.(undefined) }
  }, [onClose, onHighlightWait])
  const move = (e: ReactKeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    if (isEditable(e.target)) return // the caret moves in a reply box; arrows step the actions only outside it
    e.preventDefault()
    const actions = [...(ref.current?.querySelectorAll<HTMLElement>('[data-row-action]') ?? [])]
    const i = actions.indexOf(document.activeElement as HTMLElement)
    actions[(i + (e.key === 'ArrowDown' ? 1 : -1) + actions.length) % actions.length]?.focus()
  }
  const others = new Set(waits.map(w => w.otherPaneId ?? w.otherName)).size
  const heading = which === 'human'
    ? `${human.length} ${human.length === 1 ? 'thing needs' : 'things need'} you in ${scope}`
    : `${scope} is waiting on ${others} ${others === 1 ? 'agent' : 'agents'}`
  return <div ref={ref} className="home-badge-list" role="dialog" aria-labelledby={title} data-which={which} style={{ left: pos.left, top: pos.top }} onKeyDown={move}
    onPointerLeave={() => onHighlightWait?.(undefined)}>
    <header id={title}><HomeIcon id={which === 'human' ? 'waits-human' : 'waits-agent'} size={12} tone={which === 'human' ? 'alert' : 'incoming'} />{heading}</header>
    <ul>
      {which === 'human' ? human.map(item => <li key={item.id} className="home-badge-list-item">
        <NeedsYouItem item={item} age={ageLabel(item.at, now)} meta={metaOf?.(item)} judge={judgeOf?.(item)}
          onPrimary={onHumanAction && (() => { onClose(); onHumanAction(item) })} onOpen={onOpenHuman && (() => { onClose(); onOpenHuman(item) })}
          onGoToAgent={onGoToAgent && (() => { onClose(); onGoToAgent(item) })} onWake={onWake && (() => { onClose(); onWake(item) })} />
      </li>) : waits.map(item => <li key={item.id} className="home-badge-wait" onPointerEnter={() => onHighlightWait?.(item)} onFocus={() => onHighlightWait?.(item)}>
        <HomeIcon id={WAIT_KIND_ICON[item.kind] ?? 'reviews'} size={12} tone="incoming" />
        <span className="home-badge-list-text" title={item.text}>{item.otherPaneId ? withProviderMark(item.text, item.otherName, providerOf(item.otherPaneId)) : item.text}</span>
        <span className="home-badge-list-meta">{[WAIT_KIND_WORD[item.kind] ?? item.kind, ageLabel(item.at, now)].filter(Boolean).join(' · ')}</span>
        {item.otherPaneId && <button type="button" data-row-action onClick={() => { onClose(); onAgentWait?.(item) }}>Go to {providerOf(item.otherPaneId) && <ProviderMark provider={providerOf(item.otherPaneId)} className="pm-gap" />}{item.otherName}</button>}
      </li>)}
    </ul>
    {which === 'human' && onOpenAll && <footer><button type="button" data-row-action onClick={() => { onClose(); onOpenAll() }}>Open all in Work</button></footer>}
  </div>
}
