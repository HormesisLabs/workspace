/** 686 r3: the agent's r2 boundary replays (tmp/next191/686-pm-restart-loop-review/r2-boundaries.cjs) as tests, on the PM's design:
 *  a move never overwrites what the destination has and the source lacks, checks before the release, takes one snapshot
 *  after it, and publishes all-or-nothing. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import * as clone from '../clone-file'
import { copyConversation, switchAccount, type SwitchDeps } from './switch'
import type { AccountProfile } from '../../../shared/accounts'

const SID = '3f26db01-c8ca-4c32-939b-b2dc9036e393'
const STAMP = '2026-11-23T08:00:00.000Z'
const line = (o: object) => JSON.stringify(o) + '\n'
const write = (f: string, body: string) => { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, body) }

let root: string
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'hw-686r3-')) })
afterEach(() => { vi.restoreAllMocks(); rmSync(root, { recursive: true, force: true }) })

function setup() {
  const profiles: AccountProfile[] = ['A', 'B'].map((id) => ({ id, label: id, provider: 'claude', configDir: join(root, id), createdAt: 0 }))
  const a = join(root, 'A', 'projects', 'app'), b = join(root, 'B', 'projects', 'app')
  const source = join(a, `${SID}.jsonl`), target = join(b, `${SID}.jsonl`)
  write(source, line({ timestamp: STAMP, message: 'PM conversation' }))
  const events: string[] = []
  const pane = { paneId: 'pm', sessionId: 'p1', tabId: 't', cwd: '/app', accountProfileId: 'A', claudeSessionId: SID, dormant: false }
  const deps: SwitchDeps = {
    findPane: () => ({ ...pane }), resolveAccount: (id) => profiles.find((p) => p.id === id) ?? null, getAccount: (id) => profiles.find((p) => p.id === id) ?? null,
    claudeDirFor: (p) => p.configDir!, targetProblem: () => null, prepareTarget: () => {}, ensureHooks: async () => null,
    live: () => ({ state: 'idle', draft: false }), subagentsRunning: async () => false, resolveTranscript: async () => source,
    releaseAndWait: async () => { events.push('release') }, relaunch: (_p, id) => { events.push(`launch ${id}`); return { ok: true, sessionId: 'p2' } },
    remapGraph: () => {}, journal: () => {}, log: () => {},
  }
  return { a, b, source, target, events, deps, move: () => switchAccount({ paneId: 'pm', account: 'B' }, deps) }
}

describe('686 r3: Yara\'s r2 boundaries', () => {
  it('#1 a newer turn written on the target during the release stays the active transcript; the move declines and the agent comes back', async () => {
    const t = setup()
    const newer = line({ timestamp: '2026-11-23T09:00:00Z', message: 'new target turn' })
    t.deps.releaseAndWait = async () => { t.events.push('release'); write(t.target, newer) }
    const r = await t.move()
    expect(r.ok).toBe(false)
    expect(readFileSync(t.target, 'utf8')).toBe(newer)
    expect(t.events).toEqual(['release', 'launch A'])
  })
  it('#2 a source attachment renamed during the release is published under its final name only', async () => {
    const t = setup()
    const srcDir = join(t.a, SID)
    write(join(srcDir, 'draft.txt'), 'draft')
    t.deps.releaseAndWait = async () => { t.events.push('release'); renameSync(join(srcDir, 'draft.txt'), join(srcDir, 'final.txt')) }
    const r = await t.move()
    expect([r.ok, readdirSync(join(t.b, SID)).sort()]).toEqual([true, ['final.txt']])
  })
  it('#3 a read-only attachments folder on the target refuses before the release: nothing released, nothing launched', async () => {
    const t = setup()
    write(join(t.a, SID, 'attachments', 'result.txt'), 'new bytes')
    const nested = join(t.b, SID, 'attachments')
    mkdirSync(nested, { recursive: true })
    chmodSync(nested, 0o555)
    try {
      const r = await t.move()
      expect([r.ok, t.events]).toEqual([false, []])
      expect(r).toMatchObject({ error: /was not restarted/ })
    } finally { chmodSync(nested, 0o755) }
  })
  it('#4 a target with diverged history (its subagent file is not a prefix of ours) refuses before the release, the target unchanged', async () => {
    const t = setup()
    const original = line({ timestamp: '2026-11-22T09:00:00Z', message: 'B original' })
    const first = join(SID, 'first.jsonl')
    write(join(t.a, first), line({ timestamp: STAMP, message: 'A first' })); write(join(t.b, first), original); write(t.target, original)
    const r = await t.move()
    expect([r.ok, t.events, readFileSync(t.target, 'utf8'), readFileSync(join(t.b, first), 'utf8')]).toEqual([false, [], original, original])
  })
})

describe('686 r3: the publish is all-or-nothing', () => {
  it('a publish that fails at the transcript (after the folder went in) puts the target\'s folder back exactly', () => {
    const t = setup()
    const sub = join(SID, 'subagents', 'agent-a.jsonl')
    const old = line({ timestamp: '2026-11-22T09:00:00Z', message: 'older' })
    write(join(t.b, sub), old); write(t.target, '')
    write(join(t.a, sub), old + line({ timestamp: STAMP, message: 'newer' }))
    // Another writer turns the target transcript into a folder after it was staged: the final rename fails.
    const real = clone.cloneFileSync
    vi.spyOn(clone, 'cloneFileSync').mockImplementation((src: string, dst: string) => {
      real(src, dst)
      if (dst.endsWith('.jsonl') && dst.includes('.hw-move-') && !dst.includes(`${SID}/`) && !dst.includes('subagents')) { rmSync(t.target, { force: true }); mkdirSync(join(t.target, 'x'), { recursive: true }) }
    })
    expect(() => copyConversation(t.source, SID, join(root, 'B'))).toThrow()
    expect(readFileSync(join(t.b, sub), 'utf8'), 'the target\'s subagent file is its own again').toBe(old)
    expect(readdirSync(t.b).filter((n) => n.startsWith('.hw-move-')), 'nothing left beside it').toEqual([])
  })
  it('686 r4: a move never merges into a destination that has the conversation, not even an empty prefix; it changes nothing there', () => {
    const t = setup()
    write(t.target, '')
    expect(() => copyConversation(t.source, SID, join(root, 'B'))).toThrow(/already has this conversation|earlier move left files/)
    expect(readFileSync(t.target, 'utf8')).toBe('')
    expect(readdirSync(t.b).some((n) => n.includes('.bak-') || n.startsWith('.hw-move-'))).toBe(false)
    expect(existsSync(t.target)).toBe(true)
  })
})
