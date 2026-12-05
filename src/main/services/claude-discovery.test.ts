import { describe, it, expect, beforeEach, afterAll } from 'vitest'
import { mkdirSync, writeFileSync, rmSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { existsSync } from 'fs'
import {
  claudeSessionFileExists,
  ensureSessionResumableFromCwd,
  pickOwnSessionFromLsof,
  readSessionCwd,
} from './claude-discovery'

/**
 * The resume-vs-continue decision: restore uses `claude --resume <id>` only
 * when the conversation .jsonl still exists, else falls back to --continue.
 * `claudeSessionFileExists` is the check; baseDir is injected here.
 */

const BASE = join(tmpdir(), `hw-claude-discovery-test-${process.pid}`)

// Claude stores conversations at <base>/<cwd-with-slashes-as-dashes>/<id>.jsonl.
// `cwd` writes a recorded cwd into the transcript so the adoption guard can
// read it; omit for the legacy "no cwd known" case.
function seed(folderName: string, sessionId: string, cwd?: string) {
  const dir = join(BASE, folderName)
  mkdirSync(dir, { recursive: true })
  const line = cwd ? JSON.stringify({ type: 'user', cwd }) + '\n' : '{}\n'
  writeFileSync(join(dir, `${sessionId}.jsonl`), line, 'utf8')
}

beforeEach(() => {
  rmSync(BASE, { recursive: true, force: true })
})
afterAll(() => {
  rmSync(BASE, { recursive: true, force: true })
})

describe('claudeSessionFileExists', () => {
  it('finds a session in its exact encoded folder', () => {
    seed('-Users-x-Proj', 'abc-123')
    expect(claudeSessionFileExists('/Users/x/Proj', 'abc-123', BASE)).toBe(true)
  })

  it('returns false when the conversation file is gone', () => {
    seed('-Users-x-Proj', 'abc-123')
    expect(claudeSessionFileExists('/Users/x/Proj', 'deleted-id', BASE)).toBe(false)
  })

  it('falls back to a scan when the folder encoding differs (e.g. dots)', () => {
    // Our encoder only swaps "/"→"-", but Claude also mangles dots; the file
    // lands in a folder our exact path won't match. The scan should still
    // find it by session id.
    seed('-Users-x-My-Proj', 'dot-session')
    expect(claudeSessionFileExists('/Users/x/My.Proj', 'dot-session', BASE)).toBe(true)
  })

  it('returns false for an empty session id', () => {
    expect(claudeSessionFileExists('/Users/x/Proj', '', BASE)).toBe(false)
  })

  it('returns false when the base dir does not exist', () => {
    expect(claudeSessionFileExists('/Users/x/Proj', 'abc-123', join(BASE, 'nope'))).toBe(false)
  })
})

describe('ensureSessionResumableFromCwd (worktree adoption)', () => {
  it('is a no-op + true when the session already lives in the cwd folder', () => {
    seed('-Users-x-Proj', 'abc-123')
    expect(ensureSessionResumableFromCwd('/Users/x/Proj', 'abc-123', BASE)).toBe(true)
    expect(existsSync(join(BASE, '-Users-x-Proj', 'abc-123.jsonl'))).toBe(true)
  })

  it('adopts a worktree session (cwd under the project) into the cwd folder', () => {
    // Session was started in a git worktree UNDER the project — its .jsonl
    // lives under the worktree's encoded folder. Its recorded cwd is inside
    // the project tree, so adoption is allowed.
    seed(
      '-Users-x-Proj--claude-worktrees-agent-99',
      'wt-session',
      '/Users/x/Proj/.claude/worktrees/agent-99',
    )
    expect(existsSync(join(BASE, '-Users-x-Proj', 'wt-session.jsonl'))).toBe(false)
    expect(ensureSessionResumableFromCwd('/Users/x/Proj', 'wt-session', BASE)).toBe(true)
    expect(existsSync(join(BASE, '-Users-x-Proj', 'wt-session.jsonl'))).toBe(true)
    expect(existsSync(join(BASE, '-Users-x-Proj--claude-worktrees-agent-99', 'wt-session.jsonl'))).toBe(true)
  })

  it('REFUSES to adopt a session from a different project (the LogRaven→BirdBite bug)', () => {
    // A leaf's claudeSessionId was misassigned to another project's session.
    // The session's recorded cwd is a foreign project, so adoption must NOT
    // copy it in — that would steal the conversation and pollute the folder.
    seed('-Users-x-LogRaven', 'foreign', '/Users/x/LogRaven')
    expect(ensureSessionResumableFromCwd('/Users/x/BirdBite', 'foreign', BASE)).toBe(false)
    // Nothing copied into BirdBite's folder.
    expect(existsSync(join(BASE, '-Users-x-BirdBite', 'foreign.jsonl'))).toBe(false)
    // Original untouched.
    expect(existsSync(join(BASE, '-Users-x-LogRaven', 'foreign.jsonl'))).toBe(true)
  })

  it('returns false when the session exists nowhere', () => {
    seed('-Users-x-Proj', 'abc-123')
    expect(ensureSessionResumableFromCwd('/Users/x/Proj', 'missing', BASE)).toBe(false)
  })

  it('returns false for an empty session id', () => {
    expect(ensureSessionResumableFromCwd('/Users/x/Proj', '', BASE)).toBe(false)
  })
})

/**
 * Cross-project guard on the lsof path. A claude process can hold OTHER
 * projects' transcripts open (an agent that read another repo's history, an
 * inherited fd, a stale handle). Taking lsof's first hit blindly is what put a
 * LogRaven conversation in a BirdBite tab, and a BirdBite agent in a MathProof
 * tab. resolveSessionIdForPid must skip any candidate whose recorded cwd is
 * outside the pane's project tree — and keep scanning for a valid one.
 */
describe('pickOwnSessionFromLsof (cross-project guard)', () => {
  const LSOF_ROOT = join(BASE, 'lsof')

  // Writes a transcript at a path shaped like a real Claude project folder so
  // the matcher's regex applies and its recorded cwd can be read back.
  function seedTranscript(folder: string, id: string, cwd: string): string {
    const dir = join(LSOF_ROOT, '.claude', 'projects', folder)
    mkdirSync(dir, { recursive: true })
    const p = join(dir, `${id}.jsonl`)
    writeFileSync(p, JSON.stringify({ type: 'user', cwd }) + '\n', 'utf8')
    return p
  }

  const lsofLine = (path: string) => `claude 1234 me 12r REG 1,2 100 1 ${path}`

  const FOREIGN = '11111111-1111-4111-8111-111111111111'
  const OWN = '22222222-2222-4222-8222-222222222222'

  it('skips a session from a DIFFERENT project and takes the valid one', () => {
    const foreign = seedTranscript('-Users-x-LogRaven', FOREIGN, '/Users/x/LogRaven')
    const own = seedTranscript('-Users-x-BirdBite', OWN, '/Users/x/BirdBite')
    // The foreign transcript is listed FIRST — the old code returned it.
    const out = [lsofLine(foreign), lsofLine(own)].join('\n')
    expect(pickOwnSessionFromLsof(out, '/Users/x/BirdBite')).toBe(OWN)
  })

  it('returns null rather than a foreign session when nothing valid is open', () => {
    const foreign = seedTranscript('-Users-x-MathProof', FOREIGN, '/Users/x/MathProof')
    expect(pickOwnSessionFromLsof(lsofLine(foreign), '/Users/x/BirdBite')).toBeNull()
  })

  it('accepts a worktree session (cwd UNDER the project tree)', () => {
    const wt = seedTranscript(
      '-Users-x-BirdBite--claude-worktrees-dunning',
      OWN,
      '/Users/x/BirdBite/.claude/worktrees/dunning',
    )
    expect(pickOwnSessionFromLsof(lsofLine(wt), '/Users/x/BirdBite')).toBe(OWN)
  })

  it('keeps the absolute path (a root-relative capture would disable the guard)', () => {
    // Regression: an earlier fix anchored the regex at `/.claude/`, so the
    // captured path lost its `/Users/<you>` prefix, readSessionCwd could never
    // open it, and every foreign session was waved through.
    const foreign = seedTranscript('-Users-x-LogRaven', FOREIGN, '/Users/x/LogRaven')
    expect(foreign.startsWith('/')).toBe(true)
    expect(pickOwnSessionFromLsof(lsofLine(foreign), '/Users/x/BirdBite')).toBeNull()
  })

  it('returns the first candidate when there is no cwd to validate against', () => {
    const any = seedTranscript('-Users-x-Whatever', OWN, '/Users/x/Whatever')
    expect(pickOwnSessionFromLsof(lsofLine(any), null)).toBe(OWN)
  })

  it('returns null on lsof output with no transcripts', () => {
    expect(pickOwnSessionFromLsof('claude 1 me cwd DIR 1,2 64 2 /Users/x', '/Users/x')).toBeNull()
  })

  it('skips a candidate whose own cwd cannot be read — unknown is not permission', () => {
    // The guard's whole job is provenance. A transcript it cannot judge must be
    // refused, not accepted: "I could not check" and "I checked and it's fine"
    // are opposite answers, and conflating them is what disabled the guard.
    const dir = join(LSOF_ROOT, '.claude', 'projects', '-Users-x-Unknown')
    mkdirSync(dir, { recursive: true })
    const p = join(dir, `${FOREIGN}.jsonl`)
    writeFileSync(p, '{"type":"user"}\n', 'utf8') // valid JSON, no cwd anywhere
    expect(pickOwnSessionFromLsof(lsofLine(p), '/Users/x/BirdBite')).toBeNull()
  })
})

/**
 * THE LOGRAVEN → ROBOSHOP BUG (2026-08-01).
 *
 * readSessionCwd read a fixed 16KB head and split it on newlines. Claude
 * transcripts routinely open with a single line far longer than that — the one
 * that caused this was 17,946 bytes, with its first `cwd` at byte 36,200. The
 * window therefore held exactly one TRUNCATED line, JSON.parse failed on it,
 * and the function returned null. Both callers read null as "no objection" and
 * proceeded: LogRaven's transcript was copied into Roboshop's project folder
 * and resumed there.
 *
 * Two independent defects, so two independent fixes, and both are pinned here:
 * the read must find a cwd past any one window, AND an unreadable cwd must
 * refuse rather than allow.
 */
describe('provenance on transcripts with a very long first line', () => {
  const LONG = join(BASE, 'long')

  /** A transcript whose first line exceeds any fixed head window, with the cwd
   *  only appearing on a later line — the real file's shape. */
  function seedLongFirstLine(folder: string, id: string, cwd: string, firstLineBytes = 40_000) {
    const dir = join(LONG, '.claude', 'projects', folder)
    mkdirSync(dir, { recursive: true })
    const p = join(dir, `${id}.jsonl`)
    const bulky = JSON.stringify({ type: 'summary', padding: 'x'.repeat(firstLineBytes) })
    const withCwd = JSON.stringify({ type: 'user', cwd })
    writeFileSync(p, `${bulky}\n${withCwd}\n`, 'utf8')
    return p
  }

  const SID = '44444444-4444-4444-8444-444444444444'
  const lsofLine = (p: string) => `claude 1 me 12r REG 1,2 100 1 ${p}`

  it('reads the cwd past a first line longer than any single read window', () => {
    const p = seedLongFirstLine('-Users-x-LogRaven', SID, '/Users/x/LogRaven')
    expect(readSessionCwd(p)).toBe('/Users/x/LogRaven')
  })

  it('still reads it when the first line straddles many chunks', () => {
    const p = seedLongFirstLine('-Users-x-Big', SID, '/Users/x/Big', 512_000)
    expect(readSessionCwd(p)).toBe('/Users/x/Big')
  })

  it('survives a multi-byte character split across a chunk boundary', () => {
    // Decoding each chunk independently would corrupt the character that lands
    // on the seam, and with it the line carrying the cwd.
    const dir = join(LONG, '.claude', 'projects', '-Users-x-Utf8')
    mkdirSync(dir, { recursive: true })
    const p = join(dir, `${SID}.jsonl`)
    // Pad with 3-byte characters so a 64KB boundary lands mid-character.
    const bulky = JSON.stringify({ type: 'summary', padding: '☃'.repeat(30_000) })
    writeFileSync(p, `${bulky}\n${JSON.stringify({ type: 'user', cwd: '/Users/x/Utf8' })}\n`, 'utf8')
    expect(readSessionCwd(p)).toBe('/Users/x/Utf8')
  })

  it('REFUSES the cross-project session it used to wave through', () => {
    const p = seedLongFirstLine('-Users-x-LogRaven', SID, '/Users/x/LogRaven')
    expect(pickOwnSessionFromLsof(lsofLine(p), '/Users/x/Roboshop')).toBeNull()
  })

  it('does not copy that transcript into the other project’s folder', () => {
    seedLongFirstLine('-Users-x-LogRaven', SID, '/Users/x/LogRaven')
    const base = join(LONG, '.claude', 'projects')
    expect(ensureSessionResumableFromCwd('/Users/x/Roboshop', SID, base)).toBe(false)
    expect(existsSync(join(base, '-Users-x-Roboshop', `${SID}.jsonl`))).toBe(false)
  })

  it('never even LOOKS in another project’s folder (barrier 1)', () => {
    // Defence in depth: a mechanism whose only job is adopting a worktree of
    // THIS project must not have the reach to read, let alone copy, from an
    // unrelated project — whatever the provenance verdict would have been.
    // Here the transcript is deliberately UNREADABLE as JSON, so barrier 2
    // cannot be what rejects it; only the search-space restriction can.
    const base = join(LONG, 'barrier', '.claude', 'projects')
    mkdirSync(join(base, '-Users-x-LogRaven'), { recursive: true })
    const sid = '66666666-6666-4666-8666-666666666666'
    writeFileSync(join(base, '-Users-x-LogRaven', `${sid}.jsonl`), 'not json at all\n', 'utf8')
    expect(ensureSessionResumableFromCwd('/Users/x/Roboshop', sid, base)).toBe(false)
    expect(existsSync(join(base, '-Users-x-Roboshop', `${sid}.jsonl`))).toBe(false)
  })

  it('still finds a worktree whose directory has since been deleted', () => {
    // The case adoption exists for: the worktree is gone from disk, so any
    // git-based enumeration would miss it. Matching on the encoded folder NAME
    // still recognises it as this project's.
    const base = join(LONG, 'gone', '.claude', 'projects')
    const sid = '77777777-7777-4777-8777-777777777777'
    mkdirSync(join(base, '-Users-x-Proj--claude-worktrees-vanished'), { recursive: true })
    writeFileSync(
      join(base, '-Users-x-Proj--claude-worktrees-vanished', `${sid}.jsonl`),
      JSON.stringify({ type: 'user', cwd: '/Users/x/Proj/.claude/worktrees/vanished' }) + '\n',
      'utf8',
    )
    expect(existsSync('/Users/x/Proj/.claude/worktrees/vanished')).toBe(false)
    expect(ensureSessionResumableFromCwd('/Users/x/Proj', sid, base)).toBe(true)
  })

  it('lets barrier 2 reject a same-prefix directory that is a different project', () => {
    // `-Users-x-ProjectX` carries the `-Users-x-Proj` prefix, so barrier 1
    // admits it as a candidate. The recorded cwd is what rejects it.
    const base = join(LONG, 'prefix', '.claude', 'projects')
    const sid = '88888888-8888-4888-8888-888888888888'
    mkdirSync(join(base, '-Users-x-ProjectX'), { recursive: true })
    writeFileSync(
      join(base, '-Users-x-ProjectX', `${sid}.jsonl`),
      JSON.stringify({ type: 'user', cwd: '/Users/x/ProjectX' }) + '\n',
      'utf8',
    )
    expect(ensureSessionResumableFromCwd('/Users/x/Proj', sid, base)).toBe(false)
    expect(existsSync(join(base, '-Users-x-Proj', `${sid}.jsonl`))).toBe(false)
  })

  it('still adopts a legitimate worktree session with the same shape', () => {
    // The fix must not make long transcripts unadoptable — only foreign ones.
    const wtSid = '55555555-5555-4555-8555-555555555555'
    seedLongFirstLine(
      '-Users-x-Proj--claude-worktrees-a',
      wtSid,
      '/Users/x/Proj/.claude/worktrees/a',
    )
    const base = join(LONG, '.claude', 'projects')
    expect(ensureSessionResumableFromCwd('/Users/x/Proj', wtSid, base)).toBe(true)
    expect(existsSync(join(base, '-Users-x-Proj', `${wtSid}.jsonl`))).toBe(true)
  })
})

/**
 * Sibling git worktrees. `git worktree add ../Proj-feature-wt` puts the
 * worktree BESIDE the project, so path containment alone calls it a different
 * project and refuses a legitimate session — which is exactly what happened to
 * two recovered BirdBite conversations living in /Work/BirdBite-dunning-wt.
 */
describe('cross-project guard: sibling worktrees', () => {
  const ROOT = join(BASE, 'wt')

  function mkRepo(name: string): string {
    const d = join(ROOT, name)
    mkdirSync(join(d, '.git'), { recursive: true }) // real repo: .git is a DIR
    return d
  }
  // Linked worktree: .git is a FILE pointing into the main repo.
  function mkWorktree(name: string, mainRepo: string): string {
    const d = join(ROOT, name)
    mkdirSync(d, { recursive: true })
    writeFileSync(join(d, '.git'), `gitdir: ${mainRepo}/.git/worktrees/${name}\n`, 'utf8')
    return d
  }

  const SID = '33333333-3333-4333-8333-333333333333'
  function seed(folder: string, cwd: string): string {
    const dir = join(ROOT, 'store', '.claude', 'projects', folder)
    mkdirSync(dir, { recursive: true })
    const p = join(dir, `${SID}.jsonl`)
    writeFileSync(p, JSON.stringify({ type: 'user', cwd }) + '\n', 'utf8')
    return p
  }
  const lsofLine = (p: string) => `claude 1 me 12r REG 1,2 100 1 ${p}`

  it('ACCEPTS a session from a sibling worktree of the same repo', () => {
    const main = mkRepo('BirdBite')
    const wt = mkWorktree('BirdBite-dunning-wt', main)
    const t = seed('sibling-wt', wt)
    // Sibling path — containment fails, git root must rescue it.
    expect(wt.startsWith(main + '/')).toBe(false)
    expect(pickOwnSessionFromLsof(lsofLine(t), main)).toBe(SID)
  })

  it('still REFUSES a sibling directory that is a different repo', () => {
    const main = mkRepo('BirdBite2')
    const other = mkRepo('MathProof2') // its own .git dir — unrelated project
    const t = seed('other-repo', other)
    expect(pickOwnSessionFromLsof(lsofLine(t), main)).toBeNull()
  })

  it('still REFUSES when neither side is a git repo', () => {
    const a = join(ROOT, 'plainA')
    const b = join(ROOT, 'plainB')
    mkdirSync(a, { recursive: true })
    mkdirSync(b, { recursive: true })
    const t = seed('plain', b)
    expect(pickOwnSessionFromLsof(lsofLine(t), a)).toBeNull()
  })
})
