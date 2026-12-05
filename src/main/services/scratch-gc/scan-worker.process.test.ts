import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { fork, type ChildProcess } from 'child_process'
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import { build } from 'esbuild'
import { hermeticEnv } from '../../../shared/hermetic-env'
import type { OpsContext } from './ops'
import { WorkerClient, type Endpoint } from './worker-protocol'

/**
 * QA-19: the REAL worker entry (scan-worker.ts), bundled the way electron-vite ships it, in its own process (Node's fork
 * here; Electron's utilityProcess in the app — same entry, both transports). The scan's disk work runs there, and the
 * calling thread keeps turning while it does.
 */

const ROOT = realpathSync(mkdtempSync(join(tmpdir(), 'qa19-worker-')))
const bundle = join(ROOT, 'scratch-gc-worker.mjs')
const children: ChildProcess[] = []
beforeAll(async () => {
  await build({ entryPoints: [resolve('src/main/services/scratch-gc/scan-worker.ts')], bundle: true, platform: 'node', format: 'esm', outfile: bundle, logLevel: 'silent' })
}, 60_000)
afterAll(() => { for (const c of children) c.kill(); rmSync(ROOT, { recursive: true, force: true }) })

/** What a real scan asks about: every /private/tmp/hw-* copy and every scratch session (~2,000 on the founder's Mac). */
function realEntries(): string[] {
  const out: string[] = []
  for (const n of readdirSync('/private/tmp')) if (n.startsWith('hw-')) out.push(join('/private/tmp', n))
  const pad = `/private/tmp/claude-${process.getuid?.() ?? 501}`
  for (const p of (() => { try { return readdirSync(pad) } catch { return [] } })()) { try { for (const x of readdirSync(join(pad, p))) out.push(join(pad, p, x)) } catch { /* a file */ } }
  return out
}

function spawn(): Endpoint {
  const child = fork(bundle, [], { env: hermeticEnv(process.env), stdio: ['ignore', 'ignore', 'inherit', 'ipc'] })
  children.push(child)
  return { post: (m) => { child.send(m as never) }, onMessage: (cb) => { child.on('message', cb) }, onExit: (cb) => { child.on('exit', (c) => cb(c)) }, kill: () => { child.kill() } }
}

describe('the scratch-gc worker process', () => {
  // The real worker's containsGit invokes Unix find.
  it.skipIf(process.platform === 'win32')('lists a scratch tree and answers the gates from its own process', async () => {
    const tmp = join(ROOT, 'tmp'), pad = join(tmp, 'claude-501'), trash = join(ROOT, 'trash')
    mkdirSync(join(pad, 'proj', 'session-a'), { recursive: true }); writeFileSync(join(pad, 'proj', 'session-a', 'r.md'), 'report')
    mkdirSync(join(tmp, 'hw-lane-1', 'test-results'), { recursive: true }); mkdirSync(trash, { recursive: true })
    const ctx: OpsContext = { tmp, scratchpadRoot: pad, trashRoot: trash, toolchainStoreRoot: join(tmp, 'hw-nm'), projectRoots: [], referencedStoreShas: [], installedVersion: null, protectedRoots: [] }
    const c = new WorkerClient(spawn, { timeoutMs: 60_000, idleMs: 60_000 })
    const entries = await c.request<Array<{ path: string; kind: string }>>('listDirs', [ctx])
    expect(entries.map((e) => [e.path.replace(`${ROOT}/`, ''), e.kind]).sort()).toEqual([
      ['tmp/claude-501/proj/session-a', 'scratchpad'], ['tmp/hw-lane-1', 'hw-dir'], ['tmp/hw-lane-1/test-results', 'playwright-artifact'],
    ])
    expect(await c.request('containsGit', [join(pad, 'proj', 'session-a')])).toBe('no')
    await expect(c.request('remove', [join(ROOT, 'outside'), ctx])).rejects.toThrow(/refusing/)
    c.stop()
  }, 60_000)

  // This reads macOS /private/tmp and uses the host's lsof.
  it.skipIf(process.platform !== 'darwin')('answers a real-size open-files probe (every hw copy and scratch session on this Mac) from its own process', async () => {
    const c = new WorkerClient(spawn, { timeoutMs: 120_000, idleMs: 60_000 })
    const entries = realEntries()
    const probe = await c.request<{ method: string; open: Set<string>; unchecked: Set<string> }>('openPaths', [entries])
    expect(probe.open).toBeInstanceOf(Set); expect(probe.unchecked).toBeInstanceOf(Set)
    expect(['system', 'per-dir']).toContain(probe.method)
    for (const o of probe.open) expect(entries.some((e) => o === e || o.startsWith(`${e}/`)), o).toBe(true)
    c.stop()
  }, 120_000)
})
