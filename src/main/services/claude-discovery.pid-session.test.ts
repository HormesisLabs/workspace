import { afterEach, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { readClaudePidSession } from './claude-discovery'

/** 201: a claude holds no .jsonl open (lsof finds nothing), but names its conversation in `<config>/sessions/<pid>.json`.
 *  Shape copied from a live one (claude 2.1.282, 25 Sep). */
const dirs: string[] = []
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }) })
function profile(files: Record<string, unknown>): string {
  const config = mkdtempSync(join(tmpdir(), 'hw201-'))
  dirs.push(config)
  mkdirSync(join(config, 'projects')); mkdirSync(join(config, 'sessions'))
  for (const [name, body] of Object.entries(files)) writeFileSync(join(config, 'sessions', name), typeof body === 'string' ? body : JSON.stringify(body))
  return join(config, 'projects')
}
const id = '2a763963-f32b-4a0d-9da9-05756770d702'

it('reads the conversation a live claude names in its pid file, from any account profile', () => {
  const empty = profile({})
  const other = profile({ '64889.json': { pid: 64889, sessionId: id, cwd: '/Users/x/Work/HormesisLabs', kind: 'interactive', status: 'idle' } })
  expect(readClaudePidSession(64889, [empty, other])).toBe(id)
})

it('refuses a file for another pid, a malformed id, or unreadable JSON', () => {
  expect(readClaudePidSession(1, [profile({ '1.json': { pid: 2, sessionId: id } })])).toBeNull()
  expect(readClaudePidSession(1, [profile({ '1.json': { pid: 1, sessionId: '../../etc' } })])).toBeNull()
  expect(readClaudePidSession(1, [profile({ '1.json': '{not json' })])).toBeNull()
  expect(readClaudePidSession(1, [profile({})])).toBeNull()
})
