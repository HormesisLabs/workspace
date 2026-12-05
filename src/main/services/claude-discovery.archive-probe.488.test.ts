import { afterEach, expect, it } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readdirSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { gzipSync } from 'zlib'
import { findResumableSessionFromCwd, ensureSessionResumableFromCwd } from './claude-discovery'
const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })
const encode = (s: string) => s.replace(/[^a-zA-Z0-9]/g, '-')
it('488 observes plaintext without acquiring restore ownership or changing any path', async () => {
 const root = mkdtempSync(join(tmpdir(), 'hw-488-')); dirs.push(root)
 const cwd = join(root, 'repo'), folder = join(root, encode(cwd)); mkdirSync(folder)
 const file = join(folder, 'session.jsonl'); writeFileSync(file, '{}\n')
 // A live restore owner must not stall an inventory probe for three seconds.
 writeFileSync(file + '.hw-lock', JSON.stringify({ pid: process.pid, token: 'owner' }))
 const before = readdirSync(folder)
 expect(await findResumableSessionFromCwd(cwd, 'session', root)).toBe(file)
 expect(readdirSync(folder)).toEqual(before)
})
it('488 keeps both project barriers and observes archived worktree sessions without inflating/adopting', async () => {
 const root = mkdtempSync(join(tmpdir(), 'hw-488-')); dirs.push(root)
 const cwd = join(root, 'repo'), folder = join(root, encode(cwd) + '-worktree'); mkdirSync(folder)
 const file = join(folder, 'session.jsonl.gz')
 writeFileSync(file, gzipSync(JSON.stringify({ cwd: cwd + '/.claude/worktrees/w', type: 'user' }) + '\n'))
 expect(await findResumableSessionFromCwd(cwd, 'session', root)).toBe(file)
 expect(existsSync(file.slice(0,-3))).toBe(false)
 expect(existsSync(join(root, encode(cwd)))).toBe(false)
 writeFileSync(file, gzipSync(JSON.stringify({ cwd: '/unrelated' }) + '\n'))
 expect(await findResumableSessionFromCwd(cwd, 'session', root)).toBeNull()
})
it('488 passive and prepare decisions agree for plaintext direct, worktree, foreign and missing conversations', async () => {
 const root = mkdtempSync(join(tmpdir(), 'hw-488-')); dirs.push(root)
 const cwd = join(root, 'repo')
 for (const [id, folder, recorded] of [['direct',encode(cwd),cwd],['worktree',encode(cwd)+'-worktree',cwd+'/nested'],['foreign',encode(cwd)+'-foreign','/elsewhere']]) {
  const dir=join(root,folder);mkdirSync(dir,{recursive:true});writeFileSync(join(dir,id+'.jsonl'),JSON.stringify({cwd:recorded})+'\n')
 }
 for (const id of ['direct','worktree','foreign','missing']) expect(!!await findResumableSessionFromCwd(cwd,id,root)).toBe(ensureSessionResumableFromCwd(cwd,id,root))
})
