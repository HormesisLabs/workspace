/** 720: a conversation of more than 1 GB copies (APFS clone; a sparse synthetic file in a temp folder), and a copy that
 *  fails says why with the size. Never a real account folder. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { closeSync, existsSync, ftruncateSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, statSync, writeSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { copyConversation, copyFailureWords, switchAccount, type SwitchDeps, type SwitchPane } from './switch'
import type { AccountProfile } from '../../../shared/accounts'

const SID = '1c65571a-01e2-4dfd-a583-a842a43a2058'
const FOLDER = '-Users-me-Work-Big'
const SIZE = 1_600_000_000
let root: string, A: string, B: string, transcript: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'hw-720-')); A = join(root, 'a'); B = join(root, 'b')
  mkdirSync(join(A, 'projects', FOLDER), { recursive: true }); mkdirSync(B)
  transcript = join(A, 'projects', FOLDER, `${SID}.jsonl`)
  const fd = openSync(transcript, 'w'); writeSync(fd, '{"type":"user"}\n'); ftruncateSync(fd, SIZE); closeSync(fd)
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

const profA = { id: 'a', label: 'Claude MAX2' } as AccountProfile
const profB = { id: 'b', label: 'alexmo' } as AccountProfile
function rig(onRelease: () => void = () => {}) {
  const calls: string[] = []
  const logs: string[] = []
  const pane: SwitchPane = { tabId: 't', paneId: 'pm', sessionId: 'pty-1', cwd: '/Users/me/Work/Big', claudeSessionId: SID, accountProfileId: 'a', dormant: false }
  const deps: SwitchDeps = {
    findPane: () => pane, resolveAccount: (r) => [profA, profB].find((p) => p.id === r) ?? null, getAccount: (id) => [profA, profB].find((p) => p.id === id) ?? null,
    claudeDirFor: (p) => (p.id === 'a' ? A : B), targetProblem: () => null, prepareTarget: () => {}, ensureHooks: async () => null,
    live: () => ({ state: 'idle', draft: false }), subagentsRunning: async () => false, resolveTranscript: async () => transcript,
    releaseAndWait: async () => { calls.push('release'); onRelease() },
    relaunch: (_p, id) => { calls.push(`relaunch:${id}`); return { ok: true, sessionId: 'pty-2' } },
    remapGraph: () => {}, journal: () => {}, log: (l) => { logs.push(l) },
  }
  return { calls, logs, deps }
}
const entry = (day: number) => `{"type":"user","timestamp":"2026-11-${day}T10:00:00.000Z"}\n`
/** A sparse file of `size` bytes whose LAST line is `text` (a transcript's newest entry is read from its end). */
const write = (path: string, text: string, size: number) => { const fd = openSync(path, 'w'); if (size) { ftruncateSync(fd, size); writeSync(fd, `\n${text}`, size - text.length - 1) } else writeSync(fd, text); closeSync(fd) }
const put = (name: string, size = 0, text = 'x') => { const dir = join(B, 'projects', FOLDER); mkdirSync(dir, { recursive: true }); write(join(dir, name), text, size) }
const stamp = (day: number) => write(transcript, entry(day), SIZE)

describe('720: a large conversation', () => {
  it('copies a 1.6 GB transcript, the source untouched', () => {
    const out = copyConversation(transcript, SID, B)
    expect(statSync(out.target).size).toBe(SIZE)
    expect(statSync(transcript).size).toBe(SIZE)
  })
  it.each([['older', 23], ['newer', 28]])('a destination holding an %s copy refuses before the release, naming the account and what to clear', async (_n, day) => {
    stamp(25)
    put(`${SID}.jsonl`, 1_500_000_000, entry(day))
    const { calls, deps } = rig()
    const r = await switchAccount({ paneId: 'pm', account: 'b' }, deps)
    expect(r).toMatchObject({ ok: false, code: 'refused', error: expect.stringMatching(/"alexmo" already has this conversation \(a 1\.5 GB copy\).*move .*projects\/-Users-me-Work-Big\/1c65571a[^ ]*\* aside to retry.*was not restarted/) })
    expect(calls).toEqual([])
    expect(statSync(join(B, 'projects', FOLDER, `${SID}.jsonl`)).size).toBe(1_500_000_000)
  })
  // the agent's r1 probe (a clone that fails after the destination was touched): now nothing is touched at all.
  it('a destination copy is never moved, so a failing clone cannot cost it', async () => {
    put(`${SID}.jsonl`, 0, entry(23))
    expect(() => copyConversation(transcript, SID, B)).toThrow(/already has this conversation/)
    const { calls, deps } = rig()
    expect(await switchAccount({ paneId: 'pm', account: 'b' }, deps)).toMatchObject({ ok: false, code: 'refused' })
    expect(calls).toEqual([])
    expect(readFileSync(join(B, 'projects', FOLDER, `${SID}.jsonl`), 'utf8')).toBe(entry(23))
    expect(readdirSync(join(B, 'projects', FOLDER))).toEqual([`${SID}.jsonl`])
  })
  it('a copy that fails after the release says why, the size, and that the agent was restarted where it was', async () => {
    stamp(23)
    const { calls, logs, deps } = rig(() => put(`${SID}.jsonl`, 0, entry(28)))
    const r = await switchAccount({ paneId: 'pm', account: 'b' }, deps)
    expect(r).toMatchObject({ ok: false, code: 'released', error: expect.stringMatching(/copying the conversation failed \(.*the conversation is 1\.6 GB, after \d+ s\); the agent stays on "Claude MAX2" and was restarted there/) })
    expect(calls).toEqual(['release', 'relaunch:a'])
    expect(logs.join('\n')).toMatch(/failed after the release/)
    expect(existsSync(transcript)).toBe(true)
  })
  it('names a full disk and a too-long name in plain words', () => {
    expect(copyFailureWords(new Error('ENOSPC: no space left on device'))).toMatch(/^the disk is full: /)
    expect(copyFailureWords(new Error('Command failed: /bin/cp -c a b\ncp: b: File name too long'))).toMatch(/^a file name is too long: /)
  })
})
