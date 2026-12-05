/** 686 r6 (the PM's final ruling after the agent's r5 review, tmp/next191/686-pm-restart-loop-review/r5-review.cjs): every file
 *  at the destination is created exclusively, and the destination is checked read-only before the conversation is looked
 *  up and when the pane has no transcript yet. Her two move cases; the wake case is follow-up 690. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'fs'
import { createHash } from 'crypto'
import { gzipSync } from 'zlib'
import { tmpdir } from 'os'
import { dirname, join } from 'path'

const h = vi.hoisted(() => ({ roots: [] as string[], beforeCp: null as null | ((src: string) => void) }))
// the agent's boundary: inside `cloneFileSync`, after its existence check and before `/bin/cp -c` runs.
vi.mock('child_process', async (orig) => {
  const real = await orig<typeof import('child_process')>()
  const execFileSync = ((cmd: string, args: readonly string[], opts?: object) => {
    if (cmd === '/bin/cp' && h.beforeCp) h.beforeCp(String(args.at(-2)))
    return real.execFileSync(cmd, args, opts as never)
  }) as typeof real.execFileSync
  return { ...real, default: { ...real, execFileSync }, execFileSync }
})
vi.mock('./profiles', async (orig) => ({ ...(await orig<typeof import('./profiles')>()), accountStore: () => ({ claudeProjectsRoots: () => h.roots }) }))
import { switchAccount, type SwitchDeps } from './switch'
import { resolveConversationPath } from '../conversation-tail'
import { invalidateConversationPathCache } from '../conversation-path-cache'
import type { AccountProfile } from '../../../shared/accounts'

const SID = '3f26db01-c8ca-4c32-939b-b2dc9036e393'
const STAMP = '2026-11-23T08:00:00.000Z'
const line = (o: object) => JSON.stringify(o) + '\n'
const write = (f: string, body: string | Buffer) => { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, body) }
const read = (f: string) => (existsSync(f) ? readFileSync(f, 'utf8') : null)

let root: string
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'hw-686r6-')); h.beforeCp = null; invalidateConversationPathCache(SID) })
afterEach(() => { h.beforeCp = null; vi.restoreAllMocks(); rmSync(root, { recursive: true, force: true }) })

function setup() {
  const profiles: AccountProfile[] = ['A', 'B'].map((id) => ({ id, label: id, provider: 'claude', configDir: join(root, id), createdAt: 0 }))
  const a = join(root, 'A', 'projects', '-app'), b = join(root, 'B', 'projects', '-app')
  h.roots = [join(root, 'A', 'projects'), join(root, 'B', 'projects')]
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

describe('686 r6: Yara\'s r5 move replays', () => {
  it.runIf(process.platform === 'darwin')('#1 a file another writer creates at an attachment\'s final name after the check: never written over, the move stops, the agent comes back', async () => {
    const t = setup()
    const rel = join(SID, 'tool-results', 'result.txt'), dst = join(t.b, rel), theirs = 'B independently created this attachment'
    write(join(t.a, rel), 'A attachment')
    let wrote = false
    h.beforeCp = (src) => { if (!wrote && src.endsWith('result.txt')) { writeFileSync(dst, theirs, { flag: 'wx' }); wrote = true } }
    const r = await t.move()
    expect([wrote, r.ok, t.events, read(dst)]).toEqual([true, false, ['release', 'launch A'], theirs])
    expect(existsSync(t.target), 'no transcript was committed').toBe(false)
    expect(readdirSync(t.b).filter((n) => n.startsWith('.hw-move-')), 'no private name left').toEqual([])
  })
  it('#3 an archived copy on the target (only its .jsonl.gz and metadata): refused before the lookup, the archive untouched, nothing restored', async () => {
    const t = setup()
    const old = line({ timestamp: '2026-11-20T00:00:00Z', message: 'archived destination' })
    const gz = `${t.target}.gz`, meta = `${gz}.hw.json`
    write(gz, gzipSync(old))
    write(meta, JSON.stringify({ version: 1, mode: 0o600, mtimeMs: 1000, bytes: Buffer.byteLength(old), lines: 1, level: 6, sha256: createHash('sha256').update(old).digest('hex') }))
    t.deps.resolveTranscript = (sessionId, cwd) => resolveConversationPath({ sessionId, cwd, ownPane: true, restore: true })
    const r = await t.move()
    expect([r.ok, t.events, existsSync(gz), existsSync(meta), existsSync(t.target)]).toEqual([false, [], true, true, false])
    expect(r).toMatchObject({ error: /already has this conversation/ })
  })
  it('#3 no transcript yet (an id pre-assigned at spawn): a partial copy on the target refuses before the release', async () => {
    const t = setup()
    unlinkSync(t.source)
    write(join(t.b, SID, 'tool-results', 'result.txt'), 'previous partial')
    t.deps.resolveTranscript = async () => null
    t.deps.conversationOnDisk = () => false
    t.deps.agentTurnSeen = () => false
    const r = await t.move()
    expect([r.ok, t.events, read(join(t.b, SID, 'tool-results', 'result.txt'))]).toEqual([false, [], 'previous partial'])
    expect(r).toMatchObject({ error: /earlier move left files/ })
  })
})

describe('686 r6: the destination check covers the whole target account, read only', () => {
  it('a copy under another project folder of the target account refuses too, and nothing there changes', async () => {
    const t = setup()
    const elsewhere = join(root, 'B', 'projects', '-other', `${SID}.jsonl`)
    write(elsewhere, line({ timestamp: STAMP, message: 'B under another folder' }))
    const r = await t.move()
    expect([r.ok, t.events, read(elsewhere)]).toEqual([false, [], line({ timestamp: STAMP, message: 'B under another folder' })])
    expect(existsSync(t.b), 'no folder made at the destination').toBe(false)
  })
  it('an empty target: every file arrives by its own new name, the transcript last; no private name left', async () => {
    const t = setup()
    write(join(t.a, SID, 'subagents', 'agent-a.jsonl'), 'sub')
    write(join(t.a, SID, 'tool-results', 'deep', 'x.txt'), 'x')
    const r = await t.move()
    expect([r.ok, t.events]).toEqual([true, ['release', 'launch B']])
    expect([read(join(t.b, SID, 'subagents', 'agent-a.jsonl')), read(join(t.b, SID, 'tool-results', 'deep', 'x.txt')), read(t.target)]).toEqual(['sub', 'x', read(t.source)])
    expect(readdirSync(t.b).sort()).toEqual([SID, `${SID}.jsonl`])
  })
})
