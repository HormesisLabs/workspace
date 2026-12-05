import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { JudgeArtifact, JudgeCard } from '../../../shared/judge'
import { JudgeViewer } from './JudgeViewer'
import { videoClock } from './JudgeVideo'

/**
 * 563 (founder, 3 Nov: "Why am I asked to post something I don't either have open in safari or directly in qt? can't we show
 * movies in the decide thing"): a video plays on the card, with its controls and sound, never by itself; two videos play side
 * by side under ONE play/pause; and (2) a typed answer that clearly approves offers "Count as approve?", one click.
 */
const snap = (name: string) => ({ source: `/w/reel/${name}`, snapshot: `/ud/judge/c563/${name}` })
const card = (artifacts: JudgeArtifact[], over: Partial<JudgeCard> = {}): JudgeCard => ({
  id: 'c563', key: 'reel', version: 1, supersedes: null, supersededBy: null,
  title: 'Trait reel', question: 'Ship this cut of the trait reel?', artifacts,
  choices: { approve: true, reject: true, pick: [] }, commentRequired: false, blocking: false, expiresAt: null, createdAt: new Date(Date.now() - 60_000).toISOString(),
  provenance: { paneId: 'p1', sessionId: 's1', tabId: 't1', agentName: 'Uma D.', provider: 'claude', group: 'Marketing', projectId: 'rb', projectName: 'Roboshop', runId: null, nodeId: null, cwd: '/r', git: null },
  state: 'pending', decision: null, delivery: { state: 'none' }, viewedAt: null, audit: [], ...over,
})
const video = (name = 'cut.mp4', extra: Partial<Extract<JudgeArtifact, { kind: 'video' }>> = {}): JudgeArtifact => ({ kind: 'video', label: 'IG cut', ...snap(name), ...extra })
const vpair: JudgeArtifact = { kind: 'pair', format: 'video', beforeLabel: 'Facebook', afterLabel: 'Instagram', before: snap('fb.mp4'), after: snap('ig.mp4') }

let decide: ReturnType<typeof vi.fn>
let play: ReturnType<typeof vi.fn>, pause: ReturnType<typeof vi.fn>
beforeEach(() => {
  decide = vi.fn(async () => ({ ok: true as const, card: card([]) }))
  ;(window as unknown as { workspace: unknown }).workspace = { judge: { decide, viewed: vi.fn(async () => ({ card: null })) }, readTextFile: vi.fn(async () => ({ ok: true, text: '', size: 0 })), openPath: vi.fn() }
  // jsdom has no media pipeline: play/pause are recorded per element, and `paused` follows them.
  play = vi.fn(function (this: HTMLMediaElement) { Object.defineProperty(this, 'paused', { configurable: true, value: false }); return Promise.resolve() })
  pause = vi.fn(function (this: HTMLMediaElement) { Object.defineProperty(this, 'paused', { configurable: true, value: true }) })
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(play as unknown as () => Promise<void>)
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(pause as unknown as () => void)
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })
const dialog = () => screen.getByRole('dialog', { name: /Judge:/ })
const videos = () => Array.from(document.querySelectorAll('video'))
const setDuration = (v: HTMLVideoElement, d: number) => { Object.defineProperty(v, 'duration', { configurable: true, value: d }); fireEvent.loadedMetadata(v) }

describe('563: one video plays on the card', () => {
  it('a video shows a player with controls and sound, the first frame loaded, and never autoplays', () => {
    render(<JudgeViewer card={card([video()])} now={Date.now()} onClose={() => {}} onOpenCard={() => {}} />)
    const [v] = videos()
    expect(v.getAttribute('src')).toBe('hw-file://local/ud/judge/c563/cut.mp4')
    expect(v.hasAttribute('controls')).toBe(true)
    expect(v.getAttribute('preload')).toBe('metadata')
    expect(v.autoplay).toBe(false)
    expect(v.muted).toBe(false)
    expect(play).not.toHaveBeenCalled()
    // Preview and Finder stay beside it; it is not an attachment row behind "Open in Preview".
    expect(screen.getByRole('button', { name: 'Open video in Preview' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Open in Preview' })).toBeNull()
  })

  it('its poster is the frame shown before it plays', () => {
    render(<JudgeViewer card={card([video('cut.mp4', { poster: snap('cut.png') })])} now={Date.now()} onClose={() => {}} onOpenCard={() => {}} />)
    expect(videos()[0].getAttribute('poster')).toBe('hw-file://local/ud/judge/c563/cut.png')
  })

  it('a FILE artifact with a video extension (posted before 563) plays too', () => {
    render(<JudgeViewer card={card([{ kind: 'file', label: 'Cut', ...snap('old.mov') }])} now={Date.now()} onClose={() => {}} onOpenCard={() => {}} />)
    expect(videos()).toHaveLength(1)
    expect(screen.queryByRole('button', { name: 'Open in Preview' })).toBeNull()
  })

  it('Space on the card plays, then pauses; Z never opens a picture zoom over a video', () => {
    render(<JudgeViewer card={card([video()])} now={Date.now()} onClose={() => {}} onOpenCard={() => {}} />)
    fireEvent.keyDown(dialog(), { key: ' ' })
    expect(play).toHaveBeenCalledTimes(1)
    fireEvent.keyDown(dialog(), { key: ' ' })
    expect(pause).toHaveBeenCalledTimes(1)
    fireEvent.keyDown(dialog(), { key: 'z' })
    expect(screen.queryByRole('dialog', { name: 'Zoomed picture' })).toBeNull()
  })

  it('in the pictures strip a video is its poster or a play glyph, never a video file in an <img>', () => {
    const image: JudgeArtifact = { kind: 'image', label: 'Still', ...snap('still.png') }
    render(<JudgeViewer card={card([video(), image])} now={Date.now()} onClose={() => {}} onOpenCard={() => {}} />)
    const strip = screen.getByRole('tablist', { name: 'Pictures' })
    const srcs = Array.from(strip.querySelectorAll('img')).map(i => i.getAttribute('src'))
    expect(srcs).toEqual(['hw-file://local/ud/judge/c563/still.png'])
    expect(strip.querySelector('[aria-label="Video"]')).not.toBeNull()
  })
})

describe('563: two videos side by side, one play/pause', () => {
  it('both play from one button, from the same moment, with the sound of one side only', async () => {
    render(<JudgeViewer card={card([vpair])} now={Date.now()} onClose={() => {}} onOpenCard={() => {}} />)
    const [fb, ig] = videos()
    expect([fb.getAttribute('src'), ig.getAttribute('src')]).toEqual(['hw-file://local/ud/judge/c563/fb.mp4', 'hw-file://local/ud/judge/c563/ig.mp4'])
    expect(fb.hasAttribute('controls') || ig.hasAttribute('controls')).toBe(false)
    expect([fb.muted, ig.muted]).toEqual([false, true])
    setDuration(fb, 20); setDuration(ig, 15)
    expect(screen.getByText('0:00 / 0:20')).toBeInTheDocument()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Play both' })) })
    expect(play.mock.contexts).toEqual([fb, ig])
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Pause both' })) })
    expect(pause.mock.contexts).toEqual([fb, ig])
  })

  it('the scrubber moves both; past the shorter cut\'s end that one holds its last frame and is not restarted', async () => {
    render(<JudgeViewer card={card([vpair])} now={Date.now()} onClose={() => {}} onOpenCard={() => {}} />)
    const [fb, ig] = videos()
    setDuration(fb, 20); setDuration(ig, 15)
    fireEvent.change(screen.getByRole('slider', { name: 'Position in both videos' }), { target: { value: '17' } })
    expect([fb.currentTime, ig.currentTime]).toEqual([17, 15])
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Play both' })) })
    expect(play.mock.contexts).toEqual([fb])
  })

  it('r2 (review 563-r1): while both play, a seek back resumes a cut that had ended; a seek past its end stops it again', async () => {
    render(<JudgeViewer card={card([vpair])} now={Date.now()} onClose={() => {}} onOpenCard={() => {}} />)
    const [fb, ig] = videos()
    setDuration(fb, 6); setDuration(ig, 8)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Play both' })) })
    // The 6 s cut ends by itself (the browser pauses an ended video); the 8 s cut plays on.
    Object.defineProperty(fb, 'paused', { configurable: true, value: true }); fireEvent.ended(fb)
    expect(screen.getByRole('button', { name: 'Pause both' })).toBeInTheDocument()
    play.mockClear(); pause.mockClear()
    await act(async () => { fireEvent.change(screen.getByRole('slider', { name: 'Position in both videos' }), { target: { value: '2' } }) })
    expect([fb.currentTime, ig.currentTime]).toEqual([2, 2])
    expect(play.mock.contexts).toEqual([fb])
    expect([fb.paused, ig.paused]).toEqual([false, false])
    expect(screen.getByRole('button', { name: 'Pause both' })).toBeInTheDocument()
    // Forward past the shorter cut's end: it stops on its last frame, the longer keeps playing.
    play.mockClear()
    await act(async () => { fireEvent.change(screen.getByRole('slider', { name: 'Position in both videos' }), { target: { value: '7' } }) })
    expect([fb.currentTime, ig.currentTime]).toEqual([6, 7])
    expect(pause.mock.contexts).toEqual([fb])
    expect(play).not.toHaveBeenCalled()
    expect([fb.paused, ig.paused]).toEqual([true, false])
  })

  it('a seek while both are paused moves both and starts neither', () => {
    render(<JudgeViewer card={card([vpair])} now={Date.now()} onClose={() => {}} onOpenCard={() => {}} />)
    const [fb, ig] = videos()
    setDuration(fb, 6); setDuration(ig, 8)
    fireEvent.change(screen.getByRole('slider', { name: 'Position in both videos' }), { target: { value: '3' } })
    expect([fb.currentTime, ig.currentTime]).toEqual([3, 3])
    expect(play).not.toHaveBeenCalled()
  })

  it('the sound moves to the side he picks (the other goes quiet), or off', () => {
    render(<JudgeViewer card={card([vpair])} now={Date.now()} onClose={() => {}} onOpenCard={() => {}} />)
    const [fb, ig] = videos()
    fireEvent.click(screen.getByRole('button', { name: 'Sound from After' }))
    expect([fb.muted, ig.muted]).toEqual([true, false])
    fireEvent.click(screen.getByRole('button', { name: 'Mute After' }))
    expect([fb.muted, ig.muted]).toEqual([true, true])
  })

  it('Space on the card plays and pauses both', async () => {
    render(<JudgeViewer card={card([vpair])} now={Date.now()} onClose={() => {}} onOpenCard={() => {}} />)
    await act(async () => { fireEvent.keyDown(dialog(), { key: ' ' }) })
    expect(play).toHaveBeenCalledTimes(2)
    expect(screen.getByRole('button', { name: 'Pause both' })).toBeInTheDocument()
  })

  it('the clock reads m:ss (h:mm:ss past an hour)', () => {
    expect([videoClock(0), videoClock(9.7), videoClock(75), videoClock(3725), videoClock(NaN)]).toEqual(['0:00', '0:09', '1:15', '1:02:05', '0:00'])
  })
})

describe('563: "Count as approve?" under the comment box', () => {
  const box = () => screen.getByRole('textbox', { name: 'Answer or note' })
  const chip = () => screen.queryByRole('button', { name: 'Count as approve?' })

  it('shows when the text clearly approves; one click records Approve with the text as its note', async () => {
    render(<JudgeViewer card={card([video()])} now={Date.now()} onClose={() => {}} onOpenCard={() => {}} />)
    expect(chip()).toBeNull()
    fireEvent.change(box(), { target: { value: 'perfect' } })
    expect(chip()).not.toBeNull()
    expect(decide).not.toHaveBeenCalled()
    await act(async () => { fireEvent.click(chip()!) })
    expect(decide).toHaveBeenCalledWith({ id: 'c563', choice: 'approve', pick: undefined, comment: 'perfect' })
  })

  it('is not offered for a condition, nor where Approve is not a choice; ↵ still sends the text as an answer', async () => {
    const { unmount } = render(<JudgeViewer card={card([video()])} now={Date.now()} onClose={() => {}} onOpenCard={() => {}} />)
    fireEvent.change(box(), { target: { value: 'perfect but shorter' } })
    expect(chip()).toBeNull()
    fireEvent.change(box(), { target: { value: 'da' } })
    await act(async () => { fireEvent.keyDown(box(), { key: 'Enter' }) })
    expect(decide).toHaveBeenCalledWith(expect.objectContaining({ choice: 'answer', comment: 'da' }))
    unmount()
    render(<JudgeViewer card={card([video()], { choices: { approve: false, reject: false, pick: ['FB cut', 'IG cut'] } })} now={Date.now()} onClose={() => {}} onOpenCard={() => {}} />)
    fireEvent.change(box(), { target: { value: 'looks good' } })
    expect(chip()).toBeNull()
  })
})
