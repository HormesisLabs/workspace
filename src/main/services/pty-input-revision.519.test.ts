import { afterAll, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * Kip G.'s review of 519 (28 Oct), R1: the terms accept tells its own keys from anyone else's by the pane's input
 * revision, a count of the writes that reached its PTY, by ANY path (the human funnel, Workspace's own typing, a relaunch
 * line: all go through `writeToPty`), terminal replies excepted. A count, not a clock: two keys in one millisecond raise
 * it twice.
 */

const dir = mkdtempSync(join(tmpdir(), 'hw519-revision-'))
vi.mock('electron', () => ({ app: { getPath: () => dir }, BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('./toast', () => ({ pushToast: () => {} }))
vi.mock('./terminal-theme', () => ({ getColorScheme: () => 'dark', colorfgbgFor: () => '15;0' }))
vi.mock('./claude-discovery', () => ({ findClaudeDescendantPid: async () => null, findAgentDescendantPid: async () => null, agentOwnsForeground: async () => false }))
class FakePty {
  static nextPid = 5190
  pid = FakePty.nextPid++
  writes: string[] = []
  onData() {}
  onExit() {}
  write(d: string) { this.writes.push(d) }
  resize() {}
  kill() {}
}
const spawned: FakePty[] = []
vi.mock('node-pty', () => ({ spawn: () => { const p = new FakePty(); spawned.push(p); return p } }))

const { ptyManager } = await import('./pty-manager')
afterAll(() => rmSync(dir, { recursive: true, force: true }))
beforeEach(() => { for (const s of ptyManager.listSessions()) ptyManager.kill(s.id) })

it('every write to the pane raises the count by one, two in the same tick twice; a terminal reply does not', () => {
  const id = ptyManager.create({ cwd: '/' })
  const pty = spawned.at(-1)!
  expect(ptyManager.inputRevision(id)).toBe(0)
  ptyManager.write(id, '\x1b[B')
  expect(ptyManager.inputRevision(id)).toBe(1)
  ptyManager.write(id, '\x1b[A'); ptyManager.write(id, '\r')
  expect(ptyManager.inputRevision(id)).toBe(3)
  ptyManager.write(id, '\x1b[0n')
  ptyManager.write(id, '\x1b[12;40R')
  expect(ptyManager.inputRevision(id)).toBe(3)
  expect(pty.writes).toEqual(['\x1b[B', '\x1b[A', '\r', '\x1b[0n', '\x1b[12;40R'])
})

it('every other path writes through the same counter: pty-manager has no PTY write of its own outside writeToPty', () => {
  const src = readFileSync(join(__dirname, 'pty-manager.ts'), 'utf8')
  const direct = src.split('\n').map((l, i) => [i + 1, l] as const).filter(([, l]) => /\.pty\??\.write\(/.test(l))
  // 672b r8: the bytes leave through pty-write.ts's ptyWrite (the runtime fence), called only from writeToPty.
  expect(direct.map(([n, l]) => `${n}: ${l.trim()}`)).toEqual([])
  expect(src.match(/\bptyWrite\(/g) ?? []).toHaveLength(1)
  expect(readFileSync(join(__dirname, 'pty-write.ts'), 'utf8').match(/\.pty\.write\(/g) ?? []).toHaveLength(1)
  // r8: the revision moves only when the bytes went (after ptyWrite allowed them).
  expect(src).toMatch(/function writeToPty\(session: PTYSession, data: string, pass: WritePass \| undefined\): boolean \{[\s\S]{0,400}if \(!ptyWrite\(session, data, pass\)\) return false\n  if \(!isTerminalReply\(data\)\) session\.inputRevision = \(session\.inputRevision \?\? 0\) \+ 1/)
})

it('a pane that is gone has no count', () => {
  expect(ptyManager.inputRevision('no-such-pane')).toBeUndefined()
})
