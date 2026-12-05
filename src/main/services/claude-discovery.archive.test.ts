import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync, utimesSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { gzipSync } from 'zlib'
const mocks = vi.hoisted(() => ({ roots: [] as string[], restore: vi.fn() }))
vi.mock('./accounts/profiles', () => ({ accountStore: () => ({ claudeProjectsRoots: () => mocks.roots }) }))
vi.mock('./transcript-archive/core', () => ({ restoreSessionInRootSync: mocks.restore }))
import { listClaudeSessions, sessionFileMtimeMs, findClaudeConversationsByTitle, ensureSessionResumableFromCwd } from './claude-discovery'
let dir: string, root: string, cwd: string, folder: string
const id = '00000000-0000-4000-8000-000000000001'
const encode = (s: string) => s.replace(/[^a-zA-Z0-9]/g, '-')
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'hw-466-discovery-')))
  root = join(dir, 'projects'); cwd = join(dir, 'repo'); folder = encode(cwd)
  mkdirSync(cwd); mkdirSync(join(root, folder), { recursive: true })
  mocks.roots = [root]; mocks.restore.mockReset()
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))
it('lists and title-searches gzip with logical size, preview and archive mtime', async () => {
  const text = JSON.stringify({ type: 'user', cwd, message: { content: 'Synthetic request' } }) + '\n' + JSON.stringify({ type: 'ai-title', aiTitle: 'Synthetic title' }) + '\n'
  const path = join(root, folder, `${id}.jsonl.gz`)
  writeFileSync(path, gzipSync(text)); writeFileSync(`${path}.hw.json`, JSON.stringify({ bytes: Buffer.byteLength(text) }))
  utimesSync(path, 1700000000, 1700000000)
  expect(await listClaudeSessions()).toEqual([expect.objectContaining({ sessionId: id, archived: true, size: Buffer.byteLength(text), preview: 'Synthetic request' })])
  expect(await sessionFileMtimeMs(id, cwd)).toBe(1700000000000)
  expect(await findClaudeConversationsByTitle({ cwd, shownTitle: 'Synthetic title', roots: [root] })).toEqual([expect.objectContaining({ sessionId: id, archived: true, firstLine: 'Synthetic request' })])
})
it('does not enumerate/restore unrelated project folders; existing targets still reconcile their archive', () => {
  mkdirSync(join(root, '-unrelated'))
  writeFileSync(join(root, folder, `${id}.jsonl`), '{}\n')
  expect(ensureSessionResumableFromCwd(cwd, id, root)).toBe(true)
  expect(mocks.restore).toHaveBeenCalledWith(root, id, [folder])
  mocks.restore.mockClear()
  rmSync(join(root, folder, `${id}.jsonl`))
  mkdirSync(join(root, `${folder}-worktree`))
  ensureSessionResumableFromCwd(cwd, id, root)
  expect(mocks.restore.mock.calls.every(c => c[2] && !c[2].includes('-unrelated'))).toBe(true)
})
it('restore errors escape rather than adopting a partial tail', () => {
  mocks.restore.mockImplementation(() => { throw new Error('damaged archive') })
  expect(() => ensureSessionResumableFromCwd(cwd, id, root)).toThrow('damaged archive')
})
it('bounded summary works without sidecar and a long first line still permits title provenance', async () => {
  const text = JSON.stringify({ type: 'progress', data: 'x'.repeat(100_000) }) + '\n' + JSON.stringify({ type: 'user', cwd, message: { content: 'Later request' } }) + '\n' + JSON.stringify({ type: 'custom-title', customTitle: 'Later title' }) + '\n'
  writeFileSync(join(root, folder, `${id}.jsonl.gz`), gzipSync(text))
  expect(await listClaudeSessions()).toHaveLength(1)
  expect(await findClaudeConversationsByTitle({ cwd, shownTitle: 'Later title', roots: [root] })).toEqual([expect.objectContaining({ sessionId: id })])
})
it('malformed gzip remains visible but cannot pass title provenance', async () => {
  writeFileSync(join(root, folder, `${id}.jsonl.gz`), 'not gzip')
  expect(await listClaudeSessions()).toHaveLength(1)
  expect(await findClaudeConversationsByTitle({ cwd, shownTitle: 'Synthetic title', roots: [root] })).toEqual([])
})
it('caps gzip summary output before a later user message', async () => {
  const text = JSON.stringify({ type: 'progress', data: 'x'.repeat(128 * 1024) }) + '\n' + JSON.stringify({ type: 'user', cwd, message: { content: 'Outside head budget' } }) + '\n'
  writeFileSync(join(root, folder, `${id}.jsonl.gz`), gzipSync(text))
  expect(await listClaudeSessions()).toEqual([expect.objectContaining({ preview: '(no preview)' })])
})
it('finds the latest title at the tail beyond the 64 MiB full-read threshold', async () => {
  // Concatenated gzip members avoid constructing a huge fixture buffer.
  const head = JSON.stringify({ type: 'user', cwd, message: { content: 'Large synthetic request' } }) + '\n'
  const block = gzipSync(('x'.repeat(1023) + '\n').repeat(1024))
  const tail = JSON.stringify({ type: 'custom-title', customTitle: 'Latest tail title' }) + '\n'
  writeFileSync(join(root, folder, `${id}.jsonl.gz`), Buffer.concat([gzipSync(head), ...Array.from({ length: 65 }, () => block), gzipSync(tail)]))
  expect(await findClaudeConversationsByTitle({ cwd, shownTitle: 'Latest tail title', roots: [root] })).toEqual([expect.objectContaining({ sessionId: id, title: 'Latest tail title', firstLine: 'Large synthetic request' })])
})
it('an empty plaintext placeholder does not hide its archive; two populated representations list once', async () => {
  const text = JSON.stringify({ type: 'user', cwd, message: { content: 'Archived request' } }) + '\n'
  const plain = join(root, folder, `${id}.jsonl`)
  writeFileSync(`${plain}.gz`, gzipSync(text)); writeFileSync(plain, '')
  expect(await listClaudeSessions()).toEqual([expect.objectContaining({ sessionId: id, archived: true })])
  writeFileSync(plain, text)
  expect(await listClaudeSessions()).toHaveLength(1)
})
