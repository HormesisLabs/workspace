import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { approveBlocked, approveLabel as approveLabelFor, commandCut, isImagePath, isVideoPath, judgeCommand, judgeDecisionChoiceId, judgeOptionPictures, pairSideFor, type JudgeAccountTile, type JudgeArtifact, type JudgeCard, type JudgeCommandArtifact, type JudgePairSides } from '../../../shared/judge'
import type { OpenSize } from '../../../shared/surfaces'
import { formatAge } from '../../lib/format-age'
import { HomeIcon } from '../icons/HomeIcon'
import { ProviderMark } from '../shared/ProviderMark'
import { AccountIcon, ChevronLeftIcon, ChevronRightIcon, CloseIcon, FolderIcon, JudgeIcon, PlayIcon } from '../shared/Icons'
import { readsAsApproval } from '../../../shared/judge-approve-words'
import { JudgeVideo, JudgeVideoPair, type VideoControl } from './JudgeVideo'
import { DocumentFile, MarkdownFile, PairSideTitle, SliderBox, SliderTrack } from '../surfaces/Media'
import { AccountTiles } from './AccountTiles'
import { FullScreenCompare, type CompareEntry } from './FullScreenCompare'
import { PopOut } from '../surfaces/PopOut'
import { cardHeadline, cardKey, deckCounter, type CardMode } from './judge-deck-model'
import { compareScale, judgeDeliveryLabel, judgeFileUrl, judgeGitLabel, judgeOutcomeLabel, pairSideTitle, SLIDER_START, type JudgeIntent } from './judge-model'
import { escStep, zoomKey, type Size } from './zoom-model'
import { openInPreview, revealInFinder, useZoom, ZoomBar, ZoomPicture, ZoomView, type ZoomController } from './ZoomView'
import { fileManager } from '../../lib/platform'
import './judge.css'

/**
 * The decision card (J1, redesigned in hr-live-2 §14 addendum 2): media first and large, the question as a
 * one-line headline with a line or two of why, the provenance folded into a details row, big choices with
 * their keys, a comment that opens on Reject, and a one-second confirmation before the deck moves on.
 * Decisions go through `window.workspace.judge.decide` — main stores first, then replies to the agent — and
 * the card re-renders from JUDGE_UPDATED, so the outcome and delivery lines are live.
 *
 * Opening a card never goes to the agent: the agent is a small secondary icon in the details row.
 */
export interface JudgeDeckNav { index: number; total: number; onPrev: () => void; onNext: () => void }
const CONFIRM_MS = 1000

/** 359: what a picture IS on an option card, printed on it wherever it is shown: its option (letter + label) or Context. */
type MediaTag = { letter: string | null; label: string }
type Media =
  | { kind: 'image'; src: string; label?: string; tag?: MediaTag }
  | { kind: 'pair'; before: string; after: string; label?: string; sides: JudgePairSides }
  /** P-V5: two views side by side, each a document or an image (ticket | draft, Release view | Hold view). */
  | { kind: 'docpair'; before: string; after: string; label?: string; sides: JudgePairSides }
  | { kind: 'accounts'; from: JudgeAccountTile | null; to: JudgeAccountTile; fact: string; label?: string }
  /** 563: a video that plays on the card; two videos side by side with one play/pause. */
  | { kind: 'video'; src: string; poster?: string; label?: string; tag?: MediaTag }
  | { kind: 'videopair'; before: string; after: string; label?: string; sides: JudgePairSides }
/** 563: a `file` posted before 563 with a video extension plays too (new posts arrive as `video`). */
const isVideoFile = (a: JudgeArtifact): a is Extract<JudgeArtifact, { kind: 'file' }> => a.kind === 'file' && isVideoPath(a.snapshot)
const isVideoMedia = (m: Media | undefined): boolean => m?.kind === 'video' || m?.kind === 'videopair'
function artifactMedia(a: JudgeArtifact): Media | null {
  if (a.kind === 'image') return { kind: 'image', src: a.snapshot, label: a.label ?? baseName(a.source) }
  if (a.kind === 'video') return { kind: 'video', src: a.snapshot, label: a.label ?? baseName(a.source), ...(a.poster ? { poster: a.poster.snapshot } : {}) }
  if (isVideoFile(a)) return { kind: 'video', src: a.snapshot, label: a.label ?? baseName(a.source) }
  if (a.kind === 'pair' && a.format === 'video') return { kind: 'videopair', before: a.before.snapshot, after: a.after.snapshot, label: a.label, sides: { beforeLabel: a.beforeLabel, afterLabel: a.afterLabel, beforeChoice: a.beforeChoice, afterChoice: a.afterChoice } }
  if (a.kind === 'pair' && a.format === 'document') return { kind: 'docpair', before: a.before.snapshot, after: a.after.snapshot, label: a.label, sides: { beforeLabel: a.beforeLabel, afterLabel: a.afterLabel, beforeChoice: a.beforeChoice, afterChoice: a.afterChoice } }
  if (a.kind === 'pair') return { kind: 'pair', before: a.before.snapshot, after: a.after.snapshot, label: a.label, sides: { beforeLabel: a.beforeLabel, afterLabel: a.afterLabel, beforeChoice: a.beforeChoice, afterChoice: a.afterChoice } }
  if (a.kind === 'accounts') return { kind: 'accounts', from: a.from, to: a.to, fact: a.fact, label: a.label }
  return null
}
export function cardMedia(card: Pick<JudgeCard, 'artifacts'>): Media[] {
  return card.artifacts.map(artifactMedia).filter((m): m is Media => !!m)
}

type OptionPictures = NonNullable<ReturnType<typeof judgeOptionPictures>>
/** 359: an option card's pictures in the order the zoom steps through them: each option's own picture (tagged with its letter
 *  and label), then the Context media. `byOption` is each option's place in that list. */
export function optionMedia(card: Pick<JudgeCard, 'artifacts'>, pics: OptionPictures): { media: Media[]; byOption: Record<string, number>; context: number[] } {
  const media: Media[] = [], byOption: Record<string, number> = {}, context: number[] = []
  for (const o of pics.options) {
    const a = o.artifact === null ? undefined : card.artifacts[o.artifact]
    if (a?.kind !== 'image') continue
    byOption[o.label] = media.length
    media.push({ kind: 'image', src: a.snapshot, label: o.label, tag: { letter: o.letter, label: o.label } })
  }
  for (const i of pics.context) {
    const m = artifactMedia(card.artifacts[i])
    if (!m) continue
    context.push(media.length)
    media.push(m.kind === 'image' || m.kind === 'video' ? { ...m, tag: { letter: null, label: 'Context' } } : m)
  }
  return { media, byOption, context }
}

/** 343: the file Preview / Reveal open for what is on screen: the picture; a slider's side the bar shows most of; a document
 *  pair's side last pointed at (After until then). */
export function previewTarget(media: Media | undefined, pos: number, side: 'before' | 'after'): { path: string; side?: 'Before' | 'After' } | null {
  if (!media || media.kind === 'accounts') return null
  if (media.kind === 'image' || media.kind === 'video') return { path: media.src }
  const which = media.kind === 'pair' ? (pos >= 50 ? 'after' : 'before') : side
  return { path: which === 'after' ? media.after : media.before, side: which === 'after' ? 'After' : 'Before' }
}

export function JudgeViewer({ card, now, at, deck, size = 'default', holdMs = CONFIRM_MS, onClose, onOpenCard, onDecided }: {
  card: JudgeCard
  now: number
  /** P-V5: 'large' = the centred full view (presenting a decision); never anchored. */
  size?: OpenSize
  /** How long the decided card holds before `onDecided` (P-V6: long enough for the choice to animate in). */
  holdMs?: number
  /** Opened from a card glyph: anchored popover (152 §7). Absent: centred modal. */
  at?: { anchor: { x: number; y: number; width: number; height: number }; avoid?: { x: number; y: number; width: number; height: number } | null; opener?: Element | null } | null
  /** Present when several cards are open as a deck: counter, ←/→ between cards. */
  deck?: JudgeDeckNav | null
  onClose: () => void
  /** Jump to another version (superseded by / supersedes). */
  onOpenCard: (id: string) => void
  /** A single card: called one confirmation-second after this viewer decided it (the host closes it). */
  onDecided?: () => void
}) {
  const [mode, setMode] = useState<CardMode>('idle')
  const [comment, setComment] = useState('')
  const [pinned, setPinned] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [confirmed, setConfirmed] = useState<JudgeIntent | null>(null)
  const [mediaIndex, setMediaIndex] = useState(0)
  const [zoom, setZoom] = useState(false)
  // 359: the options' pictures side by side at one scale (C).
  const [compare, setCompare] = useState(false)
  const [fullScreen, setFullScreen] = useState<number | null>(null)
  // 284-r3 (PM P3): one bar position for the card and its zoomed view, so enlarging keeps what the founder was looking at.
  const [pairPos, setPairPos] = useState(SLIDER_START)
  // 343: the card's pictures and the enlarged view each zoom on their own; both start at the readable fit.
  const [docSide, setDocSide] = useState<'before' | 'after'>('after')
  const inline = useZoom(`${card.id}:${mediaIndex}`)
  const big = useZoom(`${card.id}:${mediaIndex}:${zoom}`)
  const fullZoom = useZoom(`${card.id}:${fullScreen}`, 'whole')
  // 343-r2 (Codex verifier F2): a document attachment in the details zooms its own text; the keys (zoom, P, Esc) follow
  // whichever the founder last pointed at or focused: an attachment, or the media area (null).
  const [focusDoc, setFocusDoc] = useState<string | null>(null)
  const docZooms = useRef(new Map<string, ZoomController>())
  const commentRef = useRef<HTMLTextAreaElement>(null)
  const popRef = useRef<HTMLElement>(null)
  // 563: the shown video (or video pair) — Space on the card plays / pauses it.
  const videoControl = useRef<VideoControl | null>(null)
  const open = card.state === 'pending'
  // 359: a card whose options show their own pictures renders them as option tiles (picture, letter + label on it, its pick).
  const optionPics = judgeOptionPictures(card)
  const options = optionPics ? optionMedia(card, optionPics) : null
  const media = options ? options.media : cardMedia(card)
  const shown = media[Math.min(mediaIndex, media.length - 1)]
  // 226: a command approval's body is the command; a card with no picture shows its first written artifact instead.
  const command = judgeCommand(card)
  const blocked = approveBlocked(card)
  // 441: on a permission card (a command) Approve allows this call once.
  const approveLabel = approveLabelFor(card)
  const inlineText = !command && !shown ? card.artifacts.find((a): a is Extract<JudgeArtifact, { kind: 'markdown' }> => a.kind === 'markdown') : undefined
  const onDoc = !zoom && !!focusDoc && docZooms.current.has(focusDoc)
  // 359: the option tiles are thumbnails; a picture zooms (and Preview opens it) once enlarged.
  const target = onDoc ? { path: focusDoc! } : command ? null : options && !zoom ? null : shown ? previewTarget(shown, pairPos, docSide) : inlineText ? { path: inlineText.snapshot } : null
  // 563: a video has no picture zoom (its player has full screen); P still opens it in Preview.
  const videoShown = !onDoc && !command && !(options && !zoom) && isVideoMedia(shown)
  const zoomable = !!target && !videoShown

  useEffect(() => { void window.workspace.judge.viewed(card.id) }, [card.id])
  useEffect(() => { setFullScreen(null); setMediaIndex(0); setZoom(false); setCompare(false) }, [card.id])
  useEffect(() => { popRef.current?.focus() }, [card.id])
  useEffect(() => { if (mode !== 'idle') commentRef.current?.focus() }, [mode])

  const decide = async (intent: JudgeIntent) => {
    if (busy || !open || confirmed) return
    const text = comment.trim()
    if (intent.choice === 'answer' && !text) { commentRef.current?.focus(); return }
    if (intent.choice === 'reject' && card.commentRequired && !text) {
      setMode('reject'); setError('A comment is required to reject')
      return
    }
    setBusy(true); setError(null)
    try {
      const r = await window.workspace.judge.decide({ id: card.id, choice: intent.choice, pick: intent.choice === 'pick' ? intent.pick : undefined, comment: text || undefined })
      if (!r.ok) { setError(r.error); return }
      setConfirmed(intent); setMode('idle')
      // 359-r2: a pick made in the opened picture or in compare lands back on the card, where the confirmation shows.
      setZoom(false); setCompare(false); setFullScreen(null)
      if (onDecided) window.setTimeout(onDecided, holdMs)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }
  const reject = () => { if (mode === 'reject') void decide({ choice: 'reject' }); else setMode('reject') }

  const onKeyDown = (e: React.KeyboardEvent) => {
    const inComment = e.target === commentRef.current
    // 563: Space on the card itself plays / pauses the video shown (a focused button or the player keeps its own Space).
    if (e.key === ' ' && e.target === popRef.current && videoShown && videoControl.current) { e.preventDefault(); e.stopPropagation(); videoControl.current.toggle(); return }
    if (videoShown && !inComment && target && zoomKey(e).kind === 'preview') { e.preventDefault(); e.stopPropagation(); openInPreview(target.path); return }
    if (!inComment && !e.metaKey && !e.ctrlKey && !e.altKey && e.key.toLowerCase() === 'f' && fullEntries.length) {
      e.preventDefault(); e.stopPropagation()
      setFullScreen(card.choices.pick.length > 0 && !zoom ? recommendedEntry : Math.max(0, fullEntries.findIndex(entry => entry.label === shown?.label)))
      return
    }
    // read at key time: an attachment's zoom changes without re-rendering the card, so its controller is fetched fresh
    const active = zoom ? big : (onDoc && docZooms.current.get(focusDoc!)) || inline
    // 343 Esc order: a zoomed picture returns to its fit, then the enlarged view closes, then (cardKey) the comment, the card.
    if (e.key === 'Escape' && (zoom || (mode === 'idle' && zoomable && active.zoomed))) {
      e.preventDefault(); e.stopPropagation()
      if (escStep({ enlarged: zoom, zoomed: zoomable && active.zoomed }) === 'reset-zoom') active.reset(); else setZoom(false)
      return
    }
    if (compare && !zoom && e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setCompare(false); return }
    if (zoomable && !inComment) {
      const k = zoomKey(e)
      const take = () => { e.preventDefault(); e.stopPropagation() }
      if (k.kind === 'in') { take(); active.zoomIn(); return }
      if (k.kind === 'out') { take(); active.zoomOut(); return }
      if (k.kind === 'reset') { take(); active.reset(); return }
      if (k.kind === 'preview' && target) { take(); openInPreview(target.path); return }
      // An arrow pans only when the picture can move on that axis; otherwise ← / → still step the deck.
      if (k.kind === 'pan' && active.panBy(k.dx, k.dy)) { take(); return }
    }
    if (zoom) { if (e.key === 'z' || e.key === 'Z') { e.preventDefault(); e.stopPropagation(); setZoom(false) } return }
    const r = cardKey(card, mode, { key: e.key, shiftKey: e.shiftKey, metaKey: e.metaKey, ctrlKey: e.ctrlKey, altKey: e.altKey, inComment, textTyped: !!comment.trim() }, deck)
    if (r.kind === 'none') return
    e.preventDefault(); e.stopPropagation()
    if (r.kind === 'close') onClose()
    else if (r.kind === 'cancel-mode') { setMode('idle'); setError(null); popRef.current?.focus() }
    else if (r.kind === 'reject-mode') setMode('reject')
    else if (r.kind === 'focus-text') commentRef.current?.focus()
    else if (r.kind === 'prev') deck?.onPrev()
    else if (r.kind === 'next') deck?.onNext()
    else if (r.kind === 'media') setMediaIndex(i => media.length ? (i + r.delta + media.length) % media.length : 0)
    else if (r.kind === 'zoom') { if (shown && shown.kind !== 'accounts' && !isVideoMedia(shown)) setZoom(true) }
    else if (r.kind === 'compare') setCompare(c => !c)
    else void decide(r.intent)
  }

  const p = card.provenance
  const git = judgeGitLabel(card)
  const delivery = judgeDeliveryLabel(card)
  const { headline, why } = cardHeadline(card)
  const others = card.artifacts.filter(a => a.kind !== 'image' && a.kind !== 'pair' && a.kind !== 'video' && !isVideoFile(a) && a.kind !== 'accounts' && a.kind !== 'command' && a !== inlineText)
  const agent = (p.agentName ?? '').replace(/\s+[—–-]\s+Agent$/, '') || 'Agent not recorded'
  // P-V6: the choice taken — just now in this viewer, or recorded — shows on its button and on its side of a pair.
  const decided = confirmed ? judgeDecisionChoiceId(confirmed.choice === 'pick' ? { choice: 'pick', pick: confirmed.pick } : { choice: confirmed.choice }) : card.decision ? judgeDecisionChoiceId(card.decision) : null
  const chosenSide = decided && (shown?.kind === 'docpair' || shown?.kind === 'videopair') ? pairSideFor(shown.sides, decided, card.choices) : null
  const choiceState = (id: string): { 'data-chosen'?: ''; 'data-faded'?: '' } => (!confirmed ? {} : id === decided ? { 'data-chosen': '' } : { 'data-faded': '' })
  const large = size === 'large' && !at?.anchor
  const enlarge = (i: number) => { setMediaIndex(i); setZoom(true) }
  // 359-r2: the option the enlarged picture IS (null for Context and older cards).
  const zoomedOption = zoom && optionPics && shown?.kind === 'image' && shown.tag?.letter
    ? (() => { const index = optionPics.options.findIndex(o => o.label === shown.tag!.label); return index < 0 ? null : { ...optionPics.options[index], index } })()
    : null
  // One pick button, in the footer or (359) on its option's tile.
  const pickButton = (opt: string, i: number, text?: string, staged = false) => {
    const why = card.choices.disabled?.[opt]
    // ↵ approves whenever Approve is on offer (judge-model); only otherwise does it take the default pick (234).
    const isDefault = card.choices.defaultPick === opt && !(card.choices.approve && !blocked)
    const note = card.choices.pickInfo?.[opt]?.note
    return (
      <button key={opt} className="jd-choice jd-pick" aria-label={opt} onClick={() => { if (!why) void decide({ choice: 'pick', pick: opt }) }} disabled={busy || !!why || !!confirmed || !open} {...choiceState(opt)} aria-disabled={why ? true : undefined} data-disabled={why ? '' : undefined} data-default={isDefault ? '' : undefined} title={why ?? `${opt}${note ? ` · ${note}` : ''} (${staged ? '↵' : `${isDefault ? '↵ or ' : ''}${i + 1}`})`}>
        <ChosenCheck /><span className="jd-choice-label">{text ?? opt}</span><kbd>{staged || isDefault ? '↵' : i + 1}</kbd>
      </button>
    )
  }
  const tileOf = (o: OptionPictures['options'][number], i: number) => ({
    ...o, src: options?.byOption[o.label] !== undefined ? (media[options.byOption[o.label]] as Extract<Media, { kind: 'image' }>).src : null,
    recommended: card.choices.defaultPick === o.label, disabled: card.choices.disabled?.[o.label],
    state: choiceState(o.label), pick: pickButton(o.label, i, `Pick ${o.letter} · ${o.label}`),
    onEnlarge: options?.byOption[o.label] !== undefined ? () => enlarge(options.byOption[o.label]) : undefined,
  })
  const pairedOptions = !optionPics && card.choices.pick.map(label => {
    const pair = media.find(m => m.kind === 'pair' && pairSideFor(m.sides, label, card.choices))
    return pair?.kind === 'pair' ? { label, pair, side: pairSideFor(pair.sides, label, card.choices)! } : null
  })
  const fullEntries: CompareEntry[] = optionPics ? optionPics.options.map((o, i) => {
    const artifact = o.artifact === null ? undefined : card.artifacts[o.artifact]
    return {
      label: o.label, note: card.choices.disabled?.[o.label] ?? o.note, recommended: card.choices.defaultPick === o.label, src: artifact?.kind === 'image' ? artifact.snapshot : undefined,
      action: pickButton(o.label, i, `Pick ${o.letter} · ${o.label}`, true),
      pick: () => { if (!card.choices.disabled?.[o.label]) void decide({ choice: 'pick', pick: o.label }) },
    }
  }) : pairedOptions && pairedOptions.length && pairedOptions.every(Boolean) ? pairedOptions.map((o, i) => ({
    label: o!.label, note: card.choices.disabled?.[o!.label] ?? card.choices.pickInfo?.[o!.label]?.note, recommended: card.choices.defaultPick === o!.label,
    content: <MediaView media={o!.pair} zoom={fullZoom} fullFit zoomed choices={card.choices} pos={pairPos} onPos={setPairPos} />,
    onSelect: () => setPairPos(o!.side === 'before' ? 0 : 100),
    action: pickButton(o!.label, i, undefined, true),
    pick: () => { if (!card.choices.disabled?.[o!.label]) void decide({ choice: 'pick', pick: o!.label }) },
  })) : media.filter(m => m.kind === 'image' || m.kind === 'pair').map(m => ({
    label: m.label ?? 'Picture', src: m.kind === 'image' ? m.src : undefined,
    content: <MediaView media={m} zoom={fullZoom} fullFit zoomed choices={card.choices} pos={pairPos} onPos={setPairPos} side={docSide} onSide={setDocSide} />,
    action: open ? <>{card.choices.pick.map((opt, i) => pickButton(opt, i))}{card.choices.approve && <button type="button" className="jd-choice" disabled={busy || !!blocked || !!confirmed} onClick={() => void decide({ choice: 'approve' })}>{approveLabel}</button>}{card.choices.reject && <button type="button" className="jd-choice" disabled={busy || !!confirmed} onClick={() => { setFullScreen(null); reject() }}>Reject</button>}</> : undefined,
    pick: card.choices.approve && !blocked ? () => void decide({ choice: 'approve' }) : undefined,
  }))
  const recommendedEntry = Math.max(0, fullEntries.findIndex(e => e.label === card.choices.defaultPick))
  const openAgent = () => { onClose(); window.dispatchEvent(new CustomEvent('workspace-navigate', { detail: { domainId: p.projectId ?? undefined, tabId: p.tabId ?? undefined, paneId: p.paneId } })) }

  const nav = deck && deck.total > 1 ? (
    <span className="judge-deck-nav" role="group" aria-label="Decisions">
      <button type="button" onClick={deck.onPrev} disabled={deck.index === 0} aria-label="Previous decision" title="Previous (←)"><ChevronLeftIcon size="sm" /></button>
      <span className="judge-deck-count" aria-live="polite">{deckCounter(deck.index, deck.total)}</span>
      <button type="button" onClick={deck.onNext} disabled={deck.index >= deck.total - 1} aria-label="Next decision" title="Next (→)"><ChevronRightIcon size="sm" /></button>
    </span>
  ) : null

  return (
    <PopOut popRef={popRef} label={deck ? `Decision ${deckCounter(deck.index, deck.total)}: ${card.question}` : `Judge: ${card.question}`} className="jd-card" width={deck ? 760 : 720} maxHeightVh={78} onClose={onClose} onKeyDown={onKeyDown} data-state={card.state} anchor={at?.anchor} avoid={at?.avoid} opener={at?.opener} pinKey={`judge:${card.id}`} sizeKey={large ? 'judge:large' : undefined} pinned={pinned} onPin={setPinned} floating={at?.anchor ? undefined : large ? 'judge-large' : 'judge-deck'} header={undefined} data-deck={deck ? '' : undefined} data-size={large ? 'large' : undefined} data-decided={confirmed ? '' : undefined}>
      <header className="jd-head">
        <span className="jd-kind" title={card.blocking && open ? 'A decision for you · the agent is blocked on it' : 'A decision for you'} data-blocking={card.blocking && open || undefined}><JudgeIcon size="sm" /></span>
        <h2 className="jd-headline" title={card.question}>{headline}</h2>
        {nav}
        {fullEntries.length > 0 && <button type="button" className="jd-zbtn jd-fullscreen-open" aria-label="Compare full screen" onClick={() => setFullScreen(recommendedEntry)}>Compare full screen <kbd>F</kbd></button>}
        <button className="jd-icon-btn" onClick={onClose} aria-label="Close" title="Close (Esc)"><CloseIcon size="sm" /></button>
        {why && <p className="jd-why">{why}</p>}
      </header>

      {!open && !confirmed && (
        <div className="judge-banner" data-state={card.state}>
          <strong>{judgeOutcomeLabel(card)}</strong>
          {card.decision && <span> · {formatAge(now - Date.parse(card.decision.decidedAt))} ago{card.decision.comment ? ` · “${card.decision.comment}”` : ''}</span>}
          {card.supersededBy && <button onClick={() => onOpenCard(card.supersededBy!)}>Open the newer version</button>}
        </div>
      )}

      {/* 234: never a placeholder — a card with no picture, command or text has no media area (only its confirmation). */}
      {(command || shown || inlineText || confirmed) && <div className="jd-media" data-count={media.length} data-options={options ? optionPics!.options.length : undefined} onPointerEnter={() => setFocusDoc(null)} onFocus={() => setFocusDoc(null)} onDoubleClickCapture={e => { if (fullEntries.length && (e.target as HTMLElement).tagName === 'IMG') { e.preventDefault(); e.stopPropagation(); setFullScreen(Math.max(0, fullEntries.findIndex(item => item.src && judgeFileUrl(item.src) === (e.target as HTMLImageElement).getAttribute('src')))) } }}>
        {command ? <CommandView command={command} onOpenAgent={p.paneId ? openAgent : undefined} />
          : options ? <OptionTiles tiles={optionPics!.options.map(tileOf)} context={options.context.map(i => ({ media: media[i], onEnlarge: () => enlarge(i) }))} onCompare={() => setCompare(true)} />
          : shown ? <MediaView media={shown} zoom={inline} onZoom={shown.kind === 'accounts' || isVideoMedia(shown) ? undefined : () => setZoom(true)} now={now} chosenSide={chosenSide} choices={card.choices} pos={pairPos} onPos={setPairPos} side={docSide} onSide={setDocSide} control={videoControl} />
          : inlineText ? <div className="jd-inline-text"><ZoomText zoom={inline} label={inlineText.label ?? 'Document'}><MarkdownFile path={inlineText.snapshot} label={inlineText.label} /></ZoomText><div className="jd-inline-bar"><ZoomBar zoom={inline} file={inlineText.snapshot} docs /></div></div>
          : null}
        {!options && media.length > 1 && (
          <div className="jd-strip" role="tablist" aria-label="Pictures">
            {media.map((m, i) => (
              <button key={i} role="tab" aria-selected={i === mediaIndex} className="jd-thumb" onClick={() => setMediaIndex(i)} title={m.label ?? `Picture ${i + 1}`}>
                <MediaThumb media={m} />
                {(m.kind === 'pair' || m.kind === 'docpair' || m.kind === 'videopair') && <span className="jd-thumb-pair" aria-hidden>⇄</span>}
              </button>
            ))}
            <span className="jd-strip-keys" aria-hidden>[ ]</span>
          </div>
        )}
        {confirmed && (
          // With the chosen side on screen the confirmation is a pill over the OTHER (faded) side, so the chosen one stays in view (P-V6).
          <div className="jd-confirm" role="status" data-choice={confirmed.choice} data-over={chosenSide ? 'pill' : undefined} data-on={chosenSide ? (chosenSide === 'before' ? 'after' : 'before') : undefined}>
            <HomeIcon id={confirmed.choice === 'reject' ? 'failed' : 'passed'} size={20} />
            <span>{confirmed.choice === 'approve' ? (command ? 'Allowed this time' : 'Approved') : confirmed.choice === 'reject' ? 'Rejected' : confirmed.choice === 'answer' ? 'Answered in text' : `Picked ${confirmed.pick}`}</span>
          </div>
        )}
      </div>}

      <details className="jd-details" onToggle={(e) => { if (!(e.currentTarget as HTMLDetailsElement).open) setFocusDoc(null) }}>
        <summary>
          <HomeIcon id="more" size={12} />
          {/* A key is an agent's handle for its card; a card Workspace posted (no pane) shows only its version — its key is internal. */}
          <span className="jd-meta">{p.agentName && <ProviderMark provider={p.provider} className="pm-gap" />}{[agent, p.projectName, p.group, card.key && p.paneId ? `${card.key} v${card.version}` : `v${card.version}`, git, `${formatAge(now - Date.parse(card.createdAt))} ago`].filter(Boolean).join(' · ')}</span>
          {others.length > 0 && <span className="jd-files" title={`${others.length} more file${others.length === 1 ? '' : 's'}`}><HomeIcon id="surface" size={12} />{others.length}</span>}
        </summary>
        <div className="jd-details-body">
          <p className="jd-question">{card.question}</p>
          {card.supersedes && <p className="judge-lineage">Replaces v{card.version - 1} <button onClick={() => onOpenCard(card.supersedes!)}>Open v{card.version - 1}</button></p>}
          {p.paneId && <button className="jd-agent" onClick={openAgent} title={`Open ${agent}'s pane`}><HomeIcon id="worker" size={12} /><ProviderMark provider={p.provider} className="pm-gap" />{agent}</button>}
          {others.map((a, i) => <OtherArtifact key={i} artifact={a} active={a.kind === 'markdown' && focusDoc === a.snapshot} onActivate={setFocusDoc} zooms={docZooms.current} />)}
          {delivery && <p className="judge-delivery" data-delivery={card.delivery.state}>{delivery}</p>}
        </div>
      </details>

      {(open || confirmed) && (
        <footer className="jd-foot" data-decided={confirmed ? '' : undefined}>
          {/* 343 (founder, 6 Oct: "I need to be able to give text input as well"): every open card has a text box beside its
              choices. A choice carries the text as its note; ↵ in the box (or Send) sends the text alone as the answer. */}
          {open && !confirmed && (
            <div className="jd-comment-row" data-mode={mode}>
              <textarea ref={commentRef} className="judge-comment" rows={mode === 'idle' ? 1 : 2} value={comment} onChange={(e) => setComment(e.target.value)} disabled={busy} aria-label={mode === 'reject' ? 'Why reject' : mode === 'comment' ? 'Comment' : 'Answer or note'}
                placeholder={mode === 'reject' ? (card.commentRequired ? 'Why? (required) — ↵ sends the reject' : 'Why? — ↵ sends the reject') : mode === 'comment' ? 'Comment — ↵ approves with it' : 'Answer in text, or a note for your choice — ↵ sends · ⇧↵ new line (T)'} />
              {mode === 'idle' && comment.trim() && <button type="button" className="jd-answer-send" onClick={() => void decide({ choice: 'answer' })} disabled={busy} aria-label="Send answer" title="Send the text as your answer (↵ in the box)">Send <kbd>↵</kbd></button>}
            </div>
          )}
          {/* 563 (founder: "perfect", "looks good", "ok ship", "da"): a typed answer that clearly approves offers Approve, with the
              text as its note. One click by him records it; the text alone never approves (↵ still sends it as an answer). */}
          {open && !confirmed && mode === 'idle' && card.choices.approve && !blocked && readsAsApproval(comment.trim()) && (
            <div className="jd-count-approve">
              <button type="button" className="jd-count-approve-btn" onClick={() => void decide({ choice: 'approve' })} disabled={busy} title="Record Approve, with your text as its note">
                <HomeIcon id="passed" size={16} />Count as approve?
              </button>
            </div>
          )}
          {error && <p className="judge-error" role="alert">{error}</p>}
          {/* 441 r2: a permission card's "Allow for this agent" takes its own row above Reject and "Allow (this time)". */}
          <div className="jd-choices" data-outcomes={!options && card.choices.pick.some((o) => o.length > 24) ? '' : undefined}
            data-standing={!options && command && card.choices.approve && card.choices.pick.length ? '' : undefined}>
            {/* 359: an option card's picks sit on their tiles, each under its own picture. */}
            {!options && card.choices.pick.map((opt, i) => pickButton(opt, i))}
            {card.choices.reject && (
              <button className="jd-choice jd-reject" aria-label={mode === 'reject' ? 'Send reject' : 'Reject'} data-armed={mode === 'reject' || undefined} onClick={reject} disabled={busy || !!confirmed} {...choiceState('reject')} title={mode === 'reject' ? 'Send the reject (↵ in the comment)' : 'Reject (⌫) — opens a comment'}>
                <ChosenCheck /><HomeIcon id="failed" size={16} /><span className="jd-choice-label">{mode === 'reject' ? 'Send reject' : 'Reject'}</span><kbd>{mode === 'reject' ? '↵' : '⌫'}</kbd>
              </button>
            )}
            {card.choices.approve && mode !== 'reject' && !confirmed && (
              <button className="jd-comment-toggle jd-icon-btn" onClick={() => setMode(mode === 'comment' ? 'idle' : 'comment')} aria-pressed={mode === 'comment'} title="Add a comment to the approval">
                <HomeIcon id="message-waiting" size={16} />
              </button>
            )}
            {card.choices.approve && (
              <button className="jd-choice jd-approve" aria-label={approveLabel} onClick={() => void decide({ choice: 'approve' })} disabled={busy || mode === 'reject' || !!confirmed || !!blocked} {...choiceState('approve')} title={blocked ?? (command ? 'Allow this call once (↵): the same command asks again next time' : 'Approve (↵)')}>
                <ChosenCheck /><HomeIcon id="passed" size={16} /><span className="jd-choice-label">{approveLabel}</span><kbd>↵</kbd>
              </button>
            )}
          </div>
        </footer>
      )}

      {compare && options && (
        <CompareView tiles={optionPics!.options.map(tileOf)} onClose={() => setCompare(false)} />
      )}
      {fullScreen !== null && fullEntries.length > 0 && <FullScreenCompare key={card.id} entries={fullEntries} initial={fullScreen} error={error} onClose={() => setFullScreen(null)} />}

      {zoom && shown && (
        <div className="jd-zoom" role="dialog" aria-label="Zoomed picture" onClick={() => setZoom(false)} data-pick={zoomedOption && (open || confirmed) ? '' : undefined}>
          {/* 343: the stage is the picture's pan and zoom area; only the close button and Esc leave it. */}
          <div className="jd-zoom-stage" onClick={(e) => e.stopPropagation()}><MediaView media={shown} zoom={big} zoomed choices={card.choices} pos={pairPos} onPos={setPairPos} side={docSide} onSide={setDocSide} /></div>
          {/* 359: the enlarged picture still says what it is. */}
          {shown.kind === 'image' && shown.tag && <OptionTag tag={shown.tag} className="jd-zoom-tag" />}
          {/* 359-r2 (founder, 7 Oct: "pick under image and ability to zoom in on image"): the opened option keeps its Pick, so
              he can decide while zoomed. */}
          {zoomedOption && (open || confirmed) && <div className="jd-zoom-pick" onClick={(e) => e.stopPropagation()}>{pickButton(zoomedOption.label, zoomedOption.index, `Pick ${zoomedOption.letter} · ${zoomedOption.label}`)}</div>}
          <button className="jd-icon-btn jd-zoom-close" onClick={() => setZoom(false)} aria-label="Close zoom" title="Close (Esc)"><CloseIcon size="sm" /></button>
        </div>
      )}
    </PopOut>
  )
}

type Tile = OptionPictures['options'][number] & {
  src: string | null; recommended: boolean; disabled?: string
  state: { 'data-chosen'?: ''; 'data-faded'?: '' }; pick: React.ReactNode; onEnlarge?: () => void
}

/** 359: the letter and the label, printed on the picture itself. */
function OptionTag({ tag, className = '' }: { tag: MediaTag; className?: string }) {
  return (
    <span className={`jd-opt-tag ${className}`.trim()} data-context={tag.letter === null || undefined}>
      {tag.letter !== null && <b className="jd-opt-letter">{tag.letter}</b>}<span className="jd-opt-name">{tag.label}</span>
    </span>
  )
}

/**
 * 359 (founder, 7 Oct: "they'll show me 5 images and ask option a b c, hard to track which is which"): one tile per option:
 * its own picture with the letter and label printed on it, its note, and its pick button under it. A click on the picture
 * enlarges it (343's zoom). Pictures no option takes sit apart, labelled Context.
 */
function OptionTiles({ tiles, context, onCompare }: { tiles: Tile[]; context: Array<{ media: Media; onEnlarge: () => void }>; onCompare: () => void }) {
  const pictured = tiles.filter(t => t.src).length
  return (
    <div className="jd-options-area">
      <div className="jd-options" role="group" aria-label="Options" data-n={tiles.length}>
        {tiles.map(t => (
          <section key={t.label} className="jd-opt" aria-label={`Option ${t.letter}: ${t.label}`} data-recommended={t.recommended || undefined} data-disabled={t.disabled ? '' : undefined} {...t.state}>
            {t.src && t.onEnlarge
              ? <button type="button" className="jd-opt-pic" onClick={t.onEnlarge} aria-label={`Enlarge ${t.letter}: ${t.label}`} title={`${t.letter} · ${t.label}: click to enlarge`}>
                  <img src={judgeFileUrl(t.src)} alt={`${t.letter}: ${t.label}`} draggable={false} />
                  <OptionTag tag={{ letter: t.letter, label: t.label }} />
                  {t.recommended && <span className="jd-opt-rec">Recommended</span>}
                  {/* 359-r2: the picture opens large; this says so */}
                  <span className="jd-opt-zoom" aria-hidden><HomeIcon id="fit" size={12} /></span>
                </button>
              : <div className="jd-opt-pic" data-none="">
                  <span className="jd-opt-none">No picture</span>
                  <OptionTag tag={{ letter: t.letter, label: t.label }} />
                  {t.recommended && <span className="jd-opt-rec">Recommended</span>}
                </div>}
            {/* 359-r2 (founder: "pick under image"): the Pick sits directly under its picture, the note after it. */}
            {t.pick}
            {(t.note || t.disabled) && <p className="jd-opt-note">{t.disabled ?? t.note}</p>}
          </section>
        ))}
      </div>
      {(context.length > 0 || pictured >= 2) && (
        <div className="jd-opt-bar">
          {context.length > 0 && (
            <div className="jd-context" role="group" aria-label="Context">
              <span className="jd-context-word">Context</span>
              {context.map((c, i) => (
                <button key={i} type="button" className="jd-thumb jd-context-thumb" onClick={c.onEnlarge} aria-label={`Context: ${c.media.label ?? `picture ${i + 1}`}`} title={`Context · ${c.media.label ?? `picture ${i + 1}`}: not an option`}>
                  <MediaThumb media={c.media} />
                </button>
              ))}
            </div>
          )}
          {pictured >= 2 && <button type="button" className="jd-zbtn jd-compare-btn" onClick={onCompare} title="Compare the options side by side at the same scale (C)">Side by side <kbd>C</kbd></button>}
        </div>
      )}
    </div>
  )
}

/** 359: compare mode: every option's picture side by side at ONE scale (compareScale), its letter and label always on it,
 *  its pick under it. A click on a picture enlarges it; Esc or Close leaves. */
function CompareView({ tiles, onClose }: { tiles: Tile[]; onClose: () => void }) {
  const rowRef = useRef<HTMLDivElement>(null)
  const [row, setRow] = useState<Size>({ w: 0, h: 0 })
  const [natural, setNatural] = useState<Record<string, Size>>({})
  useLayoutEffect(() => {
    const el = rowRef.current
    if (!el) return
    const measure = () => setRow({ w: el.clientWidth, h: el.clientHeight })
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  // the row's column gap (judge.css .jd-compare-row)
  const GAP = 16
  const cell = { w: (row.w - GAP * (tiles.length - 1)) / tiles.length, h: row.h }
  const k = compareScale(cell, tiles.filter(t => t.src).map(t => natural[t.label]))
  return (
    <div className="jd-compare" role="dialog" aria-label="Compare the options">
      <header className="jd-compare-head">
        <span>Compare · {tiles.length} options at the same scale{k !== null ? ` (${Math.round(k * 100)} %)` : ''}</span>
        <button className="jd-icon-btn jd-zoom-close" onClick={onClose} aria-label="Close compare" title="Close (Esc)"><CloseIcon size="sm" /></button>
      </header>
      <div className="jd-compare-row" ref={rowRef} data-n={tiles.length}>
        {tiles.map(t => {
          const n = natural[t.label]
          const size = k !== null && n ? { width: Math.round(n.w * k), height: Math.round(n.h * k) } : undefined
          return (
            <div key={t.label} className="jd-compare-cell" data-sized={size ? '' : undefined}>
              {t.src && t.onEnlarge
                ? <button type="button" className="jd-compare-pic" style={size} onClick={t.onEnlarge} aria-label={`Enlarge ${t.letter}: ${t.label}`} {...t.state}>
                    <img src={judgeFileUrl(t.src)} alt={`${t.letter}: ${t.label}`} draggable={false} onLoad={(e) => { const img = e.currentTarget; if (img.naturalWidth > 0) setNatural(m => ({ ...m, [t.label]: { w: img.naturalWidth, h: img.naturalHeight } })) }} />
                    <OptionTag tag={{ letter: t.letter, label: t.label }} />
                    {t.recommended && <span className="jd-opt-rec">Recommended</span>}
                  </button>
                : <div className="jd-compare-pic" data-none="" {...t.state}><span className="jd-opt-none">No picture</span><OptionTag tag={{ letter: t.letter, label: t.label }} /></div>}
            </div>
          )
        })}
      </div>
      <div className="jd-compare-picks" data-n={tiles.length}>
        {tiles.map(t => <div key={t.label} className="jd-compare-foot">{t.pick}{(t.note || t.disabled) && <p className="jd-opt-note">{t.disabled ?? t.note}</p>}</div>)}
      </div>
    </div>
  )
}

/** A strip / Context thumbnail: the picture, a pair's After, a video's poster or (563) a play glyph — never a video file in an <img>. */
function MediaThumb({ media: m }: { media: Media }) {
  if (m.kind === 'accounts') return <AccountIcon size="sm" />
  if (m.kind === 'docpair') return <HomeIcon id="surface" size={16} />
  if (m.kind === 'video' && m.poster) return <img src={judgeFileUrl(m.poster)} alt="" />
  if (m.kind === 'video' || m.kind === 'videopair') return <span className="jd-thumb-video" aria-label="Video"><PlayIcon size="sm" /></span>
  return <img src={judgeFileUrl(m.kind === 'pair' ? m.after : m.src)} alt="" />
}

/** The check a chosen button gains (P-V6); hidden by CSS until the card is decided. */
function ChosenCheck() {
  return <span className="jd-chosen-check" aria-hidden><HomeIcon id="passed" size={12} /></span>
}

/** 343: a document side's text zoom: the free scale relative to the fit (100 % at the fit). */
function textZoom(zoom: ZoomController): React.CSSProperties {
  return { '--jd-doc-zoom': zoom.zoomed && zoom.fitScale > 0 ? zoom.scale / zoom.fitScale : 1 } as React.CSSProperties
}

/**
 * 343-r3: document text in a zoom view, with a picture's gestures: ⌥/⌘ + wheel and a pinch zoom the text, the view scrolls,
 * and it is registered with its controller, so the arrows pan it and a document pair's sides scroll together. A drag selects
 * text at the fit and pans once the text is zoomed (Space + drag pans at any zoom). For text the fit IS 100 %, so a
 * double-click on zoomed text returns it there; at the fit a double-click stays the native word select.
 */
function ZoomText({ zoom, label, children }: { zoom: ZoomController; label: string; children: React.ReactNode }) {
  return (
    <ZoomView zoom={zoom} natural={null} className="jd-zv-text" dragPan={zoom.zoomed ? 'always' : 'space'} onDoubleClick={() => { if (zoom.zoomed) zoom.reset() }} label={label}>
      <div className="jd-zoom-text" style={textZoom(zoom)}>{children}</div>
    </ZoomView>
  )
}

/** Preview and Reveal for one file, small (a document side's header, an attachment row). */
function FileActions({ path, what }: { path: string; what?: string }) {
  const name = what ? `${what} ` : ''
  return (
    <span className="jd-file-actions">
      <button type="button" className="jd-zbtn jd-zopen" onClick={() => openInPreview(path)} aria-label={`Open ${name}in Preview`} title={`Open ${name}in Workspace's Preview · the card stays open`}>Preview</button>
      <button type="button" className="jd-zbtn" onClick={() => revealInFinder(path)} aria-label={`Reveal ${name}in ${fileManager}`} title={`Reveal ${name}in ${fileManager}`}><FolderIcon size="sm" /></button>
    </span>
  )
}

/** The slider's two pictures share one view, sized to the larger of the two (both are drawn contain inside it). */
function pairNatural(n: { before?: Size & { src: string }; after?: Size & { src: string } }, before: string, after: string): Size | null {
  const sizes = [n.before?.src === before ? n.before : null, n.after?.src === after ? n.after : null].filter((x): x is Size & { src: string } => !!x)
  return sizes.length ? { w: Math.max(...sizes.map(x => x.w)), h: Math.max(...sizes.map(x => x.h)) } : null
}

function MediaView({ media, zoom, onZoom, fullFit = false, zoomed = false, now = Date.now(), chosenSide = null, choices, pos = SLIDER_START, onPos = () => {}, side = 'after', onSide = () => {}, control }: { media: Media; zoom: ZoomController; onZoom?: () => void; fullFit?: boolean; zoomed?: boolean; now?: number; chosenSide?: 'before' | 'after' | null; choices?: Pick<JudgeCard['choices'], 'pick'>; pos?: number; onPos?: (pos: number) => void; side?: 'before' | 'after'; onSide?: (side: 'before' | 'after') => void; control?: React.MutableRefObject<VideoControl | null> }) {
  const [natural, setNatural] = useState<{ before?: Size & { src: string }; after?: Size & { src: string } }>({})
  if (media.kind === 'accounts') return <AccountTiles from={media.from} to={media.to} fact={media.fact} now={now} />
  // 563: videos play here; Preview / Finder stay one click away beside the player.
  if (media.kind === 'video') return <JudgeVideo src={media.src} poster={media.poster} label={zoomed ? undefined : media.label} actions={<FileActions path={media.src} what="video" />} control={control} />
  if (media.kind === 'videopair') {
    const shownSide = side === 'before' ? media.before : media.after
    return <JudgeVideoPair key={`${media.before}|${media.after}`} before={media.before} after={media.after} sides={media.sides} choices={choices} label={zoomed ? undefined : media.label} chosenSide={chosenSide} active={side} onActive={onSide} control={control}
      actions={<FileActions path={shownSide} what={side === 'before' ? 'Before' : 'After'} />} />
  }
  const target = previewTarget(media, pos, side)
  // a document pair's sides carry their own Preview / Finder in their headers (P opens the side last pointed at)
  const bar = <ZoomBar zoom={zoom} file={media.kind === 'docpair' ? null : target?.path} fileLabel={target?.side} onEnlarge={zoomed ? undefined : onZoom} docs={media.kind === 'docpair' && !isImagePath(media.before) && !isImagePath(media.after)} />
  if (media.kind === 'docpair') {
    const docSide = (which: 'before' | 'after') => {
      // 284: the header always says which side it is (BEFORE / AFTER, then the author's label); an option pair keeps its labels.
      const title = pairSideTitle(which, media.sides, choices)
      const label = [title.word, title.label].filter(Boolean).join(' · ')
      const state = chosenSide === which ? 'chosen' : chosenSide ? 'faded' : undefined
      const path = which === 'before' ? media.before : media.after
      return (
        <div className="jd-doc" data-side={which} data-choice-state={state} data-active={side === which || undefined} onPointerEnter={() => onSide(which)} onFocus={() => onSide(which)}>
          <header className="jd-doc-head"><span><PairSideTitle which={which} sides={media.sides} choices={choices} /></span><span className="jd-chosen-check" aria-hidden><HomeIcon id="passed" size={12} /></span></header>
          {/* beside the header, not in it: the header is the side's name (284) */}
          <div className="jd-doc-actions"><FileActions path={path} what={which === 'before' ? 'Before' : 'After'} /></div>
          {/* 343: an image side zooms and pans with the other side (one controller); a document side scales its text. */}
          {isImagePath(path) ? <div className="jd-doc-image"><ZoomPicture zoom={zoom} src={judgeFileUrl(path)} alt={label} /></div> : <ZoomText zoom={zoom} label={label}><DocumentFile path={path} /></ZoomText>}
        </div>
      )
    }
    return (
      <figure className="jd-figure jd-docpair" data-zoomed={zoomed || undefined} data-chosen-side={chosenSide ?? undefined}>
        <div className="jd-docpair-row">{docSide('before')}{docSide('after')}</div>
        <figcaption>{!zoomed && media.label}{bar}</figcaption>
      </figure>
    )
  }
  if (media.kind === 'image') {
    return (
      <figure className="jd-figure jd-picture" data-zoomed={zoomed || undefined}>
        <ZoomPicture zoom={zoom} src={judgeFileUrl(media.src)} alt={media.label ?? 'Picture'} />
        <figcaption>{!zoomed && media.label}{bar}</figcaption>
      </figure>
    )
  }
  const before = judgeFileUrl(media.before), after = judgeFileUrl(media.after)
  return (
    <figure className="jd-figure jd-pair" data-zoomed={zoomed || undefined}>
      {/* 343: both pictures are one view, so they zoom and pan together. At a whole fit the box is the media area, as 271 made
          it; a tall pair takes the readable width fit and scrolls (r2). A click drags the bar, so panning is Space + drag (or
          the wheel, the arrows); a double-click toggles 100 % ⇄ fit like every picture (r2: the brief), and Z enlarges. */}
      <ZoomView zoom={zoom} natural={pairNatural(natural, before, after)} fills={!fullFit} dragPan="space" onDoubleClick={(a) => zoom.toggleActual(a)} label={media.label ?? 'Before and after'}>
        <SliderBox className="judge-slider jd-slider" before={before} after={after} pos={pos} onPos={onPos} onNatural={(which, size) => setNatural(n => ({ ...n, [which]: { ...size, src: which === 'before' ? before : after } }))} title={'Drag toward AFTER to see After · double-click: 100 % ⇄ fit · Space + drag pans' + (onZoom ? ' · Z enlarges' : '')} />
      </ZoomView>
      <SliderTrack pos={pos} onPos={onPos} sides={media.sides} choices={choices} />
      <figcaption>{!zoomed && media.label}{bar}</figcaption>
    </figure>
  )
}

/** 343-r2: a document attachment: its text zooms (its own controller, text zoom like a document side), with Preview and
 *  Finder; pointing at or focusing it makes it the target of the zoom keys and P. */
function DocAttachment({ artifact, active, onActivate, zooms }: { artifact: Extract<JudgeArtifact, { kind: 'markdown' }>; active: boolean; onActivate: (path: string) => void; zooms: Map<string, ZoomController> }) {
  const zoom = useZoom(artifact.snapshot)
  useLayoutEffect(() => { zooms.set(artifact.snapshot, zoom) })
  useEffect(() => () => { zooms.delete(artifact.snapshot) }, [zooms, artifact.snapshot])
  return (
    <div className="jd-attachment" data-active={active || undefined} onPointerEnter={() => onActivate(artifact.snapshot)} onFocus={() => onActivate(artifact.snapshot)}>
      <ZoomText zoom={zoom} label={artifact.label ?? baseName(artifact.source)}><MarkdownFile path={artifact.snapshot} label={artifact.label ?? baseName(artifact.source)} /></ZoomText>
      <div className="jd-attachment-bar"><ZoomBar zoom={zoom} file={artifact.snapshot} docs /></div>
    </div>
  )
}

function OtherArtifact({ artifact, active = false, onActivate = () => {}, zooms }: { artifact: JudgeArtifact; active?: boolean; onActivate?: (path: string) => void; zooms: Map<string, ZoomController> }) {
  switch (artifact.kind) {
    case 'markdown': return <DocAttachment artifact={artifact} active={active} onActivate={onActivate} zooms={zooms} />
    case 'file': return (
      <div className="judge-file">
        <span>{artifact.label ?? baseName(artifact.source)}</span>
        <button onClick={() => openInPreview(artifact.snapshot)}>Open in Preview</button>
        <button onClick={() => revealInFinder(artifact.snapshot)} aria-label={`Reveal in ${fileManager}`} title={`Reveal in ${fileManager}`}><FolderIcon size="sm" /></button>
      </div>
    )
    case 'url': return (
      <div className="judge-file">
        <span>{artifact.label ?? artifact.url}</span>
        <button onClick={() => void openLocalUrl(artifact.url)}>Open</button>
      </div>
    )
    default: return null
  }
}

/** Local URLs only (the store refuses anything else): http(s) on loopback goes
 *  to the default browser; file: opens the path like a terminal link. */
function openLocalUrl(url: string): Promise<unknown> {
  if (url.startsWith('file:')) {
    try { return window.workspace.openPath(decodeURIComponent(new URL(url).pathname)) } catch { return Promise.resolve() }
  }
  return window.workspace.openExternalUrl(url)
}

function baseName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path
}

/** 226: a command approval's body — the exact command, never a picture slot. Monospace, wraps, scrolls when long, one
 *  click to copy; the tool, where it runs and the agent's stated reason. A command that could not be named says so,
 *  and the way to see it is the agent's pane (Approve is blocked: approveBlocked). */
function CommandView({ command, onOpenAgent }: { command: JudgeCommandArtifact; onOpenAgent?: () => void }) {
  const [copied, setCopied] = useState(false)
  // 226-r2: the command is whole unless `total` says the card holds only its start; then the card says so, Copy says what
  // it copies, and Approve is blocked (approveBlocked) — the whole command is in the agent's pane.
  const cut = commandCut(command)
  const copy = () => { void navigator.clipboard?.writeText(command.command ?? '').then(() => { setCopied(true); window.setTimeout(() => setCopied(false), 1500) }, () => undefined) }
  return (
    <section className="jd-command" role="region" aria-label="Command">
      <div className="jd-command-meta">
        <span className="jd-command-tool">{command.tool}</span>
        {command.cwd && <span className="jd-command-cwd" title="Runs in this folder">{command.cwd}</span>}
      </div>
      {/* Said before the command, so it is read first. */}
      {cut && <p className="jd-command-unnamed" role="alert">
            Only the first {cut.shown.toLocaleString('en-US')} of {cut.total.toLocaleString('en-US')} characters are shown, so it can't be approved here.
            {onOpenAgent && <button type="button" onClick={onOpenAgent}>Open the agent</button>}
          </p>}
      {command.command && <div className="jd-command-body">
            <pre><code>{command.command}</code></pre>
            <button type="button" className="jd-command-copy" onClick={copy} aria-label={cut ? `Copy the first ${cut.shown.toLocaleString('en-US')} characters` : 'Copy command'} title={cut ? 'Copies only the part shown here' : 'Copy the command'}>{copied ? 'Copied' : 'Copy'}</button>
          </div>}
      {!command.command && <p className="jd-command-unnamed" role="alert">
            The command could not be named, so it can't be approved here.
            {onOpenAgent && <button type="button" onClick={onOpenAgent}>Open the agent</button>}
          </p>}
      {command.intent && <p className="jd-command-why"><span className="jd-command-why-label">Why</span><span>{command.intent}</span></p>}
    </section>
  )
}
