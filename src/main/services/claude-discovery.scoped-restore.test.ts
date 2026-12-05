import { afterEach, beforeEach, expect, it } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, realpathSync, utimesSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { archiveFile, planArchive } from './transcript-archive/core'
import { TRANSCRIPT_ARCHIVE_DEFAULTS } from '../../shared/transcript-archive'
import { ensureSessionResumableFromCwd } from './claude-discovery'
let dir: string, root: string, cwd: string
const id = '00000000-0000-4000-8000-000000000001'
const encode = (s: string) => s.replace(/[^a-zA-Z0-9]/g, '-')
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'hw-466-scoped-')))
  root = join(dir, 'projects'); cwd = join(dir, 'repo'); mkdirSync(cwd)
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))
function plain(folder: string, child = false): string {
  const path = join(root, folder, ...(child ? [id, 'subagents', 'agent.jsonl'] : [`${id}.jsonl`]))
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, JSON.stringify({ type: 'user', cwd, message: { content: 'synthetic head' } }) + '\n')
  utimesSync(path, 1, 1)
  return path
}
async function archiveAll() {
  // Restore fixtures opt in explicitly; shipping defaults must remain off.
  const candidates = await planArchive([root], { ...TRANSCRIPT_ARCHIVE_DEFAULTS, enabled: true }, new Set())
  expect(candidates).toHaveLength(2)
  for (const candidate of candidates) {
    expect(await archiveFile(candidate, () => true)).toBe('archived')
    expect(existsSync(candidate.path)).toBe(false)
    expect(existsSync(`${candidate.path}.gz`)).toBe(true)
  }
}
it('adopts an archived worktree while leaving an unrelated same-id archive untouched', async () => {
  const worktree = plain(`${encode(cwd)}-worktree`)
  const foreign = plain('-unrelated')
  await archiveAll()
  expect(ensureSessionResumableFromCwd(cwd, id, root)).toBe(true)
  expect(readFileSync(join(root, encode(cwd), `${id}.jsonl`))).toEqual(readFileSync(worktree))
  expect(existsSync(foreign)).toBe(false)
  expect(existsSync(`${foreign}.gz`)).toBe(true)
})
it('an existing target reconciles a split and restores its archived subagents', async () => {
  const target = plain(encode(cwd)), sub = plain(encode(cwd), true)
  const head = readFileSync(target, 'utf8')
  await archiveAll()
  writeFileSync(target, 'synthetic tail\n')
  expect(ensureSessionResumableFromCwd(cwd, id, root)).toBe(true)
  expect(readFileSync(target, 'utf8')).toBe(head + 'synthetic tail\n')
  expect(existsSync(sub)).toBe(true)
  expect(existsSync(`${target}.gz`)).toBe(false)
})
