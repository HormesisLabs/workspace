import { useEffect, useRef, useState, type MutableRefObject, type ReactNode } from 'react'
import type { JudgeChoices, JudgePairSides } from '../../../shared/judge'
import { PairSideTitle } from '../surfaces/Media'
import { PauseIcon, PlayIcon, SpeakerIcon, SpeakerOffIcon } from '../shared/Icons'
import { HomeIcon } from '../icons/HomeIcon'
import { judgeFileUrl } from './judge-model'
import './judge-video.css'

/**
 * 563 (founder, 3 Nov: "can't we show movies in the decide thing"): videos play on the judge card itself.
 *  - One video: the native controls (play, scrub, volume, full screen), sound on, never autoplay. The whole frame fits the
 *    media area whatever its shape (a 9:16 reel or 16:9), never cropped (judge-video.css).
 *  - Two videos (a pair: the FB and the IG cut): side by side, ONE play/pause and one scrubber for both, and the sound of one
 *    side at a time (two soundtracks at once is noise), Before's first.
 * Space on the card plays/pauses what is shown (`control`), as on every player.
 */
export interface VideoControl { toggle: () => void }

export function JudgeVideo({ src, poster, label, actions, control }: { src: string; poster?: string; label?: string; actions?: ReactNode; control?: MutableRefObject<VideoControl | null> }) {
  const ref = useRef<HTMLVideoElement>(null)
  useEffect(() => {
    if (!control) return
    control.current = { toggle: () => { const v = ref.current; if (!v) return; if (v.paused || v.ended) void v.play().catch(() => undefined); else v.pause() } }
    return () => { control.current = null }
  }, [control])
  return (
    <figure className="jd-figure jd-video">
      {/* No autoPlay, never muted: it starts when he presses play, with its sound. preload=metadata draws the first frame. */}
      <video ref={ref} key={src} className="jd-video-el" src={judgeFileUrl(src)} poster={poster ? judgeFileUrl(poster) : undefined} controls preload="metadata" playsInline aria-label={label ?? 'Video'} />
      <figcaption>{label}{actions}</figcaption>
    </figure>
  )
}

type Side = 'before' | 'after'
const SIDES: Side[] = ['before', 'after']

/** m:ss, or h:mm:ss past an hour; 0:00 for a length not known yet. */
export function videoClock(seconds: number): string {
  const s = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`
}

export function JudgeVideoPair({ before, after, sides, choices, label, chosenSide = null, active, onActive, actions, control }: {
  before: string; after: string; sides: JudgePairSides; choices?: Pick<JudgeChoices, 'pick'>; label?: string
  chosenSide?: Side | null; active?: Side; onActive?: (side: Side) => void; actions?: ReactNode
  control?: MutableRefObject<VideoControl | null>
}) {
  const refs: Record<Side, MutableRefObject<HTMLVideoElement | null>> = { before: useRef(null), after: useRef(null) }
  const [playing, setPlaying] = useState(false)
  const [time, setTime] = useState(0)
  const [length, setLength] = useState<Record<Side, number>>({ before: 0, after: 0 })
  const [sound, setSound] = useState<Side | null>('before')
  // The longer video leads: its clock is the bar's, and the pair has ended when it has.
  const lead: Side = length.after > length.before ? 'after' : 'before'
  const total = Math.max(length.before, length.after)
  const videos = () => SIDES.map(s => refs[s].current).filter((v): v is HTMLVideoElement => !!v)

  // Whether a cut has frames left at `t` (a shorter cut past its end holds its last frame).
  const due = (v: HTMLVideoElement, t: number) => !(Number.isFinite(v.duration) && t >= v.duration - 0.05)
  const seek = (t: number) => {
    for (const v of videos()) v.currentTime = Math.min(t, Number.isFinite(v.duration) ? v.duration : t)
    setTime(t)
    // r2 (review 563-r1): while both play, a seek reconciles each cut: one that had ended resumes if the new moment is
    // inside it, one the moment is past stays stopped on its last frame. Never one cut paused while the other plays.
    if (!playing) return
    for (const v of videos()) {
      if (!due(v, t)) v.pause()
      else if (v.paused) void v.play().catch(() => undefined)
    }
  }
  const pause = () => { for (const v of videos()) v.pause(); setPlaying(false) }
  const play = () => {
    const leader = refs[lead].current
    // From the start again once the longer cut has ended; otherwise the shorter one joins the leader's frame.
    const at = leader && (leader.ended || (total > 0 && leader.currentTime >= total - 0.05)) ? 0 : leader?.currentTime ?? time
    seek(at)
    setPlaying(true)
    // A shorter cut already past its end stays on its last frame: play() on an ended video would restart it out of step.
    Promise.all(videos().filter(v => due(v, at)).map(v => v.play())).catch(() => pause())
  }
  const toggle = () => { if (playing) pause(); else play() }
  const toggleRef = useRef(toggle)
  toggleRef.current = toggle
  useEffect(() => {
    if (!control) return
    control.current = { toggle: () => toggleRef.current() }
    return () => { control.current = null }
  }, [control])

  const side = (which: Side) => {
    const state = chosenSide === which ? 'chosen' : chosenSide ? 'faded' : undefined
    const audible = sound === which
    const path = which === 'before' ? before : after
    return (
      <div key={which} className="jd-doc jd-vside" data-side={which} data-choice-state={state} data-active={active === which || undefined} onPointerEnter={() => onActive?.(which)} onFocus={() => onActive?.(which)}>
        <header className="jd-doc-head">
          <span><PairSideTitle which={which} sides={sides} choices={choices} /></span>
          <button type="button" className="jd-vsound" aria-pressed={audible} onClick={() => setSound(audible ? null : which)}
            aria-label={audible ? `Mute ${which === 'before' ? 'Before' : 'After'}` : `Sound from ${which === 'before' ? 'Before' : 'After'}`}
            title={audible ? 'Sound from this side · click to mute' : 'Play this side’s sound (the other side goes quiet)'}>
            {audible ? <SpeakerIcon size="sm" /> : <SpeakerOffIcon size="sm" />}
          </button>
          <span className="jd-chosen-check" aria-hidden><HomeIcon id="passed" size={12} /></span>
        </header>
        <div className="jd-vside-stage" onClick={toggle}>
          <video ref={(el) => { refs[which].current = el }} className="jd-video-el" src={judgeFileUrl(path)} preload="metadata" playsInline muted={!audible}
            aria-label={`${which === 'before' ? 'Before' : 'After'} video`}
            onLoadedMetadata={(e) => { const d = e.currentTarget.duration; setLength(l => ({ ...l, [which]: Number.isFinite(d) ? d : 0 })) }}
            onTimeUpdate={(e) => { if (which === lead) setTime(e.currentTarget.currentTime) }}
            onEnded={() => { if (which === lead) setPlaying(false) }} />
        </div>
      </div>
    )
  }

  return (
    <figure className="jd-figure jd-docpair jd-vpair" data-chosen-side={chosenSide ?? undefined}>
      <div className="jd-docpair-row jd-vpair-row">{side('before')}{side('after')}</div>
      <div className="jd-vbar" role="group" aria-label="Both videos">
        <button type="button" className="jd-vplay" onClick={toggle} aria-label={playing ? 'Pause both' : 'Play both'} title={`${playing ? 'Pause' : 'Play'} both (Space)`}>
          {playing ? <PauseIcon size="sm" /> : <PlayIcon size="sm" />}<span>{playing ? 'Pause both' : 'Play both'}</span>
        </button>
        <input type="range" className="jd-vscrub" min={0} max={total || 0} step={0.01} value={Math.min(time, total || 0)} disabled={!total}
          onChange={(e) => seek(Number(e.currentTarget.value))} aria-label="Position in both videos" />
        <span className="jd-vclock">{videoClock(time)} / {videoClock(total)}</span>
      </div>
      <figcaption>{label}{actions}</figcaption>
    </figure>
  )
}
