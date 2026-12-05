import { createHash } from 'crypto'
import { createReadStream } from 'fs'
import { lstat, readdir, readlink } from 'fs/promises'
import { join } from 'path'
import { execFile } from 'child_process'
import { gitEnv, gitHookArgs } from './git-env'
import { fsyncDir, fsyncFile } from '../durable-fs'

export const command = (file: string, args: string[], cwd: string): Promise<string> => new Promise((resolve, reject) => {
  execFile(file, args, { cwd, env: { ...gitEnv(), GIT_OPTIONAL_LOCKS: '0', GIT_NO_REPLACE_OBJECTS: '1' }, timeout: 120_000, maxBuffer: 32 * 1024 * 1024 }, (error, out, err) => {
    if (error) reject(new Error(`${file} failed: ${String(err).slice(0, 500) || error.message}`))
    else resolve(String(out).trim())
  })
})
// G1 A3 r3: the reclaim and restore runner follows gitRun's public policy (no repository hook; `git-env.ts` `gitHookArgs`).
export const git = (cwd: string, ...args: string[]): Promise<string> => command('git', [...gitHookArgs(), ...args], cwd)
export async function sha256(path: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}
/** Hash every byte, including ignored/dependency files, without following links. Special files refuse. */
export async function inventory(root: string): Promise<{ digest: string; identity: string; bytes: number }> {
  const hash = createHash('sha256'), ids = createHash('sha256')
  let bytes = 0
  const visit = async (path: string, name: string): Promise<void> => {
    const s = await lstat(path)
    const before = `${s.dev}:${s.ino}:${s.mode}:${s.size}:${s.mtimeMs}:${s.ctimeMs}`
    const kind = s.isSymbolicLink() ? 'link' : s.isDirectory() ? 'dir' : s.isFile() ? 'file' : ''
    if (!kind) throw new Error('special file: tree kept')
    if (name.endsWith('/.git')) throw new Error('nested repository needs separate rescue: tree kept')
    const value = kind === 'link' ? await readlink(path) : kind === 'file' ? await sha256(path) : ''
    hash.update(JSON.stringify([name, kind, s.mode & 0o777, value]))
    ids.update(JSON.stringify([name, before]))
    if (kind === 'file') bytes += s.size
    if (kind === 'dir') for (const child of (await readdir(path)).sort()) await visit(join(path, child), name ? `${name}/${child}` : child)
    const after = await lstat(path)
    if (before !== `${after.dev}:${after.ino}:${after.mode}:${after.size}:${after.mtimeMs}:${after.ctimeMs}`) throw new Error('files changed during inventory: tree kept')
  }
  await visit(root, '')
  return { digest: hash.digest('hex'), identity: ids.digest('hex'), bytes }
}
export async function durable(path: string): Promise<void> {
  if ((await lstat(path)).isDirectory()) fsyncDir(path)
  else fsyncFile(path)
}
