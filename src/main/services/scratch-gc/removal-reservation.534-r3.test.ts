import { afterEach, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { ScratchGcService, type ScratchGcHost } from './service'
import { remove, type OpsContext } from './ops'
import { WorkerClient, serve } from './worker-protocol'
import { assertTreeFree, holdTreeRemoval, treeUnderRemoval } from '../worker-trees/lock'

/**
 * 534 r3, Codex's X2 (329 RC recheck, `tmp/reviews/329-rc/removal-dispatch.xreview329.test.ts`): the real service, the real
 * WorkerClient/serve protocol over an asynchronous in-memory transport, the real `ops.remove` on a mkdtemp fixture. The
 * owner comes back between the request's post and the worker's rm. In Codex's probe it came back by a bare state flip;
 * here it comes back the way every real path does (`reopenLastClosed`, restore and wake through `spawnLeafPty`, every new
 * pane through `ptyManager.create` or `addTab`): through `assertTreeFree`, which the reservation holds shut.
 */

const roots: string[] = []
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }) })

type WorkerRemove = (p: string, c: OpsContext) => Promise<void>
function rig(opts: { reopen?: boolean; workerRemove?: WorkerRemove; timeoutMs?: number; paneCwds?: (path: string) => string[] | null } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hw-534r3-dispatch-')))
  roots.push(root)
  const path = join(root, 'hw-534r3-copy'), saved = join(root, 'rescue.txt'), file = join(path, 'work.txt')
  mkdirSync(path); writeFileSync(file, 'before rescue')
  const seen = { state: 'closed' as 'closed' | 'open', stateAtWorker: '', refused: '', forgot: 0, posted: 0 }
  /** The owner coming back: refused while the copy is reserved, else it opens and writes new work. */
  const comeBack = () => {
    try { assertTreeFree(path) } catch (err) { seen.refused = String(err); return }
    seen.state = 'open'
    if (existsSync(path)) writeFileSync(file, 'new work after reopen')
  }
  let toWorker: (m: unknown) => void = () => {}, toMain: (m: unknown) => void = () => {}
  const ctx: OpsContext = { tmp: root, scratchpadRoot: join(root, 'scratch'), trashRoot: join(root, 'trash'), toolchainStoreRoot: join(root, 'store'), projectRoots: [], referencedStoreShas: [], installedVersion: null, protectedRoots: [] }
  const client = new WorkerClient(() => {
    serve({ post: (m) => toMain(m), onMessage: (cb) => { toWorker = cb } }, {
      remove: async (p: string, c: OpsContext) => { seen.stateAtWorker = seen.state; await (opts.workerRemove ?? remove)(p, c) },
    })
    return {
      post: (m) => {
        if ((m as { t: string }).t !== 'req') return
        seen.posted++
        // postMessage returning does not mean the utility worker has started rm.
        setImmediate(() => { if (opts.reopen) comeBack(); toWorker(structuredClone(m)) })
      },
      onMessage: (cb) => { toMain = cb }, onExit: () => {}, kill: () => {},
    }
  }, { timeoutMs: opts.timeoutMs ?? 5000, idleMs: 60000 })
  const now = Date.now(), hour = 3600000
  const host: ScratchGcHost = {
    listDirs: async () => [{ path, kind: 'hw-dir', bytes: 100, mtime: now - 100 * hour, ownerSessionId: 'owner', laneId: 'lane' }],
    liveSessionIds: async () => new Set(), liveSessionIdsNow: () => new Set(seen.state === 'open' ? ['owner'] : []),
    openPaths: async () => new Set(), disk: async () => ({ freeBytes: 1, totalBytes: 100 }),
    registrations: () => [{ path, ownerSessionId: 'owner', ownerPaneId: 'pane', laneId: 'lane', registeredAt: 1 }],
    ownerStatus: () => ({ kind: 'ended', endedAt: now - 100 * hour }), paneState: () => seen.state, laneOpen: () => false,
    autoEnabled: () => true, protectedRoots: () => [], scratchRoots: () => [root], now: () => now,
    log: { info: () => {}, warn: () => {} }, appendLog: () => {}, forgetRegistration: () => { seen.forgot++ },
    beginArchive: async () => 'marker', changedSince: async () => false,
    archiveCopy: async () => { writeFileSync(saved, readFileSync(file)); return { ok: true, archive: saved, files: 1, bytes: 13 } },
    remove: (p) => client.request<void>('remove', [p, ctx]),
    reserveRemoval: (p) => holdTreeRemoval(p, 'working copy'),
    paneCwdsNow: () => (opts.paneCwds ? opts.paneCwds(path) : []),
  }
  const run = async () => {
    try { const s = new ScratchGcService(host); await s.scan(); return await s.apply({ confirm: true, paths: [path] }) } finally { client.stop() }
  }
  return { path, file, saved, seen, run, comeBack }
}

describe('534 r3: a copy is reserved from its last check until the worker answers', () => {
  it('X2: an owner coming back while the rm is in flight is refused, and writes nothing the rm destroys', async () => {
    const r = rig({ reopen: true })
    const result = await r.run()
    expect(r.seen.refused).toMatch(/the working copy .*hw-534r3-copy is being removed: no pane can open in it/)
    expect(r.seen.stateAtWorker).toBe('closed')
    expect(existsSync(r.path)).toBe(false)
    expect(result.deleted).toHaveLength(1)
    expect(readFileSync(r.saved, 'utf8')).toBe('before rescue') // the rescue holds all the copy ever had
    // The rm answered: the reservation is gone, and the owner can come back (to no copy, never into one being deleted).
    expect(treeUnderRemoval(r.path)).toBeNull()
    r.comeBack()
    expect(r.seen.state).toBe('open')
  })

  it('X2 control: with no reopen the eligible copy is removed and the reservation released', async () => {
    const r = rig()
    const result = await r.run()
    expect(existsSync(r.path)).toBe(false)
    expect(result.deleted).toHaveLength(1)
    expect(r.seen.forgot).toBe(1)
    expect(treeUnderRemoval(r.path)).toBeNull()
  })

  it('a worker error releases the reservation and keeps the copy and its registration', async () => {
    const r = rig({ workerRemove: async () => { throw new Error('rm refused') } })
    const result = await r.run()
    expect(result.deleted).toEqual([])
    expect(result.skipped[0].reason).toMatch(/archive or rm failed: .*rm refused/)
    expect(existsSync(r.file)).toBe(true)
    expect(r.seen.forgot).toBe(0)
    expect(treeUnderRemoval(r.path)).toBeNull()
  })

  it('a worker timeout releases the reservation and keeps the copy', async () => {
    const r = rig({ workerRemove: () => new Promise<void>(() => {}), timeoutMs: 50 })
    const result = await r.run()
    expect(result.deleted).toEqual([])
    expect(result.skipped[0].reason).toMatch(/timed out/)
    expect(existsSync(r.file)).toBe(true)
    expect(treeUnderRemoval(r.path)).toBeNull()
  })

  it('a copy someone else is already removing is skipped, and no request is sent', async () => {
    const r = rig()
    const theirs = holdTreeRemoval(r.path, 'worker tree')!
    try {
      const result = await r.run()
      expect(result.skipped[0].reason).toBe('it is already being removed')
      expect(r.seen.posted).toBe(0)
      expect(existsSync(r.file)).toBe(true)
    } finally { theirs() }
  })

  it.each([
    ['a pane works in it', (p: string) => [join(p, 'src')], 'a pane works in it: kept'],
    ['the pane list cannot be read', () => null, 'the pane list could not be read: kept'],
  ] as const)('%s at the last check: kept, no request', async (_name, paneCwds, reason) => {
    const r = rig({ paneCwds })
    const result = await r.run()
    expect(result.skipped[0].reason).toBe(reason)
    expect(r.seen.posted).toBe(0)
    expect(existsSync(r.file)).toBe(true)
    expect(treeUnderRemoval(r.path)).toBeNull()
  })

  it('a hold covers what is inside it and refuses a second hold around or inside it; its release is one-shot', () => {
    const r = rig()
    const release = holdTreeRemoval(r.path, 'working copy')!
    expect(() => assertTreeFree(join(r.path, 'deep', 'dir'))).toThrow(/working copy .* is being removed/)
    expect(holdTreeRemoval(join(r.path, 'deep'), 'working copy')).toBeNull()
    expect(holdTreeRemoval(r.path, 'worker tree')).toBeNull()
    release()
    const other = holdTreeRemoval(r.path, 'worker tree')!
    release() // a late second call must not drop someone else's hold
    expect(treeUnderRemoval(r.path)).toBe(r.path)
    other()
    expect(treeUnderRemoval(r.path)).toBeNull()
  })
})
