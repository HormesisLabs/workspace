/** 686 r5 (the PM's final rule after the agent's r4 review, tmp/next191/686-pm-restart-loop-review/r4-recovery.cjs): Workspace never
 *  deletes anything at the destination, a move's emptiness check cannot be bypassed by the lookup, and a move copies from
 *  the listing it takes after the release. Her r4 cases, each expecting a refusal or no deletion. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { dirname, join } from 'path'

const fail = vi.hoisted(() => ({ unlinkStaged: false }))
vi.mock('fs', async (orig) => {
  const real = await orig<typeof import('fs')>()
  // Removing the staged transcript's private name fails once the transcript is committed (r4 used rmSync, r5 unlinkSync).
  const staged = (p: unknown) => fail.unlinkStaged && /\.hw-move-[0-9a-f-]+\.jsonl$/.test(String(p))
  const eio = () => { const e = new Error('injected EIO removing the private name') as NodeJS.ErrnoException; e.code = 'EIO'; return e }
  const unlinkSync = (p: Parameters<typeof real.unlinkSync>[0]) => { if (staged(p)) throw eio(); return real.unlinkSync(p) }
  const rmSync = (p: Parameters<typeof real.rmSync>[0], o?: Parameters<typeof real.rmSync>[1]) => { if (staged(p)) throw eio(); return real.rmSync(p, o) }
  return { ...real, default: { ...real, unlinkSync, rmSync }, unlinkSync, rmSync }
})
import * as clone from '../clone-file'
import { copyConversation, switchAccount, type SwitchDeps } from './switch'
import { ensureAccountSessionResumable } from './resume'
import type { AccountProfile } from '../../../shared/accounts'

const SID = '3f26db01-c8ca-4c32-939b-b2dc9036e393'
const STAMP = '2026-11-23T08:00:00.000Z'
const line = (o: object) => JSON.stringify(o) + '\n'
const write = (f: string, body: string) => { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, body) }

let root: string
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'hw-686r5-')); fail.unlinkStaged = false })
afterEach(() => { vi.restoreAllMocks(); fail.unlinkStaged = false; rmSync(root, { recursive: true, force: true }) })

function setup(resolveTo?: (a: string, b: string) => string) {
  const profiles: AccountProfile[] = ['A', 'B'].map((id) => ({ id, label: id, provider: 'claude', configDir: join(root, id), createdAt: 0 }))
  // The project folder is what Claude names `/app` (`encodeCwd`), so the wake finds it.
  const a = join(root, 'A', 'projects', '-app'), b = join(root, 'B', 'projects', '-app')
  const source = join(a, `${SID}.jsonl`), target = join(b, `${SID}.jsonl`)
  write(source, line({ timestamp: STAMP, message: 'PM conversation' }))
  const events: string[] = []
  const pane = { paneId: 'pm', sessionId: 'p1', tabId: 't', cwd: '/app', accountProfileId: 'A', claudeSessionId: SID, dormant: false }
  const deps: SwitchDeps = {
    findPane: () => ({ ...pane }), resolveAccount: (id) => profiles.find((p) => p.id === id) ?? null, getAccount: (id) => profiles.find((p) => p.id === id) ?? null,
    claudeDirFor: (p) => p.configDir!, targetProblem: () => null, prepareTarget: () => {}, ensureHooks: async () => null,
    live: () => ({ state: 'idle', draft: false }), subagentsRunning: async () => false, resolveTranscript: async () => resolveTo ? resolveTo(source, target) : source,
    releaseAndWait: async () => { events.push('release') }, relaunch: (_p, id) => { events.push(`launch ${id}`); return { ok: true, sessionId: 'p2' } },
    remapGraph: () => {}, journal: () => {}, log: () => {},
  }
  return { a, b, source, target, events, deps, move: () => switchAccount({ paneId: 'pm', account: 'B' }, deps) }
}

describe('686 r5: Yara\'s r4 replays', () => {
  it('#1 a folder another writer created where an interrupted copier meant to: the move refuses before the release and deletes nothing', async () => {
    const t = setup()
    write(join(t.b, `.hw-move-${SID}.json`), JSON.stringify({ created: [SID] })) // what r4's copier wrote before it stopped
    write(join(t.b, SID, 'theirs.txt'), 'unique bytes')
    const r = await t.move()
    expect([r.ok, t.events]).toEqual([false, []])
    expect(readFileSync(join(t.b, SID, 'theirs.txt'), 'utf8')).toBe('unique bytes')
  })
  it('#1 (wake) an adoption into that account deletes nothing either', () => {
    const t = setup()
    write(join(t.b, `.hw-move-${SID}.json`), JSON.stringify({ created: [SID] }))
    write(join(t.b, SID, 'theirs.txt'), 'unique bytes')
    ensureAccountSessionResumable('/app', SID, join(root, 'B', 'projects'), [join(root, 'A', 'projects')])
    expect(readFileSync(join(t.b, SID, 'theirs.txt'), 'utf8')).toBe('unique bytes')
  })
  it('#2 the lookup found the conversation on the target account itself: refused before the release (no same-path shortcut)', async () => {
    const t = setup((_a, b) => b)
    write(t.target, line({ timestamp: '2026-11-23T09:00:00Z', message: 'B\'s own history' }))
    const r = await t.move()
    expect([r.ok, t.events]).toEqual([false, []])
    // 686 r6: the read-only look at the target account now refuses before the lookup runs.
    expect(r).toMatchObject({ error: /already on the target account|already has this conversation/ })
    expect(readFileSync(t.target, 'utf8')).toContain('B\'s own history')
  })
  it('#3 a transcript-only conversation: a folder that appears on the target right before the commit stops it; their folder stays, no transcript is linked', () => {
    const t = setup()
    const real = clone.cloneFileSync
    vi.spyOn(clone, 'cloneFileSync').mockImplementation((src: string, dst: string) => { real(src, dst); if (dst.includes('.hw-move-')) write(join(t.b, SID, 'attachment.txt'), 'another writer') })
    expect(() => copyConversation(t.source, SID, join(root, 'B'))).toThrow(/appeared/)
    expect(existsSync(t.target)).toBe(false)
    expect(readFileSync(join(t.b, SID, 'attachment.txt'), 'utf8')).toBe('another writer')
    expect(readdirSync(t.b).filter((n) => n.startsWith('.hw-move-'))).toEqual([])
  })
  it('#4 after the commit, a failure removing the private name is no failure: the move stands, the target complete', async () => {
    const t = setup()
    write(join(t.a, SID, 'attachments', 'a.txt'), 'attachment')
    fail.unlinkStaged = true
    const r = await t.move()
    expect(r.ok).toBe(true)
    expect(t.events).toEqual(['release', 'launch B'])
    expect(readFileSync(t.target, 'utf8')).toBe(readFileSync(t.source, 'utf8'))
    expect(readFileSync(join(t.b, SID, 'attachments', 'a.txt'), 'utf8')).toBe('attachment')
  })
})

describe('686 r5: one listing after the release; the source is never touched', () => {
  it('an attachment the source gains after the copy\'s listing stays at the source (documented limit)', () => {
    const t = setup()
    write(join(t.a, SID, 'early.txt'), 'early')
    const real = clone.cloneFileSync
    vi.spyOn(clone, 'cloneFileSync').mockImplementation((src: string, dst: string) => { real(src, dst); if (src.endsWith('early.txt')) write(join(t.a, SID, 'late.txt'), 'late') })
    copyConversation(t.source, SID, join(root, 'B'))
    expect(readdirSync(join(t.b, SID))).toEqual(['early.txt'])
    expect(readFileSync(join(t.a, SID, 'late.txt'), 'utf8')).toBe('late')
  })
})
