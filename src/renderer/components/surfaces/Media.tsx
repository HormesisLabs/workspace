import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type SyntheticEvent } from 'react'
import { renderMarkdown } from '../../lib/renderMarkdown'
import type { JudgeChoices, JudgePairSides } from '../../../shared/judge'
import { judgeFileUrl, pairSideTitle, SLIDER_AFTER_END, SLIDER_BEFORE_END, sliderContentSpan, SLIDER_START, sliderKeyPos, sliderSplitPx, type SliderSize } from '../judge/judge-model'

/**
 * Media and document pieces shared by judge cards and agent surfaces: a
 * zoomable image, a before/after pair (slider or side by side) and a
 * markdown file. Judge's CSS classes are kept (judge.css styles them).
 */

export function ZoomImage({ src, label }: { src: string; label: string }) {
  const [zoom, setZoom] = useState(false)
  return (
    <figure className="judge-figure" data-zoom={zoom}>
      <img src={src} alt={label} onClick={() => setZoom(!zoom)} title={zoom ? 'Fit (click)' : 'Actual size (click)'} />
      <figcaption>{label}</figcaption>
    </figure>
  )
}

/** A pair side's name: BEFORE / AFTER, then the author's label (284). An option pair shows its label alone. */
export function PairSideTitle({ which, sides = {}, choices }: { which: 'before' | 'after'; sides?: JudgePairSides; choices?: Pick<JudgeChoices, 'pick'> }) {
  const { word, label } = pairSideTitle(which, sides, choices)
  return <>{word && <span className="judge-side-word" data-side={which}>{word}</span>}{word && label ? ' · ' : null}{label}</>
}

/** 284-r2: the slider's track under the pictures. BEFORE is its left end and AFTER its right end, fixed; the position is the
 *  share of the box showing After, so pulling toward AFTER shows more After. A click or tap on an end jumps fully to it; the
 *  keys move the same way (sliderKeyPos) and never reach the card (← / → there flip the deck). */
export function SliderTrack({ pos, onPos, sides, choices }: { pos: number; onPos: (pos: number) => void; sides?: JudgePairSides; choices?: Pick<JudgeChoices, 'pick'> }) {
  const end = (which: 'before' | 'after') => {
    const at = which === 'before' ? SLIDER_BEFORE_END : SLIDER_AFTER_END
    return (
      <button type="button" className="judge-slider-end" data-side={which} aria-pressed={pos === at} onClick={() => onPos(at)} title={which === 'before' ? 'Show only Before' : 'Show only After'}>
        <PairSideTitle which={which} sides={sides} choices={choices} />
      </button>
    )
  }
  return (
    <div className="judge-slider-track">
      {end('before')}
      <input type="range" min={SLIDER_BEFORE_END} max={SLIDER_AFTER_END} value={pos} onChange={(e) => onPos(Number(e.target.value))}
        onKeyDown={sliderKeys(pos, onPos)}
        aria-label="Before / after position" aria-valuetext={`${pos} % After`} />
      {end('after')}
    </div>
  )
}

/** The slider's keys, on the track and on the picture layer alike: they move the bar (sliderKeyPos) and never reach the card,
 *  where ← / → flip the deck (284-r3 F1: a click on the picture focuses its layer, and the next ← used to change the card). */
function sliderKeys(pos: number, onPos: (pos: number) => void) {
  return (e: KeyboardEvent) => {
    const next = sliderKeyPos(pos, e.key)
    if (next === null || e.metaKey || e.ctrlKey || e.altKey) return
    e.preventDefault(); e.stopPropagation(); onPos(next)
  }
}

/** Dragging on the pictures moves the bar to the pointer. The layer covers the pictures' span only (judge.css), so the pointer
 *  and the bar agree on letterboxed pictures. The track below is the keyboard and screen-reader control. */
export function SliderDrag({ pos, onPos }: { pos: number; onPos: (pos: number) => void }) {
  return <input type="range" className="judge-slider-drag" min={SLIDER_BEFORE_END} max={SLIDER_AFTER_END} value={pos} onChange={(e) => onPos(Number(e.target.value))} onKeyDown={sliderKeys(pos, onPos)} tabIndex={-1} aria-hidden />
}

/**
 * The slider's box: Before, After over it (clipped right of the bar), the bar and the drag layer. 284-r3 (PM P2): the bar runs
 * across the pictures' drawn span, measured from the box's size and the pictures' natural sizes (sliderContentSpan), so every
 * key step and drag changes what is on screen; until both are known the bar runs across the box. No label is drawn on the
 * pictures (PM P1): the track's ends carry BEFORE and AFTER, so the names never read in two orders.
 */
export function SliderBox({ before, after, pos, onPos, className = 'judge-slider', title, onDoubleClick, onNatural }: { before: string; after: string; pos: number; onPos: (pos: number) => void; className?: string; title?: string; onDoubleClick?: () => void; onNatural?: (which: 'before' | 'after', size: SliderSize) => void }) {
  const ref = useRef<HTMLDivElement>(null)
  const [box, setBox] = useState<SliderSize | null>(null)
  // each picture's natural size, kept with the src it was read for (a new pair starts unmeasured)
  const [natural, setNatural] = useState<{ before?: SliderSize & { src: string }; after?: SliderSize & { src: string } }>({})
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    // clientWidth/Height: the layout box inside the border, unaffected by the large view's scale-in animation
    const read = () => setBox(b => (b && b.w === el.clientWidth && b.h === el.clientHeight ? b : { w: el.clientWidth, h: el.clientHeight }))
    read()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(read)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const loaded = (which: 'before' | 'after', src: string) => (e: SyntheticEvent<HTMLImageElement>) => {
    const { naturalWidth: w, naturalHeight: h } = e.currentTarget
    if (w > 0 && h > 0) { setNatural(n => ({ ...n, [which]: { src, w, h } })); onNatural?.(which, { w, h }) }
  }
  const size = (which: 'before' | 'after', src: string) => (natural[which]?.src === src ? natural[which] : null)
  const span = box ? sliderContentSpan(box, [size('before', before), size('after', after)]) : null
  const style: Record<string, string> = { '--pos': `${pos}%` }
  if (span) Object.assign(style, { '--split': `${sliderSplitPx(span, pos)}px`, '--span-l': `${span.left}px`, '--span-w': `${span.width}px` })
  return (
    <div ref={ref} className={className} style={style} data-end={sliderEnd(pos)} data-span={span ? 'pictures' : 'box'} title={title} onDoubleClick={onDoubleClick}>
      <img src={before} alt="Before" onLoad={loaded('before', before)} />
      <img src={after} alt="After" className="judge-slider-after" onLoad={loaded('after', after)} />
      <span className="judge-slider-handle" aria-hidden />
      <SliderDrag pos={pos} onPos={onPos} />
    </div>
  )
}

/** Which end the bar is at, if any: the knob tucks inside the box there instead of half outside it. */
export function sliderEnd(pos: number): 'before' | 'after' | undefined {
  return pos <= SLIDER_BEFORE_END ? 'before' : pos >= SLIDER_AFTER_END ? 'after' : undefined
}

/** Before/after: a slider (After fills the box left of the handle, 284-r2) or side by
 *  side (Before left, After right). Both read the same two snapshots. */
export function Pair({ before, after, label }: { before: string; after: string; label?: string }) {
  const [mode, setMode] = useState<'slider' | 'side'>('slider')
  const [pos, setPos] = useState(SLIDER_START)
  const b = judgeFileUrl(before), a = judgeFileUrl(after)
  return (
    <figure className="judge-figure judge-pair" data-mode={mode}>
      <div className="judge-pair-bar">
        <span>{label ?? 'Before / after'}</span>
        <span className="judge-pair-modes" role="radiogroup" aria-label="Compare mode">
          <button role="radio" aria-checked={mode === 'slider'} onClick={() => setMode('slider')}>Slider</button>
          <button role="radio" aria-checked={mode === 'side'} onClick={() => setMode('side')}>Side by side</button>
        </span>
      </div>
      {mode === 'slider' ? (
        <>
          <SliderBox before={b} after={a} pos={pos} onPos={setPos} />
          <SliderTrack pos={pos} onPos={setPos} />
        </>
      ) : (
        <div className="judge-side">
          <figure><img src={b} alt="Before" /><figcaption>Before</figcaption></figure>
          <figure><img src={a} alt="After" /><figcaption>After</figcaption></figure>
        </div>
      )}
    </figure>
  )
}

/** Read a local text file (same guards as Preview). */
export function useLocalText(path: string | null): { text: string | null; error: string | null } {
  const [text, setText] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    setText(null); setError(null)
    if (!path) return
    let alive = true
    window.workspace.readTextFile(path).then((r) => { if (!alive) return; if (r.ok) setText(r.text); else setError(r.error) }).catch((e) => alive && setError(String(e)))
    return () => { alive = false }
  }, [path])
  return { text, error }
}

export function MarkdownFile({ path, label }: { path: string; label?: string }) {
  const { text, error } = useLocalText(path)
  return <MarkdownText text={text} error={error} label={label} />
}

/** A document side of a judge pair (P-V5): markdown renders, plain text keeps its lines. */
export function DocumentFile({ path, label }: { path: string; label?: string }) {
  if (/\.(md|markdown)$/i.test(path)) return <MarkdownFile path={path} label={label} />
  return <PlainTextFile path={path} label={label} />
}

function PlainTextFile({ path, label }: { path: string; label?: string }) {
  const { text, error } = useLocalText(path)
  return (
    <section className="judge-md">
      {label && <header>{label}</header>}
      {error ? <p className="judge-error">{error}</p> : text === null ? <p className="judge-muted">Loading…</p> : <pre className="judge-md-body judge-text-body">{text}</pre>}
    </section>
  )
}

export function MarkdownText({ text, error, label }: { text: string | null; error?: string | null; label?: string }) {
  // renderMarkdown escapes the source before marking it up (same path as
  // Preview), so a snapshot can't inject markup here.
  const html = useMemo(() => (text === null ? '' : renderMarkdown(text)), [text])
  return (
    <section className="judge-md">
      {label && <header>{label}</header>}
      {error ? <p className="judge-error">{error}</p> : text === null ? <p className="judge-muted">Loading…</p> : <div className="judge-md-body" dangerouslySetInnerHTML={{ __html: html }} />}
    </section>
  )
}
