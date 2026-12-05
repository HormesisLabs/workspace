import { gitExe } from '../win-tool-paths'
import { execFile } from 'child_process'
import { createHash } from 'crypto'

/**
 * Candidate identity: what an attempt actually produced.
 *
 * A PASS is only meaningful against the thing that was reviewed, so a review
 * attempt has to name it. A commit alone cannot: most agent work is judged
 * before it is committed, and two different uncommitted edits to one file share
 * a commit and a `git status` line.
 *
 * Identity is HEAD plus a digest of the working tree's divergence from it: the
 * tracked diff and the contents of untracked files.
 *
 * FAILS CLOSED. Every git invocation must succeed. An earlier version folded a
 * failed call into an empty string and still returned a usable-looking
 * identity — so a repository that could not be read produced a stable id that
 * two different trees would share, and acceptance would bind to nothing. No
 * identity is safe; a wrong one is not.
 *
 * Deliberately generic: the protocol-level "which artifact" question. Not an
 * evidence or receipt format, and no claim about who reviewed, what ran, or
 * whether anything is releasable.
 */

/** `git diff HEAD` larger than this fails the identity rather than truncating
 *  it. This is a real byte bound: execFile rejects when stdout exceeds it. */
export const MAX_DIFF_BYTES = 8 * 1024 * 1024
/** Untracked files hashed per identity. Beyond this we do not guess. */
export const MAX_UNTRACKED_FILES = 2000
const GIT_TIMEOUT_MS = 10_000

type GitResult = { ok: true; out: string } | { ok: false }

function git(cwd: string, args: string[], maxBuffer = 1024 * 1024): Promise<GitResult> {
  return new Promise((res) => {
    execFile(gitExe(), args, { cwd, timeout: GIT_TIMEOUT_MS, maxBuffer }, (err, stdout) =>
      res(err ? { ok: false } : { ok: true, out: stdout }),
    )
  })
}

export async function computeCandidate(cwd: string): Promise<string | undefined> {
  const head = await git(cwd, ['rev-parse', 'HEAD'])
  if (!head.ok || !head.out.trim()) return undefined

  const diff = await git(cwd, ['diff', 'HEAD'], MAX_DIFF_BYTES)
  if (!diff.ok) return undefined // unreadable, or larger than the bound

  const listed = await git(cwd, ['ls-files', '--others', '--exclude-standard', '-z'])
  if (!listed.ok) return undefined
  const untracked = listed.out.split('\0').filter(Boolean).sort()
  if (untracked.length > MAX_UNTRACKED_FILES) return undefined

  const hash = createHash('sha256')
  hash.update(diff.out)
  for (const rel of untracked) {
    hash.update(rel)
    // git does the file IO and returns a 40-char blob id, so content is
    // included without this process reading the file.
    const blob = await git(cwd, ['hash-object', '--', rel])
    if (!blob.ok) return undefined // e.g. unreadable or vanished mid-scan
    hash.update(blob.out)
  }

  const status = await git(cwd, ['status', '--porcelain'], MAX_DIFF_BYTES)
  if (!status.ok) return undefined
  return `${head.out.trim().slice(0, 12)}:${status.out.trim() ? 'dirty' : 'clean'}:${hash.digest('hex').slice(0, 12)}`
}
