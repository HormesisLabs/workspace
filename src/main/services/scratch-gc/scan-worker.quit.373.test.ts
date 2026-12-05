import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { fork, type ChildProcess } from 'child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import { build } from 'esbuild'
import { hermeticEnv } from '../../../shared/hermetic-env'
import type { OpsContext } from './ops'
import { WorkerClient, type Endpoint } from './worker-protocol'

/**
 * 373 (369's fresh-install test): after quit, the scan's `du -sk /private/tmp/claude-<uid>/…` was still running 10 s
 * later. Quit stopped the scratch-gc WORKER (stopScratchGc → WorkerClient.stop → utilityProcess.kill = SIGTERM), but the
 * commands the worker had started were its children and simply outlived it. Here the real bundled worker runs a `du`
 * that never ends (a stand-in first on PATH that records its pid and sleeps), and the worker is stopped the two ways
 * the app stops it: `stop()` (quit) and a bare SIGTERM (what utilityProcess.kill sends). The `du` must be gone.
 */

const ROOT = realpathSync(mkdtempSync(join(tmpdir(), 'w373-quit-')))
const bundle = join(ROOT, 'scratch-gc-worker.mjs')
const bin = join(ROOT, 'bin')
const spawned: ChildProcess[] = []
const strays: number[] = []

beforeAll(async () => {
  await build({ entryPoints: [resolve('src/main/services/scratch-gc/scan-worker.ts')], bundle: true, platform: 'node', format: 'esm', outfile: bundle, logLevel: 'silent' })
  mkdirSync(bin, { recursive: true })
  // `exec` keeps the pid: the recorded pid IS the long-running process.
  writeFileSync(join(bin, 'du'), `#!/bin/sh\necho $$ > "$DU_PIDFILE"\nexec sleep 120\n`)
  chmodSync(join(bin, 'du'), 0o755)
}, 60_000)

afterAll(() => {
  for (const c of spawned) { try { c.kill('SIGKILL') } catch { /* gone */ } }
  for (const pid of strays) { try { process.kill(pid, 'SIGKILL') } catch { /* gone */ } }
  rmSync(ROOT, { recursive: true, force: true })
})

const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true } catch { return false } }
const until = async (ok: () => boolean, ms: number): Promise<boolean> => {
  const end = Date.now() + ms
  while (Date.now() < end) { if (ok()) return true; await new Promise((r) => setTimeout(r, 50)) }
  return ok()
}

function scene(name: string) {
  const dir = join(ROOT, name)
  const tmp = join(dir, 'tmp'), pad = join(tmp, 'claude-501'), trash = join(dir, 'trash')
  mkdirSync(join(pad, 'proj', 'session-a'), { recursive: true }); mkdirSync(trash, { recursive: true })
  const ctx: OpsContext = { tmp, scratchpadRoot: pad, trashRoot: trash, toolchainStoreRoot: join(tmp, 'hw-nm'), projectRoots: [], referencedStoreShas: [], installedVersion: null, protectedRoots: [] }
  const pidfile = join(dir, 'du.pid')
  let child: ChildProcess | null = null
  const spawn = (): Endpoint => {
    const env = { ...hermeticEnv(process.env), PATH: `${bin}:/usr/bin:/bin`, DU_PIDFILE: pidfile }
    child = fork(bundle, [], { env, stdio: ['ignore', 'ignore', 'inherit', 'ipc'] })
    spawned.push(child)
    return { post: (m) => { child!.send(m as never) }, onMessage: (cb) => { child!.on('message', cb) }, onExit: (cb) => { child!.on('exit', (c) => cb(c)) }, kill: () => { child!.kill() } }
  }
  return { ctx, pidfile, spawn, worker: () => child! }
}

async function duRunning(s: ReturnType<typeof scene>, c: WorkerClient): Promise<{ pid: number; listing: Promise<unknown> }> {
  const listing = c.request('listDirs', [s.ctx]).catch((e) => e)
  expect(await until(() => existsSync(s.pidfile) && readFileSync(s.pidfile, 'utf8').trim() !== '', 15_000), 'the worker started du').toBe(true)
  const pid = Number(readFileSync(s.pidfile, 'utf8').trim())
  strays.push(pid)
  expect(alive(pid)).toBe(true)
  return { pid, listing }
}

/** The worker has exited, waited for at most `ms` (an exec timeout of 30 s ending `du` on its own must not pass for a stop). */
const exited = (child: ChildProcess, ms = 3_000) => until(() => child.exitCode !== null || child.signalCode !== null, ms)

describe.skipIf(process.platform === 'win32')('373: quitting stops the scratch-gc worker AND the commands it started', () => {
  it('stop() (app quit): the worker exits and its du is gone within 2 s', async () => {
    const s = scene('stop')
    const c = new WorkerClient(s.spawn, { timeoutMs: 60_000, idleMs: 60_000 })
    const { pid, listing } = await duRunning(s, c)
    c.stop()
    expect(await exited(s.worker()), 'the worker exits').toBe(true)
    await until(() => !alive(pid), 2_000)
    expect(alive(pid), `du (pid ${pid}) still running after the worker stopped`).toBe(false)
    await expect(listing).resolves.toBeInstanceOf(Error)
  }, 60_000)

  it('a bare SIGTERM (what utilityProcess.kill sends) also takes its du with it', async () => {
    const s = scene('sigterm')
    const c = new WorkerClient(s.spawn, { timeoutMs: 60_000, idleMs: 60_000 })
    const { pid } = await duRunning(s, c)
    s.worker().kill('SIGTERM')
    expect(await exited(s.worker()), 'the worker exits').toBe(true)
    // It still dies BY the signal, as before 373: exiting from a handler inside Electron's utility process left the quitting
    // app hanging (7 of 10 rig quits, lane 373 bisect).
    expect(s.worker().signalCode).toBe('SIGTERM')
    await until(() => !alive(pid), 2_000)
    expect(alive(pid), `du (pid ${pid}) outlived its worker`).toBe(false)
    c.stop()
  }, 60_000)

  it('the parent going away (IPC channel closed) also takes its du with it', async () => {
    const s = scene('disconnect')
    const c = new WorkerClient(s.spawn, { timeoutMs: 60_000, idleMs: 60_000 })
    const { pid } = await duRunning(s, c)
    s.worker().disconnect()
    expect(await exited(s.worker()), 'the worker exits').toBe(true)
    await until(() => !alive(pid), 2_000)
    expect(alive(pid), `du (pid ${pid}) outlived its worker`).toBe(false)
    c.stop()
  }, 60_000)
})
