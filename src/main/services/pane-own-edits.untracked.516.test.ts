// 516 item 3: `unstaged-work` is tracked changes only. On 27 Oct all five panes it held had written nothing but untracked
// notes (tmp/next191/…, tmp/handoff/…) into the founder's checkout, where nobody ever commits them. Real git, temp repo.
import { execFileSync } from 'child_process'
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { beforeEach, describe, expect, it } from 'vitest'
import { trackTempDir } from '../test-support/temp-dirs'
import { hermeticEnv } from '../../shared/hermetic-env'
import { clearOwnEditsCache, ownEditsOf } from './pane-own-edits'

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env: hermeticEnv(process.env), stdio: 'pipe' })

function repo(): string {
  const root = realpathSync(trackTempDir(mkdtempSync(join(tmpdir(), 'own-edits-516-'))))
  git(root, 'init', '-q')
  git(root, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init')
  writeFileSync(join(root, 'tracked.ts'), 'a\n')
  git(root, 'add', 'tracked.ts')
  git(root, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'tracked')
  mkdirSync(join(root, 'tmp', 'handoff'), { recursive: true })
  writeFileSync(join(root, 'tmp', 'handoff', 'note.md'), 'my notes\n')
  return root
}

function transcript(root: string, files: string[]): string {
  const path = join(root, '..', `${root.split('/').pop()}-transcript.jsonl`)
  writeFileSync(path, files.map((file_path) => JSON.stringify({ type: 'tool_use', name: 'Write', input: { file_path } })).join('\n') + '\n')
  return trackTempDir(path)
}

beforeEach(() => clearOwnEditsCache())

describe('516: untracked files never hold a pane', () => {
  it('a shared checkout: the untracked note this pane wrote does not hold it', async () => {
    const root = repo()
    const t = transcript(root, [join(root, 'tmp', 'handoff', 'note.md')])
    expect(await ownEditsOf({ kind: 'claude', cwd: root, ownTree: false, transcriptPath: t })).toEqual({ kind: 'clean' })
  })

  it('its own tree: an untracked note alone is clean', async () => {
    const root = repo()
    expect(await ownEditsOf({ kind: 'claude', cwd: root, ownTree: true, transcriptPath: null })).toEqual({ kind: 'clean' })
  })

  it('its own tree: a tracked change still holds it', async () => {
    const root = repo()
    writeFileSync(join(root, 'tracked.ts'), 'b\n')
    const r = await ownEditsOf({ kind: 'claude', cwd: root, ownTree: true, transcriptPath: null })
    expect(r).toMatchObject({ kind: 'dirty', files: [join(root, 'tracked.ts')] })
  })

  it('a shared checkout: a tracked file this pane wrote still holds it', async () => {
    const root = repo()
    writeFileSync(join(root, 'tracked.ts'), 'b\n')
    const t = transcript(root, [join(root, 'tracked.ts'), join(root, 'tmp', 'handoff', 'note.md')])
    const r = await ownEditsOf({ kind: 'claude', cwd: root, ownTree: false, transcriptPath: t })
    expect(r).toMatchObject({ kind: 'dirty', files: [join(root, 'tracked.ts')] })
  })

  it('no transcript on a shared checkout with only untracked dirt: clean, not "ownership unknown"', async () => {
    const root = repo()
    expect(await ownEditsOf({ kind: 'claude', cwd: root, ownTree: false, transcriptPath: null })).toEqual({ kind: 'clean' })
  })
})

describe('571: an unreadable transcript is not ownership', () => {
  it('tracked dirt on a shared checkout with no readable transcript: not the pane\'s, and it says why (BirdBite: 0 of 33 archivable)', async () => {
    const root = repo()
    writeFileSync(join(root, 'tracked.ts'), 'b\n')
    const r = await ownEditsOf({ kind: 'claude', cwd: root, ownTree: false, transcriptPath: null })
    expect(r.kind).toBe('clean')
    expect(r).toMatchObject({ note: expect.stringContaining('could not be read') })
  })

  it('its own tree still decides without a transcript: every dirty file there is its own', async () => {
    const root = repo()
    writeFileSync(join(root, 'tracked.ts'), 'b\n')
    expect(await ownEditsOf({ kind: 'claude', cwd: root, ownTree: true, transcriptPath: null })).toMatchObject({ kind: 'dirty', files: [join(root, 'tracked.ts')] })
  })
})
