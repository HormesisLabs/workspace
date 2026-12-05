import { afterAll, afterEach, beforeAll, expect, it } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, utimesSync } from 'fs'
import { join, resolve } from 'path'
import { tmpdir } from 'os'
import { execFileSync, spawn } from 'child_process'
import { gunzipSync } from 'zlib'
import { buildSync } from 'esbuild'
import { archiveFile, planArchive, restoreTranscriptSync } from './core'
import { lockArchiveRoot, lockTranscript, sweepTranscriptLock } from './ownership'
const dirs: string[] = []
let bundleDir: string, bundle: string
beforeAll(() => {
 bundleDir = mkdtempSync(join(tmpdir(), 'hw-466-process-code-')); bundle = join(bundleDir, 'core.cjs')
 buildSync({ entryPoints: [resolve('src/main/services/transcript-archive/core.ts')], bundle: true, platform: 'node', format: 'cjs', outfile: bundle })
})
afterAll(() => rmSync(bundleDir, { recursive: true, force: true }))
afterEach(() => dirs.splice(0).forEach(dir => rmSync(dir, { recursive: true, force: true })))
function fixture() {
 const root = mkdtempSync(join(tmpdir(), 'hw-466-process-race-')); dirs.push(root)
 mkdirSync(join(root, 'project'))
 const path = join(root, 'project/session.jsonl'), bytes = 'complete synthetic conversation\n'.repeat(50)
 writeFileSync(path, bytes); utimesSync(path, 1, 1)
 return { root, path, bytes }
}
it('another process cannot reconcile away gzip before the archiver unlinks plaintext', async () => {
 const f = fixture(), release = lockArchiveRoot(f.root)!
 const [candidate] = await planArchive([f.root], { enabled: true, afterHours: 24, maximumAfterDays: 7 }, new Set())
 let child: { pid: number; restored?: boolean; error?: string } | undefined
 try {
  await archiveFile(candidate, () => {
   if (!child && existsSync(f.path + '.gz')) {
    // Deterministic inter-process barrier from the reviewer: publication happened,
    // but the archiving process has not yet checked/unlinked the original.
    child = JSON.parse(execFileSync(process.execPath, ['-e', `
      const core = require(process.argv[1]);
      let result = {pid: process.pid};
      try { result.restored = core.restoreTranscriptSync(process.argv[2], {waitMs: 500}); }
      catch (e) { result.error = String(e); }
      process.stdout.write(JSON.stringify(result));
    `, bundle, f.path], { env: { PATH: process.env.PATH ?? '' }, encoding: 'utf8', timeout: 10000 }))
   }
   return true
  })
  expect(child?.pid).not.toBe(process.pid)
  // Assert preservation first: baseline deletes BOTH representations here.
  expect(existsSync(f.path) || existsSync(f.path + '.gz')).toBe(true)
  const complete = existsSync(f.path) ? readFileSync(f.path) : gunzipSync(readFileSync(f.path + '.gz'))
  expect(complete.toString()).toBe(f.bytes)
  expect(child?.error).toMatch(/another process.*archiving or restoring/i)
 } finally { release() }
 // Once ownership is released, retry must resume with the exact complete bytes.
 restoreTranscriptSync(f.path)
 expect(readFileSync(f.path, 'utf8')).toBe(f.bytes)
})

function childRestore(path: string, holdUntil?: string) {
 const child = spawn(process.execPath, ['-e', `
  const core = require(process.argv[1]), fs = require('fs'); console.info = () => {};
  let result = {pid: process.pid};
  try { result.restored = core.restoreTranscriptSync(process.argv[2], {waitMs: 500,
    hooks: process.argv[3] ? {beforeRelease() {
      process.stdout.write('ready\\n');
      const end = Date.now() + 10000, sleeper = new Int32Array(new SharedArrayBuffer(4));
      while (!fs.existsSync(process.argv[3]) && Date.now() < end) Atomics.wait(sleeper, 0, 0, 25);
    }} : undefined}); }
  catch (e) { result.error = String(e); }
  process.stdout.write(JSON.stringify(result));
 `, bundle, path, ...(holdUntil ? [holdUntil] : [])], { env: { PATH: process.env.PATH ?? '' }, stdio: ['ignore', 'pipe', 'pipe'] })
 let output = '', error = ''
 let readyResolve!: () => void
 const ready = new Promise<void>(resolve => { readyResolve = resolve })
 child.stdout.on('data', data => { output += data; if (output.includes('ready\n')) readyResolve() })
 child.stderr.on('data', data => { error += data })
 const done = new Promise<{ pid: number; restored?: boolean; error?: string }>((resolve, reject) => {
  child.once('error', reject)
  child.once('close', code => { try { if (code !== 0) throw new Error(error || 'child exit ' + code); resolve(JSON.parse(output.trim().split('\n').at(-1)!)) } catch (e) { reject(e) } })
 })
 return { child, ready, done }
}
it('afterPublish lock excludes a real restore process throughout publication/unlink', async () => {
 const f = fixture(), release = lockArchiveRoot(f.root)!
 const [candidate] = await planArchive([f.root], { enabled: true, afterHours: 24, maximumAfterDays: 7 }, new Set())
 let other: ReturnType<typeof childRestore> | undefined
 try {
  expect(await archiveFile(candidate, () => true, { afterPublish() {
   other = childRestore(f.path)
   Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000)
  } })).toBe('archived')
  const result = await other!.done
  expect(result.pid).not.toBe(process.pid)
  expect(existsSync(f.path) !== existsSync(f.path + '.gz')).toBe(true)
  if (result.error) expect(result.error).toMatch(/another process.*retry/i)
  restoreTranscriptSync(f.path); expect(readFileSync(f.path, 'utf8')).toBe(f.bytes)
 } finally { release(); other?.child.kill() }
})
it('mirror: restore owns the file, archive skips without waiting or leaving temps', async () => {
 const f = fixture(), signal = join(f.root, 'release-restore')
 const [candidate] = await planArchive([f.root], { enabled: true, afterHours: 24, maximumAfterDays: 7 }, new Set())
 const other = childRestore(f.path, signal)
 try {
  await other.ready
  expect(await archiveFile(candidate, () => true)).toBe('skipped')
  expect(readFileSync(f.path, 'utf8')).toBe(f.bytes); expect(existsSync(f.path + '.gz')).toBe(false)
  const { readdirSync } = await import('fs')
  expect(readdirSync(join(f.root, 'project')).filter(n => n.endsWith('.tmp'))).toEqual([])
  writeFileSync(signal, 'release'); await other.done
  expect(await archiveFile(candidate, () => true)).toBe('archived')
  restoreTranscriptSync(f.path); expect(readFileSync(f.path, 'utf8')).toBe(f.bytes)
 } finally { writeFileSync(signal, 'release'); other.child.kill() }
}, 15000)
it('dead file owners are reclaimed by archive and restore; live restore waits at most three seconds', async () => {
 const f = fixture(), lock = f.path + '.hw-lock'
 const [candidate] = await planArchive([f.root], { enabled: true, afterHours: 24, maximumAfterDays: 7 }, new Set())
 const initialOwner = lockTranscript(f.path)!
 try { expect(await archiveFile(candidate, () => true)).toBe('skipped'); expect(readFileSync(f.path, 'utf8')).toBe(f.bytes) } finally { initialOwner() }
 writeFileSync(lock, JSON.stringify({ pid: 2147483647, token: 'dead' }))
 expect(await archiveFile(candidate, () => true)).toBe('archived')
 writeFileSync(lock, JSON.stringify({ pid: 2147483647, token: 'dead-again' }))
 expect(restoreTranscriptSync(f.path)).toBe(true)
 const held = lockTranscript(f.path)!
 try {
  const start = performance.now()
  expect(() => restoreTranscriptSync(f.path)).toThrow(/another process.*retry/i)
  expect(performance.now() - start).toBeGreaterThanOrEqual(2900)
  expect(performance.now() - start).toBeLessThan(3500)
  expect(readFileSync(f.path, 'utf8')).toBe(f.bytes)
 } finally { held() }
}, 10000)
it('the stale-file-lock sweep retains recent and live holders', () => {
 const f = fixture(), lock = f.path + '.hw-lock'
 writeFileSync(lock, JSON.stringify({ pid: 2147483647 })); sweepTranscriptLock(f.path)
 expect(existsSync(lock)).toBe(true)
 utimesSync(lock, 1, 1); sweepTranscriptLock(f.path); expect(existsSync(lock)).toBe(false)
 writeFileSync(lock, JSON.stringify({ pid: process.pid })); utimesSync(lock, 1, 1)
 sweepTranscriptLock(f.path); expect(existsSync(lock)).toBe(true)
})
