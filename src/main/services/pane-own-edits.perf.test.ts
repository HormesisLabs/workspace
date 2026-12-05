import { execFileSync } from 'child_process'
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync, symlinkSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { beforeEach, expect, it, vi } from 'vitest'
import { trackTempDir } from '../test-support/temp-dirs'
import { hermeticEnv } from '../../shared/hermetic-env'
import { clearOwnEditsCache, ownEditsOf } from './pane-own-edits'

const io = vi.hoisted(() => ({ sync: 0, access: 0, realpath: 0 }))
vi.mock('fs', async importOriginal => {
  const fs = await importOriginal<typeof import('fs')>()
  const real = Object.assign((...args: Parameters<typeof fs.realpathSync>) => {
    io.sync++; return fs.realpathSync(...args)
  }, { native: (...args: Parameters<typeof fs.realpathSync.native>) => {
    io.sync++; return fs.realpathSync.native(...args)
  } })
  const api = { ...fs, realpathSync: real, existsSync: (p: string) => { io.sync++; return fs.existsSync(p) } }
  return { ...api, default: api }
})
vi.mock('fs/promises', async importOriginal => {
  const fs = await importOriginal<typeof import('fs/promises')>()
  const api = { ...fs,
    access: (...args: Parameters<typeof fs.access>) => { io.access++; return fs.access(...args) },
    realpath: (...args: Parameters<typeof fs.realpath>) => { io.realpath++; return fs.realpath(...args) },
  }
  return { ...api, default: api }
})

let root: string
beforeEach(() => {
  clearOwnEditsCache()
  root = realpathSync(trackTempDir(mkdtempSync(join(tmpdir(), 'hw-503-own-edits-'))))
  execFileSync('git', ['init', '-q', root], { env: hermeticEnv(process.env) })
})

// 516: an untracked file in a shared tree no longer holds a pane, so the dirt here is tracked files changed since a commit.
function commitAll() {
  execFileSync('git', ['add', '-A'], { cwd: root, env: hermeticEnv(process.env) })
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'base'], { cwd: root, env: hermeticEnv(process.env) })
}

async function gather(paths: string[]) {
  const transcript = join(root, 'transcript.jsonl')
  writeFileSync(transcript, paths.map(file_path => JSON.stringify({ type: 'tool_use', name: 'Write', input: { file_path } })).join('\n') + '\n')
  io.sync = io.access = io.realpath = 0
  return ownEditsOf({ kind: 'claude', cwd: root, ownTree: false, transcriptPath: transcript })
}

it('200 written siblings use zero synchronous probes and one parent resolution per gather', async () => {
  mkdirSync(join(root, 'src'))
  const paths = Array.from({ length: 200 }, (_, i) => join(root, 'src', `${i}.ts`))
  for (const path of paths) writeFileSync(path, 'clean')
  commitAll()
  for (const path of paths) writeFileSync(path, 'dirty')
  const result = await gather(paths)
  expect(result.kind).toBe('dirty')
  if (result.kind === 'dirty') expect(result.files).toEqual([...paths].sort())
  console.log('503 sibling IO', { ...io })
  expect(io.sync).toBe(0)
  expect(io.access).toBeLessThanOrEqual(1)
  expect(io.realpath).toBe(1)
})

it('preserves deleted descendants through a symlink and re-resolves on the next gather', async () => {
  const real = join(root, 'real')
  mkdirSync(join(real, 'gone'), { recursive: true })
  const alias = join(root, 'alias')
  symlinkSync(real, alias)
  const file = join(real, 'gone', 'a.ts')
  writeFileSync(file, 'clean')
  commitAll()
  writeFileSync(file, 'dirty')
  const result = await gather([join(alias, 'gone', 'a.ts')])
  expect(result.kind === 'dirty' && result.files).toEqual([file])
  // A tracked deletion must stay attributed even after its parent disappeared.
  commitAll()
  const { rmSync } = await import('fs')
  rmSync(join(real, 'gone'), { recursive: true })
  clearOwnEditsCache()
  const deleted = await gather([join(alias, 'gone', 'a.ts')])
  expect(deleted.kind === 'dirty' && deleted.files).toEqual([file])
  expect(io.sync).toBe(0)
})
