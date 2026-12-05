/** 686 r4 (the PM's rule after the agent's r3 review): a move copies ONLY into an empty destination, checks every permission
 *  before the release, publishes the folder first and the transcript LAST (the commit point), never replaces a transcript
 *  that appeared meanwhile, and the next move or wake removes only what an interrupted move created (its marker). Her r3
 *  replays (tmp/next191/686-pm-restart-loop-review/r3-publish.cjs): each case that merged now expects a refusal. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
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
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'hw-686r4-')) })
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
/** Every file under `dir`, with its bytes: to prove a refusal changed nothing. */
const snapshot = (dir: string): Record<string, string> => {
  const out: Record<string, string> = {}
  const walk = (d: string, rel = '') => { for (const n of readdirSync(d, { withFileTypes: true })) { const r = rel ? `${rel}/${n.name}` : n.name; if (n.isDirectory()) walk(join(d, n.name), r); else out[r] = readFileSync(join(d, n.name), 'utf8') } }
  if (existsSync(dir)) walk(dir)
  return out
}

describe('686 r4: Yara\'s r3 replays: a destination that has any file of the conversation refuses before the release', () => {
  it('#1 a target transcript that matches ours in its first and last 64 KiB but differs in the middle: refused, nothing released, B unchanged', async () => {
    const t = setup()
    const head = line({ timestamp: STAMP, message: 'h'.repeat(70_000) }), tail = line({ timestamp: STAMP, message: 't'.repeat(70_000) })
    const midA = line({ timestamp: STAMP, message: 'A middle' }), midB = line({ timestamp: STAMP, message: 'B middle' })
    write(t.source, head + midA + tail + line({ timestamp: STAMP, message: 'one more turn on A' }))
    write(t.target, head + midB + tail)
    const before = snapshot(t.b)
    const r = await t.move()
    expect([r.ok, t.events, snapshot(t.b)]).toEqual([false, [], before])
    expect(r).toMatchObject({ error: /(already has this conversation|earlier move left files).*was not restarted/ })
  })
  it.each([
    ['a tool result only the target has', 'tool-results/only-b.txt'],
    ['a different tool result at the same path', 'tool-results/same.txt'],
    ['a recovery backup with unique bytes', 'subagents/agent-x.jsonl.bak-1795420000000-12345678-1234-4123-8123-123456789abc'],
  ])('#2 %s: refused, nothing released, the file untouched', async (_name, rel) => {
    const t = setup()
    write(join(t.a, SID, 'tool-results', 'same.txt'), 'ours')
    write(join(t.b, SID, rel), 'B\'s own bytes')
    const before = snapshot(t.b)
    const r = await t.move()
    expect([r.ok, t.events, snapshot(t.b)]).toEqual([false, [], before])
  })
  it('#3 a transcript a second writer created after the checks is never replaced: the copy declines, theirs stays', () => {
    const t = setup()
    const theirs = line({ timestamp: '2026-11-23T09:00:00Z', message: 'second process' })
    const real = clone.cloneFileSync
    vi.spyOn(clone, 'cloneFileSync').mockImplementation((src: string, dst: string) => { real(src, dst); if (dst.endsWith('.jsonl') && !existsSync(t.target)) write(t.target, theirs) })
    expect(() => copyConversation(t.source, SID, join(root, 'B'))).toThrow()
    expect(readFileSync(t.target, 'utf8')).toBe(theirs)
    expect(readdirSync(t.b).filter((n) => n.startsWith('.hw-move-')), 'nothing of the copy left').toEqual([])
  })
  it('#4 a target folder without search permission refuses before the release', async () => {
    const t = setup()
    mkdirSync(t.b, { recursive: true })
    chmodSync(t.b, 0o666)
    try {
      const r = await t.move()
      expect([r.ok, t.events]).toEqual([false, []])
    } finally { chmodSync(t.b, 0o755) }
  })
})

describe('686 r5: the transcript is the commit point; Workspace never deletes anything at the destination', () => {
  it('into an empty destination: the folder, then the transcript; no private name left', () => {
    const t = setup()
    write(join(t.a, SID, 'subagents', 'agent-a.jsonl'), line({ timestamp: STAMP, message: 'sub' }))
    copyConversation(t.source, SID, join(root, 'B'))
    expect(readdirSync(t.b).sort()).toEqual([SID, `${SID}.jsonl`])
    expect(readFileSync(join(t.b, SID, 'subagents', 'agent-a.jsonl'), 'utf8')).toContain('sub')
    expect(readFileSync(t.source, 'utf8'), 'the source is only read').toBe(line({ timestamp: STAMP, message: 'PM conversation' }))
  })
  it('a partial copy an earlier move left (folder, no transcript) makes the destination non-empty: refused, said plainly, nothing deleted', async () => {
    const t = setup()
    write(join(t.b, SID, 'subagents', 'agent-a.jsonl'), 'half a move')
    const before = snapshot(t.b)
    const r = await t.move()
    expect([r.ok, t.events, snapshot(t.b)]).toEqual([false, [], before])
    expect(r).toMatchObject({ error: /an earlier move left files in .*move them aside to retry/ })
  })
  it('Yara\'s r4 #1: a folder another writer created after a copier stopped is never removed by a later move or wake', async () => {
    const t = setup()
    write(join(t.b, `.hw-move-${SID}.json`), JSON.stringify({ created: [SID] }))
    write(join(t.b, SID, 'theirs.txt'), 'unique bytes')
    const r = await t.move()
    expect(r.ok).toBe(false)
    expect(readFileSync(join(t.b, SID, 'theirs.txt'), 'utf8')).toBe('unique bytes')
  })
})
