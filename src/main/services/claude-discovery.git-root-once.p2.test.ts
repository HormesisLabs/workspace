/** P2 (358, founder capture 4 Dec): the agent GC's resumability gather spent 2.1 s of every 30 s on the main thread in
 *  findResumableSessionFromCwd → couldBelongToProject → gitRootFor. When a pane's conversation is not in its own folder,
 *  every folder of the account's projects dir (531 on his disk) was tested with couldBelongToProject(folder, cwd), and
 *  each test re-read the SAME cwd's `.git` marker synchronously (existsSync + statSync + readFileSync). Counted, not
 *  timed: one search reads the cwd's git marker at most once, whatever the number of folders, and answers the same. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

const reads = vi.hoisted(() => ({ marker: '', n: 0 }))
vi.mock('fs', async (orig) => {
  const actual = await orig<typeof import('fs')>()
  const count = (p: unknown) => { if (reads.marker && p === reads.marker) reads.n++ }
  const wrapped = {
    ...actual,
    existsSync: ((p: Parameters<typeof actual.existsSync>[0]) => { count(p); return actual.existsSync(p) }) as typeof actual.existsSync,
    statSync: ((p: Parameters<typeof actual.statSync>[0], o?: Parameters<typeof actual.statSync>[1]) => { count(p); return actual.statSync(p, o) }) as typeof actual.statSync,
    readFileSync: ((p: Parameters<typeof actual.readFileSync>[0], o?: Parameters<typeof actual.readFileSync>[1]) => { count(p); return actual.readFileSync(p, o) }) as typeof actual.readFileSync,
  }
  return { ...wrapped, default: wrapped }
})

const { findResumableSessionFromCwd, resolveSessionResumableFromCwd, findClaudeConversationsByTitle } = await import('./claude-discovery')

const FOLDERS = 300
const encode = (s: string) => s.replace(/[^a-zA-Z0-9]/g, '-')
let root: string, projects: string, cwd: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'hw-p2-gitroot-'))
  projects = join(root, 'projects'); mkdirSync(projects)
  // A linked worktree: its `.git` is a FILE naming the main repo, so its project root is `<root>/main`.
  mkdirSync(join(root, 'main', '.git', 'worktrees', 'wt'), { recursive: true })
  cwd = join(root, 'wt'); mkdirSync(cwd)
  writeFileSync(join(cwd, '.git'), `gitdir: ${join(root, 'main', '.git', 'worktrees', 'wt')}\n`)
  for (let i = 0; i < FOLDERS; i++) mkdirSync(join(projects, `-other-project-${i}`))
  reads.marker = join(cwd, '.git'); reads.n = 0
})
afterEach(() => { reads.marker = ''; rmSync(root, { recursive: true, force: true }) })

describe('P2 · a resume search reads its cwd\'s git root once, not once per projects folder', () => {
  it('findResumableSessionFromCwd: a miss over 300 foreign folders reads the cwd\'s .git marker at most 3 times (one gitRootFor)', async () => {
    expect(await findResumableSessionFromCwd(cwd, 'missing-session', projects)).toBeNull()
    expect(reads.n, `.git marker reads for ${FOLDERS} folders`).toBeLessThanOrEqual(3)
  })

  it('findResumableSessionFromCwd still finds a conversation in a sibling worktree folder of the same repo, and only there', async () => {
    const mainFolder = join(projects, encode(join(root, 'main')) + '-landing')
    mkdirSync(mainFolder)
    writeFileSync(join(mainFolder, 'sess.jsonl'), JSON.stringify({ cwd: join(root, 'main') }) + '\n')
    expect(await findResumableSessionFromCwd(cwd, 'sess', projects)).toBe(join(mainFolder, 'sess.jsonl'))
    // A folder outside the project's prefix is never a candidate, whatever its transcript says.
    const foreign = join(projects, '-other-project-7')
    writeFileSync(join(foreign, 'gone.jsonl'), JSON.stringify({ cwd: join(root, 'main') }) + '\n')
    expect(await findResumableSessionFromCwd(cwd, 'gone', projects)).toBeNull()
  })

  it('resolveSessionResumableFromCwd (sync restore path): one root read for 300 folders', () => {
    expect(resolveSessionResumableFromCwd(cwd, 'missing-session', projects)).toBeNull()
    expect(reads.n).toBeLessThanOrEqual(3)
  })

  it('findClaudeConversationsByTitle: one root read for 300 folders', async () => {
    expect(await findClaudeConversationsByTitle({ cwd, shownTitle: 'Some title', roots: [projects] })).toEqual([])
    expect(reads.n).toBeLessThanOrEqual(3)
  })
})
