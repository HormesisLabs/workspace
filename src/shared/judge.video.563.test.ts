import { describe, expect, it } from 'vitest'
import { JUDGE_LIMITS, judgeArtifactCap, judgeThumbnail, normalizeJudgeRequest, type JudgeArtifact } from './judge'

/**
 * 563 (founder, 3 Nov: "can't we show movies in the decide thing"): a video is a card artifact of its own. `video`, a `file`
 * with a video extension, a bare path ending in one, and a pair of two videos are accepted; a video never pairs with a
 * picture or a document; a poster must be an image; and no thumbnail is ever a video file (an <img> cannot draw one).
 */
const req = (artifacts: unknown[]) => normalizeJudgeRequest({ title: 'Reel cut', artifacts, choices: { approve: true, reject: true } })

describe('563: video artifacts in the judge contract', () => {
  it('{kind:"video"} is accepted with its label and poster', () => {
    const v = req([{ kind: 'video', path: '/w/reel/cut.mp4', label: 'IG cut', poster: '/w/reel/cut.png' }])
    expect(v.ok && v.value.artifacts).toEqual([{ kind: 'video', path: '/w/reel/cut.mp4', label: 'IG cut', poster: '/w/reel/cut.png' }])
  })

  it('a FILE with a video extension (any case) becomes a video, so it plays on the card; other files stay files', () => {
    for (const path of ['/w/a.mp4', '/w/a.MOV', '/w/a.m4v', '/w/a.webm']) {
      const v = req([{ kind: 'file', path, label: 'Cut' }])
      expect(v.ok && v.value.artifacts[0]).toEqual({ kind: 'video', path, label: 'Cut' })
    }
    const pdf = req([{ kind: 'file', path: '/w/a.pdf' }])
    expect(pdf.ok && pdf.value.artifacts[0]).toMatchObject({ kind: 'file' })
  })

  it('a bare {path} ending in a video extension is inferred as a video', () => {
    const v = req([{ path: '/w/reel.mp4' }])
    expect(v.ok && v.value.artifacts[0]).toMatchObject({ kind: 'video', path: '/w/reel.mp4' })
  })

  it('refuses a non-video path as a video and a non-image poster, saying what is allowed', () => {
    expect(req([{ kind: 'video', path: '/w/a.png' }])).toEqual({ ok: false, error: 'video artifact must be mp4/mov/m4v/webm: /w/a.png' })
    expect(req([{ kind: 'video' }])).toEqual({ ok: false, error: 'video artifact needs a path' })
    expect(req([{ kind: 'video', path: '/w/a.mp4', poster: '/w/b.mp4' }])).toMatchObject({ ok: false, error: expect.stringContaining('video poster must be an image') })
  })

  it('a pair of two videos is accepted; a video beside a picture or a document is refused with how to show both', () => {
    const v = req([{ kind: 'pair', before: '/w/fb.mp4', after: '/w/ig.mov', beforeLabel: 'Facebook', afterLabel: 'Instagram' }])
    expect(v.ok && v.value.artifacts[0]).toMatchObject({ kind: 'pair', before: '/w/fb.mp4', after: '/w/ig.mov', beforeLabel: 'Facebook', afterLabel: 'Instagram' })
    for (const [before, after] of [['/w/fb.mp4', '/w/ig.png'], ['/w/notes.md', '/w/ig.mp4']]) {
      expect(req([{ kind: 'pair', before, after }])).toMatchObject({ ok: false, error: expect.stringContaining('needs a video on both sides') })
    }
  })

  it('the snapshot cap is 200 MB for a video and stays 64 MB for everything else', () => {
    expect(JUDGE_LIMITS.videoBytes).toBe(200 * 1024 * 1024)
    expect(judgeArtifactCap('/w/a.MP4')).toBe(JUDGE_LIMITS.videoBytes)
    expect(judgeArtifactCap('/w/a.png')).toBe(64 * 1024 * 1024)
    expect(judgeArtifactCap('/w/a.pdf')).toBe(JUDGE_LIMITS.artifactBytes)
  })

  it('a thumbnail is never a video file: a video pair is skipped, a video gives its poster, pictures keep their old rule', () => {
    const snap = (p: string) => ({ source: p, snapshot: `/ud/${p}` })
    const vpair: JudgeArtifact = { kind: 'pair', format: 'video', before: snap('fb.mp4'), after: snap('ig.mp4') }
    const video: JudgeArtifact = { kind: 'video', source: 'cut.mp4', snapshot: '/ud/cut.mp4' }
    const posterVideo: JudgeArtifact = { ...video, poster: snap('cut.png') }
    const image: JudgeArtifact = { kind: 'image', source: 'a.png', snapshot: '/ud/a.png' }
    expect(judgeThumbnail({ artifacts: [vpair, video] })).toBeUndefined()
    expect(judgeThumbnail({ artifacts: [vpair, posterVideo, image] })).toBe('/ud/cut.png')
    expect(judgeThumbnail({ artifacts: [vpair, image] })).toBe('/ud/a.png')
    expect(judgeThumbnail({ artifacts: [{ kind: 'pair', before: snap('b.png'), after: snap('a.png') }] })).toBe('/ud/a.png')
  })
})
