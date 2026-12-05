import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, truncateSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { __setJudgeStorePathsForTest, createJudgeCard, getJudgeCard, type ArtifactScope } from './judge-store'
import { JUDGE_LIMITS, judgeThumbnail, normalizeJudgeRequest, type JudgeProvenance } from '../../shared/judge'

/**
 * 563: a video on a judge card is snapshotted like a picture (what the founder judged can't change afterwards), under its own
 * 200 MB cap; its poster is snapshotted with it; two videos are stored as a `video` pair. Big files are sparse here, so the
 * test costs no disk.
 */
const prov: JudgeProvenance = {
  paneId: 'pane-1', sessionId: 'sess-1', tabId: 'tab-1', agentName: 'Ada F.', provider: 'claude', group: 'Marketing',
  projectId: 'roboshop', projectName: 'Roboshop', runId: null, nodeId: null, cwd: '/w/roboshop', git: null,
}

describe('563: judge-store snapshots videos', () => {
  let dir: string, repo: string, userData: string, scope: ArtifactScope
  const ud = () => userData
  const file = (name: string, body: string | number) => {
    const p = join(repo, 'reel', name)
    if (typeof body === 'number') { writeFileSync(p, ''); truncateSync(p, body) } else writeFileSync(p, body)
    return p
  }
  const post = (artifacts: unknown[]) => {
    const v = normalizeJudgeRequest({ title: 'Reel cut', artifacts, choices: { approve: true, reject: true } })
    if (!v.ok) throw new Error(v.error)
    return createJudgeCard(ud, { ...v.value, provenance: prov, scope, now: '2026-11-03T10:00:00.000Z' })
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'hw-judge-563-'))
    repo = join(dir, 'repo'); userData = join(dir, 'userData')
    mkdirSync(join(repo, 'reel'), { recursive: true }); mkdirSync(join(dir, 'home')); mkdirSync(userData)
    __setJudgeStorePathsForTest(join(userData, 'judge-cards.json'), join(userData, 'judge'))
    scope = { roots: [repo], home: join(dir, 'home'), userData }
  })
  afterEach(() => {
    __setJudgeStorePathsForTest(null, null)
    rmSync(dir, { recursive: true, force: true })
  })

  it('a video and its poster are copied into the card folder; a later edit of the source changes nothing judged', () => {
    const cut = file('cut.MP4', 'MP4-v1'), poster = file('cut.png', 'PNG-poster')
    const { card } = post([{ kind: 'video', path: cut, label: 'IG cut', poster }])
    const a = card.artifacts[0]
    expect(a).toMatchObject({ kind: 'video', label: 'IG cut', source: cut, poster: { source: poster } })
    if (a.kind !== 'video') return
    expect(a.snapshot.startsWith(join(userData, 'judge', card.id))).toBe(true)
    expect(a.snapshot.endsWith('.mp4')).toBe(true)
    writeFileSync(cut, 'MP4-edited-later')
    expect(readFileSync(a.snapshot, 'utf8')).toBe('MP4-v1')
    expect(readFileSync(a.poster!.snapshot, 'utf8')).toBe('PNG-poster')
    expect(judgeThumbnail(getJudgeCard(ud, card.id)!)).toBe(a.poster!.snapshot)
  })

  it('a pair of two videos is stored as format "video" with its side labels', () => {
    const fb = file('fb.mp4', 'FB'), ig = file('ig.mov', 'IG')
    const { card } = post([{ kind: 'pair', before: fb, after: ig, beforeLabel: 'Facebook', afterLabel: 'Instagram' }])
    expect(card.artifacts[0]).toMatchObject({ kind: 'pair', format: 'video', beforeLabel: 'Facebook', afterLabel: 'Instagram', before: { source: fb }, after: { source: ig } })
    expect(judgeThumbnail(card)).toBeUndefined()
  })

  it('a 100 MB video passes (it is over the 64 MB picture cap); a picture over 64 MB and a video over 200 MB are refused, nothing written', () => {
    const big = file('long.mp4', 100 * 1024 * 1024)
    expect(post([{ kind: 'video', path: big }]).card.artifacts[0]).toMatchObject({ kind: 'video', source: big })
    const hugePng = file('huge.png', JUDGE_LIMITS.artifactBytes + 1)
    expect(() => post([{ kind: 'image', path: hugePng }])).toThrow(/artifact too large/)
    const hugeMp4 = file('huge.mp4', JUDGE_LIMITS.videoBytes + 1)
    expect(() => post([{ kind: 'video', path: hugeMp4 }])).toThrow(/artifact too large .*cap 209715200/)
    // A refused poster fails the whole post before any copy.
    expect(() => post([{ kind: 'video', path: big, poster: hugePng }])).toThrow(/artifact too large/)
  })
})
