import { afterEach, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, utimesSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

const copied = vi.hoisted(() => { vi.resetModules(); return vi.fn() })
vi.mock('../clone-file', async (original) => {
  const mod = await original<typeof import('../clone-file')>()
  return { cloneFileSync: (src: string, dst: string) => { copied(src, dst); return mod.cloneFileSync(src, dst) } }
})
import { copyConversation } from './switch'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); copied.mockClear() })

it('466: moves use filesystem clones, retaining independent transcript files', () => {
  const root = mkdtempSync(join(tmpdir(), 'hw-466-clone-')); roots.push(root)
  const folder = join(root, 'a', 'projects', 'project')
  mkdirSync(join(folder, 'session', 'subagents'), { recursive: true })
  const src = join(folder, 'session.jsonl')
  writeFileSync(src, 'original')
  writeFileSync(join(folder, 'session', 'subagents', 'agent.jsonl'), 'subagent')
  const { target } = copyConversation(src, 'session', join(root, 'b'))
  expect(copied).toHaveBeenCalledTimes(2)
  writeFileSync(target, 'new account appended')
  expect(readFileSync(src, 'utf8')).toBe('original')
})

it('466: clone failure leaves an existing resume path intact and removes only its temporary file', () => {
  const root = mkdtempSync(join(tmpdir(), 'hw-466-clone-')); roots.push(root)
  const a = join(root, 'a', 'projects', 'repo'), b = join(root, 'b', 'projects', 'repo')
  mkdirSync(a, { recursive: true }); mkdirSync(b, { recursive: true })
  const src = join(a, 'session.jsonl'), dst = join(b, 'session.jsonl')
  writeFileSync(src, 'source'); writeFileSync(dst, 'old target')
  utimesSync(dst, new Date(0), new Date(0))
  // 686 r4: a move copies only into an empty destination; this one already has the conversation, so nothing is cloned.
  expect(() => copyConversation(src, 'session', join(root, 'b'))).toThrow(/already has this conversation|earlier move left files/)
  expect(copied).not.toHaveBeenCalled()
  expect(readFileSync(dst, 'utf8')).toBe('old target')
  expect(readFileSync(src, 'utf8')).toBe('source')
  expect(readdirSync(b)).toEqual(['session.jsonl'])
  // Into an empty destination, a clone failure removes exactly what the copy created.
  rmSync(dst)
  copied.mockImplementationOnce((_src, temp) => { writeFileSync(temp, 'partial'); throw new Error('clone unavailable') })
  expect(() => copyConversation(src, 'session', join(root, 'b'))).toThrow('clone unavailable')
  expect(readFileSync(src, 'utf8')).toBe('source')
  expect(readdirSync(b)).toEqual([])
})
